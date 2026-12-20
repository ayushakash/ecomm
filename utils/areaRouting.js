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
async function findAreaPartner({ areaIds, group, productId, variantLabel, quantity, excludeIds = [], extra = {} }) {
  if (!areaIds.length) return null;
  const merchants = await Merchant.find({
    ...extra,
    _id: { $nin: excludeIds },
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

const ACTIVE_MERCHANT = { activeStatus: { $in: ['approved', 'active'] }, isActive: true };
// A partner without an area serves all of Ranchi only when it is in Ranchi (legacy out-of-city merchants never do)
const CITYWIDE_CITY = /^\s*ranchi\s*$/i;
const CITYWIDE = { areaId: null, city: CITYWIDE_CITY };

/**
 * Address-like object for Area.forAddress from what the server trusts: a saved Address of the
 * customer (its areaId/coordinates/pincode), else client-sent address details or a delivery
 * location, using only their coordinates and pincode (a client-sent areaId is never used).
 * @param {{ savedAddress?: Object|null, details?: Object|null, location?: Object|null }} sources
 * @returns {Object|null} null when no address was given at all
 */
function deliveryAddressForArea({ savedAddress = null, details = null, location = null } = {}) {
  if (savedAddress) return savedAddress;
  if (details) {
    return { pincode: details.pincode, coordinates: { latitude: details.coordinates?.latitude, longitude: details.coordinates?.longitude } };
  }
  if (location) {
    const [lng, lat] = Array.isArray(location.coordinates) ? location.coordinates : [];
    const hasPoint = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && !(Number(lat) === 0 && Number(lng) === 0);
    return { pincode: location.pincode, coordinates: hasPoint ? { latitude: lat, longitude: lng } : {} };
  }
  return null;
}

/**
 * Merchants that can supply a line: active; with an area, the partners serving it (any area of the
 * same zone, or citywide) that are not waitlisted and supply the product's material group.
 */
async function servingMerchantIds(product, areaId) {
  if (!areaId) return Merchant.find(ACTIVE_MERCHANT).distinct('_id');
  const area = await Area.findById(areaId).select('zone').lean();
  if (!area) return Merchant.find(ACTIVE_MERCHANT).distinct('_id');
  const zoneAreaIds = await Area.find({ zone: area.zone, isActive: true }).distinct('_id');
  const group = materialGroupFor(product);
  return Merchant.find({
    $and: [
      ACTIVE_MERCHANT,
      { waitlist: { $ne: true } },
      { $or: [{ areaId: { $in: zoneAreaIds } }, CITYWIDE] },
      { $or: [{ materialGroups: group }, { materialGroups: { $exists: false } }, { materialGroups: { $size: 0 } }] }
    ]
  }).distinct('_id');
}

/**
 * Stock merchants who can serve the area hold for one line: the size's own stock for a sized
 * product (never summed across sizes or with root stock), root stock otherwise. Negative stock counts as 0.
 * @param {{ product: Object, variantLabel?: string|null, areaId?: string|null }} opts
 */
async function availableLineStock({ product, variantLabel = null, areaId = null }) {
  const merchantIds = await servingMerchantIds(product, areaId);
  const mps = await MerchantProduct.find({ productId: product._id, merchantId: { $in: merchantIds }, enabled: true })
    .select('stock variantPricing').lean();
  let total = 0;
  for (const mp of mps) {
    const stock = variantLabel
      ? (mp.variantPricing || []).find(v => v.label === variantLabel)?.stock
      : mp.stock;
    total += Math.max(0, Number(stock) || 0);
  }
  return total;
}

/**
 * Whether a partner who can serve the area carries the product at all (enabled, any stock) and the
 * product isn't switched off for the area — i.e. "unavailable" there means out of stock, not "not sold here".
 */
async function carriedInArea({ product, areaId = null }) {
  if (areaId && (product.areaPricing || []).some(ap => String(ap.areaId) === String(areaId) && ap.isAvailable === false)) return false;
  const merchantIds = await servingMerchantIds(product, areaId);
  return !!(await MerchantProduct.exists({ productId: product._id, merchantId: { $in: merchantIds }, enabled: true }));
}

/**
 * Lowest raw merchant price (MerchantProduct basis) among active merchants stocking the line's
 * product/size, or null when no merchant has a price for it.
 */
async function cheapestMerchantPrice({ productId, variantLabel = null }) {
  const merchantIds = await Merchant.find(ACTIVE_MERCHANT).distinct('_id');
  const mps = await MerchantProduct.find({
    productId,
    merchantId: { $in: merchantIds },
    enabled: true,
    ...(variantLabel
      ? { variantPricing: { $elemMatch: { label: variantLabel, stock: { $gt: 0 } } } }
      : { stock: { $gt: 0 }, price: { $gt: 0 } })
  }).select('price variantPricing').lean();
  let best = null;
  for (const mp of mps) {
    const price = variantLabel ? mp.variantPricing.find(v => v.label === variantLabel)?.price : mp.price;
    if (price > 0 && (best === null || price < best)) best = price;
  }
  return best;
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Same city under different spellings
const CITY_ALIASES = [
  ['bangalore', 'bengaluru', 'bengalooru'],
  ['mumbai', 'bombay'],
  ['chennai', 'madras'],
  ['kolkata', 'calcutta']
];
const cityNames = (city) => {
  const c = String(city || '').trim().toLowerCase();
  return CITY_ALIASES.find(names => names.includes(c)) || [c];
};
const sameCity = (a, b) => cityNames(a).includes(String(b || '').trim().toLowerCase());
const cityMatch = (city) => ({ city: { $in: cityNames(city).map(c => new RegExp(`^\\s*${escapeRegex(c)}\\s*$`, 'i')) } });

/**
 * Partner for one order line by the routing rule — the area's partner, else one elsewhere in the
 * same zone, else a citywide partner (no areaId) — first one with enough stock of the size.
 * Orders outside every area: citywide partners of the delivery city only.
 * @returns {Promise<Object|null>} lean merchant
 */
async function pickRoutedMerchant({ areaId = null, city = null, product, variantLabel = null, quantity, excludeIds = [] }) {
  const query = { group: materialGroupFor(product), productId: product._id, variantLabel, quantity, excludeIds };
  if (areaId) {
    const area = await Area.findById(areaId).select('zone').lean();
    if (area) {
      const own = await findAreaPartner({ ...query, areaIds: [area._id] });
      if (own) return own;
      const zoneAreaIds = await Area.find({ zone: area.zone, isActive: true, _id: { $ne: area._id } }).distinct('_id');
      const zone = await findAreaPartner({ ...query, areaIds: zoneAreaIds });
      if (zone) return zone;
      return findAreaPartner({ ...query, areaIds: [null], extra: { city: CITYWIDE_CITY } });
    }
  }
  if (!city) return null;
  return findAreaPartner({ ...query, areaIds: [null], extra: cityMatch(city) });
}

/**
 * Whether a merchant may take (claim) a line of an order: active, supplies the product's material
 * group, and serves the delivery area — its own area or any area of the same zone, or citywide.
 * Orders outside every area: citywide merchants of the delivery city.
 */
async function merchantServesOrder({ merchant, areaId = null, city = null, product }) {
  if (!['approved', 'active'].includes(merchant.activeStatus) || merchant.isActive === false || merchant.waitlist) return false;
  const groups = merchant.materialGroups || [];
  if (groups.length && !groups.includes(materialGroupFor(product))) return false;
  const area = areaId ? await Area.findById(areaId).select('zone').lean() : null;
  if (area) {
    if (!merchant.areaId) return CITYWIDE_CITY.test(merchant.city || '');
    const zoneAreaIds = await Area.find({ zone: area.zone, isActive: true }).distinct('_id');
    return zoneAreaIds.some(id => String(id) === String(merchant.areaId));
  }
  if (merchant.areaId) return false;
  return !city || !merchant.city || sameCity(city, merchant.city);
}

/**
 * Area for an address from what identifies it unambiguously: a saved address's areaId, else its
 * coordinates, else a pincode that belongs to exactly one area. A pincode shared by several areas
 * resolves to none (default prices, no routing) rather than to whichever area sorts first.
 * @returns {Promise<string|null>}
 */
async function resolveDeliveryAreaId(address) {
  if (!address) return null;
  if (address.areaId) {
    const area = await Area.findOne({ _id: address.areaId, isActive: true }).select('_id').lean();
    if (area) return String(area._id);
  }
  const lat = address.coordinates?.latitude;
  const lng = address.coordinates?.longitude;
  if (lat != null && lng != null && lat !== '' && lng !== '') {
    const byPoint = await Area.resolve({ lat, lng });
    if (byPoint) return String(byPoint._id);
  }
  const pin = address.pincode != null ? String(address.pincode).trim() : '';
  if (!/^\d{6}$/.test(pin)) return null;
  const matches = await Area.find({ isActive: true, pincodes: pin }).select('_id').limit(2).lean();
  return matches.length === 1 ? String(matches[0]._id) : null;
}

/**
 * Mongo filter for orders with at least one line this merchant may claim right now — the same rule
 * as merchantServesOrder (area/zone partner, Ranchi citywide, or same-city citywide for orders outside
 * every area) plus: the line is pending and unassigned, and the merchant stocks that product (enabled,
 * any stock) in a material group it supplies. Matches nothing for an inactive/waitlisted merchant.
 * Use with Order.find / Order.countDocuments.
 * @param {Object} merchant - Merchant doc/lean (activeStatus, isActive, waitlist, areaId, city, materialGroups)
 * @returns {Promise<Object>}
 */
async function claimableOrdersFilter(merchant) {
  const none = { _id: { $exists: false } };
  if (!merchant || !['approved', 'active'].includes(merchant.activeStatus) || merchant.isActive === false || merchant.waitlist) return none;

  const mps = await MerchantProduct.find({
    merchantId: merchant._id, enabled: true,
    $or: [{ stock: { $gt: 0 } }, { 'variantPricing.stock': { $gt: 0 } }]
  }).populate({ path: 'productId', select: 'category', populate: { path: 'category', select: 'name' } }).lean();
  const groups = merchant.materialGroups || [];
  const productIds = mps
    .filter(mp => mp.productId && (!groups.length || groups.includes(materialGroupFor(mp.productId))))
    .map(mp => mp.productId._id);
  if (!productIds.length) return none;

  let areaClause;
  if (merchant.areaId) {
    const area = await Area.findById(merchant.areaId).select('zone').lean();
    if (!area) return none;
    areaClause = { areaId: { $in: await Area.find({ zone: area.zone, isActive: true }).distinct('_id') } };
  } else {
    const sameCity = { areaId: null, 'deliveryLocation.city': cityMatch(merchant.city || '').city };
    areaClause = CITYWIDE_CITY.test(merchant.city || '') ? { $or: [{ areaId: { $ne: null } }, sameCity] } : sameCity;
  }

  return {
    orderStatus: { $in: ['pending', 'processing'] },
    items: { $elemMatch: { itemStatus: 'pending', assignedMerchantId: null, productId: { $in: productIds } } },
    ...areaClause
  };
}

module.exports = {
  claimableOrdersFilter,
  materialGroupFor, findAreaPartner, planAreaRouting,
  deliveryAddressForArea, availableLineStock, cheapestMerchantPrice, carriedInArea,
  pickRoutedMerchant, merchantServesOrder, resolveDeliveryAreaId
};
