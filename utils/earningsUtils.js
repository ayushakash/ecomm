/**
 * Platform earnings and merchant dues, read from the payouts STORED on orders (order.merchantPayouts),
 * which are the single source of truth for what each merchant collects and owes.
 *
 * A merchant's payout on an order is final once every line of that merchant is delivered or cancelled
 * and at least one is delivered (cancelled lines are already excluded from the stored payout).
 * Only final payouts count as earnings or as settlement dues.
 *
 * Columns always add up:
 *   netEarnings = commission + deliveryRevenue + platformFeeRevenue − promoCost   (platform income excl. GST)
 *   amountDue   = netEarnings + gstPayable                                        (what the merchant remits)
 *   codCollected = amountDue + merchantNet                                        (what the customer paid)
 */
const { round2 } = require('./money');

const idOf = (v) => (v && v._id ? v._id : v)?.toString();

/** Order fields the earnings / dues maths reads (projection for lean queries). */
const EARNINGS_FIELDS = 'orderNumber createdAt actualDeliveryDate areaId platformFee gstBreakdown.platformFeeGST '
  + 'items.assignedMerchantId items.itemStatus items.deliveredAt merchantPayouts';

/** State of one merchant's lines in an order. deliveredAt = latest delivery of those lines. */
function merchantLinesState(order, merchantId) {
  const mid = String(merchantId);
  let delivered = 0;
  let open = 0;
  let deliveredAt = null;
  for (const item of order.items || []) {
    if (idOf(item.assignedMerchantId) !== mid) continue;
    if (item.itemStatus === 'delivered') {
      delivered += 1;
      const at = new Date(item.deliveredAt || order.actualDeliveryDate || order.createdAt);
      if (!deliveredAt || at > deliveredAt) deliveredAt = at;
    } else if (item.itemStatus !== 'cancelled') {
      open += 1;
    }
  }
  return { final: delivered > 0 && open === 0, delivered, open, deliveredAt };
}

/** Fee GST inside platformFeeShare; payouts written before platformFeeGSTShare existed get the proportional share. */
function feeGstOf(order, payout) {
  if (payout.platformFeeGSTShare != null) return payout.platformFeeGSTShare;
  const fee = order.platformFee || 0;
  const feeGst = order.gstBreakdown?.platformFeeGST || 0;
  return fee > 0 ? feeGst * ((payout.platformFeeShare || 0) / fee) : 0;
}

/** Money columns of one stored payout. */
function payoutBreakdown(order, payout) {
  const commission = round2(payout.platformCommission);
  const deliveryRevenue = round2(payout.platformDeliveryShare);
  const feeGst = round2(feeGstOf(order, payout));
  const platformFeeRevenue = round2((payout.platformFeeShare || 0) - feeGst);
  const promoCost = round2(payout.platformPromoShare);
  const gstPayable = round2((payout.platformGSTShare || 0) + feeGst);
  return {
    codCollected: round2(payout.codCollectionAmount),
    commission,
    deliveryRevenue,
    platformFeeRevenue,
    promoCost,
    netEarnings: round2(commission + deliveryRevenue + platformFeeRevenue - promoCost),
    gstPayable,
    amountDue: round2(payout.amountOwePlatform),
    merchantNet: round2(payout.netPayout)
  };
}

/**
 * Every payout of `orders` with its line state and money columns.
 * opts.merchantId limits to one merchant; opts.finalOnly drops payouts whose lines are not all finished.
 */
function payoutEntries(orders, { merchantId, finalOnly = true } = {}) {
  const entries = [];
  for (const order of orders) {
    for (const payout of order.merchantPayouts || []) {
      if (merchantId && idOf(payout.merchantId) !== String(merchantId)) continue;
      const state = merchantLinesState(order, payout.merchantId);
      if (finalOnly && !state.final) continue;
      entries.push({ order, payout, state, money: payoutBreakdown(order, payout) });
    }
  }
  return entries;
}

const MONEY_KEYS = ['codCollected', 'commission', 'deliveryRevenue', 'platformFeeRevenue', 'promoCost',
  'netEarnings', 'gstPayable', 'amountDue', 'merchantNet'];

/** Sum entries; `orders` counts distinct orders, `payouts` merchant shares. */
function sumEntries(entries) {
  const totals = Object.fromEntries(MONEY_KEYS.map((k) => [k, 0]));
  const orderIds = new Set();
  for (const e of entries) {
    orderIds.add(String(e.order._id));
    for (const k of MONEY_KEYS) totals[k] += e.money[k];
  }
  for (const k of MONEY_KEYS) totals[k] = round2(totals[k]);
  return { orders: orderIds.size, payouts: entries.length, ...totals };
}

/** Group entries by key(entry) → [{ key, ...sums }] in insertion order of first appearance. */
function groupEntries(entries, keyOf) {
  const groups = new Map();
  for (const e of entries) {
    const key = keyOf(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.entries()].map(([key, list]) => ({ key, ...sumEntries(list) }));
}

module.exports = {
  EARNINGS_FIELDS,
  MONEY_KEYS,
  idOf,
  merchantLinesState,
  payoutBreakdown,
  payoutEntries,
  sumEntries,
  groupEntries
};
