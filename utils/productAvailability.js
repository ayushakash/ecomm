const Merchant = require('../models/Merchant');
const MerchantProduct = require('../models/MerchantProduct');

// A product is visible to customers only when an active merchant stocks it
// (base stock or any variant stock). Shared by the product detail route and the
// sitemap so search engines are never sent to a "Product not available" page.
const activeMerchantIds = () =>
  Merchant.find({ activeStatus: { $in: ['approved', 'active'] }, isActive: true }).distinct('_id');

const availabilityFilter = (merchantIds) => ({
  merchantId: { $in: merchantIds },
  enabled: true,
  $or: [{ stock: { $gt: 0 } }, { 'variantPricing.stock': { $gt: 0 } }],
});

async function isProductAvailable(productId) {
  const merchantIds = await activeMerchantIds();
  return !!(await MerchantProduct.exists({ productId, ...availabilityFilter(merchantIds) }));
}

async function availableProductIds() {
  const merchantIds = await activeMerchantIds();
  return MerchantProduct.find(availabilityFilter(merchantIds)).distinct('productId');
}

module.exports = { isProductAvailable, availableProductIds };
