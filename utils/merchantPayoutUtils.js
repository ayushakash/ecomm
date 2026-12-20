/**
 * Merchant payouts (COD settlement) for multi-merchant orders.
 *
 * The merchant who delivers collects everything the customer pays for its lines (goods, GST in exclusive mode,
 * its share of the delivery charge — both the merchant's and the platform's part — and of the platform fee, less
 * its share of a platform-funded promo) and owes the platform the platform's part of it:
 *   codCollectionAmount = goods + goods GST (exclusive) + merchant & platform delivery share + platform fee share − promo share
 *   amountOwePlatform   = platformCommission + platformGSTShare + platformDeliveryShare + platformFeeShare − promo share
 *   netPayout           = codCollectionAmount − amountOwePlatform
 * Commission models (AppSettings.commissionModel, locked per payout once computed):
 *   markup — the platform keeps the markup (line value ex-GST − merchant cost) and the GST on it; the merchant
 *            keeps its cost and the GST on its cost.
 *   pilot  — the merchant sells at the admin price and keeps the markup and all goods GST; the platform takes the
 *            category rule (₹/unit or % of line value ex-GST). A partner's first freeOrdersPerMerchant orders to be
 *            delivered carry no commission (decided at delivery, counted from payouts already marked free).
 * Cancelled lines contribute nothing. With every live line assigned, Σ codCollectionAmount == order totalAmount.
 */
const { round2 } = require('./money');
const { lineTax } = require('./pricingUtils');

/** Payout states that are part of a settlement and must never be recomputed or removed. */
const LOCKED_SETTLEMENT = new Set(['settled', 'processing']);

const idOf = (v) => (v ? String(v._id || v) : null);
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

/** Split total over weights (fractions of denominator), to paise; the last share takes the rounding remainder when complete. */
function allocate(total, weights, denominator, complete) {
  if (!total || !(denominator > 0)) return weights.map(() => 0);
  const shares = weights.map(w => round2(total * w / denominator));
  if (complete && shares.length) {
    shares[shares.length - 1] = round2(total - sum(shares.slice(0, -1), s => s));
  }
  return shares;
}

/** Pilot rule for a category name (case-insensitive exact match, else a '*' catch-all), or null. */
function commissionRuleFor(rules, categoryName) {
  const name = String(categoryName || '').trim().toLowerCase();
  const list = rules || [];
  return list.find(r => String(r.category).trim().toLowerCase() === name)
    || list.find(r => String(r.category).trim() === '*')
    || null;
}

/**
 * Payouts of the merchants with live (non-cancelled) assigned lines — pure, no DB.
 * Frozen merchants (ctx.frozen) keep their stored payout; the order's delivery/fee/promo amounts left after their
 * shares are split over the other merchants, so Σ codCollectionAmount still equals the order total.
 * @param {Object} order - order doc or plain object (items, gstBreakdown.mode, deliveryCharge, deliverySplit,
 *   platformFee, gstBreakdown.platformFeeGST, appFirstOrderDiscount)
 * @param {Object} ctx
 * @param {Object} ctx.settings - commissionModel, commissionRules, freeOrdersPerMerchant
 * @param {Map<string,string>} [ctx.categoryByProduct] - productId → category name (pilot rules)
 * @param {Map<string,number>} [ctx.freeUsed] - merchantId → that partner's OTHER orders already carrying a free payout
 * @param {Map<string,Object>} [ctx.existing] - merchantId → stored payout (its commissionModel and freeOrder:true are kept)
 * @param {Map<string,Object>} [ctx.frozen] - merchantId → stored payout that must not change
 * @returns {Object[]} payouts of the non-frozen merchants, in first-assignment order
 */
function computeOrderPayouts(order, ctx) {
  const {
    settings = {}, categoryByProduct = new Map(), freeUsed = new Map(), existing = new Map(), frozen = new Map()
  } = ctx || {};
  const gstMode = order.gstBreakdown?.mode || 'no-gst';
  const live = (order.items || []).filter(i => i.itemStatus !== 'cancelled');
  const value = (items) => round2(sum(items, i => Number(i.totalPrice) || 0));

  const groups = new Map();
  for (const item of live) {
    const m = idOf(item.assignedMerchantId);
    if (!m) continue;
    if (!groups.has(m)) groups.set(m, []);
    groups.get(m).push(item);
  }
  const frozenLive = [...groups.keys()].filter(m => frozen.has(m)).map(m => frozen.get(m));
  const merchantIds = [...groups.keys()].filter(m => !frozen.has(m));
  if (!merchantIds.length) return [];

  const liveValue = value(live);
  const openValue = round2(liveValue - sum([...groups.keys()].filter(m => frozen.has(m)), m => value(groups.get(m))));
  const weights = merchantIds.map(m => value(groups.get(m)));
  const complete = live.every(i => idOf(i.assignedMerchantId));
  const left = (total, field) => round2(total - sum(frozenLive, p => Number(p[field]) || 0));

  const split = order.deliverySplit || {};
  const deliveryCharge = Number(order.deliveryCharge) || 0;
  const hasSplit = (Number(split.merchantShare) || 0) + (Number(split.platformShare) || 0) > 0;
  const merchantDelivery = hasSplit ? Number(split.merchantShare) || 0 : deliveryCharge;
  const platformDelivery = hasSplit ? Number(split.platformShare) || 0 : 0;

  const shares = {
    merchantDelivery: allocate(left(merchantDelivery, 'deliveryShare'), weights, openValue, complete),
    platformDelivery: allocate(left(platformDelivery, 'platformDeliveryShare'), weights, openValue, complete),
    fee: allocate(left(Number(order.platformFee) || 0, 'platformFeeShare'), weights, openValue, complete),
    feeGST: allocate(left(Number(order.gstBreakdown?.platformFeeGST) || 0, 'platformFeeGSTShare'), weights, openValue, complete),
    promo: allocate(left(Number(order.appFirstOrderDiscount) || 0, 'platformPromoShare'), weights, openValue, complete)
  };

  const freeOrders = Number(settings.freeOrdersPerMerchant) || 0;

  return merchantIds.map((merchantId, idx) => {
    const items = groups.get(merchantId);
    const prev = existing.get(merchantId);
    const commissionModel = prev?.commissionModel || settings.commissionModel || 'markup';
    const pilot = commissionModel === 'pilot';
    // A free slot is taken only when the partner's part of the order is delivered, and then kept for good
    const delivered = items.every(i => i.itemStatus === 'delivered');
    const freeOrder = pilot && (prev?.freeOrder === true || (delivered && (freeUsed.get(merchantId) || 0) < freeOrders));

    let customerValue = 0;
    let baseValue = 0;
    let goodsGST = 0;
    let merchantGST = 0;
    let commission = 0;

    for (const item of items) {
      const qty = Number(item.quantity) || 0;
      const rate = Number(item.gstRate) || 0;
      const { base, gst } = lineTax(item, gstMode);
      // Locked ex-GST cost; without one the merchant is treated as selling at the line value (no markup)
      const cost = item.merchantUnitPrice != null
        ? Math.min(base, round2(Number(item.merchantUnitPrice) * qty))
        : base;

      customerValue += round2(Number(item.totalPrice) || 0);
      baseValue += cost;
      goodsGST += gst;

      if (pilot) {
        merchantGST += gst;
        if (!freeOrder) {
          const rule = commissionRuleFor(settings.commissionRules, categoryByProduct.get(idOf(item.productId)));
          const amount = !rule ? 0 : rule.type === 'perUnit' ? rule.value * qty : base * rule.value / 100;
          commission += Math.min(base, round2(amount));
        }
      } else {
        merchantGST += gstMode === 'no-gst' ? 0 : Math.min(gst, round2(cost * rate / 100));
        commission += round2(base - cost);
      }
    }

    customerValue = round2(customerValue);
    goodsGST = round2(goodsGST);
    merchantGST = round2(merchantGST);
    const platformGSTShare = round2(goodsGST - merchantGST);
    const platformCommission = round2(commission);

    const deliveryShare = shares.merchantDelivery[idx];
    const platformDeliveryShare = shares.platformDelivery[idx];
    const platformFeeShare = shares.fee[idx];
    const platformPromoShare = shares.promo[idx];

    const codCollectionAmount = round2(
      customerValue + (gstMode === 'exclusive' ? goodsGST : 0)
      + deliveryShare + platformDeliveryShare + platformFeeShare - platformPromoShare
    );
    const amountOwePlatform = round2(
      platformCommission + platformGSTShare + platformDeliveryShare + platformFeeShare - platformPromoShare
    );

    return {
      merchantId,
      merchantName: items[0].assignedMerchantName || prev?.merchantName || '',
      itemsCount: items.length,
      itemsBaseValue: round2(baseValue),
      itemsCustomerValue: customerValue,
      merchantGSTShare: merchantGST,
      platformGSTShare,
      deliveryShare,
      platformDeliveryShare,
      platformFeeShare,
      platformFeeGSTShare: shares.feeGST[idx],
      platformPromoShare,
      platformCommission,
      gstMode,
      isDummyGST: gstMode === 'no-gst',
      codCollectionAmount,
      amountOwePlatform,
      netPayout: round2(codCollectionAmount - amountOwePlatform),
      merchantSharePercent: liveValue > 0 ? Math.round(weights[idx] / liveValue * 100) : 0,
      commissionModel,
      freeOrder
    };
  });
}

/** DB lookups for computeOrderPayouts: product categories and each pilot partner's free orders used elsewhere. */
async function loadPayoutContext(order, settings, frozenIds = new Set()) {
  const AppSettings = require('../models/AppSettings');
  const resolved = settings || await AppSettings.getSettings();
  const existing = new Map((order.merchantPayouts || []).map(p => [idOf(p.merchantId), p]));
  const live = (order.items || []).filter(i => i.itemStatus !== 'cancelled' && i.assignedMerchantId);
  const merchantIds = [...new Set(live.map(i => idOf(i.assignedMerchantId)))].filter(m => !frozenIds.has(m));
  const pilotMerchants = merchantIds.filter(m => (existing.get(m)?.commissionModel || resolved.commissionModel) === 'pilot');

  const categoryByProduct = new Map();
  const freeUsed = new Map();
  if (pilotMerchants.length) {
    const Product = require('../models/Product');
    const Order = require('../models/Order');
    const products = await Product.find({ _id: { $in: [...new Set(live.map(i => idOf(i.productId)))] } })
      .select('category').populate('category', 'name').lean();
    for (const p of products) categoryByProduct.set(String(p._id), p.category?.name || '');

    // Only partners whose part is delivered and not already free need the count
    const deciding = pilotMerchants.filter(m => existing.get(m)?.freeOrder !== true
      && live.filter(i => idOf(i.assignedMerchantId) === m).every(i => i.itemStatus === 'delivered'));
    await Promise.all(deciding.map(async (m) => {
      const count = await Order.countDocuments({
        _id: { $ne: order._id },
        merchantPayouts: { $elemMatch: { merchantId: m, freeOrder: true } }
      });
      freeUsed.set(m, count);
    }));
  }
  return { settings: resolved, categoryByProduct, freeUsed, existing };
}

/**
 * (Re)compute order.merchantPayouts in place — call after assign, claim, cancel (item or order) and deliver;
 * then save the order.
 *  - one entry per merchant with live assigned lines; entries of merchants with none left are removed
 *  - settlementStatus/settlementId/settlementDate/settlementNotes are kept
 *  - entries settled or in settlement ('settled'/'processing') and those of opts.keep stay exactly as stored; the
 *    others share what is left of the order's delivery charge, platform fee and promo
 *  - pilot: freeOrder is decided when the partner's lines are all delivered (free while it has used fewer than
 *    freeOrdersPerMerchant free orders elsewhere) and never revoked
 *  - order.gstBreakdown.merchantGST/platformGST are refreshed from the payouts (+ estimate for unassigned lines)
 * @param {Object} order - Order document (or plain object)
 * @param {{ settings?: Object, keep?: Iterable<any> }} [opts] - AppSettings (loaded when omitted); merchant ids to keep
 * @returns {Promise<Object>} the same order
 */
async function syncMerchantPayouts(order, { settings, keep = [] } = {}) {
  const plain = (p) => (p && typeof p.toObject === 'function' ? p.toObject() : p);
  const keepIds = new Set([...keep].map(idOf));
  const kept = (order.merchantPayouts || [])
    .filter(p => LOCKED_SETTLEMENT.has(p.settlementStatus) || keepIds.has(idOf(p.merchantId)))
    .map(plain);
  const frozen = new Map(kept.map(p => [idOf(p.merchantId), p]));

  const ctx = await loadPayoutContext(order, settings, new Set(frozen.keys()));
  const computed = computeOrderPayouts(order, { ...ctx, frozen });
  const now = new Date();

  const fresh = computed.map((p) => {
    const prev = ctx.existing.get(p.merchantId);
    return {
      ...p,
      calculatedAt: now,
      settlementStatus: prev?.settlementStatus || 'pending',
      settlementDate: prev?.settlementDate,
      settlementNotes: prev?.settlementNotes,
      settlementId: prev?.settlementId
    };
  });
  order.merchantPayouts = [...kept, ...fresh];

  // Order-level GST split: payouts for assigned lines, merchant-cost estimate for unassigned ones
  const mode = order.gstBreakdown?.mode || 'no-gst';
  if (order.gstBreakdown && mode !== 'no-gst') {
    const pilot = (order.pricingSnapshot?.commissionModel || ctx.settings.commissionModel) === 'pilot';
    let merchantGST = sum(order.merchantPayouts, p => Number(p.merchantGSTShare) || 0);
    let platformGST = sum(order.merchantPayouts, p => Number(p.platformGSTShare) || 0);
    for (const item of (order.items || []).filter(i => i.itemStatus !== 'cancelled' && !i.assignedMerchantId)) {
      const { gst } = lineTax(item, mode);
      const rate = Number(item.gstRate) || 0;
      const mGst = pilot || item.merchantUnitPrice == null
        ? gst
        : Math.min(gst, round2(round2(Number(item.merchantUnitPrice) * item.quantity) * rate / 100));
      merchantGST += mGst;
      platformGST += gst - mGst;
    }
    order.gstBreakdown.merchantGST = round2(merchantGST);
    order.gstBreakdown.platformGST = round2(platformGST);
  }
  return order;
}

/**
 * One merchant's payout for the order as it stands (estimates, previews). Null when it has no live lines.
 * @param {Object} order
 * @param {any} merchantId
 * @param {{ settings?: Object }} [opts]
 */
async function calculateMerchantPayout(order, merchantId, { settings } = {}) {
  const ctx = await loadPayoutContext(order, settings);
  return computeOrderPayouts(order, ctx).find(p => p.merchantId === idOf(merchantId)) || null;
}

module.exports = {
  computeOrderPayouts,
  syncMerchantPayouts,
  calculateMerchantPayout,
  commissionRuleFor
};
