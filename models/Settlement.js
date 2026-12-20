const mongoose = require('mongoose');

/**
 * Weekly (or any period) settlement of a merchant's COD dues.
 * Groups delivered, unsettled order payouts; while 'pending' those payouts are settlementStatus 'processing'.
 * 'paid' → payouts 'settled'. 'cancelled' (only from pending) → payouts released back to 'pending'.
 * amountDue > 0: merchant pays the platform; < 0: platform pays the merchant.
 */
const settlementLineSchema = new mongoose.Schema({
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
  orderNumber: String,
  payoutId: { type: mongoose.Schema.Types.ObjectId, required: true },
  deliveredAt: Date,
  freeOrder: { type: Boolean, default: false },
  codCollected: { type: Number, default: 0 },
  commission: { type: Number, default: 0 },
  platformShares: { type: Number, default: 0 },  // delivery + platform fee + GST − promo
  amountDue: { type: Number, default: 0 },
  merchantNet: { type: Number, default: 0 }
}, { _id: false });

const settlementSchema = new mongoose.Schema({
  merchantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Merchant', required: true },
  merchantName: String,
  // Period of delivery dates covered: [periodFrom, periodTo) — IST midnights; from/to strings as entered
  periodFrom: { type: Date, required: true },
  periodTo: { type: Date, required: true },
  fromDate: { type: String, required: true },   // 'YYYY-MM-DD' IST, inclusive
  toDate: { type: String, required: true },     // 'YYYY-MM-DD' IST, inclusive
  lines: { type: [settlementLineSchema], default: [] },
  totals: {
    orders: { type: Number, default: 0 },
    codCollected: { type: Number, default: 0 },
    commission: { type: Number, default: 0 },
    platformShares: { type: Number, default: 0 },
    amountDue: { type: Number, default: 0 },
    merchantNet: { type: Number, default: 0 }
  },
  status: { type: String, enum: ['pending', 'paid', 'cancelled'], default: 'pending' },
  paidAt: Date,
  upiRef: { type: String, trim: true },
  notes: { type: String, trim: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  cancelledAt: Date,
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

settlementSchema.index({ merchantId: 1, createdAt: -1 });
settlementSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Settlement', settlementSchema);
