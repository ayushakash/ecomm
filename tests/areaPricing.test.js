/**
 * Ranchi areas: area-wise prices (override per area, default = All Ranchi), area resolution,
 * partner seats/waitlist on signup, and routing new orders to the area partner.
 */

const mongoose = require('mongoose');
const request = require('supertest');
const app = require('../server');
const Area = require('../models/Area');
const User = require('../models/User');
const OTP = require('../models/OTP');
const Order = require('../models/Order');
const Merchant = require('../models/Merchant');
const Category = require('../models/Category');
const MerchantProduct = require('../models/MerchantProduct');
const { seedAreas } = require('../scripts/seedAreas');
const {
  setGSTMode, createCustomer, createMerchant: createAnyMerchant, createNonVariantProduct, createVariantProduct, generateToken,
} = require('./helpers/fixtures');

// Ranchi partners: a merchant without an area counts as citywide only in Ranchi
const createMerchant = (overrides = {}) => createAnyMerchant({ city: 'Ranchi', ...overrides });

let areas;
beforeEach(async () => {
  await seedAreas();
  areas = Object.fromEntries((await Area.find().lean()).map(a => [a.name, a]));
});

const adminToken = async () => {
  const admin = await User.create({ name: 'Admin', phone: `90000${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`, role: 'admin', isVerified: true });
  return generateToken(admin._id, 'admin');
};

const cartTotals = async (customer, items, extra = {}) => (await request(app)
  .post('/api/orders/calculate-cart-totals')
  .set('Authorization', `Bearer ${customer.token}`)
  // A client areaId is only a browsing estimate (no address yet); with an address the address decides
  .send({ items, ...(extra.areaId ? {} : { addressId: customer.address._id }), ...extra })
  .expect(200)).body;

const listPrice = async (productId, query = {}) => {
  const res = await request(app).get('/api/products').query(query).expect(200);
  return res.body.products.find(p => p._id === String(productId));
};

describe('Area-wise prices', () => {
  it('no areaId ⇒ the same prices as before on list, detail and cart totals, even with area prices set', async () => {
    await setGSTMode('exclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });

    const before = {
      list: (await listPrice(product._id)).price,
      detail: (await request(app).get(`/api/products/${product._id}`).expect(200)).body.price,
      cart: (await cartTotals(customer, [{ productId: product._id, quantity: 3 }])),
    };
    expect(before.list).toBe(600);
    expect(before.detail).toBe(600);

    product.areaPricing = [{ areaId: areas.Kokar._id, price: 550 }];
    await product.save();

    expect((await listPrice(product._id)).price).toBe(before.list);
    expect((await request(app).get(`/api/products/${product._id}`).expect(200)).body.price).toBe(before.detail);
    const after = await cartTotals(customer, [{ productId: product._id, quantity: 3 }]);
    expect(after.items).toEqual(before.cart.items);
    expect(after.subtotal).toBe(before.cart.subtotal);
    expect(after.totalAmount).toBe(before.cart.totalAmount);
  });

  it('uses the area price for that area only; another area or an unknown areaId gets the default', async () => {
    await setGSTMode('exclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });
    product.areaPricing = [{ areaId: areas.Kokar._id, price: 550 }];
    await product.save();

    expect((await listPrice(product._id, { areaId: String(areas.Kokar._id) })).price).toBe(550);
    expect((await listPrice(product._id, { areaId: String(areas.Hatia._id) })).price).toBe(600);
    expect((await listPrice(product._id, { areaId: new mongoose.Types.ObjectId().toString() })).price).toBe(600);
    expect((await listPrice(product._id, { areaId: 'not-an-id' })).price).toBe(600);

    const detail = (await request(app).get(`/api/products/${product._id}`).query({ areaId: String(areas.Kokar._id) }).expect(200)).body;
    expect(detail.price).toBe(550);

    const kokar = await cartTotals(customer, [{ productId: product._id, quantity: 2 }], { areaId: areas.Kokar._id });
    expect(kokar.items[0].unitPrice).toBe(550);
    expect(kokar.subtotal).toBe(1100);
    const hatia = await cartTotals(customer, [{ productId: product._id, quantity: 2 }], { areaId: areas.Hatia._id });
    expect(hatia.items[0].unitPrice).toBe(600);

    // An inactive area does not apply its price
    await Area.updateOne({ _id: areas.Kokar._id }, { isActive: false });
    expect((await listPrice(product._id, { areaId: String(areas.Kokar._id) })).price).toBe(600);
  });

  it('variant area prices apply per size; a size without an area price keeps its default price', async () => {
    await setGSTMode('inclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { product } = await createVariantProduct({ merchantId: merchant._id });
    product.areaPricing = [{ areaId: areas.Kokar._id, variantPrices: [{ label: '8mm', price: 230 }] }];
    await product.save();

    const detail = (await request(app).get(`/api/products/${product._id}`).query({ areaId: String(areas.Kokar._id) }).expect(200)).body;
    // Shown sizes carry GST in inclusive mode, like the cart line (230 → 271.40, 350 → 413)
    expect(detail.variants.map(v => [v.label, v.price])).toEqual([['8mm', 271.4], ['10mm', 413]]);
    const listed = await listPrice(product._id, { areaId: String(areas.Kokar._id) });
    expect(listed.variants.map(v => v.price)).toEqual([271.4, 413]);
    const plain = (await request(app).get(`/api/products/${product._id}`).expect(200)).body;
    expect(plain.variants.map(v => v.price)).toEqual([295, 413]);

    const totals = await cartTotals(customer, [
      { productId: product._id, variantLabel: '8mm', quantity: 1 },
      { productId: product._id, variantLabel: '10mm', quantity: 1 },
    ], { areaId: areas.Kokar._id });
    // Inclusive display: 230 → 271.40, 10mm default 350 → 413
    expect(totals.items.map(i => i.unitPrice)).toEqual([271.4, 413]);
  });

  describe('bulk tiers on top of the area price', () => {
    it.each([
      ['flat', [{ minQty: 10, discountPerUnit: 50 }], 500],
      ['percent', [{ minQty: 10, discountPercent: 10 }], 495],
    ])('%s', async (bulkMode, bulkTiers, bulkPrice) => {
      await setGSTMode('exclusive');
      const customer = await createCustomer();
      const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
      const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });
      Object.assign(product, { bulkMode, bulkTiers, areaPricing: [{ areaId: areas.Kokar._id, price: 550 }] });
      await product.save();

      const below = await cartTotals(customer, [{ productId: product._id, quantity: 9 }], { areaId: areas.Kokar._id });
      expect(below.items[0].unitPrice).toBe(550);
      const bulk = await cartTotals(customer, [{ productId: product._id, quantity: 10 }], { areaId: areas.Kokar._id });
      expect(bulk.items[0].unitPrice).toBe(bulkPrice);
      expect(bulk.items[0].bulkDiscountPerUnit).toBe(550 - bulkPrice);
    });

    it('perSize: bulk size prices stay absolute (below the area price), never above it', async () => {
      await setGSTMode('exclusive');
      const customer = await createCustomer();
      const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
      const { product } = await createVariantProduct({ merchantId: merchant._id });
      Object.assign(product, {
        bulkMode: 'perSize',
        bulkTiers: [{ minQty: 50, variantPrices: [{ label: '8mm', price: 220 }, { label: '10mm', price: 320 }] }],
        areaPricing: [{ areaId: areas.Kokar._id, variantPrices: [{ label: '8mm', price: 230 }, { label: '10mm', price: 300 }] }],
      });
      await product.save();

      const totals = await cartTotals(customer, [
        { productId: product._id, variantLabel: '8mm', quantity: 30 },
        { productId: product._id, variantLabel: '10mm', quantity: 30 },
      ], { areaId: areas.Kokar._id });
      expect(totals.items.map(i => i.unitPrice)).toEqual([220, 300]);
      expect(totals.items.map(i => i.bulkDiscountPerUnit)).toEqual([10, 0]);
    });
  });

  it('derives the area from addressId (address.areaId), over a different areaId in the body', async () => {
    await setGSTMode('exclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600 });
    product.areaPricing = [{ areaId: areas.Kokar._id, price: 550 }, { areaId: areas.Hatia._id, price: 580 }];
    await product.save();
    customer.address.areaId = areas.Kokar._id;
    await customer.address.save();

    const totals = await cartTotals(customer, [{ productId: product._id, quantity: 1 }]);
    expect(totals.items[0].unitPrice).toBe(550);
    const withBody = await cartTotals(customer, [{ productId: product._id, quantity: 1 }], { areaId: areas.Hatia._id, addressId: customer.address._id });
    expect(withBody.items[0].unitPrice).toBe(550);

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        items: [{ productId: product._id, quantity: 2 }],
        addressId: customer.address._id,
        customerPhone: customer.user.phone,
        customerAddress: 'Test Street, Kokar',
        customerArea: 'Kokar',
        paymentMethod: 'cod',
      })
      .expect(201);
    expect(res.body.order.items[0].unitPrice).toBe(550);
    expect(res.body.order.subtotal).toBe(1100);
  });

  it('admin saves area prices; unknown area or a size the product lacks → 400', async () => {
    await setGSTMode('exclusive');
    const token = await adminToken();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { product } = await createVariantProduct({ merchantId: merchant._id });
    const put = (body) => request(app).put(`/api/products/${product._id}`).set('Authorization', `Bearer ${token}`).send(body);

    await put({ areaPricing: [{ areaId: String(areas.Kokar._id), variantPrices: [{ label: '8mm', price: '240' }] }] }).expect(200);
    const saved = (await request(app).get(`/api/products/${product._id}`).expect(200)).body;
    expect(saved.areaPricing).toEqual([{ areaId: String(areas.Kokar._id), variantPrices: [{ label: '8mm', price: 240 }], isAvailable: true }]);

    expect((await put({ areaPricing: [{ areaId: new mongoose.Types.ObjectId().toString(), price: 100 }] })).status).toBe(400);
    expect((await put({ areaPricing: [{ areaId: 'kokar', price: 100 }] })).status).toBe(400);
    expect((await put({ areaPricing: [{ areaId: String(areas.Kokar._id), variantPrices: [{ label: '16mm', price: 1 }] }] })).status).toBe(400);
    expect((await put({ areaPricing: [{ areaId: String(areas.Kokar._id), price: 1 }, { areaId: String(areas.Kokar._id), price: 2 }] })).status).toBe(400);
    expect((await put({ areaPricing: [{ areaId: String(areas.Kokar._id), price: -5 }] })).status).toBe(400);
  });
});

describe('Areas API', () => {
  it('lists active areas grouped zone-first', async () => {
    await Area.updateOne({ name: 'Sanga' }, { isActive: false });
    const res = await request(app).get('/api/areas').expect(200);
    expect(res.body.areas).toHaveLength(24);
    expect(res.body.areas[0]).toMatchObject({ name: 'Kadru', zone: 'Central' });
    expect(res.body.areas.map(a => a.zone).at(-1)).toBe('Outskirts');
    expect(Object.keys(res.body.areas[0]).sort()).toEqual(['_id', 'center', 'name', 'pincodes', 'radiusKm', 'zone']);
  });

  it('resolves by lat/lng, by pincode, and null when far and unknown', async () => {
    const resolve = async (query) => (await request(app).get('/api/areas/resolve').query(query).expect(200)).body.area;
    expect((await resolve({ lat: 23.3805, lng: 85.3545 })).name).toBe('Kokar');
    expect((await resolve({ lat: 23.309, lng: 85.294 })).name).toBe('Hatia');
    expect((await resolve({ pincode: '834010' })).name).toBe('Namkum');
    // Far coordinates fall back to the pincode
    expect((await resolve({ lat: 12.86, lng: 77.61, pincode: '834003' })).name).toBe('Hatia');
    expect(await resolve({ lat: 12.86, lng: 77.61 })).toBeNull();
    expect(await resolve({ pincode: '560076' })).toBeNull();
    expect(await resolve({})).toBeNull();
  });

  it('admin CRUD', async () => {
    const token = await adminToken();
    const created = await request(app).post('/api/areas').set('Authorization', `Bearer ${token}`)
      .send({ name: 'Bundu', zone: 'Outskirts', center: { lat: 23.17, lng: 85.59 }, radiusKm: 5, pincodes: ['835204'] })
      .expect(201);
    expect(created.body.area).toMatchObject({ name: 'Bundu', cityName: 'Ranchi', isActive: true });
    await request(app).post('/api/areas').set('Authorization', `Bearer ${token}`).send({ name: 'Bundu', zone: 'East' }).expect(400);
    await request(app).post('/api/areas').set('Authorization', `Bearer ${token}`).send({ name: 'X', zone: 'Middle' }).expect(400);
    await request(app).put(`/api/areas/${created.body.area._id}`).set('Authorization', `Bearer ${token}`)
      .send({ isActive: false }).expect(200);
    const all = await request(app).get('/api/areas').query({ all: 'true' }).set('Authorization', `Bearer ${token}`).expect(200);
    expect(all.body.areas.find(a => a.name === 'Bundu').isActive).toBe(false);
    await request(app).post('/api/areas').send({ name: 'Y', zone: 'East' }).expect(401);
  });
});

describe('Partner signup with an area', () => {
  const register = async (overrides = {}) => {
    const phone = overrides.contactPhone || `7${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    await OTP.create({ phone, otp: '1234', purpose: 'registration', sentVia: 'sms', expiresAt: new Date(Date.now() + 600000) });
    return request(app).post('/api/auth/register-merchant').send({
      contactName: 'Ravi Kumar',
      contactPhone: phone,
      contactEmail: `${phone}@example.com`,
      name: 'Ravi Traders',
      businessType: 'Building Materials',
      address: 'Main Road',
      city: 'Ranchi',
      state: 'Jharkhand',
      pincode: '834001',
      latitude: 23.38,
      longitude: 85.354,
      otp: '1234',
      ...overrides,
    });
  };

  const expectCreated = async (overrides) => {
    const res = await register(overrides);
    expect(res.status).toBe(201);
    return res;
  };

  it('saves area + groups; a taken seat still registers, flagged waitlist', async () => {
    const seats = async () => (await request(app).get(`/api/areas/${areas.Kokar._id}/seats`).expect(200)).body.seats;
    expect(await seats()).toEqual({ cement_tmt: { taken: false }, sand_gitti_bricks: { taken: false } });

    const first = await expectCreated({ areaId: String(areas.Kokar._id), materialGroups: ['cement_tmt'] });
    expect(first.body.user).toMatchObject({ area: 'Kokar', areaId: String(areas.Kokar._id), materialGroups: ['cement_tmt'], waitlist: false, activeStatus: 'pending' });
    // Pending partners do not hold the seat
    expect((await seats()).cement_tmt.taken).toBe(false);

    await Merchant.updateOne({ _id: first.body.user._id }, { activeStatus: 'approved' });
    expect(await seats()).toEqual({ cement_tmt: { taken: true }, sand_gitti_bricks: { taken: false } });

    const second = await expectCreated({ areaId: String(areas.Kokar._id), materialGroups: ['cement_tmt'] });
    expect(second.body.user.waitlist).toBe(true);
    expect(second.body.merchant.waitlist).toBe(true);
    const sand = await expectCreated({ areaId: String(areas.Kokar._id), materialGroups: ['sand_gitti_bricks'] });
    expect(sand.body.user.waitlist).toBe(false);
    // Another area's seat is free
    const hatia = await expectCreated({ areaId: String(areas.Hatia._id), materialGroups: ['cement_tmt'] });
    expect(hatia.body.user.waitlist).toBe(false);
  });

  it('works without an area as before; unknown area or group → 400', async () => {
    const legacy = await expectCreated({ area: 'Lalpur' });
    expect(legacy.body.user.area).toBe('Lalpur');
    expect(legacy.body.user.areaId).toBeUndefined();
    expect((await register({})).status).toBe(400); // no area and no areaId
    expect((await register({ areaId: new mongoose.Types.ObjectId().toString() })).status).toBe(400);
    expect((await register({ areaId: String(areas.Kokar._id), materialGroups: ['paint'] })).status).toBe(400);
    expect((await request(app).get(`/api/areas/${new mongoose.Types.ObjectId()}/seats`)).status).toBe(404);
  });
});

describe('Order routing to the area partner', () => {
  const cementProduct = async (merchantId, { stock = 100 } = {}) => {
    const { product, merchantProduct } = await createNonVariantProduct({ merchantId, adminPrice: 600, merchantPrice: 500 });
    const cement = await Category.create({ name: 'Cement', slug: 'cement' });
    product.category = cement._id;
    await product.save();
    merchantProduct.stock = stock;
    await merchantProduct.save();
    return product;
  };
  const stockFor = (merchantId, productId, stock = 100) =>
    MerchantProduct.create({ merchantId, productId, price: 500, stock, enabled: true, variantPricing: [] });
  const partner = (areaName, extra = {}) => createMerchant({ areaId: areas[areaName]._id, ...extra }).then(r => r.merchant);

  const placeOrder = async (customer, productId, quantity = 5) => {
    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        items: [{ productId, quantity }],
        addressId: customer.address._id,
        customerPhone: customer.user.phone,
        customerAddress: 'Test Street',
        customerArea: 'Kokar',
        paymentMethod: 'cod',
      })
      .expect(201);
    return Order.findById(res.body.order._id).lean();
  };
  const customerIn = async (areaName) => {
    const customer = await createCustomer();
    if (areaName) {
      customer.address.areaId = areas[areaName]._id;
      await customer.address.save();
    }
    return customer;
  };

  beforeEach(() => setGSTMode('exclusive'));

  it('assigns the item to the partner of the order area', async () => {
    const kokar = await partner('Kokar', { materialGroups: ['cement_tmt'] });
    const namkum = await partner('Namkum');
    const product = await cementProduct(kokar._id);
    await stockFor(namkum._id, product._id);

    const order = await placeOrder(await customerIn('Kokar'), product._id);
    expect(order.items[0]).toMatchObject({ routing: 'area', itemStatus: 'assigned' });
    expect(String(order.items[0].assignedMerchantId)).toBe(String(kokar._id));
    expect(order.merchantPayouts.map(p => String(p.merchantId))).toEqual([String(kokar._id)]);
    expect((await MerchantProduct.findOne({ merchantId: kokar._id, productId: product._id })).stock).toBe(95);
  });

  it('falls back to a same-zone partner when the area partner lacks stock', async () => {
    const kokar = await partner('Kokar');
    const namkum = await partner('Namkum');
    const product = await cementProduct(kokar._id, { stock: 2 });
    await stockFor(namkum._id, product._id);

    const order = await placeOrder(await customerIn('Kokar'), product._id, 5);
    expect(order.items[0].routing).toBe('zone');
    expect(String(order.items[0].assignedMerchantId)).toBe(String(namkum._id));
  });

  it('leaves the item unassigned (claim pool) when only a citywide merchant without an area stocks it in the zone', async () => {
    const hatia = await partner('Hatia'); // South/West, not East
    const { merchant: citywide } = await createMerchant({ city: 'Ranchi' }); // legacy citywide Ranchi partner, no areaId
    const product = await cementProduct(hatia._id);
    await stockFor(citywide._id, product._id);

    const order = await placeOrder(await customerIn('Kokar'), product._id);
    expect(order.items[0]).toMatchObject({ routing: 'unassigned', itemStatus: 'pending', assignedMerchantId: null });
  });

  it('skips partners whose material groups do not cover the item, and waitlisted or pending partners', async () => {
    const sandOnly = await partner('Kokar', { materialGroups: ['sand_gitti_bricks'] });
    const waitlisted = await partner('Kokar', { waitlist: true });
    const pending = await partner('Kokar', { activeStatus: 'pending' });
    const zoneCement = await partner('Lowadih / Samlong', { materialGroups: ['cement_tmt', 'sand_gitti_bricks'] });
    const product = await cementProduct(sandOnly._id);
    await stockFor(waitlisted._id, product._id);
    await stockFor(pending._id, product._id);
    await stockFor(zoneCement._id, product._id);

    const order = await placeOrder(await customerIn('Kokar'), product._id);
    expect(order.items[0].routing).toBe('zone');
    expect(String(order.items[0].assignedMerchantId)).toBe(String(zoneCement._id));
  });

  it('no area ⇒ unassigned, exactly as before areas', async () => {
    const kokar = await partner('Kokar');
    const product = await cementProduct(kokar._id);

    const order = await placeOrder(await customerIn(null), product._id);
    expect(order.items[0]).toMatchObject({ routing: 'unassigned', itemStatus: 'pending', assignedMerchantId: null });
    expect(order.orderStatus).not.toBe('assigned');
    expect((await MerchantProduct.findOne({ merchantId: kokar._id, productId: product._id })).stock).toBe(100);
  });
});

describe('Area-wise availability', () => {
  const cementFor = async (merchantId) => {
    const { product } = await createNonVariantProduct({ merchantId, adminPrice: 600 });
    let cement = await Category.findOne({ name: 'Cement' });
    if (!cement) cement = await Category.create({ name: 'Cement', slug: 'cement' });
    product.category = cement._id;
    await product.save();
    return product;
  };
  const listIds = async (query = {}) => {
    const res = await request(app).get('/api/products').query(query).expect(200);
    return { ids: res.body.products.map(p => p._id), total: res.body.totalProducts };
  };
  const detail = (productId, areaName) => request(app).get(`/api/products/${productId}`)
    .query(areaName ? { areaId: String(areas[areaName]._id) } : {});
  const area = (name) => ({ areaId: String(areas[name]._id) });

  beforeEach(() => setGSTMode('exclusive'));

  it('citywide (no-area) merchant stock shows everywhere; isAvailable:false hides it in that area only', async () => {
    const customer = await createCustomer();
    const { merchant } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const product = await cementFor(merchant._id);
    const other = await cementFor(merchant._id);

    expect((await listIds(area('Hatia'))).ids.sort()).toEqual([String(product._id), String(other._id)].sort());

    product.areaPricing = [{ areaId: areas.Kokar._id, price: 550, isAvailable: false }];
    await product.save();

    const kokar = await listIds(area('Kokar'));
    expect(kokar).toEqual({ ids: [String(other._id)], total: 1 });
    expect((await listIds(area('Hatia'))).total).toBe(2);
    expect((await listIds()).total).toBe(2);

    const res = await detail(product._id, 'Kokar').expect(404);
    expect(res.body).toMatchObject({ message: 'Not available in your area', notInArea: true });
    await detail(product._id, 'Hatia').expect(200);
    await detail(product._id).expect(200);

    const totals = await request(app).post('/api/orders/calculate-cart-totals')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ items: [{ productId: product._id, quantity: 1 }], ...area('Kokar') })
      .expect(400);
    expect(totals.body).toMatchObject({ notInArea: true, message: `${product.name} is not available in your delivery area` });
    await cartTotals(customer, [{ productId: product._id, quantity: 1 }], area('Hatia'));
  });

  it('area partner stock shows in its zone only; waitlisted or wrong-group partners do not count', async () => {
    const { merchant: kokar } = await createMerchant({ areaId: areas.Kokar._id, materialGroups: ['cement_tmt'] });
    const product = await cementFor(kokar._id);

    expect((await listIds(area('Kokar'))).ids).toEqual([String(product._id)]);
    expect((await listIds(area('Namkum'))).ids).toEqual([String(product._id)]); // same zone (East)
    expect(await listIds(area('Hatia'))).toEqual({ ids: [], total: 0 }); // South/West
    expect((await listIds()).ids).toEqual([String(product._id)]);
    expect((await detail(product._id, 'Hatia').expect(404)).body.notInArea).toBe(true);
    await detail(product._id, 'Kokar').expect(200);

    await Merchant.updateOne({ _id: kokar._id }, { waitlist: true });
    expect((await listIds(area('Kokar'))).total).toBe(0);
    await Merchant.updateOne({ _id: kokar._id }, { waitlist: false, materialGroups: ['sand_gitti_bricks'] });
    expect((await listIds(area('Kokar'))).total).toBe(0);
    expect((await listIds()).total).toBe(1); // no area ⇒ as before
  });

  it('rejects an order line not available in the delivery address area', async () => {
    const { merchant } = await createMerchant({ areaId: areas.Kokar._id });
    const product = await cementFor(merchant._id);
    const customer = await createCustomer();
    customer.address.areaId = areas.Hatia._id;
    await customer.address.save();

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        items: [{ productId: product._id, quantity: 1 }],
        addressId: customer.address._id,
        customerPhone: customer.user.phone,
        customerAddress: 'Test Street, Hatia',
        customerArea: 'Hatia',
        paymentMethod: 'cod',
      })
      .expect(400);
    expect(res.body).toMatchObject({ notInArea: true });
    expect(await Order.countDocuments()).toBe(0);
  });

  it('pages and counts only area-available products', async () => {
    const { merchant: citywide } = await createMerchant({ city: 'Ranchi' }); // citywide Ranchi partner (no areaId)
    const { merchant: hatia } = await createMerchant({ areaId: areas.Hatia._id });
    for (let i = 0; i < 3; i++) await cementFor(citywide._id);
    for (let i = 0; i < 3; i++) await cementFor(hatia._id);

    const page1 = await listIds({ ...area('Kokar'), limit: 2, page: 1 });
    const page2 = await listIds({ ...area('Kokar'), limit: 2, page: 2 });
    expect(page1.total).toBe(3);
    expect(page1.ids).toHaveLength(2);
    expect(page2.ids).toHaveLength(1);
    expect((await listIds({ limit: 2 })).total).toBe(6);
  });
});
