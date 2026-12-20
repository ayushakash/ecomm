const Area = require('../models/Area');
const Merchant = require('../models/Merchant');
const MerchantProduct = require('../models/MerchantProduct');
const Product = require('../models/Product');
const { MATERIAL_GROUPS } = require('../models/Merchant');
const { materialGroupFor } = require('./areaRouting');

// A product is visible to customers only when an active merchant stocks it
// (base stock or any variant stock). Shared by the product list/detail routes, orders
// and the sitemap so search engines are never sent to a "Product not available" page.
//
// With a delivery area, only partners that can serve it count: same zone as the area
// (the routing fallback) or citywide (no areaId, city Ranchi), not waitlisted, supplying the product's
// material group; and the product must not be marked unavailable for that area.
const ACTIVE = { activeStatus: { $in: ['approved', 'active'] }, isActive: true };
// A partner with no areaId serves all of Ranchi only when it is in Ranchi (legacy out-of-city merchants never do)
const CITYWIDE_RANCHI = { areaId: null, city: /^\s*ranchi\s*$/i };

const availabilityFilter = (merchantIds) => ({
  merchantId: { $in: merchantIds },
  enabled: true,
  $or: [{ stock: { $gt: 0 } }, { 'variantPricing.stock': { $gt: 0 } }],
});

const groupFilter = (group) => ({
  $or: [
    { materialGroups: group },
    { materialGroups: { $exists: false } },
    { materialGroups: { $size: 0 } }
  ]
});

/**
 * Ids of products customers can see.
 * @param {Object} [opts]
 * @param {string|null} [opts.areaId] - Resolved active area id; null ⇒ citywide (no area rules)
 * @param {Array} [opts.merchantIds] - Restrict to these merchants (location filter)
 * @param {Array} [opts.productIds] - Restrict to these products
 * @returns {Promise<Array>} product ObjectIds
 */
async function availableProductIds({ areaId = null, merchantIds = null, productIds = null } = {}) {
  const base = merchantIds ? { ...ACTIVE, _id: { $in: merchantIds } } : ACTIVE;
  const productScope = productIds ? { productId: { $in: productIds } } : {};

  const area = areaId ? await Area.findOne({ _id: areaId, isActive: true }).select('zone').lean() : null;
  if (!area) {
    const ids = await Merchant.find(base).distinct('_id');
    return MerchantProduct.find({ ...productScope, ...availabilityFilter(ids) }).distinct('productId');
  }

  const zoneAreaIds = await Area.find({ zone: area.zone, isActive: true }).distinct('_id');
  const servesArea = { waitlist: { $ne: true }, $or: [{ areaId: { $in: zoneAreaIds } }, CITYWIDE_RANCHI] };
  const stockedByGroup = {};
  for (const group of MATERIAL_GROUPS) {
    const ids = await Merchant.find({ $and: [base, servesArea, groupFilter(group)] }).distinct('_id');
    stockedByGroup[group] = new Set((await MerchantProduct.find({ ...productScope, ...availabilityFilter(ids) })
      .distinct('productId')).map(String));
  }

  const candidates = [...new Set(Object.values(stockedByGroup).flatMap(s => [...s]))];
  if (!candidates.length) return [];
  const products = await Product.find({
    _id: { $in: candidates },
    areaPricing: { $not: { $elemMatch: { areaId: area._id, isAvailable: false } } }
  }).select('_id category').populate('category', 'name').lean();
  return products
    .filter(p => stockedByGroup[materialGroupFor(p)].has(String(p._id)))
    .map(p => p._id);
}

/** Whether customers can see/order the product (in the area when areaId is given). */
async function isProductAvailable(productId, areaId = null) {
  return (await availableProductIds({ areaId, productIds: [productId] })).length > 0;
}

module.exports = { isProductAvailable, availableProductIds };
