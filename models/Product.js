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
  // base price; products with sizes are priced per variant (root price may then be 0).
  // An enabled product without sizes must have a price > 0 (checked in pre-validate).
  price: { type: Number, default: 0, min: [0, 'Price cannot be negative'] },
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
      price: { type: Number, min: [0.01, 'Area price must be more than ₹0'] },
      variantPrices: {
        type: [{
          label: { type: String, required: true, trim: true },
          price: { type: Number, required: true, min: [0.01, 'Area size price must be more than ₹0'] },
          _id: false
        }],
        default: undefined
      },
      isAvailable: { type: Boolean, default: true },
      _id: false
    }],
    default: []
  },

  // GST rate for this product (in percentage). 0 is a real rate (exempt/nil), never "unset".
  gstRate: {
    type: Number,
    default: 18,
    enum: { values: [0, 5, 12, 18, 28], message: 'GST rate must be 0, 5, 12, 18 or 28 %' },
    required: true
  },

  // HSN code printed on tax invoices (4, 6 or 8 digits, e.g. cement 2523, TMT 7214, sand 2505)
  hsnCode: {
    type: String,
    trim: true,
    default: '',
    match: [/^(\d{4}|\d{6}|\d{8})?$/, 'HSN code must be 4, 6 or 8 digits']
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
    price: { type: Number, required: true, min: [0.01, 'Size price must be more than ₹0'] },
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
  const labels = new Set((this.variants || []).map(v => v.label));
  // Selling price must be set for an enabled product without sizes; MRP (strikethrough) can't be below it
  if (this.enabled && labels.size === 0 && !(this.price > 0)) {
    this.invalidate('price', 'Price must be more than ₹0 for an enabled product');
  }
  if (this.mrp > 0 && labels.size === 0 && this.price > this.mrp) {
    this.invalidate('mrp', `MRP ₹${this.mrp} cannot be lower than the price ₹${this.price}`);
  }
  const mode = this.bulkMode || 'flat';
  if (mode === 'perSize' && labels.size === 0) {
    this.invalidate('bulkMode', 'Price per size needs a product with sizes (variants)');
  }
  // Lowest price a tier can apply to: base (or every size) price and every area override of it
  const prices = (labels.size
    ? [...(this.variants || []).map(v => v.price),
      ...(this.areaPricing || []).flatMap(ap => (ap.variantPrices || []).map(vp => vp.price))]
    : [this.price, ...(this.areaPricing || []).map(ap => ap.price)]
  ).filter(p => p > 0);
  const lowestPrice = prices.length ? Math.min(...prices) : null;
  const sizePrice = new Map((this.variants || []).map(v => [v.label, v.price]));
  for (const tier of this.bulkTiers || []) {
    if (mode === 'flat' && !(tier.discountPerUnit >= 0)) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: ₹ off per unit is required`);
    } else if (mode === 'flat' && lowestPrice !== null && tier.discountPerUnit >= lowestPrice) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: ₹${tier.discountPerUnit} off would make the ₹${lowestPrice} price free or negative; use less than ₹${lowestPrice}`);
    } else if (mode === 'percent' && !(tier.discountPercent >= 0)) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: % off is required`);
    } else if (mode === 'percent' && tier.discountPercent >= 100) {
      this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: % off must be below 100`);
    } else if (mode === 'perSize' && labels.size) {
      const seen = new Set();
      for (const vp of tier.variantPrices || []) {
        if (!labels.has(vp.label)) {
          this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: "${vp.label}" is not a size of this product`);
        } else if (seen.has(vp.label)) {
          this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: "${vp.label}" is listed twice`);
        } else if (!(vp.price > 0) || vp.price >= sizePrice.get(vp.label)) {
          this.invalidate('bulkTiers', `Bulk tier ${tier.minQty}+: ${vp.label} bulk price must be above ₹0 and below its normal price ₹${sizePrice.get(vp.label)}`);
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
