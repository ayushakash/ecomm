/**
 * Merchant COD settlements.
 *
 * Merchants collect cash on delivery and owe the platform its share (stored per order in merchantPayouts).
 * Admin groups a merchant's delivered, unsettled payouts of a period into a Settlement, records the UPI
 * payment (→ payouts 'settled') or cancels an unpaid one (→ payouts released). A payout can be in one
 * settlement only. Merchants see their own statements and settlements, read-only.
 */
const express = require('express');
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Merchant = require('../models/Merchant');
const Settlement = require('../models/Settlement');
const AppSettings = require('../models/AppSettings');
const { verifyToken, requireAdmin, requireMerchant } = require('../middleware/auth');
const { round2 } = require('../utils/money');
const { EARNINGS_FIELDS, payoutEntries, sumEntries } = require('../utils/earningsUtils');
const { istRange, istYmd, istWeekStart, istAddDays } = require('../utils/istDate');

const router = express.Router();

const PAYMENT_FIELDS = '+upiId +payoutUpiName +bankAccount.holderName +bankAccount.number +bankAccount.ifsc';
const OPEN_SETTLEMENT = ['pending', 'processing'];

const httpError = (status, message) => Object.assign(new Error(message), { status });

function sendError(res, error, label) {
  if (error.status) return res.status(error.status).json({ message: error.message });
  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ message: error.message });
  }
  console.error(`${label} error:`, error);
  return res.status(500).json({ message: 'Server error' });
}

/** Merchants act on themselves only; admins name the merchant (query/body merchantId). */
function targetMerchantId(req) {
  if (req.user.role === 'merchant') return req.user._id;
  if (req.user.role !== 'admin') throw httpError(403, 'Not authorized');
  const id = req.query.merchantId || req.body?.merchantId;
  if (!mongoose.isValidObjectId(id)) throw httpError(400, 'Valid merchantId is required');
  return new mongoose.Types.ObjectId(String(id));
}

function requireMerchantOrAdmin(req, res, next) {
  if (req.user.role === 'merchant' || req.user.role === 'admin') return next();
  return res.status(403).json({ message: 'Not authorized' });
}

/** Inclusive IST period from query; defaults to the current IST week (Mon–Sun). */
function periodFrom(query) {
  if (query.from || query.to) {
    const { start, end } = istRange(query.from, query.to);
    return { start, end, from: query.from, to: query.to };
  }
  const start = istWeekStart(new Date());
  const end = istAddDays(start, 7);
  return { start, end, from: istYmd(start), to: istYmd(istAddDays(start, 6)) };
}

const lineOf = (e) => ({
  orderId: e.order._id,
  orderNumber: e.order.orderNumber,
  payoutId: e.payout._id,
  deliveredAt: e.state.deliveredAt,
  freeOrder: !!e.payout.freeOrder,
  codCollected: e.money.codCollected,
  commission: e.money.commission,
  platformShares: round2(e.money.amountDue - e.money.commission),
  amountDue: e.money.amountDue,
  merchantNet: e.money.merchantNet
});

const statementLineOf = (e) => ({
  ...lineOf(e),
  settlementStatus: e.payout.settlementStatus,
  settlementId: e.payout.settlementId || null
});

function lineTotals(lines) {
  const sum = (k) => round2(lines.reduce((s, l) => s + (l[k] || 0), 0));
  return {
    orders: new Set(lines.map((l) => String(l.orderId))).size,
    codCollected: sum('codCollected'),
    commission: sum('commission'),
    platformShares: sum('platformShares'),
    amountDue: sum('amountDue'),
    merchantNet: sum('merchantNet')
  };
}

const isUnsettled = (payout) => payout.settlementStatus === 'pending' && !payout.settlementId;

/**
 * Pilot counter per merchant: orders with ≥1 delivered line of the merchant, and free orders used
 * (payouts flagged freeOrder, capped at the allowance). Returns Map(merchantId → counter).
 */
async function orderCounters(merchantIds) {
  const idMatch = { $in: merchantIds };
  const [delivered, free] = await Promise.all([
    Order.aggregate([
      { $match: { items: { $elemMatch: { assignedMerchantId: idMatch, itemStatus: 'delivered' } } } },
      { $unwind: '$items' },
      { $match: { 'items.assignedMerchantId': idMatch, 'items.itemStatus': 'delivered' } },
      { $group: { _id: { m: '$items.assignedMerchantId', o: '$_id' } } },
      { $group: { _id: '$_id.m', count: { $sum: 1 } } }
    ]),
    Order.aggregate([
      { $match: { merchantPayouts: { $elemMatch: { merchantId: idMatch, freeOrder: true } } } },
      { $unwind: '$merchantPayouts' },
      // freeOrder is granted only once the merchant's lines are delivered and is never revoked
      { $match: { 'merchantPayouts.merchantId': idMatch, 'merchantPayouts.freeOrder': true } },
      { $group: { _id: '$merchantPayouts.merchantId', count: { $sum: 1 } } }
    ])
  ]);
  const settings = await AppSettings.getSettings();
  const limit = settings.freeOrdersPerMerchant ?? 0;
  const byId = (rows) => new Map(rows.map((r) => [String(r._id), r.count]));
  const deliveredBy = byId(delivered);
  const freeBy = byId(free);
  return new Map(merchantIds.map((id) => {
    // A simultaneous double delivery can grant one extra; never show more than the allowance as used
    const freeOrdersUsed = Math.min(freeBy.get(String(id)) || 0, limit);
    return [String(id), {
      commissionModel: settings.commissionModel || 'markup',
      deliveredOrders: deliveredBy.get(String(id)) || 0,
      freeOrdersUsed,
      freeOrdersPerMerchant: limit,
      freeOrdersLeft: Math.max(0, limit - freeOrdersUsed)
    }];
  }));
}

async function platformPayee() {
  const settings = await AppSettings.getSettings();
  return {
    upiId: settings.settlementUpi?.upiId || '',
    payeeName: settings.settlementUpi?.payeeName || settings.invoiceInfo?.legalName || ''
  };
}

const paymentDetailsOf = (m) => ({
  upiId: m.upiId || '',
  payoutUpiName: m.payoutUpiName || '',
  bankAccount: {
    holderName: m.bankAccount?.holderName || '',
    number: m.bankAccount?.number || '',
    ifsc: m.bankAccount?.ifsc || ''
  }
});

/**
 * GET /api/settlements/summary[?merchantId=] — lifetime dues of one merchant (merchant: self).
 * due = delivered & unsettled; inSettlement = in an unpaid settlement; settled = paid;
 * upcoming = orders not fully delivered yet (not payable).
 */
router.get('/summary', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    const merchantId = targetMerchantId(req);
    const merchant = await Merchant.findById(merchantId).select(`businessName name ${PAYMENT_FIELDS}`).lean();
    if (!merchant) throw httpError(404, 'Merchant not found');

    const orders = await Order.find({ 'merchantPayouts.merchantId': merchantId }).select(EARNINGS_FIELDS).lean();
    const all = payoutEntries(orders, { merchantId, finalOnly: false });
    const final = all.filter((e) => e.state.final);
    const [counters, payTo] = await Promise.all([orderCounters([merchantId]), platformPayee()]);

    res.json({
      merchant: { _id: merchant._id, name: merchant.businessName || merchant.name, ...paymentDetailsOf(merchant) },
      due: sumEntries(final.filter((e) => isUnsettled(e.payout))),
      inSettlement: sumEntries(final.filter((e) => e.payout.settlementStatus === 'processing')),
      settled: sumEntries(final.filter((e) => e.payout.settlementStatus === 'settled')),
      delivered: sumEntries(final),
      upcoming: sumEntries(all.filter((e) => !e.state.final)),
      counter: counters.get(String(merchantId)),
      payTo
    });
  } catch (error) {
    sendError(res, error, 'Settlement summary');
  }
});

/**
 * GET /api/settlements/statement?from=YYYY-MM-DD&to=YYYY-MM-DD[&merchantId=]
 * Weekly statement: the merchant's delivered orders (by IST delivery date) with commission and dues.
 */
router.get('/statement', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    const merchantId = targetMerchantId(req);
    const period = periodFrom(req.query);
    // Delivered in [start, end) ⇒ created before end and last touched after start
    const orders = await Order.find({
      'merchantPayouts.merchantId': merchantId,
      createdAt: { $lt: period.end },
      updatedAt: { $gte: period.start }
    }).select(EARNINGS_FIELDS).sort({ createdAt: 1 }).lean();

    const entries = payoutEntries(orders, { merchantId })
      .filter((e) => e.state.deliveredAt >= period.start && e.state.deliveredAt < period.end)
      .sort((a, b) => a.state.deliveredAt - b.state.deliveredAt);
    const lines = entries.map(statementLineOf);
    const [counters, payTo] = await Promise.all([orderCounters([merchantId]), platformPayee()]);

    res.json({
      period: { from: period.from, to: period.to },
      lines,
      totals: lineTotals(lines),
      unsettled: lineTotals(lines.filter((l) => l.settlementStatus === 'pending' && !l.settlementId)),
      counter: counters.get(String(merchantId)),
      payTo
    });
  } catch (error) {
    sendError(res, error, 'Settlement statement');
  }
});

/**
 * GET /api/settlements/dues?to=YYYY-MM-DD — admin: per-merchant unsettled dues of payouts delivered
 * up to the end of `to` (IST, default today), plus open settlements and not-yet-delivered orders.
 */
router.get('/dues', [verifyToken, requireAdmin], async (req, res) => {
  try {
    const end = req.query.to ? istRange(req.query.to, req.query.to).end : istAddDays(new Date(), 1);
    const orders = await Order.find({ 'merchantPayouts.settlementStatus': { $in: OPEN_SETTLEMENT } })
      .select(EARNINGS_FIELDS).lean();

    const byMerchant = new Map();
    for (const e of payoutEntries(orders, { finalOnly: false })) {
      const key = String(e.payout.merchantId);
      if (!byMerchant.has(key)) byMerchant.set(key, { due: [], inSettlement: [], upcoming: [], firstDeliveredAt: null });
      const bucket = byMerchant.get(key);
      if (!e.state.final) {
        if (isUnsettled(e.payout)) bucket.upcoming.push(e);
      } else if (e.payout.settlementStatus === 'processing') {
        bucket.inSettlement.push(e);
      } else if (isUnsettled(e.payout) && e.state.deliveredAt < end) {
        bucket.due.push(e);
        if (!bucket.firstDeliveredAt || e.state.deliveredAt < bucket.firstDeliveredAt) bucket.firstDeliveredAt = e.state.deliveredAt;
      }
    }

    // Every approved partner is listed (order counter / free orders), plus anyone else with open payouts
    const merchants = await Merchant.find({
      $or: [{ activeStatus: 'approved' }, { _id: { $in: [...byMerchant.keys()] } }]
    }).select(`businessName name phone area activeStatus ${PAYMENT_FIELDS}`).lean();
    const counters = await orderCounters(merchants.map((m) => m._id));
    const empty = { due: [], inSettlement: [], upcoming: [], firstDeliveredAt: null };

    const rows = merchants.map((m) => {
      const id = String(m._id);
      const b = byMerchant.get(id) || empty;
      return {
        merchantId: id,
        merchantName: m.businessName || m.name,
        phone: m.phone || '',
        area: m.area || '',
        activeStatus: m.activeStatus,
        ...paymentDetailsOf(m),
        due: sumEntries(b.due),
        oldestUnsettled: b.firstDeliveredAt ? istYmd(b.firstDeliveredAt) : null,
        inSettlement: sumEntries(b.inSettlement),
        upcoming: sumEntries(b.upcoming),
        counter: counters.get(id)
      };
    }).sort((a, b) => b.due.amountDue - a.due.amountDue || a.merchantName.localeCompare(b.merchantName));

    res.json({ to: istYmd(new Date(end.getTime() - 1)), merchants: rows });
  } catch (error) {
    sendError(res, error, 'Settlement dues');
  }
});

/** PUT /api/settlements/payment-details — merchant updates its own UPI / bank details. */
router.put('/payment-details', [verifyToken, requireMerchant], async (req, res) => {
  try {
    res.json({ paymentDetails: await savePaymentDetails(req.user._id, req.body) });
  } catch (error) {
    sendError(res, error, 'Save payment details');
  }
});

/** PUT /api/settlements/merchants/:merchantId/payment-details — admin edits a merchant's UPI / bank details. */
router.put('/merchants/:merchantId/payment-details', [verifyToken, requireAdmin], async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.merchantId)) throw httpError(400, 'Invalid merchant id');
    res.json({ paymentDetails: await savePaymentDetails(req.params.merchantId, req.body) });
  } catch (error) {
    sendError(res, error, 'Save payment details');
  }
});

async function savePaymentDetails(merchantId, body = {}) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const $set = {
    upiId: str(body.upiId),
    payoutUpiName: str(body.payoutUpiName),
    'bankAccount.holderName': str(body.bankAccount?.holderName),
    'bankAccount.number': str(body.bankAccount?.number).replace(/\s+/g, ''),
    'bankAccount.ifsc': str(body.bankAccount?.ifsc).toUpperCase()
  };
  const result = await Merchant.updateOne({ _id: merchantId }, { $set }, { runValidators: true });
  if (!result.matchedCount) throw httpError(404, 'Merchant not found');
  const merchant = await Merchant.findById(merchantId).select(PAYMENT_FIELDS).lean();
  return paymentDetailsOf(merchant);
}

/** GET /api/settlements?merchantId=&status=&limit= — merchant: own settlements; admin: all or filtered. */
router.get('/', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    const filter = {};
    if (req.user.role === 'merchant') {
      filter.merchantId = req.user._id;
    } else if (req.query.merchantId) {
      if (!mongoose.isValidObjectId(req.query.merchantId)) throw httpError(400, 'Invalid merchantId');
      filter.merchantId = req.query.merchantId;
    }
    if (req.query.status) {
      if (!['pending', 'paid', 'cancelled'].includes(req.query.status)) throw httpError(400, 'Invalid status');
      filter.status = req.query.status;
    }
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const settlements = await Settlement.find(filter).select('-lines').sort({ createdAt: -1 }).limit(limit).lean();
    if (req.user.role === 'admin') {
      // Where to pay partners when Chardeevari owes them (amountDue < 0)
      const ids = [...new Set(settlements.filter((s) => s.totals.amountDue < 0).map((s) => String(s.merchantId)))];
      const payees = ids.length ? await Merchant.find({ _id: { $in: ids } }).select(PAYMENT_FIELDS).lean() : [];
      const payeeById = new Map(payees.map((m) => [String(m._id), paymentDetailsOf(m)]));
      settlements.forEach((s) => { if (payeeById.has(String(s.merchantId))) s.payee = payeeById.get(String(s.merchantId)); });
    }
    res.json({ settlements });
  } catch (error) {
    sendError(res, error, 'List settlements');
  }
});

/** GET /api/settlements/:id — admin, or the merchant it belongs to. */
router.get('/:id', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid settlement id');
    const settlement = await Settlement.findById(req.params.id).lean();
    // Another merchant's settlement looks the same as a missing one
    if (!settlement || (req.user.role === 'merchant' && String(settlement.merchantId) !== String(req.user._id))) {
      throw httpError(404, 'Settlement not found');
    }
    res.json({ settlement, payTo: await platformPayee() });
  } catch (error) {
    sendError(res, error, 'Get settlement');
  }
});

/**
 * POST /api/settlements { merchantId, from, to, notes } — admin.
 * Takes the merchant's delivered, unsettled payouts delivered in [from, to] (IST) and claims each one
 * atomically (pending → processing + settlementId), so a payout can never land in two settlements.
 */
router.post('/', [verifyToken, requireAdmin], async (req, res) => {
  try {
    const merchantId = targetMerchantId(req);
    const { start, end } = istRange(req.body.from, req.body.to);
    const merchant = await Merchant.findById(merchantId).select('businessName name').lean();
    if (!merchant) throw httpError(404, 'Merchant not found');

    const orders = await Order.find({
      merchantPayouts: { $elemMatch: { merchantId, settlementStatus: 'pending', settlementId: null } },
      createdAt: { $lt: end }
    }).select(EARNINGS_FIELDS).lean();
    const candidates = payoutEntries(orders, { merchantId })
      .filter((e) => isUnsettled(e.payout) && e.state.deliveredAt >= start && e.state.deliveredAt < end);
    if (!candidates.length) throw httpError(400, 'No delivered, unsettled orders for this merchant in the selected period');

    const settlementId = new mongoose.Types.ObjectId();
    const claimed = [];
    for (const e of candidates) {
      const result = await Order.updateOne(
        {
          _id: e.order._id,
          merchantPayouts: { $elemMatch: { _id: e.payout._id, settlementStatus: 'pending', settlementId: null } },
          // still final: no line of this merchant left open
          items: { $not: { $elemMatch: { assignedMerchantId: merchantId, itemStatus: { $nin: ['delivered', 'cancelled'] } } } }
        },
        {
          $set: { 'merchantPayouts.$[p].settlementStatus': 'processing', 'merchantPayouts.$[p].settlementId': settlementId },
          // Bump the version so an order document loaded before this claim fails to save (VersionError)
          // instead of silently overwriting the settlement link
          $inc: { __v: 1 }
        },
        { arrayFilters: [{ 'p._id': e.payout._id }] }
      );
      if (result.modifiedCount === 1) claimed.push(e);
    }
    if (!claimed.length) throw httpError(409, 'These orders were just settled or changed; reload and try again');

    const lines = claimed.map(lineOf);
    try {
      const settlement = await Settlement.create({
        _id: settlementId,
        merchantId,
        merchantName: merchant.businessName || merchant.name,
        periodFrom: start,
        periodTo: end,
        fromDate: req.body.from,
        toDate: req.body.to,
        lines,
        totals: lineTotals(lines),
        notes: typeof req.body.notes === 'string' ? req.body.notes.trim() : undefined,
        createdBy: req.user._id
      });
      res.status(201).json({ settlement });
    } catch (createError) {
      await releasePayouts(settlementId);
      throw createError;
    }
  } catch (error) {
    sendError(res, error, 'Create settlement');
  }
});

/** Payouts of a settlement back to unsettled. */
function releasePayouts(settlementId) {
  return Order.updateMany(
    { 'merchantPayouts.settlementId': settlementId },
    {
      $set: { 'merchantPayouts.$[p].settlementStatus': 'pending' },
      $unset: { 'merchantPayouts.$[p].settlementId': '', 'merchantPayouts.$[p].settlementDate': '' },
      $inc: { __v: 1 }
    },
    { arrayFilters: [{ 'p.settlementId': settlementId }] }
  );
}

/**
 * PUT /api/settlements/:id/pay { upiRef, notes } — admin records the payment (UPI ref / UTR).
 * Only a pending settlement can be paid, once; its payouts become 'settled'.
 */
router.put('/:id/pay', [verifyToken, requireAdmin], async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid settlement id');
    const settlement = await Settlement.findById(req.params.id);
    if (!settlement) throw httpError(404, 'Settlement not found');
    if (settlement.status !== 'pending') throw httpError(409, `Settlement is already ${settlement.status}`);

    const upiRef = typeof req.body.upiRef === 'string' ? req.body.upiRef.trim() : '';
    if (settlement.totals.amountDue !== 0 && !upiRef) throw httpError(400, 'UPI reference / UTR is required');
    if (settlement.totals.amountDue < 0) {
      // Chardeevari pays the partner: there must be somewhere to pay
      const payee = await Merchant.findById(settlement.merchantId).select(PAYMENT_FIELDS).lean();
      if (!payee?.upiId && !payee?.bankAccount?.number) {
        throw httpError(400, 'Add the partner\'s UPI ID or bank account before recording a payment to them');
      }
    }
    if (upiRef && await Settlement.exists({ upiRef, status: 'paid' })) {
      throw httpError(409, 'This UPI reference is already recorded on another settlement');
    }

    const paidAt = new Date();
    const $set = { status: 'paid', paidAt, upiRef, paidBy: req.user._id };
    if (typeof req.body.notes === 'string' && req.body.notes.trim()) $set.notes = req.body.notes.trim();
    const paid = await Settlement.findOneAndUpdate({ _id: settlement._id, status: 'pending' }, { $set }, { new: true });
    if (!paid) throw httpError(409, 'Settlement was changed meanwhile; reload and try again');

    await Order.updateMany(
      { 'merchantPayouts.settlementId': paid._id },
      {
        $set: {
          'merchantPayouts.$[p].settlementStatus': 'settled',
          'merchantPayouts.$[p].settlementDate': paidAt,
          'merchantPayouts.$[p].settlementNotes': upiRef ? `UPI ref ${upiRef}` : 'Settled (nothing due)'
        },
        $inc: { __v: 1 }
      },
      { arrayFilters: [{ 'p.settlementId': paid._id }] }
    );
    res.json({ settlement: paid });
  } catch (error) {
    sendError(res, error, 'Pay settlement');
  }
});

/** PUT /api/settlements/:id/cancel { reason } — admin cancels an unpaid settlement; payouts return to unsettled. */
router.put('/:id/cancel', [verifyToken, requireAdmin], async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid settlement id');
    const $set = { status: 'cancelled', cancelledAt: new Date(), cancelledBy: req.user._id };
    if (typeof req.body.reason === 'string' && req.body.reason.trim()) $set.notes = req.body.reason.trim();
    const cancelled = await Settlement.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, { $set }, { new: true });
    if (!cancelled) {
      const existing = await Settlement.findById(req.params.id).select('status').lean();
      if (!existing) throw httpError(404, 'Settlement not found');
      throw httpError(409, `Settlement is already ${existing.status}`);
    }
    await releasePayouts(cancelled._id);
    res.json({ settlement: cancelled });
  } catch (error) {
    sendError(res, error, 'Cancel settlement');
  }
});

module.exports = router;
