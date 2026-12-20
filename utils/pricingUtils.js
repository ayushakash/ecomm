const AppSettings = require('../models/AppSettings');
const MerchantProduct = require('../models/MerchantProduct');
const mongoose = require('mongoose');
const { round2 } = require('./money');

/** GST charged on the platform fee (service) when applyGSTOnPlatformFee is on. */
const PLATFORM_FEE_GST_RATE = 18;
/** Display-only GST rate shown on no-gst bills (isDummyGST). */
const DUMMY_GST_RATE = 5;
/** Lowest unit price a bulk tier can bring a line to. */
const MIN_UNIT_PRICE = 0.01;

/**
 * Pricing basis used everywhere (server, payouts, bills):
 *  - The customer always pays the admin selling price (product/variant price, else city, else area override),
 *    less the product's bulk tier. The price is entered on the product's own basis: ex-GST for gstType
 *    'exclusive', GST-inclusive for 'inclusive', GST-exempt for 'no-gst'.
 *  - unitBase = that price ex-GST; lineBase = unitBase × qty. Line GST (gstAmount) is computed once per line:
 *    lineBase × rate, or for a GST-inclusive entered price, entered price × qty − lineBase (so 7 × ₹150 incl. GST
 *    stays ₹1,050). Every mode charges lineBase + gstAmount for the goods (no-gst: lineBase).
 *  - Shown unit price: GST-inclusive in gstMode 'inclusive', ex-GST otherwise. The shown line total is lineBase
 *    (+ gstAmount in inclusive mode), so in inclusive mode it can differ from unit × qty by paise.
 *  - Merchant costs (merchantUnitPrice on order items) are always ex-GST.
 */

/** Effective GST rate (%) of a product: 0 for GST-exempt products; never invents a rate. */
function effectiveGstRate(product) {
  if (!product || product.gstType === 'no-gst') return 0;
  const rate = Number(product.gstRate);
  return Number.isFinite(rate) && rate > 0 ? rate : 0;
}

/**
 * Ex-GST base and GST of one priced/stored line.
 * @param {{ totalPrice: number, gstRate?: number, gstAmount?: number }} item - shown line total, effective rate and
 *   the line GST fixed at pricing (older orders without gstAmount: derived from the total and rate)
 * @param {'no-gst'|'inclusive'|'exclusive'} gstMode - mode the line was priced in
 * @returns {{ base: number, gst: number }} gst is added on top in exclusive mode and contained in totalPrice in inclusive mode
 */
function lineTax(item, gstMode) {
  const total = round2(item.totalPrice);
  if (gstMode !== 'exclusive' && gstMode !== 'inclusive') return { base: total, gst: 0 };
  if (item.gstAmount != null) {
    const gst = round2(item.gstAmount);
    return { base: gstMode === 'inclusive' ? round2(total - gst) : total, gst };
  }
  const rate = (Number(item.gstRate) || 0) / 100;
  if (gstMode === 'exclusive') return { base: total, gst: round2(total * rate) };
  const base = round2(total / (1 + rate));
  return { base, gst: round2(total - base) };
}

/**
 * Line's ex-GST unit price from a stored/priced order line.
 * @param {{ unitPrice: number, gstRate?: number }} item
 * @param {string} gstMode - mode the line was priced in
 */
function lineUnitBase(item, gstMode) {
  const unit = Number(item.unitPrice) || 0;
  if (gstMode !== 'inclusive') return unit;
  return round2(unit / (1 + (Number(item.gstRate) || 0) / 100));
}

/**
 * Ex-GST merchant cost per unit for an order line, from the merchant's raw price (MerchantProduct price or
 * size price, entered on the product's own price basis). Capped at the line's ex-GST unit price so the platform
 * cut is never negative. Use at placement (estimate) and when locking the cost on assign/claim.
 * @param {number} rawMerchantPrice
 * @param {{ unitPrice: number, gstRate?: number, gstType?: string }} item - order line (effective gstRate)
 * @param {string} gstMode - mode the line was priced in (order.gstBreakdown.mode)
 * @returns {number|null} null when no usable merchant price
 */
function merchantUnitCost(rawMerchantPrice, item, gstMode) {
  const raw = Number(rawMerchantPrice);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const rate = (Number(item.gstRate) || 0) / 100;
  const cost = item.gstType === 'inclusive' ? raw / (1 + rate) : raw;
  return round2(Math.min(cost, lineUnitBase(item, gstMode)));
}

function pricingError(message, code) {
  return Object.assign(new Error(message), { status: 400, code });
}

/**
 * Calculate order totals with consistent pricing logic
 */
class PricingCalculator {
  constructor(settings) {
    this.settings = settings;
  }

  get gstMode() {
    return this.settings.gstMode || 'no-gst';
  }

  /**
   * Calculate delivery charges based on configuration
   * @param {number} goodsTotal - what the customer pays for the goods (GST included when charged)
   */
  calculateDeliveryCharges(goodsTotal, totalWeight = 0, distance = 0) {
    const config = this.settings.deliveryConfig;

    switch (config.type) {
      case 'fixed':
        return config.fixedCharge;

      case 'threshold':
        return goodsTotal >= config.freeDeliveryThreshold ? 0 : config.chargeForBelowThreshold;

      case 'distance':
        if (distance <= config.baseDistance) return 0;
        return round2((distance - config.baseDistance) * config.perKmRate);

      case 'weight':
        if (totalWeight <= config.freeWeightLimit) return 0;
        return round2((totalWeight - config.freeWeightLimit) * config.perKgRate);

      default:
        return config.chargeForBelowThreshold;
    }
  }

  /**
   * Platform fee before GST on an ex-GST goods value
   */
  calculatePlatformFee(goodsValueExGst) {
    return round2(goodsValueExGst * (this.settings.platformFeeRate || 0));
  }

  /**
   * Converts a price entered on the product's basis (see top of file) to the shown basis for the current mode.
   * @returns {(price:number) => number}
   */
  displayConverter(product) {
    const rate = effectiveGstRate(product) / 100;
    const inclusiveEntered = product.gstType === 'inclusive' && rate > 0;
    if (this.gstMode === 'inclusive') {
      return inclusiveEntered || rate === 0 ? (p) => round2(p) : (p) => round2(p * (1 + rate));
    }
    return inclusiveEntered ? (p) => round2(p / (1 + rate)) : (p) => round2(p);
  }

  /** Admin list price of the product (or size) before area/bulk: size price, else product price; city price overrides. */
  listPrice(product, variantLabel = null, cityId = null) {
    let price = product.price;
    if (product.variants?.length) {
      const variant = product.variants.find(v => v.label === variantLabel);
      price = variant ? variant.price : price;
    }
    if (cityId && product.cityPricing?.length) {
      const cityPrice = product.cityPricing.find(cp => String(cp.cityId) === String(cityId) && cp.isAvailable);
      if (cityPrice) price = cityPrice.price;
    }
    return price;
  }

  /**
   * Price one cart line server-side — the single source of truth for cart preview and order creation.
   * @param {Object} opts
   * @param {Object} opts.product - Product (doc or lean)
   * @param {string|null} [opts.variantLabel] - required for products with sizes
   * @param {number} opts.quantity
   * @param {number} [opts.tierQty] - combined quantity of the product across lines (bulk tiers); defaults to quantity
   * @param {any} [opts.areaId] - resolved pricing area
   * @param {any} [opts.cityId]
   * @returns {{ unitPrice:number, totalPrice:number, listUnitPrice:number, bulkDiscountPerUnit:number,
   *   unitBase:number, lineBase:number, gstAmount:number, gstRate:number, gstType:string, variantLabel:(string|null) }}
   * @throws Error with status 400 for an unknown/missing size or an unpriced product
   */
  priceCartLine({ product, variantLabel = null, quantity, tierQty = quantity, areaId = null, cityId = null }) {
    const hasSizes = product.variants?.length > 0;
    const label = hasSizes ? variantLabel || null : null;
    if (hasSizes && !product.variants.some(v => v.label === label)) {
      throw pricingError(
        label ? `${product.name}: size "${label}" is not available` : `${product.name}: please choose a size`,
        'INVALID_VARIANT'
      );
    }

    const list = resolveAreaPrice(product, areaId, label, this.listPrice(product, label, cityId));
    if (!(Number(list) > 0)) throw pricingError(`${product.name} is not available right now`, 'UNPRICED');

    const entered = applyBulkTier(product, list, tierQty, label).unitPrice;
    const rate = effectiveGstRate(product);
    const inclusiveEntered = product.gstType === 'inclusive' && rate > 0;
    const toDisplay = this.displayConverter(product);
    const unitPrice = toDisplay(entered);
    const listUnitPrice = toDisplay(list);
    const qty = Number(quantity) || 0;

    const unitBase = inclusiveEntered ? round2(entered / (1 + rate / 100)) : round2(entered);
    const lineBase = round2(unitBase * qty);
    let gstAmount = 0;
    if (this.gstMode !== 'no-gst' && rate > 0) {
      gstAmount = inclusiveEntered ? round2(round2(entered * qty) - lineBase) : round2(lineBase * rate / 100);
    }

    return {
      unitPrice,
      totalPrice: this.gstMode === 'inclusive' ? round2(lineBase + gstAmount) : lineBase,
      listUnitPrice,
      bulkDiscountPerUnit: round2(Math.max(0, listUnitPrice - unitPrice)),
      unitBase,
      lineBase,
      gstAmount,
      gstRate: rate,
      gstType: product.gstType || 'exclusive',
      variantLabel: label
    };
  }

  /**
   * The pricing parameters an order is placed with; store as order.pricingSnapshot so later recalculations
   * (recalculateOrderTotals) use them, never today's settings.
   */
  pricingSnapshot() {
    const s = this.settings;
    const plain = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
    return {
      gstMode: this.gstMode,
      platformFeeRate: Number(s.platformFeeRate) || 0,
      applyGSTOnPlatformFee: s.applyGSTOnPlatformFee !== false,
      deliveryConfig: plain(s.deliveryConfig),
      deliveryFeeSplit: plain(s.deliveryFeeSplit) || { merchantPercent: 100, platformPercent: 0 },
      minimumOrderValue: Number(s.minimumOrderValue) || 0,
      commissionModel: s.commissionModel || 'markup'
    };
  }

  /**
   * Complete order totals from priced lines.
   * @param {Array<{ totalPrice: number, quantity: number, gstRate?: number, gstAmount?: number,
   *   merchantUnitPrice?: number, weight?: number }>} items - lines from priceCartLine (or stored order items)
   * @param {{ distance?: number }} [customerData]
   */
  calculateOrderTotals(items, customerData = {}) {
    const gstMode = this.gstMode;
    const pilot = this.settings.commissionModel === 'pilot';
    const deliveryFeeSplit = this.settings.deliveryFeeSplit || { merchantPercent: 100, platformPercent: 0 };
    const applyGSTOnPlatformFee = this.settings.applyGSTOnPlatformFee !== false;

    let subtotal = 0;
    let subtotalBeforeGST = 0;
    let totalGST = 0;
    let merchantGST = 0;
    let dummyGST = 0;
    let totalWeight = 0;

    for (const item of items) {
      const quantity = Number(item.quantity) || 0;
      const lineTotal = round2(item.totalPrice);
      const rate = Number(item.gstRate) || 0;
      const { base, gst } = lineTax(item, gstMode);

      subtotal += lineTotal;
      subtotalBeforeGST += base;
      totalGST += gst;
      // Seller's GST: all of it under the pilot model (or cost unknown), else GST on the merchant's cost
      const cost = item.merchantUnitPrice == null ? NaN : Number(item.merchantUnitPrice);
      merchantGST += pilot || !(cost >= 0)
        ? gst
        : Math.min(gst, round2(round2(cost * quantity) * rate / 100));
      if (gstMode === 'no-gst') dummyGST += round2(lineTotal - lineTotal / (1 + DUMMY_GST_RATE / 100));
      totalWeight += (Number(item.weight) || 0) * quantity;
    }

    subtotal = round2(subtotal);
    subtotalBeforeGST = round2(subtotalBeforeGST);
    totalGST = round2(totalGST);
    merchantGST = round2(merchantGST);
    const platformGST = round2(totalGST - merchantGST);

    // What the customer pays for the goods — the base for free delivery and the minimum order in every mode
    const goodsTotal = round2(gstMode === 'exclusive' ? subtotal + totalGST : subtotal);

    const deliveryCharges = round2(this.calculateDeliveryCharges(goodsTotal, totalWeight, customerData.distance || 0));
    const merchantDeliveryShare = round2(deliveryCharges * (Number(deliveryFeeSplit.merchantPercent) || 0) / 100);
    const platformDeliveryShare = round2(deliveryCharges - merchantDeliveryShare);

    const platformFeeBase = this.calculatePlatformFee(subtotalBeforeGST);
    const platformFeeGST = applyGSTOnPlatformFee && gstMode !== 'no-gst'
      ? round2(platformFeeBase * PLATFORM_FEE_GST_RATE / 100)
      : 0;
    const platformFeeTotal = round2(platformFeeBase + platformFeeGST);

    const totalAmount = round2(goodsTotal + deliveryCharges + platformFeeTotal);
    const minimumOrderValue = this.settings.minimumOrderValue || 0;

    return {
      subtotal,
      subtotalBeforeGST,
      tax: totalGST,
      goodsTotal,
      deliveryCharges,
      platformFee: platformFeeTotal,
      totalAmount,
      belowMinimumOrder: goodsTotal < minimumOrderValue,
      gstBreakdown: {
        mode: gstMode,
        merchantGST,
        platformGST,
        totalGST,
        isDummyGST: gstMode === 'no-gst',
        dummyGST: round2(dummyGST),
        platformFeeGST
      },
      deliverySplit: {
        merchantShare: merchantDeliveryShare,
        platformShare: platformDeliveryShare
      },
      platformFeeBreakdown: {
        base: platformFeeBase,
        gst: platformFeeGST,
        total: platformFeeTotal
      },
      breakdown: {
        deliveryConfig: this.settings.deliveryConfig,
        minimumOrderValue,
        gstMode,
        gstDisplayMode: this.settings.gstDisplayMode || 'exclusive',
        deliveryFeeSplit
      }
    };
  }

  /**
   * Shown price of a product (no size, no bulk): admin price, city price, then area override.
   * Customers always see the admin selling price, never a merchant cost.
   */
  getDisplayPrice(product, cityId = null, areaId = null) {
    const list = resolveAreaPrice(product, areaId, null, this.listPrice(product, null, cityId));
    return this.displayConverter(product)(Number(list) || 0);
  }

  /**
   * Plain product object for shoppers with every price on the shown basis: price, variants[].price (area size
   * prices applied) and bulkTiers (flat discounts and per-size prices converted like the price; percent unchanged),
   * so client-side bulk math matches priceCartLine.
   */
  toDisplayProduct(productObj, { areaId = null, cityId = null } = {}) {
    const toDisplay = this.displayConverter(productObj);
    const shown = { ...productObj, price: this.getDisplayPrice(productObj, cityId, areaId) };
    if (productObj.variants?.length) {
      shown.variants = productObj.variants.map(v => ({
        ...v,
        price: toDisplay(Number(resolveAreaPrice(productObj, areaId, v.label, this.listPrice(productObj, v.label, cityId))) || 0)
      }));
    }
    if (productObj.bulkTiers?.length) {
      shown.bulkTiers = productObj.bulkTiers.map(t => ({
        ...t,
        ...(t.discountPerUnit > 0 ? { discountPerUnit: toDisplay(t.discountPerUnit) } : {}),
        ...(t.variantPrices?.length
          ? { variantPrices: t.variantPrices.map(vp => ({ ...vp, price: toDisplay(vp.price) })) }
          : {})
      }));
    }
    return shown;
  }

  /**
   * Get total available stock for a product
   */
  async getTotalStock(productId) {
    if (this.settings.stockValidationMode === 'admin') {
      // Ensure productId is converted to ObjectId for aggregation
      const objectId = mongoose.Types.ObjectId.isValid(productId)
        ? new mongoose.Types.ObjectId(productId)
        : productId;

      // Sum all merchant stocks — include both root stock (non-variant) and variantPricing stock
      const result = await MerchantProduct.aggregate([
        { $match: { productId: objectId, enabled: true } },
        {
          $project: {
            baseStock: '$stock',
            variantStock: { $sum: '$variantPricing.stock' }
          }
        },
        {
          $group: {
            _id: null,
            totalStock: { $sum: { $add: ['$baseStock', '$variantStock'] } }
          }
        }
      ]);
      return result.length > 0 ? result[0].totalStock : 0;
    } else {
      // Use individual merchant stock (existing logic)
      return 0; // This would be handled per merchant
    }
  }
}

/**
 * Pricing parameters an order was placed with: its pricingSnapshot, else (older orders) read back from the order's
 * own stored numbers — never today's settings.
 */
function orderPricingSettings(order) {
  const snap = order.pricingSnapshot;
  if (snap?.gstMode) return { ...snap };

  const delivery = Number(order.deliveryCharge) || 0;
  const split = order.deliverySplit || {};
  const merchantPercent = delivery > 0 && (split.merchantShare || split.platformShare)
    ? (Number(split.merchantShare) || 0) / delivery * 100
    : 100;
  const feeGST = Number(order.gstBreakdown?.platformFeeGST) || 0;
  const feeBase = Math.max(0, (Number(order.platformFee) || 0) - feeGST);
  const feeOn = Number(order.subtotalBeforeGST) || Number(order.subtotal) || 0;
  return {
    gstMode: order.gstBreakdown?.mode || 'no-gst',
    platformFeeRate: feeOn > 0 ? feeBase / feeOn : 0,
    applyGSTOnPlatformFee: feeGST > 0,
    deliveryConfig: order.pricingBreakdown?.deliveryConfig || { type: 'fixed', fixedCharge: delivery },
    deliveryFeeSplit: { merchantPercent, platformPercent: 100 - merchantPercent },
    minimumOrderValue: Number(order.pricingBreakdown?.minimumOrderValue) || 0,
    commissionModel: (order.merchantPayouts || []).some(p => p.commissionModel === 'pilot') ? 'pilot' : 'markup'
  };
}

/**
 * Order totals recomputed from the order's own non-cancelled lines (e.g. after an item cancel) with the pricing
 * parameters the order was placed with (orderPricingSettings). Call before overwriting the order's money fields.
 * @param {Object} order - Order doc or plain object
 * @returns {Object} same shape as calculateOrderTotals
 */
function recalculateOrderTotals(order) {
  const calc = new PricingCalculator(orderPricingSettings(order));
  return calc.calculateOrderTotals((order.items || []).filter(i => i.itemStatus !== 'cancelled'));
}

/**
 * The product's active area override entry for areaId, or null.
 * @param {Object} product - Product (doc or lean) with optional areaPricing
 * @param {any} areaId
 */
function findAreaPricing(product, areaId) {
  if (!areaId || !product?.areaPricing?.length) return null;
  const id = String(areaId);
  return product.areaPricing.find(ap => String(ap.areaId) === id && ap.isAvailable !== false) || null;
}

/**
 * Area override of a unit price. Variant line (variantLabel on a product with sizes): the area's
 * price for that size; otherwise the area's product price. No entry / no value → fallback.
 * @param {Object} product
 * @param {any} areaId - null/undefined → fallback
 * @param {string|null} variantLabel
 * @param {number|null} fallback - Price already resolved without the area (variant/city/default)
 */
function resolveAreaPrice(product, areaId, variantLabel, fallback) {
  const entry = findAreaPricing(product, areaId);
  if (!entry) return fallback;
  if (variantLabel && product.variants?.length) {
    const vp = (entry.variantPrices || []).find(v => v.label === variantLabel);
    return vp && Number.isFinite(vp.price) ? vp.price : fallback;
  }
  return Number.isFinite(entry.price) ? entry.price : fallback;
}

/**
 * Area id for pricing. With a delivery address, only that address's area counts (address.areaId, else resolved
 * from its coordinates/pincode); an address no area covers gets default prices (null), whatever the client sent.
 * Without an address (browsing, guest cart preview) the client's areaId is used when it is an active area.
 * @param {{ address?: Object|null, areaId?: any }} opts
 * @returns {Promise<string|null>}
 */
async function resolvePricingAreaId({ address = null, areaId = null } = {}) {
  const Area = require('../models/Area');
  if (address) {
    const area = await Area.forAddress(address);
    return area ? String(area._id) : null;
  }
  if (!areaId || !mongoose.Types.ObjectId.isValid(String(areaId))) return null;
  return (await Area.exists({ _id: areaId, isActive: true })) ? String(areaId) : null;
}

/**
 * Resolve the active bulk tier for a quantity: highest minQty ≤ quantity, or null.
 * @param {Object} product - Product (doc or lean) with optional bulkTiers
 * @param {number} quantity - Combined quantity of the product in the cart (all sizes)
 */
function resolveBulkTier(product, quantity) {
  let tier = null;
  for (const t of product?.bulkTiers || []) {
    if (t.minQty <= quantity && (!tier || t.minQty > tier.minQty)) tier = t;
  }
  return tier;
}

/**
 * Apply the product's bulk tier to one cart line.
 * Mode (product.bulkMode, default 'flat'):
 *  - flat:    P − tier.discountPerUnit
 *  - percent: P × (1 − tier.discountPercent/100), rounded to paise
 *  - perSize: tier.variantPrices[variantLabel].price when below P (missing label → P)
 * Never above P, never below ₹0.01.
 * @param {Object} product - Product (doc or lean) with optional bulkMode/bulkTiers
 * @param {number} unitPrice - Normal unit price P (base, variant or city; whatever basis the caller uses)
 * @param {number} quantity - Combined quantity of this product across all cart lines (all sizes)
 * @param {string|null} [variantLabel] - Line's variant label (perSize only)
 * @param {(price:number) => number} [toUnitBasis] - Converts a perSize price (entered on the variant price basis)
 *   to the basis of unitPrice, e.g. adding GST for a display price. Identity by default.
 * @returns {{ unitPrice: number, tier: ({minQty:number}|null), discountPerUnit: number }}
 *   discountPerUnit = P − bulk price; tier is null when nothing comes off.
 */
function applyBulkTier(product, unitPrice, quantity, variantLabel = null, toUnitBasis = (p) => p) {
  const tier = resolveBulkTier(product, quantity);
  if (!tier) return { unitPrice, tier: null, discountPerUnit: 0 };

  let bulkPrice = unitPrice;
  switch (product.bulkMode || 'flat') {
    case 'percent':
      if (tier.discountPercent > 0) bulkPrice = round2(unitPrice * (1 - tier.discountPercent / 100));
      break;
    case 'perSize': {
      const entry = variantLabel ? (tier.variantPrices || []).find(vp => vp.label === variantLabel) : null;
      if (entry && Number.isFinite(entry.price)) bulkPrice = toUnitBasis(entry.price);
      break;
    }
    default:
      if (tier.discountPerUnit > 0) bulkPrice = round2(unitPrice - tier.discountPerUnit);
  }
  // A tier never makes the line free (validation rejects such tiers; this guards older data)
  bulkPrice = Math.max(MIN_UNIT_PRICE, bulkPrice);
  if (!(bulkPrice < unitPrice)) return { unitPrice, tier: null, discountPerUnit: 0 };

  return {
    unitPrice: bulkPrice,
    tier: { minQty: tier.minQty },
    discountPerUnit: round2(unitPrice - bulkPrice)
  };
}

/**
 * Combined quantity per productId across cart lines (all sizes together) — the quantity bulk tiers count.
 * @param {Array<{productId: any, quantity: number}>} items
 * @returns {Map<string, number>}
 */
function combinedQuantities(items) {
  const qty = new Map();
  for (const item of items || []) {
    const id = String(item.productId);
    qty.set(id, (qty.get(id) || 0) + (Number(item.quantity) || 0));
  }
  return qty;
}

/**
 * Get pricing calculator with current settings
 */
async function getPricingCalculator() {
  const settings = await AppSettings.getSettings();
  return new PricingCalculator(settings);
}

/**
 * Middleware to add pricing calculator to request
 */
async function addPricingCalculator(req, res, next) {
  try {
    req.pricingCalculator = await getPricingCalculator();
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  PricingCalculator,
  getPricingCalculator,
  addPricingCalculator,
  applyBulkTier,
  combinedQuantities,
  findAreaPricing,
  resolveAreaPrice,
  resolvePricingAreaId,
  recalculateOrderTotals,
  effectiveGstRate,
  lineTax,
  lineUnitBase,
  merchantUnitCost
};
