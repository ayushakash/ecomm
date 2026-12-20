/**
 * Finance report queries shared by the earnings, admin dashboard and merchant dashboard routes.
 * All money comes from stored, final merchant payouts (utils/earningsUtils); all dates are IST.
 * Money is "earned" on the IST day a merchant's share of an order was delivered (same date that
 * weekly settlements use), not on the order date.
 */
const Order = require('../models/Order');
const Area = require('../models/Area');
const MerchantProduct = require('../models/MerchantProduct');
const { round2 } = require('./money');
const {
  EARNINGS_FIELDS, idOf, merchantLinesState, payoutBreakdown, payoutEntries, sumEntries, groupEntries
} = require('./earningsUtils');
const { istDayStart, istAddDays, istMonthStart, istYm } = require('./istDate');

const NO_AREA = 'none';
const LOW_STOCK_THRESHOLD = 10;

/** % change vs the previous period; null when there is no previous value to compare with. */
const changePct = (current, previous) => (previous > 0 ? Math.round(((current - previous) / previous) * 100) : null);

const deliveredBetween = (start, end) => (at) => (!start || at >= start) && (!end || at < end);

/** Final payout entries delivered in [start, end) (either bound optional). */
async function deliveredEntries({ start, end } = {}) {
  const filter = { 'items.itemStatus': 'delivered', 'merchantPayouts.0': { $exists: true } };
  // Delivered in [start, end) ⇒ placed before `end` and last updated at/after `start`
  if (end) filter.createdAt = { $lt: end };
  if (start) filter.updatedAt = { $gte: start };
  const orders = await Order.find(filter).select(EARNINGS_FIELDS).sort({ createdAt: -1 }).lean();
  const inRange = deliveredBetween(start, end);
  return payoutEntries(orders).filter((e) => inRange(e.state.deliveredAt));
}

/** Entries delivered in [start, end). */
const withinDelivered = (entries, start, end) => entries.filter((e) => deliveredBetween(start, end)(e.state.deliveredAt));

/** Orders, GMV and commission per delivery area and per zone (order.areaId; orders without one → "No area"). */
async function areaBreakdown(entries) {
  const areaIds = [...new Set(entries.map((e) => e.order.areaId).filter(Boolean).map(String))];
  const areas = areaIds.length ? await Area.find({ _id: { $in: areaIds } }).select('name zone').lean() : [];
  const areaById = new Map(areas.map((a) => [String(a._id), a]));
  const areaKey = (e) => (e.order.areaId ? String(e.order.areaId) : NO_AREA);
  const zoneOf = (e) => areaById.get(areaKey(e))?.zone || 'No zone';

  const byArea = groupEntries(entries, areaKey).map(({ key, ...sums }) => ({
    areaId: key === NO_AREA ? null : key,
    area: key === NO_AREA ? 'No area' : (areaById.get(key)?.name || 'Deleted area'),
    zone: areaById.get(key)?.zone || 'No zone',
    ...sums
  })).sort((a, b) => b.codCollected - a.codCollected);
  const byZone = groupEntries(entries, zoneOf).map(({ key, ...sums }) => ({ zone: key, ...sums }))
    .sort((a, b) => b.codCollected - a.codCollected);
  return { byArea, byZone };
}

/** Today / yesterday / this month / last month / all time (IST delivery dates) from one query. */
async function earningsSummary(now = new Date()) {
  const todayStart = istDayStart(now);
  const tomorrow = istAddDays(now, 1);
  const monthStart = istMonthStart(now);
  const entries = await deliveredEntries();
  return {
    today: sumEntries(withinDelivered(entries, todayStart, tomorrow)),
    yesterday: sumEntries(withinDelivered(entries, istAddDays(now, -1), todayStart)),
    thisMonth: sumEntries(withinDelivered(entries, monthStart, tomorrow)),
    lastMonth: sumEntries(withinDelivered(entries, istMonthStart(now, -1), monthStart)),
    allTime: sumEntries(entries)
  };
}

/**
 * Partner listings running low: one count per listing without sizes, one per size for sized listings,
 * when stock is below LOW_STOCK_THRESHOLD. Only enabled listings of the given merchants.
 */
async function lowStockListings(merchantIds) {
  const rows = await MerchantProduct.aggregate([
    { $match: { enabled: true, merchantId: { $in: merchantIds } } },
    {
      $project: {
        low: {
          $cond: [
            { $gt: [{ $size: { $ifNull: ['$variantPricing', []] } }, 0] },
            { $size: { $filter: { input: '$variantPricing', cond: { $lt: ['$$this.stock', LOW_STOCK_THRESHOLD] } } } },
            { $cond: [{ $lt: ['$stock', LOW_STOCK_THRESHOLD] }, 1, 0] }
          ]
        }
      }
    },
    { $group: { _id: null, count: { $sum: '$low' } } }
  ]);
  return rows[0]?.count || 0;
}

/**
 * One merchant's view of each order it has lines in: its own lines' stage, amount and (once final)
 * the money of its stored payout. stage: 'new' (awaiting acceptance), 'processing', 'delivered', 'cancelled'.
 */
async function merchantOrderViews(merchantId) {
  const mid = String(merchantId);
  const orders = await Order.find({ 'items.assignedMerchantId': merchantId })
    .select(`${EARNINGS_FIELDS} customerName items.totalPrice`)
    .sort({ createdAt: -1 })
    .lean();
  return orders.map((order) => {
    const lines = order.items.filter((i) => idOf(i.assignedMerchantId) === mid);
    const statuses = lines.map((l) => l.itemStatus);
    let stage = 'cancelled';
    if (statuses.some((s) => s === 'assigned' || s === 'pending')) stage = 'new';
    else if (statuses.some((s) => s !== 'delivered' && s !== 'cancelled')) stage = 'processing';
    else if (statuses.includes('delivered')) stage = 'delivered';

    const payout = (order.merchantPayouts || []).find((p) => idOf(p.merchantId) === mid);
    const state = merchantLinesState(order, mid);
    const liveTotal = lines.filter((l) => l.itemStatus !== 'cancelled').reduce((s, l) => s + (l.totalPrice || 0), 0);
    return {
      _id: order._id,
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      createdAt: order.createdAt,
      stage,
      lines: lines.length,
      amount: round2(payout ? payout.codCollectionAmount : liveTotal),
      deliveredAt: state.final ? state.deliveredAt : null,
      money: payout && state.final ? payoutBreakdown(order, payout) : null
    };
  });
}

/** Totals of delivered order views: orders, cash collected, what the merchant keeps, what it owes. */
function sumViews(views) {
  const delivered = views.filter((v) => v.money);
  const sum = (k) => round2(delivered.reduce((s, v) => s + v.money[k], 0));
  return {
    orders: delivered.length,
    collected: sum('codCollected'),
    earnings: sum('merchantNet'),
    dueToPlatform: sum('amountDue')
  };
}

const viewsDelivered = (views, start, end) => views.filter((v) => v.deliveredAt && deliveredBetween(start, end)(v.deliveredAt));

/** Last `months` IST months (oldest first, gaps filled with zeros) of delivered views. */
function monthlyViews(views, months, now = new Date()) {
  return Array.from({ length: months }, (_, i) => {
    const start = istMonthStart(now, i - months + 1);
    return { month: istYm(start), ...sumViews(viewsDelivered(views, start, istMonthStart(now, i - months + 2))) };
  });
}

module.exports = {
  LOW_STOCK_THRESHOLD,
  changePct,
  deliveredEntries,
  withinDelivered,
  areaBreakdown,
  earningsSummary,
  lowStockListings,
  merchantOrderViews,
  sumViews,
  viewsDelivered,
  monthlyViews
};
