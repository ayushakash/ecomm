/**
 * Settlement lifecycle, platform earnings sums and IST day boundaries.
 * Orders are inserted with stored merchantPayouts (the payout maths itself is covered elsewhere).
 */
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../server');
const Order = require('../models/Order');
const Settlement = require('../models/Settlement');
const { createCustomer, createMerchant, generateToken } = require('./helpers/fixtures');
const { istRange, istYmd, istYm, istMonthStart, istWeekStart, parseIstDay } = require('../utils/istDate');
const { earningsSummary } = require('../utils/financeReports');

/** Wall-clock IST 'YYYY-MM-DDTHH:mm' → Date. */
const ist = (s) => new Date(`${s}:00+05:30`);

let admin, customer, mA, mB, productId;

beforeEach(async () => {
  const a = await createCustomer({ name: 'Admin', role: 'admin' });
  admin = { user: a.user, token: generateToken(a.user._id, 'admin') };
  customer = await createCustomer();
  mA = await createMerchant({ businessName: 'Partner A' });
  mB = await createMerchant({ businessName: 'Partner B' });
  productId = new mongoose.Types.ObjectId();
});

/**
 * One order. lines: [{ merchant, status, total, deliveredAt }]. payouts: { [merchantKey]: payout money }.
 * Payout money: commission, delivery (platform share), fee (incl. fee GST), feeGst, gst (platform goods GST), promo, cod.
 */
async function makeOrder({ createdAt, lines, payouts }) {
  const items = lines.map((l) => ({
    productId,
    productName: 'Cement',
    quantity: 1,
    unitPrice: l.total,
    totalPrice: l.total,
    unit: 'bag',
    assignedMerchantId: l.merchant ? l.merchant.merchant._id : null,
    itemStatus: l.status,
    // Delivered lines default to delivery at the order time unless the test says otherwise
    deliveredAt: l.deliveredAt || (l.status === 'delivered' ? createdAt : undefined)
  }));
  const subtotal = lines.reduce((s, l) => s + l.total, 0);
  const merchantPayouts = payouts.map(({ merchant, commission = 0, delivery = 0, fee = 0, feeGst = 0, gst = 0, promo = 0, cod, freeOrder = false }) => {
    const owe = commission + gst + delivery + fee - promo;
    return {
      merchantId: merchant.merchant._id,
      merchantName: merchant.merchant.businessName,
      platformCommission: commission,
      platformGSTShare: gst,
      platformDeliveryShare: delivery,
      platformFeeShare: fee,
      platformFeeGSTShare: feeGst,
      platformPromoShare: promo,
      codCollectionAmount: cod,
      amountOwePlatform: owe,
      netPayout: cod - owe,
      freeOrder
    };
  });
  const order = await Order.create({
    customerId: customer.user._id,
    customerName: 'C',
    customerPhone: '9999999999',
    customerAddress: 'Addr',
    customerArea: 'Harmu',
    items,
    subtotal,
    totalAmount: subtotal,
    merchantPayouts
  });
  // timestamps would overwrite createdAt; set the order date directly
  await Order.collection.updateOne({ _id: order._id }, { $set: { createdAt, updatedAt: new Date() } });
  return Order.findById(order._id).lean();
}

const auth = (t) => ({ Authorization: `Bearer ${t}` });

describe('IST date helpers', () => {
  it('a single IST day starts at 00:00 IST, not UTC midnight', () => {
    const { start, end } = istRange('2026-12-20', '2026-12-20');
    expect(start.toISOString()).toBe('2026-12-19T18:30:00.000Z');
    expect(end.toISOString()).toBe('2026-12-20T18:30:00.000Z');
    const early = ist('2026-12-20T00:30');
    expect(early >= start && early < end).toBe(true);
    expect(istYmd(early)).toBe('2026-12-20');
  });

  it('rejects impossible or reversed dates', () => {
    expect(parseIstDay('2026-02-31')).toBeNull();
    expect(() => istRange('2026-12-21', '2026-12-20')).toThrow('before');
    expect(() => istRange('20-12-2026', '2026-12-20')).toThrow('YYYY-MM-DD');
  });

  it('month and week starts follow IST', () => {
    expect(istMonthStart(ist('2026-12-01T01:00')).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(istMonthStart(ist('2026-12-20T10:00'), -1).toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(istYm(ist('2026-12-01T01:00'))).toBe('2026-12');
    // 20 Dec 2026 is a Sunday → week starts Monday 14 Dec
    expect(istYmd(istWeekStart(ist('2026-12-20T23:59')))).toBe('2026-12-14');
  });
});

describe('platform earnings', () => {
  it('counts only finished delivered payouts, keeps GST apart and columns add up', async () => {
    // Delivered at 00:30 IST: commission 100, delivery 20, fee 11.8 incl 1.8 GST, platform goods GST 18, promo 50
    await makeOrder({
      createdAt: ist('2026-12-20T00:30'),
      lines: [{ merchant: mA, status: 'delivered', total: 1000 }],
      payouts: [{ merchant: mA, commission: 100, delivery: 20, fee: 11.8, feeGst: 1.8, gst: 18, promo: 50, cod: 1100 }]
    });
    // A delivered, B's line cancelled (its payout removed on cancel) → only A counts
    await makeOrder({
      createdAt: ist('2026-12-20T12:00'),
      lines: [{ merchant: mA, status: 'delivered', total: 500 }, { merchant: mB, status: 'cancelled', total: 400 }],
      payouts: [{ merchant: mA, commission: 40, cod: 500 }]
    });
    // Still processing → not earnings yet
    await makeOrder({
      createdAt: ist('2026-12-20T13:00'),
      lines: [{ merchant: mA, status: 'processing', total: 700 }],
      payouts: [{ merchant: mA, commission: 70, cod: 700 }]
    });
    // A delivered but B still open on the same order → B not final, A final
    await makeOrder({
      createdAt: ist('2026-12-19T23:59'),
      lines: [{ merchant: mA, status: 'delivered', total: 300 }, { merchant: mB, status: 'assigned', total: 300 }],
      payouts: [{ merchant: mA, commission: 30, cod: 300 }, { merchant: mB, commission: 25, cod: 300 }]
    });
    // Placed 19 Dec, delivered 20 Dec 09:00 IST → earned on the 20th (delivery date, like settlements)
    await makeOrder({
      createdAt: ist('2026-12-19T22:00'),
      lines: [{ merchant: mA, status: 'delivered', total: 100, deliveredAt: ist('2026-12-20T09:00') }],
      payouts: [{ merchant: mA, commission: 5, cod: 100 }]
    });

    const res = await request(app)
      .get('/api/platform-earnings?startDate=2026-12-20&endDate=2026-12-20')
      .set(auth(admin.token))
      .expect(200);
    const t = res.body.totals;
    expect(t.orders).toBe(3);
    expect(t.commission).toBe(145);
    expect(t.deliveryRevenue).toBe(20);
    expect(t.platformFeeRevenue).toBe(10);
    expect(t.promoCost).toBe(50);
    expect(t.netEarnings).toBe(125); // 145 + 20 + 10 − 50
    expect(t.gstPayable).toBe(19.8); // 18 + 1.8, not earnings
    expect(t.amountDue).toBe(144.8); // net + GST
    expect(t.codCollected).toBe(1700);
    expect(res.body.groupedEarnings.map((g) => g.period)).toEqual(['2026-12-20']);

    const prev = await request(app)
      .get('/api/platform-earnings?startDate=2026-12-19&endDate=2026-12-19')
      .set(auth(admin.token))
      .expect(200);
    expect(prev.body.totals).toMatchObject({ orders: 1, commission: 30, netEarnings: 30 });
    expect(prev.body.byArea[0]).toMatchObject({ area: 'No area', orders: 1, commission: 30 });
  });

  it('last month includes its final IST day', async () => {
    const now = new Date();
    const lastDayLate = new Date(istMonthStart(now).getTime() - 60 * 60 * 1000); // 23:00 IST last day of last month
    await makeOrder({
      createdAt: lastDayLate,
      lines: [{ merchant: mA, status: 'delivered', total: 200 }],
      payouts: [{ merchant: mA, commission: 15, cod: 200 }]
    });
    const summary = await earningsSummary(now);
    expect(summary.lastMonth).toMatchObject({ orders: 1, commission: 15 });
    expect(summary.thisMonth.orders).toBe(0);
    expect(summary.allTime.orders).toBe(1);
  });

  it('rejects malformed dates with 400', async () => {
    await request(app).get('/api/platform-earnings?startDate=2026-13-01&endDate=2026-12-01').set(auth(admin.token)).expect(400);
  });
});

describe('admin dashboard', () => {
  it('reports unassigned lines, partner counts and delivered AOV from real data', async () => {
    const now = new Date();
    await makeOrder({
      createdAt: now,
      lines: [{ merchant: mA, status: 'delivered', total: 1000 }, { merchant: null, status: 'pending', total: 200 }],
      payouts: [{ merchant: mA, commission: 60, cod: 1000 }]
    });
    await makeOrder({
      createdAt: now,
      lines: [{ merchant: mB, status: 'delivered', total: 3000 }],
      payouts: [{ merchant: mB, commission: 90, cod: 3000 }]
    });
    await makeOrder({ createdAt: now, lines: [{ merchant: null, status: 'cancelled', total: 500 }], payouts: [] });

    const res = await request(app).get('/api/analytics/admin-dashboard').set(auth(admin.token)).expect(200);
    expect(res.body.summary).toMatchObject({ unassignedItems: 1, unassignedOrders: 1, totalMerchants: 2, approvedMerchants: 2, activeThisWeek: 2, todaysOrders: 2 });
    expect(res.body.insights).toMatchObject({ averageOrderValue: 2000, merchantUtilization: 100 });
    expect(res.body.earnings.today).toMatchObject({ orders: 2, codCollected: 4000, commission: 150 });
    expect(res.body.changes.todaysOrders).toBeNull(); // nothing yesterday to compare with
  });

  it('counts low stock per partner listing size, not per catalogue product', async () => {
    const MerchantProduct = mongoose.model('MerchantProduct');
    const pid = () => new mongoose.Types.ObjectId();
    await MerchantProduct.create([
      { merchantId: mA.merchant._id, productId: pid(), price: 300, stock: 5 },                       // low
      { merchantId: mA.merchant._id, productId: pid(), price: 300, stock: 500 },
      {
        merchantId: mB.merchant._id, productId: pid(), variantPricing: [
          { label: '8mm', price: 50, stock: 3 },                                                      // low
          { label: '10mm', price: 60, stock: 80 }
        ]
      },
      { merchantId: mB.merchant._id, productId: pid(), price: 10, stock: 0, enabled: false }           // disabled
    ]);
    const admin1 = await request(app).get('/api/analytics/admin-dashboard').set(auth(admin.token)).expect(200);
    expect(admin1.body.summary.lowStockItems).toBe(2);
    const merchant = await request(app).get('/api/analytics/merchant-dashboard').set(auth(mB.token)).expect(200);
    expect(merchant.body.summary.lowStockItems).toBe(1);
  });
});

describe('merchant dashboard and analytics', () => {
  it('counts distinct orders, uses its own payout money and compares IST calendar months', async () => {
    const now = new Date();
    // Delivered today: two of A's lines in one order → one order; A keeps cod − owe = 1000 − 60
    await makeOrder({
      createdAt: now,
      lines: [
        { merchant: mA, status: 'delivered', total: 600, deliveredAt: now },
        { merchant: mA, status: 'delivered', total: 400, deliveredAt: now },
        { merchant: mB, status: 'processing', total: 900 }
      ],
      payouts: [{ merchant: mA, commission: 60, cod: 1000 }, { merchant: mB, commission: 50, cod: 900 }]
    });
    await makeOrder({ createdAt: now, lines: [{ merchant: mA, status: 'assigned', total: 200 }], payouts: [{ merchant: mA, commission: 10, cod: 200 }] });
    await makeOrder({ createdAt: now, lines: [{ merchant: mA, status: 'cancelled', total: 300 }], payouts: [] });
    // Unassigned line of a product A doesn't stock → not claimable by A, so not "New Orders Available"
    await makeOrder({ createdAt: now, lines: [{ merchant: null, status: 'pending', total: 250 }], payouts: [] });
    // Delivered on the last day of the previous IST month
    const lastMonthDay = new Date(istMonthStart(now).getTime() - 2 * 60 * 60 * 1000);
    await makeOrder({
      createdAt: lastMonthDay,
      lines: [{ merchant: mA, status: 'delivered', total: 500, deliveredAt: lastMonthDay }],
      payouts: [{ merchant: mA, commission: 20, cod: 500 }]
    });

    const dash = await request(app).get('/api/analytics/merchant-dashboard').set(auth(mA.token)).expect(200);
    expect(dash.body.summary).toMatchObject({
      totalOrders: 4, newOrders: 1, processingOrders: 0, deliveredOrders: 2, successRate: 67, unassignedOrders: 0
    });
    expect(dash.body.today).toMatchObject({ orders: 1, collected: 1000, earnings: 940, dueToPlatform: 60 });
    expect(dash.body.allTime).toMatchObject({ orders: 2, earnings: 1420 });
    expect(dash.body.recentOrders[0].amount).toBeDefined();

    const summary = await request(app).get('/api/analytics/merchant-summary').set(auth(mA.token)).expect(200);
    const { thisMonth, lastMonth, growthRate } = summary.body.insights;
    expect(thisMonth).toMatchObject({ orders: 1, earnings: 940 });
    expect(lastMonth).toMatchObject({ orders: 1, earnings: 480 });
    expect(growthRate).toBe(96); // (940 − 480) / 480
    expect(summary.body.monthly).toHaveLength(6);
    expect(summary.body.summary).toMatchObject({ totalOrders: 4, new: 1, delivered: 2, cancelled: 1 });

    await request(app).get('/api/analytics/merchant-dashboard').set(auth(admin.token)).expect(403);
  });
});

describe('settlement lifecycle', () => {
  const settleWeek = (body) => request(app).post('/api/settlements').set(auth(admin.token))
    .send({ merchantId: mA.merchant._id, from: '2026-12-14', to: '2026-12-20', ...body });

  beforeEach(async () => {
    // In period, delivered: due 100+8 and 50
    await makeOrder({
      createdAt: ist('2026-12-15T10:00'),
      lines: [{ merchant: mA, status: 'delivered', total: 1000, deliveredAt: ist('2026-12-15T12:00') }],
      payouts: [{ merchant: mA, commission: 100, delivery: 8, cod: 1050 }]
    });
    await makeOrder({
      createdAt: ist('2026-12-19T10:00'),
      lines: [{ merchant: mA, status: 'delivered', total: 500, deliveredAt: ist('2026-12-20T23:30') }],
      payouts: [{ merchant: mA, commission: 50, cod: 500 }]
    });
    // Delivered after the period (00:30 IST on 21 Dec) → not in this week
    await makeOrder({
      createdAt: ist('2026-12-20T20:00'),
      lines: [{ merchant: mA, status: 'delivered', total: 300, deliveredAt: ist('2026-12-21T00:30') }],
      payouts: [{ merchant: mA, commission: 30, cod: 300 }]
    });
    // Not delivered → never due
    await makeOrder({
      createdAt: ist('2026-12-16T10:00'),
      lines: [{ merchant: mA, status: 'processing', total: 800 }],
      payouts: [{ merchant: mA, commission: 80, cod: 800 }]
    });
    // Other merchant
    await makeOrder({
      createdAt: ist('2026-12-16T10:00'),
      lines: [{ merchant: mB, status: 'delivered', total: 900, deliveredAt: ist('2026-12-16T12:00') }],
      payouts: [{ merchant: mB, commission: 90, cod: 900 }]
    });
  });

  it('creates once, pays once, and marks payouts settled', async () => {
    const created = await settleWeek().expect(201);
    const s = created.body.settlement;
    expect(s.status).toBe('pending');
    expect(s.lines).toHaveLength(2);
    expect(s.totals).toMatchObject({ orders: 2, codCollected: 1550, commission: 150, platformShares: 8, amountDue: 158, merchantNet: 1392 });

    const inSettlement = await Order.find({ 'merchantPayouts.settlementId': s._id }).lean();
    expect(inSettlement).toHaveLength(2);
    inSettlement.forEach((o) => expect(o.merchantPayouts[0].settlementStatus).toBe('processing'));

    // Same payouts cannot be settled twice
    await settleWeek().expect(400);

    await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(admin.token)).send({}).expect(400);
    const paid = await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(admin.token))
      .send({ upiRef: 'UTR123456' }).expect(200);
    expect(paid.body.settlement.status).toBe('paid');
    await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(admin.token)).send({ upiRef: 'UTR999' }).expect(409);
    await request(app).put(`/api/settlements/${s._id}/cancel`).set(auth(admin.token)).expect(409);

    const settled = await Order.find({ 'merchantPayouts.settlementId': s._id }).lean();
    settled.forEach((o) => {
      expect(o.merchantPayouts[0].settlementStatus).toBe('settled');
      expect(o.merchantPayouts[0].settlementDate).toBeTruthy();
    });

    const summary = await request(app).get('/api/settlements/summary').set(auth(mA.token)).expect(200);
    expect(summary.body.settled.amountDue).toBe(158);
    expect(summary.body.due).toMatchObject({ orders: 1, amountDue: 30 });       // delivered 21 Dec
    expect(summary.body.upcoming).toMatchObject({ orders: 1, amountDue: 80 });  // not delivered
  });

  it('an order copy loaded before a settlement claim cannot overwrite the claim (VersionError)', async () => {
    const [stale] = await Order.find({ 'merchantPayouts.merchantId': mA.merchant._id, orderStatus: 'delivered' })
      .sort({ createdAt: 1 }).limit(1);
    const staleForArraySet = await Order.findById(stale._id);

    const s = (await settleWeek().expect(201)).body.settlement;
    expect(s.lines.map((l) => String(l.orderId))).toContain(String(stale._id));

    // orders.js style save: explicit increment() → version-checked
    stale.increment();
    stale.merchantPayouts[0].settlementStatus = 'pending';
    stale.merchantPayouts[0].settlementId = undefined;
    await expect(stale.save()).rejects.toMatchObject({ name: 'VersionError' });

    // Re-writing the whole payouts array (as a payout recompute does) is version-checked too
    staleForArraySet.merchantPayouts = staleForArraySet.merchantPayouts.map((p) => ({ ...p.toObject(), _id: undefined, settlementStatus: 'pending', settlementId: undefined }));
    await expect(staleForArraySet.save()).rejects.toMatchObject({ name: 'VersionError' });

    const fresh = await Order.findById(stale._id).lean();
    expect(String(fresh.merchantPayouts[0].settlementId)).toBe(String(s._id));
    expect(fresh.merchantPayouts[0].settlementStatus).toBe('processing');

    // Paying bumps the version again: a copy loaded after the claim but before payment is stale too
    const staleAfterPay = await Order.findById(stale._id);
    await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(admin.token)).send({ upiRef: 'UTRRACE1' }).expect(200);
    staleAfterPay.increment();
    staleAfterPay.merchantPayouts[0].netPayout = 1;
    await expect(staleAfterPay.save()).rejects.toMatchObject({ name: 'VersionError' });
    expect((await Order.findById(stale._id).lean()).merchantPayouts[0].settlementStatus).toBe('settled');
  });

  it('cancelling an unpaid settlement releases its payouts', async () => {
    const s = (await settleWeek().expect(201)).body.settlement;
    await request(app).put(`/api/settlements/${s._id}/cancel`).set(auth(admin.token)).send({ reason: 'wrong week' }).expect(200);
    expect((await Settlement.findById(s._id)).status).toBe('cancelled');
    const released = await Order.find({ 'merchantPayouts.merchantId': mA.merchant._id, 'merchantPayouts.settlementStatus': 'pending' }).lean();
    expect(released).toHaveLength(4);
    expect(released.every((o) => !o.merchantPayouts[0].settlementId)).toBe(true);
    await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(admin.token)).send({ upiRef: 'X1' }).expect(409);
    await settleWeek().expect(201);
  });

  it('merchants only see their own settlements and cannot create or pay', async () => {
    const s = (await settleWeek().expect(201)).body.settlement;
    await request(app).get(`/api/settlements/${s._id}`).set(auth(mA.token)).expect(200);
    await request(app).get(`/api/settlements/${s._id}`).set(auth(mB.token)).expect(404);
    expect((await request(app).get('/api/settlements').set(auth(mB.token)).expect(200)).body.settlements).toHaveLength(0);
    // merchantId in the query is ignored for merchants
    const own = await request(app).get(`/api/settlements/summary?merchantId=${mA.merchant._id}`).set(auth(mB.token)).expect(200);
    expect(String(own.body.merchant._id)).toBe(String(mB.merchant._id));
    await request(app).post('/api/settlements').set(auth(mA.token))
      .send({ merchantId: mA.merchant._id, from: '2026-12-14', to: '2026-12-20' }).expect(403);
    await request(app).put(`/api/settlements/${s._id}/pay`).set(auth(mA.token)).send({ upiRef: 'U1' }).expect(403);
    await request(app).get('/api/settlements/dues').set(auth(mA.token)).expect(403);
    await request(app).get('/api/settlements/summary').set(auth(customer.token)).expect(403);
  });

  it('weekly statement lists orders by IST delivery date and the admin dues list per merchant', async () => {
    const st = await request(app).get('/api/settlements/statement?from=2026-12-14&to=2026-12-20').set(auth(mA.token)).expect(200);
    expect(st.body.lines.map((l) => l.commission)).toEqual([100, 50]);
    expect(st.body.unsettled.amountDue).toBe(158);
    expect(st.body.counter).toMatchObject({ deliveredOrders: 3, freeOrdersUsed: 0 });

    const dues = await request(app).get('/api/settlements/dues?to=2026-12-20').set(auth(admin.token)).expect(200);
    const rowA = dues.body.merchants.find((m) => String(m.merchantId) === String(mA.merchant._id));
    const rowB = dues.body.merchants.find((m) => String(m.merchantId) === String(mB.merchant._id));
    expect(rowA.due).toMatchObject({ orders: 2, amountDue: 158 });
    expect(rowA.upcoming).toMatchObject({ orders: 1, amountDue: 80 });
    expect(rowB.due).toMatchObject({ orders: 1, amountDue: 90 });
  });

  it('a negative settlement (Chardeevari owes the partner) needs partner payment details before paying', async () => {
    // Free pilot order with a ₹50 app promo: partner owes 0 commission, platform owes back the promo
    await makeOrder({
      createdAt: ist('2026-12-17T10:00'),
      lines: [{ merchant: mB, status: 'delivered', total: 400, deliveredAt: ist('2026-12-17T12:00') }],
      payouts: [{ merchant: mB, commission: 0, fee: 1.56, promo: 50, cod: 351.56, freeOrder: true }]
    });
    const s = (await request(app).post('/api/settlements').set(auth(admin.token))
      .send({ merchantId: mB.merchant._id, from: '2026-12-14', to: '2026-12-20' }).expect(201)).body.settlement;
    expect(s.totals.amountDue).toBe(41.56); // −48.44 on this order + B's other ₹90 order in the week
    const neg = await makeOrder({
      createdAt: ist('2026-12-22T10:00'),
      lines: [{ merchant: mB, status: 'delivered', total: 400, deliveredAt: ist('2026-12-22T12:00') }],
      payouts: [{ merchant: mB, commission: 0, promo: 50, cod: 350, freeOrder: true }]
    });
    expect(neg).toBeTruthy();
    const owed = (await request(app).post('/api/settlements').set(auth(admin.token))
      .send({ merchantId: mB.merchant._id, from: '2026-12-21', to: '2026-12-27' }).expect(201)).body.settlement;
    expect(owed.totals.amountDue).toBe(-50);
    await request(app).put(`/api/settlements/${owed._id}/pay`).set(auth(admin.token)).send({ upiRef: 'UTRNEG1' }).expect(400);
    const list = await request(app).get('/api/settlements?status=pending').set(auth(admin.token)).expect(200);
    expect(list.body.settlements.find((x) => x._id === owed._id).payee).toMatchObject({ upiId: '' });
    await request(app).put(`/api/settlements/merchants/${mB.merchant._id}/payment-details`).set(auth(admin.token))
      .send({ upiId: 'partner.b@okicici', payoutUpiName: 'Partner B' }).expect(200);
    const paid = await request(app).put(`/api/settlements/${owed._id}/pay`).set(auth(admin.token)).send({ upiRef: 'UTRNEG1' }).expect(200);
    expect(paid.body.settlement.status).toBe('paid');
  });

  it('stores merchant UPI details with validation', async () => {
    await request(app).put('/api/settlements/payment-details').set(auth(mA.token))
      .send({ upiId: 'not a upi' }).expect(400);
    const ok = await request(app).put('/api/settlements/payment-details').set(auth(mA.token))
      .send({ upiId: 'partner.a@okaxis', payoutUpiName: 'Partner A' }).expect(200);
    expect(ok.body.paymentDetails.upiId).toBe('partner.a@okaxis');
    // Not exposed by default queries
    const plain = await mongoose.model('Merchant').findById(mA.merchant._id).lean();
    expect(plain.upiId).toBeUndefined();
  });
});
