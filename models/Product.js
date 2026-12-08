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
  bulkMinQty: { type: Number, default: 10, min: 0 }, // minimum qty to show bulk WhatsApp option (0 = hidden)
  // 💰 Bulk pricing tiers: flat ₹ off per unit once line qty reaches minQty (highest matching tier wins)
  bulkTiers: {
    type: [{
      minQty: {
        type: Number, required: true, min: 2,
        validate: { validator: Number.isInteger, message: 'Bulk tier minQty must be a whole number' }
      },
      discountPerUnit: { type: Number, required: true, min: 0 },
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

// Keep bulk tiers sorted by minQty ascending
productSchema.pre('validate', function (next) {
  if (this.isModified('bulkTiers') && this.bulkTiers.length > 1) {
    this.bulkTiers.sort((a, b) => a.minQty - b.minQty);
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
