/**
 * Money math: server line pricing, order totals and merchant COD payouts in every GST mode,
 * under the markup and pilot commission models.
 */
const mongoose = require('mongoose');
const request = require('supertest');
const { PricingCalculator, merchantUnitCost, resolvePricingAreaId, recalculateOrderTotals } = require('../utils/pricingUtils');
const { computeOrderPayouts, syncMerchantPayouts } = require('../utils/merchantPayoutUtils');
const { round2 } = require('../utils/money');
const AppSettings = require('../models/AppSettings');
const Order = require('../models/Order');
const User = require('../models/User');
const { generateToken } = require('./helpers/fixtures');

const MODES = ['no-gst', 'inclusive', 'exclusive'];
const MODELS = ['markup', 'pilot'];

const baseSettings = (over = {}) => ({
  gstMode: 'exclusive',
  deliveryConfig: { type: 'threshold', freeDeliveryThreshold: 1000, chargeForBelowThreshold: 50 },
  deliveryFeeSplit: { merchantPercent: 100, platformPercent: 0 },
  platformFeeRate: 0.001,
  applyGSTOnPlatformFee: true,
  minimumOrderValue: 300,
  gstDisplayMode: 'exclusive',
  commissionModel: 'markup',
  commissionRules: [
    { category: 'Cement', type: 'perUnit', value: 5 },
    { category: 'TMT Steel', type: 'percent', value: 1 }
  ],
  freeOrdersPerMerchant: 20,
  ...over
});

const oid = () => new mongoose.Types.ObjectId();
const cement = (over = {}) => ({ _id: oid(), name: 'UltraTech', price: 330, gstRate: 18, gstType: 'exclusive', category: 'Cement', ...over });
const steel = (over = {}) => ({
  _id: oid(), name: 'Kamdhenu', price: 0, gstRate: 18, gstType: 'exclusive', category: 'TMT Steel',
  variants: [{ label: '8mm', price: 346 }, { label: '10mm', price: 520 }], ...over
});

/**
 * Price lines like checkout does, store them like an order, assign merchants with raw costs.
 * @param {Array<{product, variantLabel?, quantity, merchant, cost}>} lines
 */
function buildOrder(settings, lines, extra = {}) {
  const calc = new PricingCalculator(settings);
  const items = lines.map(l => {
    const priced = calc.priceCartLine({ product: l.product, variantLabel: l.variantLabel, quantity: l.quantity });
    const item = {
      _id: oid(), productId: l.product._id, productName: l.product.name, quantity: l.quantity,
      unitPrice: priced.unitPrice, totalPrice: priced.totalPrice, gstAmount: priced.gstAmount,
      gstRate: priced.gstRate, gstType: priced.gstType,
      itemStatus: l.status || 'assigned', assignedMerchantId: l.merchant || null, assignedMerchantName: 'M'
    };
    const cost = merchantUnitCost(l.cost, item, settings.gstMode);
    if (cost !== null) item.merchantUnitPrice = cost;
    return item;
  });
  const totals = calc.calculateOrderTotals(items.filter(i => i.itemStatus !== 'cancelled'));
  const order = {
    _id: oid(), items,
    subtotal: totals.subtotal, tax: totals.tax, deliveryCharge: totals.deliveryCharges, platformFee: totals.platformFee,
    totalAmount: round2(totals.totalAmount - (extra.promo || 0)), appFirstOrderDiscount: extra.promo || 0,
    gstBreakdown: totals.gstBreakdown, deliverySplit: totals.deliverySplit,
    subtotalBeforeGST: totals.subtotalBeforeGST, pricingSnapshot: calc.pricingSnapshot()
  };
  const categoryByProduct = new Map(lines.map(l => [String(l.product._id), l.product.category]));
  return { order, totals, categoryByProduct };
}

const payoutsOf = (built, settings, ctx = {}) => computeOrderPayouts(built.order, {
  settings, categoryByProduct: built.categoryByProduct, ...ctx
});

function expectInvariants(built, payouts) {
  const { order } = built;
  expect(round2(order.items.filter(i => i.itemStatus !== 'cancelled').reduce((s, i) => s + i.totalPrice, 0))).toBe(order.subtotal);
  for (const p of payouts) {
    expect(round2(p.netPayout + p.amountOwePlatform)).toBe(p.codCollectionAmount);
    expect(p.platformCommission).toBeGreaterThanOrEqual(0);
  }
  expect(round2(payouts.reduce((s, p) => s + p.codCollectionAmount, 0))).toBe(order.totalAmount);
  expect(round2(payouts.reduce((s, p) => s + p.platformDeliveryShare + p.deliveryShare, 0))).toBe(order.deliveryCharge);
}

describe('payout invariants: 3 GST modes × markup/pilot, multi-merchant, delivery split, promo', () => {
  const H = String(oid());
  const D = String(oid());
  for (const gstMode of MODES) {
    for (const commissionModel of MODELS) {
      it(`${gstMode} / ${commissionModel}`, () => {
        const settings = baseSettings({ gstMode, commissionModel, deliveryFeeSplit: { merchantPercent: 60, platformPercent: 40 } });
        const built = buildOrder(settings, [
          { product: cement(), quantity: 1, merchant: H, cost: 300 },
          { product: cement({ name: 'Dalmia', price: 333.33 }), quantity: 1, merchant: D, cost: 305 },
          { product: steel(), variantLabel: '8mm', quantity: 1, merchant: D, cost: 320 },
          { product: cement({ name: 'Cover block', price: 150, gstType: 'inclusive', category: 'Blocks' }), quantity: 1, merchant: H, cost: 120 },
          { product: cement({ name: 'Bricks', price: 10, gstRate: 0, category: 'Bricks' }), quantity: 3, merchant: D, cost: 8 }
        ], { promo: 7 });
        const payouts = payoutsOf(built, settings, { freeUsed: new Map([[H, 25], [D, 25]]) });
        expect(payouts).toHaveLength(2);
        expectInvariants(built, payouts);
        payouts.forEach(p => expect(p.commissionModel).toBe(commissionModel));
      });
    }
  }
});

describe('PG-02 / PE-02: inclusive mode pays the merchant its cost + its GST', () => {
  it('UltraTech ×3 at cost 300', () => {
    const settings = baseSettings({ gstMode: 'inclusive', platformFeeRate: 0 });
    const M = String(oid());
    const built = buildOrder(settings, [{ product: cement(), quantity: 3, merchant: M, cost: 300 }]);
    expect(built.order.items[0].unitPrice).toBe(389.4);
    expect(built.totals.subtotal).toBe(1168.2);
    const [p] = payoutsOf(built, settings);
    expect(p.merchantGSTShare).toBe(162);
    expect(p.platformGSTShare).toBe(16.2);
    expect(p.platformCommission).toBe(90);
    expect(p.netPayout).toBe(1062);
    expect(built.totals.gstBreakdown.merchantGST).toBe(162);
  });
});

describe('PG-03 / PE-04 / PE-20: delivery split', () => {
  it('platform delivery share is collected by the merchant and owed back', () => {
    const settings = baseSettings({ deliveryFeeSplit: { merchantPercent: 60, platformPercent: 40 }, platformFeeRate: 0 });
    const [A, B] = [String(oid()), String(oid())];
    const built = buildOrder(settings, [
      { product: cement(), quantity: 1, merchant: A, cost: 300 },
      { product: cement(), quantity: 1, merchant: B, cost: 300 }
    ]);
    expect(built.totals.deliveryCharges).toBe(50);
    const payouts = payoutsOf(built, settings);
    expectInvariants(built, payouts);
    expect(payouts.map(p => p.platformDeliveryShare)).toEqual([10, 10]);
    expect(payouts.map(p => p.deliveryShare)).toEqual([15, 15]);
  });

  it('0% merchant share reports 0, not the full charge', () => {
    const settings = baseSettings({ deliveryFeeSplit: { merchantPercent: 0, platformPercent: 100 }, platformFeeRate: 0 });
    const built = buildOrder(settings, [{ product: cement(), quantity: 1, merchant: String(oid()), cost: 300 }]);
    const [p] = payoutsOf(built, settings);
    expect(p.deliveryShare).toBe(0);
    expect(p.platformDeliveryShare).toBe(50);
    expect(p.codCollectionAmount).toBe(built.order.totalAmount);
  });

  it('three merchants with uneven shares: remainder keeps Σ exact', () => {
    const settings = baseSettings({ deliveryFeeSplit: { merchantPercent: 60, platformPercent: 40 } });
    const built = buildOrder(settings, [
      { product: cement({ price: 100 }), quantity: 1, merchant: String(oid()), cost: 90 },
      { product: cement({ price: 100 }), quantity: 1, merchant: String(oid()), cost: 90 },
      { product: cement({ price: 100 }), quantity: 1, merchant: String(oid()), cost: 90 }
    ]);
    const payouts = payoutsOf(built, settings);
    expectInvariants(built, payouts);
    expect(round2(payouts.reduce((s, p) => s + p.platformDeliveryShare, 0))).toBe(20);
  });
});

describe('line pricing', () => {
  it('PG-07 / PE-11: inclusive-priced product is not taxed twice and lines add up', () => {
    for (const gstMode of MODES) {
      const settings = baseSettings({ gstMode, platformFeeRate: 0, deliveryConfig: { type: 'fixed', fixedCharge: 0 } });
      const built = buildOrder(settings, [{ product: cement({ price: 150, gstType: 'inclusive' }), quantity: 7, merchant: String(oid()), cost: 120 }]);
      // N-6: 7 × ₹150 incl. GST is ₹1,050 whether GST is shown inside or added on top
      const expected = { 'no-gst': 889.84, inclusive: 1050, exclusive: 1050 }[gstMode];
      expect(built.totals.totalAmount).toBe(expected);
      expectInvariants(built, payoutsOf(built, settings));
    }
  });

  it('PG-08 / B-19: gstRate 0 and gstType no-gst carry no GST', () => {
    for (const product of [cement({ price: 10, gstRate: 0 }), cement({ price: 10, gstType: 'no-gst' })]) {
      for (const gstMode of ['inclusive', 'exclusive']) {
        const calc = new PricingCalculator(baseSettings({ gstMode }));
        const line = calc.priceCartLine({ product, quantity: 200 });
        expect(line).toMatchObject({ unitPrice: 10, totalPrice: 2000, gstRate: 0 });
        expect(calc.calculateOrderTotals([line]).tax).toBe(0);
      }
    }
  });

  it('PG-09: free-delivery threshold uses what the customer pays for goods in every mode', () => {
    for (const gstMode of ['inclusive', 'exclusive']) {
      const calc = new PricingCalculator(baseSettings({ gstMode }));
      const line = calc.priceCartLine({ product: cement(), quantity: 3 });
      expect(calc.calculateOrderTotals([line]).deliveryCharges).toBe(0);
    }
    const noGst = new PricingCalculator(baseSettings({ gstMode: 'no-gst' }));
    expect(noGst.calculateOrderTotals([noGst.priceCartLine({ product: cement(), quantity: 3 })]).deliveryCharges).toBe(50);
  });

  it('PG-10: flat bulk discount comes off before GST in inclusive mode', () => {
    const product = cement({ bulkTiers: [{ minQty: 50, discountPerUnit: 20 }] });
    const incl = new PricingCalculator(baseSettings({ gstMode: 'inclusive' })).priceCartLine({ product, quantity: 50 });
    const excl = new PricingCalculator(baseSettings({ gstMode: 'exclusive' })).priceCartLine({ product, quantity: 50 });
    expect(incl.unitPrice).toBe(365.8);
    expect(incl.bulkDiscountPerUnit).toBe(23.6);
    expect(excl.unitPrice).toBe(310);
  });

  it('PG-04: shown variant prices, bulk tiers and cart line agree in inclusive mode', () => {
    const calc = new PricingCalculator(baseSettings({ gstMode: 'inclusive' }));
    const product = steel({ bulkMode: 'perSize', bulkTiers: [{ minQty: 20, variantPrices: [{ label: '8mm', price: 330 }] }] });
    const shown = calc.toDisplayProduct(product);
    expect(shown.variants.find(v => v.label === '8mm').price).toBe(408.28);
    expect(shown.bulkTiers[0].variantPrices[0].price).toBe(389.4);
    expect(calc.priceCartLine({ product, variantLabel: '8mm', quantity: 10 }).unitPrice).toBe(408.28);
    expect(calc.priceCartLine({ product, variantLabel: '8mm', quantity: 20 }).unitPrice).toBe(389.4);
  });

  it('B-05: unknown or missing size is rejected', () => {
    const calc = new PricingCalculator(baseSettings());
    expect(() => calc.priceCartLine({ product: steel(), variantLabel: '32mm', quantity: 1 })).toThrow(/size/);
    expect(() => calc.priceCartLine({ product: steel(), quantity: 1 })).toThrow(/size/);
  });

  it('PG-18 / N-6: GST is computed per line; inclusive mode charges the same as exclusive', () => {
    const totals = {};
    for (const gstMode of ['exclusive', 'inclusive']) {
      const calc = new PricingCalculator(baseSettings({ gstMode }));
      const line = calc.priceCartLine({ product: cement({ price: 333.33 }), quantity: 999 });
      totals[gstMode] = calc.calculateOrderTotals([line]);
    }
    expect(totals.exclusive.tax).toBe(59939.4);
    expect(totals.inclusive.tax).toBe(59939.4);
    expect(totals.inclusive.totalAmount).toBe(totals.exclusive.totalAmount);
  });

  it('S-11: a bulk tier bigger than the price never makes goods free', () => {
    const calc = new PricingCalculator(baseSettings({ gstMode: 'no-gst' }));
    const line = calc.priceCartLine({ product: cement({ price: 400, bulkTiers: [{ minQty: 10, discountPerUnit: 500 }] }), quantity: 50 });
    expect(line.unitPrice).toBe(0.01);
    expect(line.totalPrice).toBe(0.5);
  });

  it('PG-11: platform fee carries 18% GST in inclusive and exclusive mode, none in no-gst', () => {
    for (const [gstMode, gst] of [['inclusive', 0.18], ['exclusive', 0.18], ['no-gst', 0]]) {
      const calc = new PricingCalculator(baseSettings({ gstMode }));
      const totals = calc.calculateOrderTotals([calc.priceCartLine({ product: cement(), quantity: 3 })]);
      expect(totals.platformFeeBreakdown).toEqual({ base: 0.99, gst, total: round2(0.99 + gst) });
    }
  });

  it('PG-21 / PG-16: breakdown carries gstDisplayMode; minimum order uses the goods total', () => {
    const calc = new PricingCalculator(baseSettings({ gstDisplayMode: 'no-display' }));
    const totals = calc.calculateOrderTotals([calc.priceCartLine({ product: cement({ price: 10 }), quantity: 5 })]);
    expect(totals.breakdown.gstDisplayMode).toBe('no-display');
    expect(totals.belowMinimumOrder).toBe(true);
  });

  it('no-gst mode prices are unchanged (admin price, threshold on subtotal)', () => {
    const calc = new PricingCalculator(baseSettings({ gstMode: 'no-gst' }));
    const totals = calc.calculateOrderTotals([calc.priceCartLine({ product: cement(), quantity: 3 })]);
    expect(totals).toMatchObject({ subtotal: 990, tax: 0, deliveryCharges: 50, platformFee: 0.99, totalAmount: 1040.99 });
  });
});

describe('pilot commission model', () => {
  const M = String(oid());
  it('₹/bag for cement and % for steel; the merchant keeps the markup and all goods GST', () => {
    const settings = baseSettings({ commissionModel: 'pilot', platformFeeRate: 0 });
    const built = buildOrder(settings, [
      { product: cement(), quantity: 10, merchant: M, cost: 300 },
      { product: steel(), variantLabel: '8mm', quantity: 10, merchant: M, cost: 320 }
    ]);
    const [p] = payoutsOf(built, settings, { freeUsed: new Map([[M, 20]]) });
    expect(p.freeOrder).toBe(false);
    expect(p.platformCommission).toBe(round2(50 + 3460 * 0.01));
    expect(p.platformGSTShare).toBe(0);
    expect(p.merchantGSTShare).toBe(built.totals.tax);
    expect(p.amountOwePlatform).toBe(p.platformCommission);
    expectInvariants(built, [p]);
  });

  it('a free slot is taken at delivery while fewer than freeOrdersPerMerchant are used, and kept', () => {
    const settings = baseSettings({ commissionModel: 'pilot', platformFeeRate: 0 });
    const built = buildOrder(settings, [{ product: cement(), quantity: 10, merchant: M, cost: 300, status: 'processing' }]);
    expect(payoutsOf(built, settings, { freeUsed: new Map([[M, 0]]) })[0]).toMatchObject({ freeOrder: false, platformCommission: 50 });
    built.order.items[0].itemStatus = 'delivered';
    const [free] = payoutsOf(built, settings, { freeUsed: new Map([[M, 19]]) });
    expect(free).toMatchObject({ freeOrder: true, platformCommission: 0, amountOwePlatform: 0 });
    expect(free.netPayout).toBe(free.codCollectionAmount);
    expect(payoutsOf(built, settings, { freeUsed: new Map([[M, 20]]) })[0].freeOrder).toBe(false);
    const kept = payoutsOf(built, settings, { freeUsed: new Map([[M, 25]]), existing: new Map([[M, { commissionModel: 'pilot', freeOrder: true }]]) })[0];
    expect(kept.freeOrder).toBe(true);
  });

  it('unknown category carries no commission; a payout keeps the model it was computed with', () => {
    const settings = baseSettings({ commissionModel: 'pilot', platformFeeRate: 0 });
    const built = buildOrder(settings, [{ product: cement({ category: 'Sand' }), quantity: 2, merchant: M, cost: 300 }]);
    expect(payoutsOf(built, settings, { freeUsed: new Map([[M, 99]]) })[0].platformCommission).toBe(0);
    const locked = payoutsOf(built, settings, { existing: new Map([[M, { commissionModel: 'markup' }]]) })[0];
    expect(locked).toMatchObject({ commissionModel: 'markup', platformCommission: 60 });
  });
});

describe('order recalculation uses the order\'s own pricing (N4 / N-8)', () => {
  it('a fee-rate change in settings after placement does not change the recalculated fee', () => {
    const settings = baseSettings({ gstMode: 'no-gst', platformFeeRate: 0.02 });
    const built = buildOrder(settings, [{ product: cement(), quantity: 5, merchant: String(oid()), cost: 300 }]);
    expect(built.order.platformFee).toBe(33);
    expect(recalculateOrderTotals(built.order)).toMatchObject({ platformFee: 33, totalAmount: built.order.totalAmount });
    built.order.items.push({ ...built.order.items[0], quantity: 1, totalPrice: 330, itemStatus: 'cancelled' });
    expect(recalculateOrderTotals(built.order).platformFee).toBe(33);
  });

  it('legacy orders without a snapshot read the fee rate back from the order', () => {
    const settings = baseSettings({ gstMode: 'exclusive', platformFeeRate: 0.02 });
    const built = buildOrder(settings, [{ product: cement(), quantity: 5, merchant: String(oid()), cost: 300 }]);
    delete built.order.pricingSnapshot;
    built.order.pricingBreakdown = { deliveryConfig: settings.deliveryConfig };
    expect(recalculateOrderTotals(built.order)).toMatchObject({ platformFee: built.order.platformFee, totalAmount: built.order.totalAmount });
  });
});

describe('frozen payouts (keep)', () => {
  it('kept merchants stay as stored; the rest share what is left so ΣCOD still equals the total', () => {
    const settings = baseSettings({ deliveryFeeSplit: { merchantPercent: 60, platformPercent: 40 } });
    const [A, B, C] = [String(oid()), String(oid()), String(oid())];
    const built = buildOrder(settings, [
      { product: cement({ price: 100 }), quantity: 3, merchant: A, cost: 90, status: 'delivered' },
      { product: cement({ price: 100 }), quantity: 2, merchant: B, cost: 90 },
      { product: cement({ price: 100 }), quantity: 2, merchant: C, cost: 90 }
    ]);
    const all = payoutsOf(built, settings);
    // Stored before a cancel, with other shares than a fresh split would give
    const storedA = { ...all[0], deliveryShare: 20, platformFeeShare: 0.5 };
    storedA.codCollectionAmount = round2(all[0].codCollectionAmount - all[0].deliveryShare - all[0].platformFeeShare + 20 + 0.5);
    const rest = payoutsOf(built, settings, { frozen: new Map([[A, storedA]]) });
    expect(rest.map(p => p.merchantId)).toEqual([B, C]);
    expect(round2(rest.reduce((s, p) => s + p.deliveryShare, 0) + 20)).toBe(built.order.deliverySplit.merchantShare);
    expect(round2(rest.reduce((s, p) => s + p.platformFeeShare, 0) + 0.5)).toBe(built.order.platformFee);
    expect(round2(storedA.codCollectionAmount + rest.reduce((s, p) => s + p.codCollectionAmount, 0))).toBe(built.order.totalAmount);
  });
});

describe('cancelled lines', () => {
  it('contribute nothing; a merchant with only cancelled lines has no payout', () => {
    const settings = baseSettings({ platformFeeRate: 0 });
    const [A, B] = [String(oid()), String(oid())];
    const built = buildOrder(settings, [
      { product: cement(), quantity: 3, merchant: A, cost: 300 },
      { product: cement({ price: 10 }), quantity: 100, merchant: B, cost: 8, status: 'cancelled' }
    ]);
    const payouts = payoutsOf(built, settings);
    expect(payouts.map(p => p.merchantId)).toEqual([A]);
    expectInvariants(built, payouts);
  });
});

describe('DB: syncMerchantPayouts, settings, area resolution', () => {
  const placeOrder = (merchantId, createdAt, itemStatus = 'delivered') => Order.create({
    customerId: oid(), customerName: 'C', customerPhone: '9000000000', customerAddress: 'a', customerArea: 'Kadru',
    items: [{ productId: oid(), productName: 'Cement', quantity: 1, unitPrice: 330, totalPrice: 330, unit: 'bag',
      gstRate: 18, merchantUnitPrice: 300, assignedMerchantId: merchantId, itemStatus }],
    subtotal: 330, totalAmount: 380, deliveryCharge: 50, gstBreakdown: { mode: 'no-gst' }, createdAt
  });

  it('N-2 / N3: free orders are capped at freeOrdersPerMerchant whatever the delivery order; settled payouts stay frozen', async () => {
    await AppSettings.create({ commissionModel: 'pilot', freeOrdersPerMerchant: 2, commissionRules: [{ category: '*', type: 'perUnit', value: 5 }] });
    const merchant = oid();
    const t = (d) => new Date(Date.UTC(2026, 11, d));
    const orders = [await placeOrder(merchant, t(1), 'assigned'), await placeOrder(merchant, t(2), 'assigned'), await placeOrder(merchant, t(3), 'assigned')];
    for (const o of orders) {
      await syncMerchantPayouts(o);
      expect(o.merchantPayouts[0]).toMatchObject({ freeOrder: false, platformCommission: 5 });
      await o.save();
    }
    // Delivered last-placed first: the first two to be delivered are free, the third pays
    for (const o of [...orders].reverse()) {
      o.items[0].itemStatus = 'delivered';
      await syncMerchantPayouts(o);
      await o.save();
    }
    expect(orders.map(o => o.merchantPayouts[0].freeOrder)).toEqual([false, true, true]);
    expect(orders[0].merchantPayouts[0]).toMatchObject({ platformCommission: 5, amountOwePlatform: 5, netPayout: 375 });

    // A re-sync never revokes or grants a slot
    for (const o of orders) await syncMerchantPayouts(o);
    expect(orders.map(o => o.merchantPayouts[0].freeOrder)).toEqual([false, true, true]);

    const first = orders[0];
    first.merchantPayouts[0].settlementStatus = 'settled';
    first.items[0].itemStatus = 'cancelled';
    await syncMerchantPayouts(first);
    expect(first.merchantPayouts).toHaveLength(1);
    expect(first.merchantPayouts[0].amountOwePlatform).toBe(5);
  });

  it('N-4 / N-5 / N-13: settings PUT rejects bad input with a clean 400; customers never get the settlement UPI', async () => {
    const admin = await User.create({ name: 'A', phone: '9000011111', role: 'admin', isVerified: true });
    const customer = await User.create({ name: 'C', phone: '9000022222', role: 'customer', isVerified: true });
    await AppSettings.create({ settlementUpi: { upiId: 'chardeevari@okaxis', payeeName: 'Chardeevari' } });
    const app = require('../server');
    const put = (body) => request(app).put('/api/settings').set('Authorization', `Bearer ${generateToken(admin._id, 'admin')}`).send(body);

    for (const bad of [
      { deliveryConfig: 5 },
      { deliveryConfig: { deliveryHours: { startHour: 30 } } },
      { deliveryConfig: { maxDeliveryRadius: -5 } },
      { deliveryConfig: { deliveryHours: { startHour: 10, endHour: 9 } } },
      { commissionRules: 'x' },
      { commissionRules: ['x'] },
      { deliveryFeeSplit: 7 },
      { invoiceInfo: { gstin: '99ABCDE1234F1Z5' } }
    ]) {
      const res = await put(bad);
      expect([bad, res.status]).toEqual([bad, 400]);
      expect(res.body.message).not.toMatch(/is not a function|Cast to|Server error/);
    }
    const ok = await put({ invoiceInfo: { gstin: '20abcde1234f1z5' } }).expect(200);
    expect(ok.body.settings.invoiceInfo).toMatchObject({ stateCode: '20', stateName: 'Jharkhand' });

    const asCustomer = await request(app).get('/api/settings').set('Authorization', `Bearer ${generateToken(customer._id, 'customer')}`).expect(200);
    expect(asCustomer.body.settlementUpi).toBeUndefined();
    const pub = await request(app).get('/api/settings/public').expect(200);
    expect(pub.body).toMatchObject({ gstMode: 'no-gst', gstDisplayMode: 'exclusive' });
    expect(JSON.stringify(pub.body)).not.toMatch(/commission|settlementUpi/i);
  });

  it('PG-17: a partial settings update keeps sibling fields', async () => {
    await AppSettings.create({ deliveryConfig: { type: 'threshold', freeDeliveryThreshold: 1500, chargeForBelowThreshold: 50 } });
    const updated = await AppSettings.updateSettings({ deliveryConfig: { freeDeliveryThreshold: 1000 } }, oid());
    expect(updated.deliveryConfig.chargeForBelowThreshold).toBe(50);
    expect(updated.deliveryConfig.freeDeliveryThreshold).toBe(1000);
    await expect(AppSettings.updateSettings({ deliveryFeeSplit: { merchantPercent: 70 } }, oid())).rejects.toThrow(/sum to 100/);
  });

  it('PG-06 / B-06: an address no area covers never takes the client areaId', async () => {
    const Area = require('../models/Area');
    const area = await Area.create({ name: 'Kadru', zone: 'Central', pincodes: ['834002'], isActive: true });
    expect(await resolvePricingAreaId({ address: { pincode: '000000' }, areaId: area._id })).toBeNull();
    expect(await resolvePricingAreaId({ areaId: area._id })).toBe(String(area._id));
  });
});
