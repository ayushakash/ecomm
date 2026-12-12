const mongoose = require('mongoose');

const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  description: { type: String, required: true, trim: true },
  category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
  images: [{ type: String, trim: true }],
  specifications: {
    brand: { type: String, trim: true },
    grade: { type: String, trim: true },
    weight: { type: Number, min: 0 },
    dimensions: {
      length: Number,
      width: Number,
      height: Number
    }
  },
  tags: [{ type: String, trim: true }],
  enabled: { type: Boolean, default: true },

  // 👉 SKU field
  sku: { type: String, unique: true, index: true },

  // ✅ Master catalog fields
  price: { type: Number, default: 0 }, // base/fallback price
  mrp: { type: Number, default: 0, min: 0 }, // printed MRP for strikethrough display; 0 = hidden
  unit: {
    type: String,
    enum: ["kg", "ton", "bag", "piece", "cubic-meter", "sq-ft"],
    default: "piece"
  },
  weight: { type: Number, default: 0, min: 0 }, // weight in kg for delivery calculations
  // 💰 Bulk pricing: once the combined cart qty of this product (all sizes) reaches a tier's minQty,
  // the highest matching tier applies. bulkMode picks how a tier prices each unit:
  //   flat → ₹ discountPerUnit off · percent → discountPercent % off · perSize → variantPrices[label].price
  bulkMode: { type: String, enum: ['flat', 'percent', 'perSize'], default: 'flat' },
  bulkTiers: {
    type: [{
      minQty: {
        type: Number, required: true, min: 2,
        validate: { validator: Number.isInteger, message: 'Bulk tier minQty must be a whole number' }
      },
      discountPerUnit: { type: Number, min: 0 },
      discountPercent: { type: Number, min: [0, 'Bulk tier % off must be 0–90'], max: [90, 'Bulk tier % off must be 0–90'] },
      // perSize: bulk unit price per variant label (same GST basis as variants[].price); missing label → no discount
      variantPrices: {
        type: [{
          label: { type: String, required: true, trim: true },
          price: { type: Number, required: true, min: 0 },
          _id: false
        }],
        default: undefined
      },
      _id: false
    }],
    default: [],
    validate: {
      validator: (tiers) => new Set(tiers.map(t => t.minQty)).size === tiers.length,
      message: 'Bulk tiers must have distinct minimum quantities'
    }
  },

  // 🌍 City-specific pricing
  cityPricing: [{
    cityId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CityMaster',
      required: true
    },
    price: {
      type: Number,
      required: true,
      min: 0
    },
    isAvailable: {
      type: Boolean,
      default: true
    }
  }],

  // 📍 Area-wise pricing (Ranchi areas). Override for that area only: a missing entry,
  // price or size label falls back to the default (All Ranchi) product/variant price.
  // Applied after cityPricing; bulk tiers then apply on top of the resolved price.
  areaPricing: {
    type: [{
      areaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
      price: { type: Number, min: [0, 'Area price must be 0 or more'] },
      variantPrices: {
        type: [{
          label: { type: String, required: true, trim: true },
          price: { type: Number, required: true, min: [0, 'Area size price must be 0 or more'] },
          _id: false
        }],
        default: undefined
      },
      isAvailable: { type: Boolean, default: true },
      _id: false
    }],
    default: []
  },

  // GST rate for this product (in percentage)
  gstRate: {
    type: Number,
    default: 18, // Default 18% GST
    enum: [0, 5, 12, 18, 28], // Valid GST rates in India
    required: true
  },

  // GST type - how GST is applied to the price
  gstType: {
    type: String,
    enum: ['inclusive', 'exclusive', 'no-gst'],
    default: 'exclusive',
    required: true
  },

  // 📦 Variants (e.g. TMT bar sizes: 8mm, 10mm, 12mm)
  variants: [{
    label: { type: String, required: true, trim: true }, // "8mm", "10mm", "Fe500"
    price: { type: Number, required: true, min: 0 },
    stock: { type: Number, default: 0, min: 0 },
    sku:   { type: String, trim: true }
  }]

}, { timestamps: true });

// Indexes
productSchema.index({ category: 1, enabled: 1 });
productSchema.index({ name: 'text', description: 'text' });

// Keep bulk tiers sorted by minQty ascending; check each tier carries the value its mode needs
productSchema.pre('validate', function (next) {
  if (this.isModified('bulkTiers') && this.bulkTiers.length > 1) {
    this.bulkTiers.sort((a, b) => a.minQty - b.minQty);
  }
  const mode = this.bulkMode || 'flat';
  const labels = new Set((this.variants || []).map(v => v.label));
  if (mode === 'perSize' && labels.size === 0) {
    this.invalidate('bulkMode', 'Price per size needs a product with sizes (variants)');
  }
  for (const tier of this.bulkTiers || []) {
    if (mode === 'flat' && !(tier.discountPerUnit >= 0)) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: ₹ off per unit is required`);
    } else if (mode === 'percent' && !(tier.discountPercent >= 0)) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: % off is required`);
    } else if (mode === 'perSize' && labels.size) {
      const seen = new Set();
      for (const vp of tier.variantPrices || []) {
        if (!labels.has(vp.label)) {
          this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: "${vp.label}" is not a size of this product`);
        } else if (seen.has(vp.label)) {
          this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: "${vp.label}" is listed twice`);
        }
        seen.add(vp.label);
      }
    }
  }
  // Area prices: one entry per area; size prices only for this product's sizes
  const areas = new Set();
  for (const ap of this.areaPricing || []) {
    const key = String(ap.areaId);
    if (areas.has(key)) this.invalidate('areaPricing', 'Each area can have only one price entry');
    areas.add(key);
    const seen = new Set();
    for (const vp of ap.variantPrices || []) {
      if (!labels.has(vp.label)) {
        this.invalidate('areaPricing', `Area price: "${vp.label}" is not a size of this product`);
      } else if (seen.has(vp.label)) {
        this.invalidate('areaPricing', `Area price: "${vp.label}" is listed twice`);
      }
      seen.add(vp.label);
    }
  }
  next();
});

// 👉 Auto-generate SKU before saving
productSchema.pre("save", async function (next) {
  if (this.sku) return next(); // skip if already exists (like update)

  try {
    const Category = mongoose.model("Category");
    const categoryDoc = await Category.findById(this.category).lean();
    const categoryCode = categoryDoc?.code || categoryDoc?.name?.substring(0, 3).toUpperCase();

    const brandCode = this.specifications?.brand
      ? this.specifications.brand.substring(0, 3).toUpperCase()
      : "GEN";

    const prefix = `${categoryCode}-${brandCode}`;

    const Product = mongoose.model("Product");
    const lastProduct = await Product.findOne({ sku: new RegExp(`^${prefix}-`) })
      .sort({ sku: -1 })
      .lean();

    let nextNumber = 1;
    if (lastProduct) {
      const lastSeq = parseInt(lastProduct.sku.split("-").pop(), 10);
      nextNumber = lastSeq + 1;
    }

    this.sku = `${prefix}-${String(nextNumber).padStart(4, "0")}`;
    next();
  } catch (err) {
    next(err);
  }
});

module.exports = mongoose.model('Product', productSchema);
