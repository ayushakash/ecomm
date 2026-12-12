const Area = require('../models/Area');
const Merchant = require('../models/Merchant');
const MerchantProduct = require('../models/MerchantProduct');

// Category names that belong to the cement/TMT seat; everything else is sand/gitti/bricks
const CEMENT_TMT_CATEGORY = /cement|tmt|steel|sariya|saria|rebar/i;

/** Partner material group for a product (category populated with name, or a category name). */
function materialGroupFor(product) {
  const name = typeof product?.category === 'string' ? product.category : product?.category?.name || '';
  return CEMENT_TMT_CATEGORY.test(name) ? 'cement_tmt' : 'sand_gitti_bricks';
}

/**
 * First partner (oldest seat first) in one of areaIds that supplies the group and has stock for
 * the line: approved/active, not waitlisted, materialGroups containing group (none set ⇒ all groups),
 * and an enabled MerchantProduct with stock ≥ quantity for the product (or its size).
 * @returns {Promise<Object|null>} lean merchant { _id, name, businessName, areaId }
 */
async function findAreaPartner({ areaIds, group, productId, variantLabel, quantity }) {
  if (!areaIds.length) return null;
  const merchants = await Merchant.find({
    areaId: { $in: areaIds },
    activeStatus: { $in: ['approved', 'active'] },
    isActive: true,
    waitlist: { $ne: true },
    $or: [
      { materialGroups: group },
      { materialGroups: { $exists: false } },
      { materialGroups: { $size: 0 } }
    ]
  }).sort({ createdAt: 1, _id: 1 }).select('_id name businessName areaId').lean();
  if (!merchants.length) return null;

  const stocked = await MerchantProduct.find({
    productId,
    merchantId: { $in: merchants.map(m => m._id) },
    enabled: true,
    ...(variantLabel
      ? { variantPricing: { $elemMatch: { label: variantLabel, stock: { $gte: quantity } } } }
      : { stock: { $gte: quantity } })
  }).distinct('merchantId');
  const ok = new Set(stocked.map(String));
  return merchants.find(m => ok.has(String(m._id))) || null;
}

/**
 * Route each order line to the area partner, else a partner elsewhere in the same zone.
 * @param {string|null} areaId - Order's delivery area (null ⇒ every line unassigned, as before areas)
 * @param {Array<{ product: Object, variantLabel?: string|null, quantity: number }>} lines
 * @returns {Promise<Array<{ routing: 'area'|'zone'|'unassigned', merchant: Object|null }>>}
 */
async function planAreaRouting(areaId, lines) {
  const none = lines.map(() => ({ routing: 'unassigned', merchant: null }));
  if (!areaId) return none;
  const area = await Area.findById(areaId).select('zone').lean();
  if (!area) return none;
  const zoneAreaIds = (await Area.find({ zone: area.zone, isActive: true, _id: { $ne: area._id } }).distinct('_id'));

  const plan = [];
  for (const line of lines) {
    const query = {
      group: materialGroupFor(line.product),
      productId: line.product._id,
      variantLabel: line.variantLabel || null,
      quantity: line.quantity
    };
    const own = await findAreaPartner({ ...query, areaIds: [area._id] });
    if (own) { plan.push({ routing: 'area', merchant: own }); continue; }
    const zone = await findAreaPartner({ ...query, areaIds: zoneAreaIds });
    plan.push(zone ? { routing: 'zone', merchant: zone } : { routing: 'unassigned', merchant: null });
  }
  return plan;
}

module.exports = { materialGroupFor, findAreaPartner, planAreaRouting };
