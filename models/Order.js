const mongoose = require('mongoose');

// Lifecycle event types (OrderLogService rejects anything else so a bad event can never
// make later saves of the order fail validation)
const LIFECYCLE_EVENTS = [
  'order_created', 'order_assigned', 'order_claimed', 'order_accepted', 'order_rejected',
  'order_status_updated', 'order_shipped', 'order_delivered', 'order_cancelled', 'item_cancelled',
  'payment_confirmed', 'payment_failed', 'stock_updated', 'refund_initiated', 'refund_completed'
];

// Atomic per-day order-number sequence: { _id: 'ORDyymmdd', seq }
const OrderCounter = mongoose.models.OrderCounter || mongoose.model('OrderCounter', new mongoose.Schema({
  _id: String,
  seq: { type: Number, default: 0 }
}, { versionKey: false }));

const IST_OFFSET_MS = 330 * 60 * 1000;

/** 'ORDyymmdd' for the current India (IST) calendar day. */
function orderNumberPrefix(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const yy = String(ist.getUTCFullYear()).slice(-2);
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return `ORD${yy}${mm}${dd}`;
}

/**
 * Next free order number for today (IST), e.g. ORD2612200043. The counter is incremented
 * atomically, so concurrent orders never share a number; numbers already taken (orders created
 * before the counter existed, renamed/backdated orders) are skipped by raising the counter past them.
 */
async function nextOrderNumber(OrderModel) {
  const prefix = orderNumberPrefix();
  for (;;) {
    const { seq } = await OrderCounter.findOneAndUpdate(
      { _id: prefix }, { $inc: { seq: 1 } }, { upsert: true, new: true }
    );
    const candidate = `${prefix}${String(seq).padStart(4, '0')}`;
    if (!(await OrderModel.exists({ orderNumber: candidate }))) return candidate;
    const taken = await OrderModel.find({ orderNumber: { $regex: `^${prefix}\\d+$` } })
      .select('orderNumber').lean();
    const maxTaken = Math.max(seq, ...taken.map(o => Number(o.orderNumber.slice(prefix.length))));
    await OrderCounter.updateOne({ _id: prefix }, { $max: { seq: maxTaken } });
  }
}

const orderItemSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: true
  },
  productName: {
    type: String,
    required: true
  },
  quantity: {
    type: Number,
    required: true,
    min: 1
  },
  unitPrice: {
    type: Number,
    required: true,
    min: 0
  },
  totalPrice: {
    type: Number,
    required: true,
    min: 0
  },
  // Merchant pricing (base cost)
  merchantUnitPrice: {
    type: Number,
    min: 0
  },
  merchantTotalPrice: {
    type: Number,
    min: 0
  },
  unit: {
    type: String,
    required: true
  },
  assignedMerchantId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Merchant'
  },
  assignedMerchantName: {
    type: String
  },
  sku: {
    type: String
  },
  // HSN code snapshotted from the product at placement (tax invoice)
  hsnCode: {
    type: String,
    default: ''
  },
  weight: {
    type: Number,
    default: 0
  },
  itemStatus: {
    type: String,
   enum: ['pending', 'approved', 'assigned', 'processing', 'shipped', 'delivered', 'cancelled'],
    default: 'pending'
  },
   rejectedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: "Merchant" }],
  variantLabel: {
    type: String,
    default: null
  },
  // Flat ₹/unit bulk-tier discount already reflected in unitPrice (0 = none)
  bulkDiscountPerUnit: {
    type: Number,
    default: 0,
    min: 0
  },
  // How the item was routed at placement: area partner, same-zone partner, or left for claim/admin
  routing: {
    type: String,
    enum: ['area', 'zone', 'unassigned'],
    default: 'unassigned'
  },
  // When this line was delivered (COD collected for it)
  deliveredAt: {
    type: Date
  },
  gstRate: {
    type: Number,
    default: 0
  },
  gstType: {
    type: String,
    default: 'exclusive'
  },
  // GST on this line in rupees (0 in no-gst mode)
  gstAmount: {
    type: Number,
    min: 0
  }
});

const orderSchema = new mongoose.Schema({
  orderNumber: {
    type: String,
    unique: true
    // required: true
  },
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  customerName: {
    type: String,
    required: true
  },
  customerPhone: {
    type: String,
    required: true
  },
  customerAddress: {
    type: String,
    required: true
  },
  customerArea: {
    type: String,
    required: true
  },
  deliveryAddressId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Address'
  },
  // Delivery area resolved by the server from the delivery address (null = outside every area)
  areaId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Area',
    default: null
  },
  // Delivery location with GPS coordinates
  deliveryLocation: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
    address: String,
    area: String,
    pincode: String,
    city: String,
    state: String,
    isCurrentLocation: { type: Boolean, default: false },
    receiverName: String, // Name of the person receiving the delivery
    receiverPhone: String // Phone number of the receiver
  },
  items: [orderItemSchema], // 👈 each item has its own merchant assignment
  subtotal: {
    type: Number,
    required: true,
    min: 0
  },
  subtotalBeforeGST: {
    type: Number,
    default: 0,
    min: 0
  },
  tax: {
    type: Number,
    default: 0,
    min: 0
  },
  deliveryCharge: {
    type: Number,
    default: 0,
    min: 0
  },
  platformFee: {
    type: Number,
    default: 0,
    min: 0
  },
  totalAmount: {
    type: Number,
    required: true,
    min: 0
  },
  // Where the order was placed ('app' only via the X-Client: app header; used for the app-first-order promo only)
  source: {
    type: String,
    enum: ['web', 'app'],
    default: 'web'
  },
  // Platform-funded ₹ off the customer's first app order (utils/appFirstOrderOffer.js). Already deducted from totalAmount.
  appFirstOrderDiscount: {
    type: Number,
    default: 0,
    min: 0
  },
  pricingBreakdown: {
    taxRate: Number,
    deliveryConfig: Object,
    minimumOrderValue: Number
  },
  // Pricing settings the order was placed with (gstMode, platformFeeRate, applyGSTOnPlatformFee,
  // deliveryConfig, deliveryFeeSplit, minimumOrderValue, commissionModel) — later re-pricing uses these
  pricingSnapshot: {
    type: mongoose.Schema.Types.Mixed
  },
  // Seller details printed on this order's bill, frozen at placement
  invoiceSnapshot: {
    type: new mongoose.Schema({
      legalName: String,
      address: String,
      gstin: String,
      stateCode: String,
      stateName: String,
      phone: String
    }, { _id: false }),
    default: undefined
  },
  // GST split breakdown between merchant and platform
  gstBreakdown: {
    mode: {
      type: String,
      enum: ['no-gst', 'inclusive', 'exclusive'],
      default: 'no-gst'
    },
    merchantGST: {
      type: Number,
      default: 0
    },
    platformGST: {
      type: Number,
      default: 0
    },
    totalGST: {
      type: Number,
      default: 0
    },
    isDummyGST: {
      type: Boolean,
      default: false
    },
    platformFeeGST: {
      type: Number,
      default: 0
    },
    // Display-only GST shown on no-gst bills (isDummyGST)
    dummyGST: {
      type: Number,
      default: 0
    }
  },
  // Delivery fee split between merchant and platform
  deliverySplit: {
    merchantShare: {
      type: Number,
      default: 0
    },
    platformShare: {
      type: Number,
      default: 0
    }
  },
  orderStatus: {
    type: String,
   enum: ['pending', 'approved', 'assigned', 'processing', 'shipped', 'delivered', 'cancelled'],
    default: 'pending'
  },
  paymentStatus: {
    type: String,
    enum: ['pending', 'paid', 'failed', 'refunded'],
    default: 'pending'
  },
  requireGSTBill: {
    type: Boolean,
    default: false
  },
  paymentMethod: {
    type: String,
    enum: ['cod', 'online', 'bank-transfer'],
    default: 'cod'
  },
  deliveryInstructions: {
    type: String,
    trim: true
  },
  expectedDeliveryDate: {
    type: Date
  },
  actualDeliveryDate: {
    type: Date
  },
  statusHistory: [{
    status: {
      type: String,
      required: true
    },
    timestamp: {
      type: Date,
      default: Date.now
    },
    note: {
      type: String,
      trim: true
    }
  }],
  // Complete lifecycle tracking (replaces separate OrderLog)
  lifecycle: [{
    eventType: {
      type: String,
      enum: LIFECYCLE_EVENTS,
      required: true
    },
    timestamp: {
      type: Date,
      default: Date.now
    },
    triggeredBy: {
      userId: { type: mongoose.Schema.Types.ObjectId },
      userType: { type: String, enum: ['customer', 'merchant', 'admin', 'system'] },
      userName: String,
      userEmail: String,
      userPhone: String
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    notificationSent: {
      n8n: {
        sent: { type: Boolean, default: false },
        sentAt: Date,
        response: mongoose.Schema.Types.Mixed,
        error: String
      }
    },
    eventDescription: String
  }],
  // Merchant payout tracking for multi-merchant orders (single source of truth)
  merchantPayouts: [{
    // Merchant identification
    merchantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Merchant',
      required: true
    },
    merchantName: String,

    // Item values
    itemsCount: Number,
    itemsBaseValue: Number,        // Merchant's cost price
    itemsCustomerValue: Number,    // What customer pays for items

    // GST breakdown (split GST between merchant and platform)
    merchantGSTShare: { type: Number, default: 0 },    // Merchant's GST share (merchant remits to govt)
    platformGSTShare: { type: Number, default: 0 },    // Platform's GST share (platform remits to govt)

    // Revenue shares
    deliveryShare: Number,                             // Merchant's share of delivery fee
    platformDeliveryShare: { type: Number, default: 0 }, // Platform's share of delivery fee
    platformFeeShare: Number,                          // Merchant's share of platform fee
    platformFeeGSTShare: { type: Number, default: 0 }, // GST on that platform-fee share (platform remits)
    platformPromoShare: { type: Number, default: 0 },   // Platform-funded customer discount share (not collected; deducted from amountOwePlatform)
    platformCommission: Number,                        // Platform's markup (price - cost, GST excluded)

    // GST metadata
    gstMode: {
      type: String,
      enum: ['no-gst', 'inclusive', 'exclusive']
    },
    isDummyGST: { type: Boolean, default: false },     // True if GST is for display only (no-gst mode)

    // Settlement amounts (complete calculations stored for single source of truth)
    codCollectionAmount: Number,                       // Total COD merchant collects from customer
    amountOwePlatform: Number,                         // Total merchant owes to platform (commission + GST + fees)
    netPayout: Number,                                 // Final merchant payout (base + GST - platform dues)

    // Metadata
    merchantSharePercent: Number,                      // % of order this merchant handles (for multi-merchant orders)
    calculatedAt: { type: Date, default: Date.now },  // When payout was calculated

    // Settlement tracking
    settlementStatus: {
      type: String,
      enum: ['pending', 'processing', 'settled', 'failed'],
      default: 'pending'
    },
    settlementDate: Date,
    settlementNotes: String,
    settlementId: { type: mongoose.Schema.Types.ObjectId, ref: 'Settlement' },
    // Commission model used for this payout ('markup' | 'pilot') and whether it was a free pilot order
    commissionModel: String,
    freeOrder: { type: Boolean, default: false }
  }],
  // Customer asked for a GST tax invoice (B2B) and their GSTIN
  gstInvoiceRequested: { type: Boolean, default: false },
  buyerGstin: { type: String, trim: true, uppercase: true, default: '' },
  notes: {
    type: String,
    trim: true
  }
}, {
  timestamps: true
});

// Generate order number before saving
orderSchema.pre('save', async function(next) {
  if (this.isNew && !this.orderNumber) {
    this.orderNumber = await nextOrderNumber(this.constructor);
  }
  next();
});

/**
 * Order status from its lines; cancelled lines are ignored unless every line is cancelled.
 * pending (awaiting a merchant) < assigned < processing < shipped < delivered.
 */
function deriveOrderStatus(items) {
  const active = items.map(i => i.itemStatus).filter(s => s !== 'cancelled');
  if (!active.length) return 'cancelled';
  if (active.includes('pending')) return 'pending';
  if (active.every(s => s === 'assigned')) return 'assigned';
  if (active.some(s => s === 'assigned' || s === 'processing' || s === 'approved')) return 'processing';
  if (active.includes('shipped')) return 'shipped';
  return 'delivered';
}

orderSchema.pre("save", function (next) {
  if (this.isNew || this.isModified("items")) {
    this.orderStatus = deriveOrderStatus(this.items);
    // COD is collected on delivery: once every remaining line is delivered the order is paid
    if (this.orderStatus === 'delivered' && this.paymentStatus === 'pending') this.paymentStatus = 'paid';
    if (this.orderStatus === 'delivered' && !this.actualDeliveryDate) this.actualDeliveryDate = new Date();
  }
  next();
});

// Add status to history when status changes
orderSchema.pre('save', function(next) {
  if (this.isModified('orderStatus')) {
    this.statusHistory.push({
      status: this.orderStatus,
      timestamp: new Date()
    });
  }
  next();
});

// Indexes for efficient queries
orderSchema.index({ customerId: 1, createdAt: -1 });
orderSchema.index({ 'items.assignedMerchantId': 1, orderStatus: 1 });
orderSchema.index({ orderStatus: 1, createdAt: -1 });

// Index for geospatial queries
orderSchema.index({ deliveryLocation: '2dsphere' });

const Order = mongoose.model('Order', orderSchema);
Order.LIFECYCLE_EVENTS = LIFECYCLE_EVENTS;
Order.deriveOrderStatus = deriveOrderStatus;
Order.orderNumberPrefix = orderNumberPrefix;
Order.OrderCounter = OrderCounter;

module.exports = Order;
