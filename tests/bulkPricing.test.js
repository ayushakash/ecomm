/**
 * Bulk pricing tiers: flat ₹/unit off once line quantity reaches a tier's minQty.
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
    ['exactly on a tier boundary', 10, 325, { minQty: 10, discountPerUnit: 5 }],
    ['between tiers', 49, 325, { minQty: 10, discountPerUnit: 5 }],
    ['at the highest tier', 50, 318, { minQty: 50, discountPerUnit: 12 }],
    ['above the highest tier', 500, 318, { minQty: 50, discountPerUnit: 12 }],
  ])('%s', (_label, qty, unitPrice, tier) => {
    expect(applyBulkTier(product, 330, qty)).toEqual({ unitPrice, tier });
  });

  it('picks the highest matching tier even when tiers are unsorted', () => {
    const unsorted = { bulkTiers: [{ minQty: 50, discountPerUnit: 12 }, { minQty: 10, discountPerUnit: 5 }] };
    expect(applyBulkTier(unsorted, 330, 60).unitPrice).toBe(318);
  });

  it('returns the price unchanged when there are no tiers', () => {
    expect(applyBulkTier({ bulkTiers: [] }, 330, 1000)).toEqual({ unitPrice: 330, tier: null });
    expect(applyBulkTier({}, 330, 1000)).toEqual({ unitPrice: 330, tier: null });
  });

  it('never goes below zero when the discount exceeds the price', () => {
    const big = { bulkTiers: [{ minQty: 2, discountPerUnit: 500 }] };
    expect(applyBulkTier(big, 330, 5).unitPrice).toBe(0);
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

  it('variant (GST inclusive mode): exact ₹ off the shown variant price', async () => {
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
    // 8mm: ₹250 + 18% GST = ₹295 shown → ₹280 at 20+
    expect(res.body.items[0].unitPrice).toBe(280);
    expect(res.body.subtotal).toBe(5600);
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
});
