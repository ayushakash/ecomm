/**
 * Bulk pricing tiers: once the combined cart qty of a product (all sizes) reaches a tier's minQty,
 * the tier prices each unit by the product's bulkMode — flat ₹ off, % off, or a price per size.
 */

const request = require('supertest');
const app = require('../server');
const User = require('../models/User');
const Order = require('../models/Order');
const { applyBulkTier } = require('../utils/pricingUtils');
const {
  setGSTMode, createCustomer, createMerchant, createNonVariantProduct, createVariantProduct, generateToken,
} = require('./helpers/fixtures');

describe('applyBulkTier', () => {
  const product = { bulkTiers: [{ minQty: 10, discountPerUnit: 5 }, { minQty: 50, discountPerUnit: 12 }] };

  it.each([
    ['below the first tier', 9, 330, null],
    ['exactly on a tier boundary', 10, 325, 10],
    ['between tiers', 49, 325, 10],
    ['at the highest tier', 50, 318, 50],
    ['above the highest tier', 500, 318, 50],
  ])('flat: %s', (_label, qty, unitPrice, minQty) => {
    expect(applyBulkTier(product, 330, qty)).toEqual({
      unitPrice,
      tier: minQty ? { minQty } : null,
      discountPerUnit: 330 - unitPrice,
    });
  });

  it('picks the highest matching tier even when tiers are unsorted', () => {
    const unsorted = { bulkTiers: [{ minQty: 50, discountPerUnit: 12 }, { minQty: 10, discountPerUnit: 5 }] };
    expect(applyBulkTier(unsorted, 330, 60).unitPrice).toBe(318);
  });

  it('returns the price unchanged when there are no tiers', () => {
    expect(applyBulkTier({ bulkTiers: [] }, 330, 1000)).toEqual({ unitPrice: 330, tier: null, discountPerUnit: 0 });
    expect(applyBulkTier({}, 330, 1000)).toEqual({ unitPrice: 330, tier: null, discountPerUnit: 0 });
  });

  it('never makes the line free when the discount exceeds the price (floor ₹0.01)', () => {
    const big = { bulkTiers: [{ minQty: 2, discountPerUnit: 500 }] };
    expect(applyBulkTier(big, 330, 5)).toEqual({ unitPrice: 0.01, tier: { minQty: 2 }, discountPerUnit: 329.99 });
  });

  it('percent: rounds the bulk price to paise', () => {
    const pct = { bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: 7.5 }] };
    expect(applyBulkTier(pct, 333, 10)).toEqual({ unitPrice: 308.03, tier: { minQty: 10 }, discountPerUnit: 24.97 });
    expect(applyBulkTier(pct, 199.99, 9).unitPrice).toBe(199.99);
    const zero = { bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: 0 }] };
    expect(applyBulkTier(zero, 333, 10)).toEqual({ unitPrice: 333, tier: null, discountPerUnit: 0 });
  });

  describe('perSize', () => {
    const perSize = {
      bulkMode: 'perSize',
      bulkTiers: [{ minQty: 50, variantPrices: [{ label: '8mm', price: 220 }, { label: '12mm', price: 450 }] }],
    };

    it('uses the size price when it is below the normal price', () => {
      expect(applyBulkTier(perSize, 250, 60, '8mm')).toEqual({ unitPrice: 220, tier: { minQty: 50 }, discountPerUnit: 30 });
    });

    it('keeps the normal price for a size without an entry, without a label, or priced above normal', () => {
      expect(applyBulkTier(perSize, 350, 60, '10mm')).toEqual({ unitPrice: 350, tier: null, discountPerUnit: 0 });
      expect(applyBulkTier(perSize, 350, 60)).toEqual({ unitPrice: 350, tier: null, discountPerUnit: 0 });
      expect(applyBulkTier(perSize, 400, 60, '12mm')).toEqual({ unitPrice: 400, tier: null, discountPerUnit: 0 });
    });

    it('converts the size price to the caller’s price basis', () => {
      const withGst = (p) => Math.round(p * 1.18 * 100) / 100;
      expect(applyBulkTier(perSize, 295, 60, '8mm', withGst).unitPrice).toBe(259.6);
    });
  });
});

describe('Bulk tiers in order pricing', () => {
  it('non-variant: cart totals and placed order use the bulk unit price', async () => {
    await setGSTMode('exclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id, adminPrice: 600, merchantPrice: 500 });
    product.bulkTiers = [{ minQty: 50, discountPerUnit: 100 }, { minQty: 10, discountPerUnit: 50 }];
    await product.save();

    const totals = async (quantity) => (await request(app)
      .post('/api/orders/calculate-cart-totals')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ items: [{ productId: product._id, quantity }], addressId: customer.address._id })
      .expect(200)).body;

    const small = await totals(9);
    expect(small.items[0].unitPrice).toBe(600);
    expect(small.items[0].bulkDiscountPerUnit).toBe(0);

    const bulk = await totals(10);
    expect(bulk.items[0].unitPrice).toBe(550);
    expect(bulk.items[0].bulkDiscountPerUnit).toBe(50);
    expect(bulk.subtotal).toBe(5500);

    const res = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({
        items: [{ productId: product._id, quantity: 50 }],
        addressId: customer.address._id,
        customerPhone: customer.user.phone,
        customerAddress: 'Test Street, Beguru',
        customerArea: 'Beguru',
        paymentMethod: 'cod',
      })
      .expect(201);
    const item = res.body.order.items[0];
    expect(item.unitPrice).toBe(500);
    expect(item.totalPrice).toBe(25000);
    expect(item.bulkDiscountPerUnit).toBe(100);
    const saved = await Order.findById(res.body.order._id).lean();
    expect(saved.items[0].merchantUnitPrice).toBeLessThanOrEqual(500);
    expect(saved.items[0].bulkDiscountPerUnit).toBe(100);
    expect(res.body.order.subtotal).toBe(25000);
  });

  it('variant (GST inclusive mode): the flat ₹ off comes off before GST', async () => {
    await setGSTMode('inclusive');
    const customer = await createCustomer();
    const { merchant } = await createMerchant();
    const { product } = await createVariantProduct({ merchantId: merchant._id });
    product.bulkTiers = [{ minQty: 20, discountPerUnit: 15 }];
    await product.save();

    const res = await request(app)
      .post('/api/orders/calculate-cart-totals')
      .set('Authorization', `Bearer ${customer.token}`)
      .send({ items: [{ productId: product._id, quantity: 20, variantLabel: '8mm' }], addressId: customer.address._id })
      .expect(200);
    // 8mm: (₹250 − ₹15) + 18% GST = ₹277.30 at 20+ (same goods value as exclusive mode)
    expect(res.body.items[0].unitPrice).toBe(277.3);
    expect(res.body.items[0].bulkDiscountPerUnit).toBe(17.7);
    expect(res.body.subtotal).toBe(5546);
  });

  describe('combined quantity across sizes', () => {
    const sizes = [
      { label: '8mm', adminPrice: 250, merchantPrice: 200, stock: 500 },
      { label: '12mm', adminPrice: 400, merchantPrice: 320, stock: 500 },
    ];

    it.each([
      ['flat', [{ minQty: 50, discountPerUnit: 20 }], [230, 380]],
      ['percent', [{ minQty: 50, discountPercent: 10 }], [225, 360]],
      ['perSize', [{ minQty: 50, variantPrices: [{ label: '8mm', price: 220 }, { label: '12mm', price: 370 }] }], [220, 370]],
    ])('%s: 30×8mm + 30×12mm reach the 50+ tier on both lines', async (bulkMode, bulkTiers, [p8, p12]) => {
      await setGSTMode('exclusive');
      const customer = await createCustomer();
      const { merchant } = await createMerchant();
      const { product } = await createVariantProduct({ merchantId: merchant._id, variants: sizes });
      product.bulkMode = bulkMode;
      product.bulkTiers = bulkTiers;
      await product.save();

      const totals = async (items) => (await request(app)
        .post('/api/orders/calculate-cart-totals')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({ items: items.map(i => ({ productId: product._id, ...i })), addressId: customer.address._id })
        .expect(200)).body;

      const both = await totals([{ variantLabel: '8mm', quantity: 30 }, { variantLabel: '12mm', quantity: 30 }]);
      expect(both.items.map(i => i.unitPrice)).toEqual([p8, p12]);
      expect(both.items.map(i => i.bulkDiscountPerUnit)).toEqual([250 - p8, 400 - p12]);
      expect(both.subtotal).toBe(30 * p8 + 30 * p12);

      const one = await totals([{ variantLabel: '8mm', quantity: 30 }]);
      expect(one.items[0].unitPrice).toBe(250);
      expect(one.items[0].bulkDiscountPerUnit).toBe(0);
    });

    it('perSize: placed order stores the size price; a size without an entry keeps its price', async () => {
      await setGSTMode('inclusive');
      const customer = await createCustomer();
      const { merchant } = await createMerchant();
      const { product } = await createVariantProduct({ merchantId: merchant._id, variants: sizes });
      product.bulkMode = 'perSize';
      product.bulkTiers = [{ minQty: 50, variantPrices: [{ label: '8mm', price: 220 }] }];
      await product.save();

      const res = await request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${customer.token}`)
        .send({
          items: [
            { productId: product._id, variantLabel: '8mm', quantity: 30 },
            { productId: product._id, variantLabel: '12mm', quantity: 30 },
          ],
          addressId: customer.address._id,
          customerPhone: customer.user.phone,
          customerAddress: 'Test Street, Beguru',
          customerArea: 'Beguru',
          paymentMethod: 'cod',
        })
        .expect(201);
      // Inclusive display: 8mm ₹250 → ₹295 shown, bulk ₹220 → ₹259.60; 12mm ₹400 → ₹472, no entry
      const [i8, i12] = res.body.order.items;
      expect(i8.unitPrice).toBe(259.6);
      expect(i8.bulkDiscountPerUnit).toBe(35.4);
      expect(i12.unitPrice).toBe(472);
      expect(i12.bulkDiscountPerUnit).toBe(0);
    });
  });
});

describe('Bulk tiers on the product API', () => {
  it('admin can set tiers; they persist sorted and come back in product responses', async () => {
    await setGSTMode('exclusive');
    const { merchant } = await createMerchant();
    const { product } = await createNonVariantProduct({ merchantId: merchant._id });
    const admin = await User.create({ name: 'Admin', phone: '9000000001', role: 'admin', isVerified: true });
    const adminToken = generateToken(admin._id, 'admin');

    await request(app)
      .put(`/api/products/${product._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ bulkTiers: [{ minQty: '50', discountPerUnit: '10' }, { minQty: 20, discountPerUnit: 4 }] })
      .expect(200);

    const detail = await request(app).get(`/api/products/${product._id}`).expect(200);
    expect(detail.body.bulkTiers).toEqual([{ minQty: 20, discountPerUnit: 4 }, { minQty: 50, discountPerUnit: 10 }]);

    const list = await request(app).get('/api/products').expect(200);
    expect(list.body.products.find(p => p._id === String(product._id)).bulkTiers).toHaveLength(2);

    const bad = await request(app)
      .put(`/api/products/${product._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ bulkTiers: [{ minQty: 1, discountPerUnit: 4 }] });
    expect(bad.status).toBe(400);
  });

  it('accepts percent and perSize modes and rejects invalid ones', async () => {
    await setGSTMode('exclusive');
    const { merchant } = await createMerchant();
    const { product: plain } = await createNonVariantProduct({ merchantId: merchant._id });
    const { product: sized } = await createVariantProduct({ merchantId: merchant._id });
    const admin = await User.create({ name: 'Admin', phone: '9000000002', role: 'admin', isVerified: true });
    const adminToken = generateToken(admin._id, 'admin');
    const put = (product, body) => request(app)
      .put(`/api/products/${product._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

    await put(plain, { bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: '12.5' }] }).expect(200);
    const pct = await request(app).get(`/api/products/${plain._id}`).expect(200);
    expect(pct.body.bulkMode).toBe('percent');
    expect(pct.body.bulkTiers).toEqual([{ minQty: 10, discountPercent: 12.5 }]);

    await put(sized, {
      bulkMode: 'perSize',
      bulkTiers: [{ minQty: 50, variantPrices: [{ label: '8mm', price: '220' }] }],
    }).expect(200);
    const ps = await request(app).get(`/api/products/${sized._id}`).expect(200);
    expect(ps.body.bulkMode).toBe('perSize');
    expect(ps.body.bulkTiers).toEqual([{ minQty: 50, variantPrices: [{ label: '8mm', price: 220 }] }]);

    // % off above 90
    expect((await put(plain, { bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: 95 }] })).status).toBe(400);
    // percent mode without a % value
    expect((await put(plain, { bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPerUnit: 5 }] })).status).toBe(400);
    // unknown mode
    expect((await put(plain, { bulkMode: 'tiered' })).status).toBe(400);
    // per size on a product without sizes
    expect((await put(plain, { bulkMode: 'perSize', bulkTiers: [{ minQty: 10, variantPrices: [] }] })).status).toBe(400);
    // label that is not one of the product's sizes
    expect((await put(sized, {
      bulkMode: 'perSize',
      bulkTiers: [{ minQty: 50, variantPrices: [{ label: '16mm', price: 220 }] }],
    })).status).toBe(400);
  });
});
