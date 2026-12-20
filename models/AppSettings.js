const mongoose = require('mongoose');

const AppSettingsSchema = new mongoose.Schema({
  // GST Configuration (Application-wide)
  gstEnabled: {
    type: Boolean,
    default: true, // Enable GST by default
    required: true
  },

  // Pricing Configuration
  taxRate: {
    type: Number,
    default: 0.18, // 18% GST (DEPRECATED - use per-product gstRate instead)
    min: 0,
    max: 1
  },
  
  // Delivery Configuration
  deliveryConfig: {
    type: {
      type: String,
      enum: ['fixed', 'threshold', 'distance', 'weight'],
      default: 'threshold'
    },
    
    // Fixed delivery
    fixedCharge: {
      type: Number,
      default: 50
    },
    
    // Threshold-based delivery
    freeDeliveryThreshold: {
      type: Number,
      default: 1000
    },
    chargeForBelowThreshold: {
      type: Number,
      default: 100
    },
    
    // Distance-based delivery (future enhancement)
    perKmRate: {
      type: Number,
      default: 5
    },
    baseDistance: {
      type: Number,
      default: 5 // Free delivery within 5km
    },
    
    // Weight-based delivery (future enhancement)
    perKgRate: {
      type: Number,
      default: 10
    },
    freeWeightLimit: {
      type: Number,
      default: 50 // Free delivery under 50kg
    },

    // Location-based delivery filtering
    maxDeliveryRadius: {
      type: Number,
      default: 10 // Primary delivery radius in km
    },
    maxExpandedRadius: {
      type: Number,
      default: 25 // Maximum expanded radius for sparse areas in km
    },
    minimumMerchantsBeforeExpand: {
      type: Number,
      default: 3 // Expand search if fewer merchants found
    },
    fallbackStrategy: {
      type: String,
      enum: ['expand', 'city-wide', 'none'],
      default: 'expand' // expand: expand radius, city-wide: show all city merchants, none: show no products
    },
    enablePincodeGrouping: {
      type: Boolean,
      default: true // Group nearby pincodes as same delivery zone
    },

    // Delivery window: orders are accepted 24x7, but delivery only happens
    // during these hours (24h format) for all merchants.
    deliveryHours: {
      startHour: {
        type: Number,
        default: 8, // 08:00 — deliveries start at 8 AM
        min: 0,
        max: 23
      },
      endHour: {
        type: Number,
        default: 19, // 19:00 — deliveries stop at 7 PM
        min: 1,
        max: 24
      }
    }
  },

  // GST Display Configuration (platform-wide)
  gstDisplayMode: {
    type: String,
    enum: ['inclusive', 'exclusive', 'no-display'], // inclusive: prices include GST, exclusive: GST added at checkout, no-display: show base price without GST
    default: 'exclusive'
  },
  
  // Stock Configuration
  stockValidationMode: {
    type: String,
    enum: ['admin', 'merchant'], // admin: validate against total stock, merchant: validate against merchant stock
    default: 'admin'
  },
  
  // Auto stock reduction on delivery
  autoReduceStockOnDelivery: {
    type: Boolean,
    default: true
  },
  
  // Platform fees (future enhancement)
  platformFeeRate: {
    type: Number,
    default: 0.02, // 2% platform fee
    min: 0,
    max: 0.1
  },
  
  // Minimum order value
  minimumOrderValue: {
    type: Number,
    default: 100
  },

  // Bulk order WhatsApp number (with country code) — shown publicly on product pages
  bulkOrderPhone: {
    type: String,
    default: ''
  },

  // Serviceable areas note — shown publicly in the site-wide announcement strip.
  // Empty string hides the strip.
  serviceAreasNote: {
    type: String,
    default: 'Kadru, Harmu, Ashok Nagar, Doranda'
  },

  // Click-to-call number — shown on product/cart "Call to Order" buttons.
  // Falls back to bulkOrderPhone when empty.
  callOrderPhone: {
    type: String,
    default: ''
  },

  // Where https://chardeevari.in/app redirects (WhatsApp bills, reels, QR codes).
  // Empty = the website home page. Switch to the Play Store link once the app is live.
  appLinkUrl: {
    type: String,
    trim: true,
    default: '',
    match: [/^$|^https?:\/\/\S+$/, 'App link must start with http:// or https://']
  },

  // WhatsApp bills (Admin → WhatsApp Bills). Sending stays off until the MSG91 templates are approved.
  whatsappBills: {
    enabled: { type: Boolean, default: false },
    traderName: { type: String, trim: true, maxlength: 60, default: 'Chardeevari' },
    // One template for every bill: trader, bill no, date, total. Payment status is never sent.
    template: { type: String, trim: true, default: 'bill_details' },
    // Shown in the message as {{5}} ("call or WhatsApp us at …"). Empty = 4-variable template (bill_details).
    contactPhone: { type: String, trim: true, default: '' },
    language: { type: String, trim: true, default: 'en' },
  },

  // WhatsApp chat (Admin → WhatsApp Chat): optional automatic first reply, at most once per customer per 24 h.
  whatsappChat: {
    autoReplyEnabled: { type: Boolean, default: false },
    autoReplyText: {
      type: String, trim: true, maxlength: 1000,
      default: 'Thanks for your message! 🙏 We will reply here shortly. For urgent help, call or WhatsApp us at +91 92415 14013.',
    },
  },


  // GST Mode Configuration
  gstMode: {
    type: String,
    enum: ['no-gst', 'inclusive', 'exclusive'],
    default: 'no-gst',
    required: true
  },

  // Enable split GST calculation between merchant and platform
  splitGSTEnabled: {
    type: Boolean,
    default: true
  },

  // Delivery fee revenue sharing between merchant and platform
  deliveryFeeSplit: {
    merchantPercent: {
      type: Number,
      default: 100,
      min: 0,
      max: 100
    },
    platformPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100
    }
  },

  // Apply GST on platform fee (service tax)
  applyGSTOnPlatformFee: {
    type: Boolean,
    default: true
  },

  // Seller details printed on customer bills / tax invoices (blank = no GSTIN, bill of supply)
  invoiceInfo: {
    legalName: { type: String, default: 'Chardeevari', trim: true },
    address: { type: String, default: '', trim: true },
    gstin: { type: String, default: '', trim: true, uppercase: true },
    stateCode: { type: String, default: '20', trim: true },   // Jharkhand
    stateName: { type: String, default: 'Jharkhand', trim: true },
    phone: { type: String, default: '', trim: true }
  },

  // What the platform charges a partner per order.
  // 'markup' = selling price - merchant cost (legacy); 'pilot' = commissionRules below.
  commissionModel: {
    type: String,
    enum: ['markup', 'pilot'],
    default: 'markup'
  },
  // Pilot rules, matched by product category name (case-insensitive).
  // perUnit: rupees per unit sold (e.g. 5 per bag); percent: % of the line's customer value excl. GST.
  commissionRules: [{
    category: { type: String, required: true, trim: true },
    type: { type: String, enum: ['perUnit', 'percent'], required: true },
    value: { type: Number, required: true, min: 0 }
  }],
  // First N completed (delivered) orders of every partner carry no commission.
  freeOrdersPerMerchant: {
    type: Number,
    default: 20,
    min: 0
  },

  // Platform's UPI payee for partners' weekly dues (shown to merchants)
  settlementUpi: {
    upiId: { type: String, default: '', trim: true },
    payeeName: { type: String, default: '', trim: true }
  },

  // Updated timestamp
  updatedAt: {
    type: Date,
    default: Date.now
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }
});

// Ensure only one settings document exists
AppSettingsSchema.statics.getSettings = async function() {
  let settings = await this.findOne();
  if (!settings) {
    settings = await this.create({});
  }
  return settings;
};

AppSettingsSchema.pre('validate', function(next) {
  const split = this.deliveryFeeSplit || {};
  if ((Number(split.merchantPercent) || 0) + (Number(split.platformPercent) || 0) !== 100) {
    this.invalidate('deliveryFeeSplit', 'Delivery fee split percentages must sum to 100%');
  }
  next();
});

const META_PATHS = new Set(['_id', '__v', 'updatedAt', 'updatedBy']);

/** { a: { b: 1, c: [2] } } → { 'a.b': 1, 'a.c': [2] } — arrays and non-plain values are leaves. */
function toPaths(obj, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype) {
      toPaths(value, path, out);
    } else {
      out[path] = value;
    }
  }
  return out;
}

// Partial update: only the given leaf fields change (a nested object never resets its siblings to defaults)
AppSettingsSchema.statics.updateSettings = async function(updates, updatedBy) {
  let settings = await this.findOne();
  if (!settings) settings = new this();
  for (const [path, value] of Object.entries(toPaths(updates))) {
    if (META_PATHS.has(path)) continue;
    if (this.schema.path(path) || this.schema.pathType(path) === 'nested') settings.set(path, value);
  }
  settings.updatedBy = updatedBy;
  settings.updatedAt = new Date();
  await settings.save();
  return settings;
};

module.exports = mongoose.model('AppSettings', AppSettingsSchema);