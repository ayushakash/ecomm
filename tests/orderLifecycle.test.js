/**
 * Order lifecycle money/stock rules: collision-free order numbers, per-size stock on
 * assignment/cancel, valid lifecycle events after /claim, cancellation re-pricing, payout
 * visibility per role, delivery-area resolution, minimum order value and GSTIN capture.
 */

const request = require('supertest');
const app = require('../server');
const Area = require('../models/Area');
const User = require('../models/User');
const Order = require('../models/Order');
const MerchantProduct = require('../models/MerchantProduct');
const AppSettings = require('../models/AppSettings');
const OrderLogService = require('../services/OrderLogService');
const { seedAreas } = require('../scripts/seedAreas');
const {
  setGSTMode, createCustomer, createMerchant, createNonVariantProduct, createVariantProduct, generateToken,
} = require('./helpers/fixtures');

const placeOrderReq = (customer, items, extra = {}) => request(app)
  .post('/api/orders')
  .set('Authorization', `Bearer ${customer.token}`)
  .send({
    items,
    addressId: customer.address._id,
    customerPhone: customer.user.phone,
    customerAddress: 'Test Street',
    paymentMethod: 'cod',
    ...extra,
  });

const placeOrder = async (customer, items, extra) => {
  const res = await placeOrderReq(customer, items, extra);
  expect(res.status).toBe(201);
  return Order.findById(res.body.order._id);
};

const claim = (merchant, order, item) => request(app)
  .post('/api/orders/claim')
  .set('Authorization', `Bearer ${merchant.token}`)
  .send({ orderId: String(order._id), itemId: String(item._id) });

const setItemStatus = (token, order, item, status) => request(app)
  .put(`/api/orders/${order._id}/items/${item._id}/status`)
  .set('Authorization', `Bearer ${token}`)
  .send({ status });

const adminToken = async () => {
  const admin = await User.create({ name: 'Admin', phone: `70000${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`, role: 'admin', isVerified: true });
  return generateToken(admin._id, 'admin');
};

beforeEach(() => setGSTMode('exclusive'));

describe('Order numbers (PG-01)', () => {
  it('stay unique when a number of today is already taken and under concurrent placement', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });

    const first = await placeOrder(customer, [{ productId: product._id, quantity: 1 }]);
    // Backdate it (what broke production numbering) and pre-occupy the next two numbers
    await Order.collection.updateOne({ _id: first._id }, { $set: { createdAt: new Date('2026-11-30T04:30:00Z') } });
    const prefix = Order.orderNumberPrefix();
    const seqOf = (n) => Number(n.slice(prefix.length));
    const next = seqOf(first.orderNumber) + 1;
    for (const n of [next, next + 1]) {
      await Order.collection.insertOne({ ...first.toObject(), _id: undefined, orderNumber: `${prefix}${String(n).padStart(4, '0')}` });
    }

    const results = await Promise.all([1, 2, 3, 4, 5].map(() => placeOrderReq(customer, [{ productId: product._id, quantity: 1 }])));
    results.forEach(r => expect(r.status).toBe(201));
    const numbers = results.map(r => r.body.order.orderNumber);
    expect(new Set(numbers).size).toBe(5);
    numbers.forEach(n => {
      expect(n.startsWith(prefix)).toBe(true);
      expect(seqOf(n)).toBeGreaterThan(next + 1);
    });
  });
});

describe('Sized products: stock per size (PG-14) and size validation', () => {
  it('claim takes the size stock, cancel gives it back; root stock is untouched', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product, merchantProduct } = await createVariantProduct({ merchantId: m.merchant._id });

    const order = await placeOrder(customer, [{ productId: product._id, variantLabel: '8mm', quantity: 10 }]);
    expect((await claim(m, order, order.items[0])).status).toBe(200);

    let mp = await MerchantProduct.findById(merchantProduct._id).lean();
    expect(mp.variantPricing.find(v => v.label === '8mm').stock).toBe(490);
    expect(mp.variantPricing.find(v => v.label === '10mm').stock).toBe(500);
    expect(mp.stock).toBe(0);

    const cancel = await request(app).put(`/api/orders/${order._id}/cancel`).set('Authorization', `Bearer ${customer.token}`);
    expect(cancel.status).toBe(200);
    mp = await MerchantProduct.findById(merchantProduct._id).lean();
    expect(mp.variantPricing.find(v => v.label === '8mm').stock).toBe(500);
    expect(mp.stock).toBe(0);
  });

  it('rejects an unknown size, a missing size, and more than the size has (not summed across sizes)', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createVariantProduct({
      merchantId: merchant._id,
      variants: [
        { label: '8mm', adminPrice: 250, merchantPrice: 200, stock: 500 },
        { label: '10mm', adminPrice: 350, merchantPrice: 300, stock: 5 },
      ],
    });

    expect((await placeOrderReq(customer, [{ productId: product._id, variantLabel: '32mm', quantity: 1 }])).status).toBe(400);
    expect((await placeOrderReq(customer, [{ productId: product._id, quantity: 1 }])).status).toBe(400);
    const over = await placeOrderReq(customer, [{ productId: product._id, variantLabel: '10mm', quantity: 10 }]);
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/Insufficient stock/);
    // Two lines of the same size are counted together
    const split = await placeOrderReq(customer, [
      { productId: product._id, variantLabel: '10mm', quantity: 3 },
      { productId: product._id, variantLabel: '10mm', quantity: 3 },
    ]);
    expect(split.status).toBe(400);
  });
});

describe('/claim and lifecycle events (PE-01, PE-06)', () => {
  it('claim locks the merchant cost, stores a payout, and the order can still be processed', async () => {
    const customer = await createCustomer();
    const cheap = await createMerchant();
    const claimer = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: cheap.merchant._id, adminPrice: 600, merchantPrice: 480 });
    await MerchantProduct.create({ merchantId: claimer.merchant._id, productId: product._id, price: 520, stock: 50, enabled: true });

    const order = await placeOrder(customer, [{ productId: product._id, quantity: 2 }]);
    expect(order.items[0].merchantUnitPrice).toBe(480); // estimate: cheapest merchant
    expect((await claim(claimer, order, order.items[0])).status).toBe(200);

    let saved = await Order.findById(order._id);
    expect(saved.items[0].merchantUnitPrice).toBe(520);
    expect(saved.merchantPayouts).toHaveLength(1);
    expect(String(saved.merchantPayouts[0].merchantId)).toBe(String(claimer.merchant._id));
    expect(saved.merchantPayouts[0].codCollectionAmount).toBeCloseTo(saved.totalAmount, 2);
    expect((await MerchantProduct.findOne({ merchantId: claimer.merchant._id })).stock).toBe(48);

    // The claim and a status reset are logged with valid event types; later saves keep working
    await OrderLogService.addLifecycleEvent(order._id, 'order_claimed', { userType: 'merchant' });
    await OrderLogService.addLifecycleEvent(order._id, 'order_status_updated', { userType: 'merchant' });
    await expect(OrderLogService.addLifecycleEvent(order._id, 'bogus_event', {})).rejects.toThrow(/Unknown/);
    expect((await setItemStatus(claimer.token, saved, saved.items[0], 'processing')).status).toBe(200);
    saved = await Order.findById(order._id);
    expect(saved.orderStatus).toBe('processing');
  });
});

describe('Cancelling a line (PG-13 / PE-05) and status rules (PE-14)', () => {
  it('re-prices the order, rebuilds payouts, restores stock; delivering the rest marks it paid', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product: cement, merchantProduct: cementMp } = await createNonVariantProduct({ merchantId: m.merchant._id, adminPrice: 600, merchantPrice: 500 });
    const { product: bricks, merchantProduct: bricksMp } = await createNonVariantProduct({ merchantId: m.merchant._id, adminPrice: 10, merchantPrice: 8 });

    const order = await placeOrder(customer, [{ productId: cement._id, quantity: 3 }, { productId: bricks._id, quantity: 100 }]);
    for (const item of order.items) expect((await claim(m, order, item)).status).toBe(200);
    expect((await MerchantProduct.findById(bricksMp._id)).stock).toBe(0);

    const before = await Order.findById(order._id);
    const [cementItem, bricksItem] = before.items;
    expect((await setItemStatus(m.token, before, bricksItem, 'cancelled')).status).toBe(200);

    let saved = await Order.findById(order._id);
    expect(saved.subtotal).toBe(1800);
    expect(saved.tax).toBeCloseTo(324, 2);
    expect(saved.totalAmount).toBeLessThan(before.totalAmount);
    expect(saved.merchantPayouts).toHaveLength(1);
    const payout = saved.merchantPayouts[0];
    expect(payout.codCollectionAmount).toBeCloseTo(saved.totalAmount, 2);
    expect(payout.netPayout + payout.amountOwePlatform).toBeCloseTo(payout.codCollectionAmount, 2);
    expect((await MerchantProduct.findById(bricksMp._id)).stock).toBe(100);
    expect((await MerchantProduct.findById(cementMp._id)).stock).toBe(97);

    expect((await setItemStatus(m.token, saved, cementItem, 'delivered')).status).toBe(200);
    saved = await Order.findById(order._id);
    expect(saved.orderStatus).toBe('delivered');
    expect(saved.paymentStatus).toBe('paid');
    expect(saved.items[0].deliveredAt).toBeInstanceOf(Date);

    // Delivered (cash collected) and cancelled lines are final
    expect((await setItemStatus(m.token, saved, cementItem, 'cancelled')).status).toBe(409);
    expect((await setItemStatus(m.token, saved, cementItem, 'pending')).status).toBe(409);
    expect((await setItemStatus(m.token, saved, bricksItem, 'processing')).status).toBe(409);
  });

  it('a fully cancelled order drops its payouts and is cancelled, not approved/pending', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: m.merchant._id });
    const order = await placeOrder(customer, [{ productId: product._id, quantity: 2 }]);
    expect((await claim(m, order, order.items[0])).status).toBe(200);

    const res = await request(app).put(`/api/orders/admin/${order._id}/cancel`).set('Authorization', `Bearer ${await adminToken()}`);
    expect(res.status).toBe(200);
    const saved = await Order.findById(order._id);
    expect(saved.orderStatus).toBe('cancelled');
    expect(saved.merchantPayouts).toHaveLength(0);
    expect((await MerchantProduct.findOne({ merchantId: m.merchant._id })).stock).toBe(100);
  });
});

describe('Payout visibility (PE-07, PE-13)', () => {
  it('customer sees no payouts; a merchant sees only its own lines and payout; admin sees all', async () => {
    const customer = await createCustomer();
    const a = await createMerchant();
    const b = await createMerchant();
    const { product: p1 } = await createNonVariantProduct({ merchantId: a.merchant._id });
    const { product: p2 } = await createNonVariantProduct({ merchantId: b.merchant._id });
    const order = await placeOrder(customer, [{ productId: p1._id, quantity: 1 }, { productId: p2._id, quantity: 1 }]);
    expect((await claim(a, order, order.items[0])).status).toBe(200);
    expect((await claim(b, order, order.items[1])).status).toBe(200);

    const asCustomer = (await request(app).get(`/api/orders/${order._id}`).set('Authorization', `Bearer ${customer.token}`).expect(200)).body.order;
    expect(asCustomer.merchantPayouts).toBeUndefined();
    expect(asCustomer.merchantPayout).toBeUndefined();
    expect(asCustomer.gstBreakdown?.platformGST).toBeUndefined();
    const list = (await request(app).get('/api/orders').set('Authorization', `Bearer ${customer.token}`).expect(200)).body.orders;
    expect(list[0].merchantPayouts).toBeUndefined();

    const asA = (await request(app).get(`/api/orders/${order._id}`).set('Authorization', `Bearer ${a.token}`).expect(200)).body.order;
    expect(asA.merchantPayouts).toBeUndefined();
    expect(asA.items).toHaveLength(1);
    expect(String(asA.merchantPayout.merchantId)).toBe(String(a.merchant._id));
    expect(asA.totalAmount).toBe(asA.merchantPayout.codCollectionAmount);

    const asAdmin = (await request(app).get(`/api/orders/${order._id}`).set('Authorization', `Bearer ${await adminToken()}`).expect(200)).body.order;
    expect(asAdmin.merchantPayouts).toHaveLength(2);
  });
});

describe('Delivery area comes from the address only (PG-05 / PG-06)', () => {
  let areas;
  beforeEach(async () => {
    await seedAreas();
    areas = Object.fromEntries((await Area.find().lean()).map(x => [x.name, x]));
  });

  it('a deliveryLocation inside an area where the product is unavailable is rejected', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    product.areaPricing = [{ areaId: areas.Kokar._id, isAvailable: false }];
    await product.save();

    const res = await placeOrderReq(customer, [{ productId: product._id, quantity: 1 }], {
      addressId: undefined,
      deliveryLocation: { address: 'Kokar Chowk', area: 'Kokar', city: 'Ranchi', pincode: '834001', coordinates: [85.354, 23.38] },
    });
    expect(res.status).toBe(400);
    expect(res.body.notInArea).toBe(true);
  });

  it('a client areaId never applies that area\'s price to an address outside every area', async () => {
    const customer = await createCustomer(); // Bengaluru address: no Ranchi area
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });
    product.areaPricing = [{ areaId: areas.Kokar._id, price: 550 }];
    await product.save();

    const order = await placeOrder(customer, [{ productId: product._id, quantity: 1 }], { areaId: String(areas.Kokar._id) });
    expect(order.items[0].unitPrice).toBe(600);
    expect(order.areaId).toBeNull();
  });
});

describe('Checkout rules', () => {
  it('enforces the minimum order value on the server (PG-16)', async () => {
    await AppSettings.updateOne({}, { $set: { minimumOrderValue: 1000 } });
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });

    const res = await placeOrderReq(customer, [{ productId: product._id, quantity: 1 }]);
    expect(res.status).toBe(400);
    expect(res.body.belowMinimumOrder).toBe(true);
    expect((await placeOrderReq(customer, [{ productId: product._id, quantity: 2 }])).status).toBe(201);
  });

  it('refuses to place the order when the total differs from the one the customer confirmed', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    const items = [{ productId: product._id, quantity: 1 }];
    const preview = (await request(app).post('/api/orders/calculate-cart-totals')
      .set('Authorization', `Bearer ${customer.token}`).send({ items, addressId: customer.address._id }).expect(200)).body;

    const stale = await placeOrderReq(customer, items, { expectedTotalAmount: preview.totalAmount - 40 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('PRICE_CHANGED');
    expect(await Order.countDocuments()).toBe(0);
    expect((await placeOrderReq(customer, items, { expectedTotalAmount: preview.totalAmount })).status).toBe(201);
  });

  it('stores a requested GST invoice with a valid GSTIN and rejects an invalid one (B-14)', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    const items = [{ productId: product._id, quantity: 1 }];

    expect((await placeOrderReq(customer, items, { gstInvoiceRequested: true, buyerGstin: '20ABCDE1234' })).status).toBe(400);
    const order = await placeOrder(customer, items, { gstInvoiceRequested: true, buyerGstin: ' 20abcde1234f1z5 ' });
    expect(order.gstInvoiceRequested).toBe(true);
    expect(order.requireGSTBill).toBe(true);
    expect(order.buyerGstin).toBe('20ABCDE1234F1Z5');
  });
});

describe('Round 2: settlement lock, concurrency, never-higher totals, routing, visibility', () => {
  const deliverReq = (token, order, item) => setItemStatus(token, order, item, 'delivered');

  it('a merchant whose payout on the order is in a settlement cannot take more lines (RetestPayout N1)', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product: p1 } = await createNonVariantProduct({ merchantId: m.merchant._id });
    const { product: p2 } = await createNonVariantProduct({ merchantId: m.merchant._id });
    const order = await placeOrder(customer, [{ productId: p1._id, quantity: 1 }, { productId: p2._id, quantity: 1 }]);
    expect((await claim(m, order, order.items[0])).status).toBe(200);
    expect((await deliverReq(m.token, order, order.items[0])).status).toBe(200);
    await Order.updateOne({ _id: order._id }, { $set: { 'merchantPayouts.0.settlementStatus': 'settled' } });

    expect((await claim(m, order, order.items[1])).status).toBe(409);
    const admin = await adminToken();
    const assign = await request(app).put(`/api/orders/${order._id}/assign-merchant`)
      .set('Authorization', `Bearer ${admin}`).send({ itemId: String(order.items[1]._id), merchantId: String(m.merchant._id) });
    expect(assign.status).toBe(409);
    const saved = await Order.findById(order._id);
    expect(saved.items[1].assignedMerchantId).toBeFalsy();
    expect((await MerchantProduct.findOne({ productId: p2._id })).stock).toBe(100);
  });

  it('parallel assigns and repeated cancels stay consistent: no 500, stock moved exactly once (RetestPricing N-1)', async () => {
    const customer = await createCustomer();
    const a = await createMerchant();
    const b = await createMerchant();
    const products = [];
    for (let i = 0; i < 3; i++) {
      const { product } = await createNonVariantProduct({ merchantId: a.merchant._id });
      await MerchantProduct.create({ merchantId: b.merchant._id, productId: product._id, price: 500, stock: 100, enabled: true });
      products.push(product);
    }
    const order = await placeOrder(customer, products.map(p => ({ productId: p._id, quantity: 3 })));
    const admin = await adminToken();
    const targets = [a, b, a];
    const results = await Promise.all(order.items.map((item, i) => request(app)
      .put(`/api/orders/${order._id}/items/${item._id}/assign`)
      .set('Authorization', `Bearer ${admin}`).send({ merchantId: String(targets[i].merchant._id) })));
    results.forEach(r => expect(r.status).toBe(200));

    let saved = await Order.findById(order._id);
    expect(saved.orderStatus).toBe('assigned');
    expect(saved.merchantPayouts).toHaveLength(2);
    const cod = saved.merchantPayouts.reduce((s, p) => s + p.codCollectionAmount, 0);
    expect(cod).toBeCloseTo(saved.totalAmount, 2);

    // b cancels its line twice at the same time and a moves its lines on: stock comes back once
    const bItem = saved.items[1];
    const [c1, c2, p1] = await Promise.all([
      setItemStatus(b.token, saved, bItem, 'cancelled'),
      setItemStatus(b.token, saved, bItem, 'cancelled'),
      setItemStatus(a.token, saved, saved.items[0], 'processing')
    ]);
    expect([c1.status, c2.status].sort()).toEqual([200, 200]);
    expect(p1.status).toBe(200);
    expect((await MerchantProduct.findOne({ merchantId: b.merchant._id, productId: products[1]._id })).stock).toBe(100);
    saved = await Order.findById(order._id);
    expect(saved.items[1].itemStatus).toBe('cancelled');
    expect(saved.items[0].itemStatus).toBe('processing');
    const cod2 = saved.merchantPayouts.reduce((s, p) => s + p.codCollectionAmount, 0);
    expect(cod2).toBeCloseTo(saved.totalAmount, 2);
  });

  it('a partial cancel never raises the bill nor touches a delivered merchant\'s payout (RetestPayout N2/N5)', async () => {
    await AppSettings.updateOne({}, { $set: {
      gstMode: 'no-gst', platformFeeRate: 0.001,
      'deliveryConfig.type': 'threshold', 'deliveryConfig.freeDeliveryThreshold': 1000, 'deliveryConfig.chargeForBelowThreshold': 50
    } });
    const customer = await createCustomer();
    const a = await createMerchant();
    const b = await createMerchant();
    const { product: cement } = await createNonVariantProduct({ merchantId: a.merchant._id, adminPrice: 600, merchantPrice: 500 });
    const { product: bricks } = await createNonVariantProduct({ merchantId: b.merchant._id, adminPrice: 10, merchantPrice: 8 });
    const order = await placeOrder(customer, [{ productId: cement._id, quantity: 1 }, { productId: bricks._id, quantity: 50 }]);
    expect(order.deliveryCharge).toBe(0); // 1100 ≥ 1000
    expect((await claim(a, order, order.items[0])).status).toBe(200);
    expect((await claim(b, order, order.items[1])).status).toBe(200);
    expect((await deliverReq(a.token, order, order.items[0])).status).toBe(200);
    const before = await Order.findById(order._id);
    const aBefore = before.merchantPayouts.find(p => String(p.merchantId) === String(a.merchant._id)).toObject();

    expect((await setItemStatus(b.token, before, before.items[1], 'cancelled')).status).toBe(200);
    const after = await Order.findById(order._id);
    expect(after.deliveryCharge).toBe(0); // remaining 600 < 1000, but no fee is added after placement
    expect(after.totalAmount).toBeLessThan(before.totalAmount);
    const aAfter = after.merchantPayouts.find(p => String(p.merchantId) === String(a.merchant._id)).toObject();
    expect(aAfter.codCollectionAmount).toBe(aBefore.codCollectionAmount);
    expect(aAfter.netPayout).toBe(aBefore.netPayout);
    expect(after.merchantPayouts.reduce((s, p) => s + p.codCollectionAmount, 0)).toBeCloseTo(after.totalAmount, 2);
    expect(after.orderStatus).toBe('delivered');
  });

  it('delivery keeps the bill as placed even if settings changed meanwhile (RetestPayout N4)', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: m.merchant._id });
    const order = await placeOrder(customer, [{ productId: product._id, quantity: 2 }]);
    expect((await claim(m, order, order.items[0])).status).toBe(200);
    await AppSettings.updateOne({}, { $set: { platformFeeRate: 0.05 } });
    expect((await deliverReq(m.token, order, order.items[0])).status).toBe(200);
    const saved = await Order.findById(order._id);
    expect(saved.totalAmount).toBe(order.totalAmount);
    expect(saved.platformFee).toBe(order.platformFee);
  });

  it('blank GSTIN with a GST invoice request is accepted (RetestBilling N1)', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    const order = await placeOrder(customer, [{ productId: product._id, quantity: 1 }], { gstInvoiceRequested: true, buyerGstin: '' });
    expect(order.gstInvoiceRequested).toBe(true);
    expect(order.buyerGstin).toBe('');
    expect(order.invoiceSnapshot.legalName).toBeTruthy();
  });

  it('merchant lifecycle view has no totals, request data or other merchants (L4)', async () => {
    const customer = await createCustomer();
    const a = await createMerchant();
    const b = await createMerchant();
    const { product: p1 } = await createNonVariantProduct({ merchantId: a.merchant._id });
    const { product: p2 } = await createNonVariantProduct({ merchantId: b.merchant._id });
    const order = await placeOrder(customer, [{ productId: p1._id, quantity: 1 }, { productId: p2._id, quantity: 1 }]);
    await Order.updateOne({ _id: order._id }, { $push: { lifecycle: { $each: [
      { eventType: 'order_created', triggeredBy: { userId: customer.user._id, userType: 'customer', userName: 'C', userPhone: '999' }, metadata: { ipAddress: '1.2.3.4', totalAmount: 1 } },
      { eventType: 'order_claimed', triggeredBy: { userId: b.merchant._id, userType: 'merchant', userName: 'Other Merchant' }, metadata: { merchantId: b.merchant._id } },
      { eventType: 'order_claimed', triggeredBy: { userId: a.merchant._id, userType: 'merchant', userName: 'Me' }, metadata: { merchantId: a.merchant._id } }
    ] } } });
    await Order.updateOne({ _id: order._id }, { $set: { 'items.0.assignedMerchantId': a.merchant._id } });

    const res = await request(app).get(`/api/orders/${order._id}/lifecycle`).set('Authorization', `Bearer ${a.token}`).expect(200);
    const body = JSON.stringify(res.body);
    expect(res.body.order.totalAmount).toBeUndefined();
    expect(body).not.toMatch(/1\.2\.3\.4|Other Merchant|999|ipAddress/);
    const types = res.body.order.lifecycle.map(e => e.eventType);
    expect(types.filter(t => t === 'order_claimed')).toHaveLength(1); // its own claim only
    expect(types.every(t => ['order_created', 'order_claimed'].includes(t))).toBe(true);
  });

  it('order lists honour page/limit/q (RetestBilling N9)', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    const placed = [];
    for (let i = 0; i < 12; i++) placed.push(await placeOrder(customer, [{ productId: product._id, quantity: 1 }]));
    const list = (q) => request(app).get('/api/orders').query(q).set('Authorization', `Bearer ${customer.token}`).expect(200);
    expect((await list({ limit: 20 })).body.orders).toHaveLength(12);
    const page2 = (await list({ limit: 5, page: 3 })).body;
    expect(page2.orders).toHaveLength(2);
    expect(page2.totalPages).toBe(3);
    const found = (await list({ q: placed[3].orderNumber })).body.orders;
    expect(found.map(o => o.orderNumber)).toEqual([placed[3].orderNumber]);
  });

  it('admin can undo a mistaken delivery (L5)', async () => {
    const customer = await createCustomer();
    const m = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: m.merchant._id });
    const order = await placeOrder(customer, [{ productId: product._id, quantity: 1 }]);
    expect((await claim(m, order, order.items[0])).status).toBe(200);
    expect((await deliverReq(m.token, order, order.items[0])).status).toBe(200);
    const admin = await adminToken();
    const undo = (reason) => request(app).put(`/api/orders/admin/${order._id}/items/${order.items[0]._id}/undo-delivery`)
      .set('Authorization', `Bearer ${admin}`).send({ reason });
    expect((await undo('')).status).toBe(400);
    expect((await undo('Marked by mistake')).status).toBe(200);
    const saved = await Order.findById(order._id);
    expect(saved.items[0].itemStatus).toBe('shipped');
    expect(saved.paymentStatus).toBe('pending');
    expect(saved.orderStatus).toBe('shipped');
    expect((await undo('again')).status).toBe(400);
  });

  it('out of stock and not sold in the area get different messages (B-27)', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product, merchantProduct } = await createNonVariantProduct({ merchantId: merchant._id });
    merchantProduct.stock = 0;
    await merchantProduct.save();
    const res = await placeOrderReq(customer, [{ productId: product._id, quantity: 1 }]);
    expect(res.status).toBe(400);
    expect(res.body.outOfStock).toBe(true);
    expect(res.body.notInArea).toBeFalsy();
  });

  describe('Ranchi areas', () => {
    let areas;
    beforeEach(async () => {
      await seedAreas();
      areas = Object.fromEntries((await Area.find().lean()).map(x => [x.name, x]));
    });

    it('auto-assign and claims follow area → zone → citywide routing (RetestPayout N6)', async () => {
      const customer = await createCustomer();
      customer.address.areaId = areas.Kokar._id; // East zone
      customer.address.city = 'Ranchi';
      await customer.address.save();
      const hatia = await createMerchant({ areaId: areas.Hatia._id, city: 'Ranchi' }); // South/West
      const citywide = await createMerchant({ city: 'Ranchi' });
      const outOfCity = await createMerchant({ city: 'Mysore' });
      const { product } = await createNonVariantProduct({ merchantId: hatia.merchant._id });
      await MerchantProduct.create({ merchantId: citywide.merchant._id, productId: product._id, price: 500, stock: 100, enabled: true });
      await MerchantProduct.create({ merchantId: outOfCity.merchant._id, productId: product._id, price: 400, stock: 100, enabled: true });

      const order = await placeOrder(customer, [{ productId: product._id, quantity: 2 }]);
      expect(order.items[0].assignedMerchantId).toBeFalsy(); // no Kokar/East partner at placement
      expect((await claim(hatia, order, order.items[0])).status).toBe(403);
      expect((await claim(outOfCity, order, order.items[0])).status).toBe(403);

      const admin = await adminToken();
      const res = await request(app).put(`/api/orders/${order._id}/assign-merchant`)
        .set('Authorization', `Bearer ${admin}`).send({ itemId: String(order.items[0]._id) });
      expect(res.status).toBe(200);
      const saved = await Order.findById(order._id);
      expect(String(saved.items[0].assignedMerchantId)).toBe(String(citywide.merchant._id));
    });

    it('a pincode shared by several areas resolves to no area (RetestPricing N-10)', async () => {
      const customer = await createCustomer();
      const { merchant } = await createMerchant();
      const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });
      const shared = await Area.find({ pincodes: '834002' }).lean();
      expect(shared.length).toBeGreaterThan(1);
      product.areaPricing = shared.map(x => ({ areaId: x._id, price: 500 }));
      await product.save();
      customer.address.pincode = '834002';
      customer.address.coordinates = undefined;
      await customer.address.save();
      const order = await placeOrder(customer, [{ productId: product._id, quantity: 1 }]);
      expect(order.areaId).toBeNull();
      expect(order.items[0].unitPrice).toBe(600);
    });
  });
});

describe('Round 3: locked merchants and concurrent settlement writes', () => {
  const twoMerchantAppOrder = async () => {
    const customer = await createCustomer();
    const h = await createMerchant();
    const d = await createMerchant();
    const { product: cement } = await createNonVariantProduct({ merchantId: h.merchant._id, adminPrice: 600, merchantPrice: 500 });
    const { product: bricks } = await createNonVariantProduct({ merchantId: d.merchant._id, adminPrice: 10, merchantPrice: 8 });
    const res = await placeOrderReq(customer, [{ productId: cement._id, quantity: 2 }, { productId: bricks._id, quantity: 50 }])
      .set('X-Client', 'app');
    expect(res.status).toBe(201);
    const order = await Order.findById(res.body.order._id);
    expect(order.appFirstOrderDiscount).toBe(50);
    expect((await claim(h, order, order.items[0])).status).toBe(200);
    expect((await claim(d, order, order.items[1])).status).toBe(200);
    expect((await setItemStatus(h.token, order, order.items[0], 'delivered')).status).toBe(200);
    return { order, h, d };
  };
  const sumCod = (o) => o.merchantPayouts.reduce((s, p) => s + p.codCollectionAmount, 0);

  it('app-promo order: a locked delivered merchant\'s collection is the bill after the other line is cancelled (NEW-2)', async () => {
    const { order, h, d } = await twoMerchantAppOrder();
    await Order.updateOne(
      { _id: order._id, 'merchantPayouts.merchantId': h.merchant._id },
      { $set: { 'merchantPayouts.$.settlementStatus': 'settled' } }
    );
    const before = await Order.findById(order._id);
    const hCod = before.merchantPayouts.find(p => String(p.merchantId) === String(h.merchant._id)).codCollectionAmount;

    expect((await setItemStatus(d.token, before, before.items[1], 'cancelled')).status).toBe(200);
    const after = await Order.findById(order._id);
    expect(after.merchantPayouts).toHaveLength(1);
    expect(after.merchantPayouts[0].codCollectionAmount).toBe(hCod);
    expect(after.totalAmount).toBeCloseTo(hCod, 2);
    expect(sumCod(after)).toBeCloseTo(after.totalAmount, 2);
    expect(after.totalAmount).toBeLessThanOrEqual(before.totalAmount);
    expect(after.appFirstOrderDiscount).toBeGreaterThanOrEqual(0);
    expect(after.appFirstOrderDiscount).toBeLessThan(50); // promo shrank to fit what was collected
  });

  it('same case without a settlement: delivered merchant kept, ΣCOD == total', async () => {
    const { order, d } = await twoMerchantAppOrder();
    const before = await Order.findById(order._id);
    expect((await setItemStatus(d.token, before, before.items[1], 'cancelled')).status).toBe(200);
    const after = await Order.findById(order._id);
    expect(sumCod(after)).toBeCloseTo(after.totalAmount, 2);
    expect(after.totalAmount).toBeLessThanOrEqual(before.totalAmount);
  });

  it('a settlement written while a cancel is saving is kept: the cancel retries on fresh data', async () => {
    const { order, h, d } = await twoMerchantAppOrder();
    const settlementId = new (require('mongoose').Types.ObjectId)();
    const realSave = Order.prototype.save;
    let raced = false;
    const spy = jest.spyOn(Order.prototype, 'save').mockImplementation(async function (...args) {
      if (!raced && !this.isNew) {
        raced = true; // settlements route marks H's payout in between our read and our save (bumping the version)
        await Order.updateOne(
          { _id: this._id, 'merchantPayouts.merchantId': h.merchant._id },
          { $set: { 'merchantPayouts.$.settlementStatus': 'processing', 'merchantPayouts.$.settlementId': settlementId }, $inc: { __v: 1 } }
        );
      }
      return realSave.apply(this, args);
    });
    try {
      const before = await Order.findById(order._id);
      expect((await setItemStatus(d.token, before, before.items[1], 'cancelled')).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(raced).toBe(true);
    const after = await Order.findById(order._id);
    const hPayout = after.merchantPayouts.find(p => String(p.merchantId) === String(h.merchant._id));
    expect(hPayout.settlementStatus).toBe('processing');
    expect(String(hPayout.settlementId)).toBe(String(settlementId));
    expect(after.items[1].itemStatus).toBe('cancelled');
    expect(sumCod(after)).toBeCloseTo(after.totalAmount, 2);
    expect((await MerchantProduct.findOne({ merchantId: d.merchant._id })).stock).toBe(100); // restored once
  });
});
