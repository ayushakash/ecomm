const mongoose = require('mongoose');
const Product = require('../models/Product');

const base = (over = {}) => new Product({
  name: 'Cement', description: 'OPC 53', category: new mongoose.Types.ObjectId(), price: 400, ...over,
});
const errorsOf = async (doc) => {
  try {
    await doc.validate();
    return '';
  } catch (err) {
    return Object.values(err.errors).map((e) => e.message).join('\n');
  }
};

describe('Product bulk tier validation (bulk price can never reach ₹0)', () => {
  it('rejects a flat discount at or above the base price, accepts one below it', async () => {
    expect(await errorsOf(base({ bulkTiers: [{ minQty: 50, discountPerUnit: 500 }] }))).toMatch(/would make the ₹400 price free/);
    expect(await errorsOf(base({ bulkTiers: [{ minQty: 50, discountPerUnit: 400 }] }))).toMatch(/use less than ₹400/);
    expect(await errorsOf(base({ bulkTiers: [{ minQty: 50, discountPerUnit: 20 }] }))).toBe('');
  });

  it('checks a flat discount against the lowest area price too', async () => {
    const areaPricing = [{ areaId: new mongoose.Types.ObjectId(), price: 380 }];
    expect(await errorsOf(base({ areaPricing, bulkTiers: [{ minQty: 50, discountPerUnit: 380 }] }))).toMatch(/₹380 price/);
    expect(await errorsOf(base({ areaPricing, bulkTiers: [{ minQty: 50, discountPerUnit: 379 }] }))).toBe('');
  });

  it('checks sized products against every size and area size price', async () => {
    const variants = [{ label: '8mm', price: 500 }, { label: '10mm', price: 700 }];
    const areaPricing = [{ areaId: new mongoose.Types.ObjectId(), variantPrices: [{ label: '10mm', price: 450 }] }];
    expect(await errorsOf(base({ price: 0, variants, areaPricing, bulkTiers: [{ minQty: 10, discountPerUnit: 450 }] }))).toMatch(/₹450 price/);
    expect(await errorsOf(base({ price: 0, variants, areaPricing, bulkTiers: [{ minQty: 10, discountPerUnit: 449 }] }))).toBe('');
  });

  it('rejects a percent tier of 100 % or more', async () => {
    expect(await errorsOf(base({ bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: 100 }] }))).not.toBe('');
    expect(await errorsOf(base({ bulkMode: 'percent', bulkTiers: [{ minQty: 10, discountPercent: 10 }] }))).toBe('');
  });

  it('rejects per-size bulk prices of ₹0 or not below the size price', async () => {
    const variants = [{ label: '8mm', price: 500 }];
    const tier = (price) => ({ bulkMode: 'perSize', price: 0, variants, bulkTiers: [{ minQty: 10, variantPrices: [{ label: '8mm', price }] }] });
    expect(await errorsOf(base(tier(0)))).toMatch(/8mm bulk price must be above ₹0 and below its normal price ₹500/);
    expect(await errorsOf(base(tier(500)))).toMatch(/below its normal price/);
    expect(await errorsOf(base(tier(480)))).toBe('');
  });
});
