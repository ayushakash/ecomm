const express = require('express');
const { body, validationResult } = require('express-validator');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Merchant = require('../models/Merchant');
const Address = require('../models/Address');
const { verifyToken, requireCustomer, requireMerchant, requireMerchantOrAdmin, requireAdmin, optionalAuth } = require('../middleware/auth');
const MerchantProduct = require('../models/MerchantProduct');
const Area = require('../models/Area');
const { getPricingCalculator, combinedQuantities, resolvePricingAreaId, merchantUnitCost, recalculateOrderTotals } = require('../utils/pricingUtils');
const { syncMerchantPayouts, calculateMerchantPayout } = require('../utils/merchantPayoutUtils');
const {
  planAreaRouting, deliveryAddressForArea, availableLineStock, cheapestMerchantPrice, carriedInArea,
  pickRoutedMerchant, merchantServesOrder, resolveDeliveryAreaId
} = require('../utils/areaRouting');
const { isProductAvailable } = require('../utils/productAvailability');
const OrderLogService = require('../services/OrderLogService');
const AbandonedCartService = require('../services/AbandonedCartService');
const EmailService = require('../services/EmailService');
const MSG91Service = require('../services/MSG91Service');
const { cleanOrderResponse, lifecycleForViewer } = require('../utils/orderCleanup');
const {
  APP_FIRST_ORDER_DISCOUNT,
  APP_FIRST_ORDER_MIN_SUBTOTAL,
  getOrderSource,
  hasNoPriorAppOrder,
  getAppFirstOrderDiscount
} = require('../utils/appFirstOrderOffer');

const router = express.Router();

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const idStr = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);

// Indian GSTIN: 2-digit state code, 10-char PAN, entity number, 'Z', checksum
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Response scoping for cleanOrderResponse (payout data is admin/own-merchant only). */
const viewerOf = (req) => ({ role: req.user?.role, id: req.user ? String(req.user._id) : null });

/** Error carrying an HTTP status for the route to return (business-rule failures, not 500s). */
function httpError(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, extra });
}

/** Sends an httpError as its status; anything else as a generic 500 (never raw DB errors). */
function sendError(res, error, logLabel) {
  if (error.status) return res.status(error.status).json({ message: error.message, ...(error.extra || {}) });
  console.error(`${logLabel}:`, error);
  if (error.code === 11000) {
    return res.status(409).json({ message: 'Could not save the order right now, please try again.' });
  }
  return res.status(500).json({ message: 'Server error' });
}

/**
 * Price every cart line (shared by the checkout preview and order placement so both agree):
 * product enabled and available in the delivery area, size valid (priceCartLine), stock for the
 * size (lines of the same product+size combined) among merchants who can serve the area, and an
 * estimated merchant cost (cheapest stocked merchant; the assigned merchant's cost is locked at assignment).
 * @returns {Promise<{ lines: Object[], products: Object[] }>}
 */
async function priceOrderLines(items, { calc, areaId, cityId }) {
  const gstMode = calc.settings.gstMode || 'no-gst';
  const bulkQty = combinedQuantities(items);
  const requestedBySize = new Map();
  for (const item of items) {
    const key = `${item.productId}|${item.variantLabel || ''}`;
    requestedBySize.set(key, (requestedBySize.get(key) || 0) + Number(item.quantity));
  }

  const lines = [];
  const products = [];
  for (const item of items) {
    const product = await Product.findById(item.productId).populate('category', 'name');
    if (!product) throw httpError(400, `Product ${item.productId} not found`);
    if (!product.enabled) throw httpError(400, `Product ${product.name} is not available`);
    if (!(await isProductAvailable(product._id, areaId))) {
      // Sold here but nobody has stock right now ≠ not sold in this area at all
      if (await carriedInArea({ product, areaId })) {
        throw httpError(400, `${product.name} is out of stock right now`, { outOfStock: true, productId: String(product._id) });
      }
      throw httpError(400, areaId ? `${product.name} is not available in your delivery area` : `${product.name} is not available`,
        { notInArea: !!areaId, productId: String(product._id) });
    }

    const variantLabel = item.variantLabel || null;
    let priced;
    try {
      priced = calc.priceCartLine({
        product, variantLabel, quantity: Number(item.quantity),
        tierQty: bulkQty.get(String(item.productId)), areaId, cityId
      });
    } catch (e) {
      if (e.status) throw httpError(e.status, e.message);
      throw e;
    }

    const requested = requestedBySize.get(`${item.productId}|${variantLabel || ''}`);
    const available = await availableLineStock({ product, variantLabel, areaId });
    if (available < requested) {
      const name = variantLabel ? `${product.name} (${variantLabel})` : product.name;
      throw httpError(400, `Insufficient stock for ${name}. Available: ${available}, Requested: ${requested}`);
    }

    const rawCost = await cheapestMerchantPrice({ productId: product._id, variantLabel });
    const line = {
      productId: product._id,
      productName: variantLabel ? `${product.name} (${variantLabel})` : product.name,
      quantity: Number(item.quantity),
      unitPrice: priced.unitPrice,
      totalPrice: priced.totalPrice,
      gstRate: priced.gstRate,
      gstType: priced.gstType,
      gstAmount: priced.gstAmount,
      bulkDiscountPerUnit: priced.bulkDiscountPerUnit,
      sku: product.sku,
      hsnCode: product.hsnCode || '',
      unit: product.unit,
      weight: product.weight || 0,
      variantLabel
    };
    const cost = rawCost != null ? merchantUnitCost(rawCost, line, gstMode) : null;
    if (cost != null) {
      line.merchantUnitPrice = cost;
      line.merchantTotalPrice = round2(cost * line.quantity);
    }
    lines.push(line);
    products.push(product);
  }
  return { lines, products };
}

/**
 * Merchants whose payout must not move when other lines change: every live line of theirs is
 * delivered (cash already collected) — plus settlement-locked payouts, which syncMerchantPayouts keeps itself.
 * Call BEFORE applying the change.
 */
function finishedMerchantIds(order) {
  const byMerchant = new Map();
  for (const item of order.items) {
    const id = idStr(item.assignedMerchantId);
    if (!id || item.itemStatus === 'cancelled') continue;
    byMerchant.set(id, (byMerchant.get(id) ?? true) && item.itemStatus === 'delivered');
  }
  return [...byMerchant].filter(([, done]) => done).map(([id]) => id);
}

/**
 * Re-price an order after lines were cancelled. Business rule: once placed, the customer's total
 * never goes up. Goods/GST come from the remaining lines and the platform fee from the order's own
 * stored rate (recalculateOrderTotals uses the order's pricing snapshot, never today's settings);
 * the delivery fee is never raised (no fee added when the rest falls below free delivery); the
 * platform-funded app promo is kept (capped at the goods). Payouts of merchants in `keep`
 * (finished before this change) stay as they are; shares are spread over the others.
 * A fully cancelled order keeps its original bill as a record; only its payouts are dropped. Mutates; caller saves.
 */
async function repriceAfterCancel(order, keep) {
  const active = order.items.filter(i => i.itemStatus !== 'cancelled');
  if (active.length) {
    const totals = await recalculateOrderTotals(order);
    const oldDelivery = Number(order.deliveryCharge) || 0;
    const oldSplit = order.deliverySplit || {};
    const delivery = Math.min(oldDelivery, totals.deliveryCharges);
    const merchantDeliveryRatio = oldDelivery > 0
      ? (Number(oldSplit.merchantShare) || 0) / oldDelivery
      : (totals.deliveryCharges > 0 ? (Number(totals.deliverySplit?.merchantShare) || 0) / totals.deliveryCharges : 1);
    const platformFee = Math.min(Number(order.platformFee) || 0, totals.platformFee || 0);
    const promo = Math.min(Number(order.appFirstOrderDiscount) || 0, totals.goodsTotal);
    const total = round2(totals.goodsTotal + delivery + platformFee - promo);

    order.subtotal = totals.subtotal;
    order.subtotalBeforeGST = totals.subtotalBeforeGST;
    order.tax = totals.tax;
    order.deliveryCharge = delivery;
    order.deliverySplit = {
      merchantShare: round2(delivery * merchantDeliveryRatio),
      platformShare: round2(delivery - round2(delivery * merchantDeliveryRatio))
    };
    order.platformFee = platformFee;
    if (totals.gstBreakdown) {
      order.gstBreakdown = {
        ...totals.gstBreakdown,
        platformFeeGST: platformFee < (totals.platformFee || 0) ? (order.gstBreakdown?.platformFeeGST || 0) : totals.gstBreakdown.platformFeeGST,
        mode: order.gstBreakdown?.mode || totals.gstBreakdown.mode
      };
    }
    order.appFirstOrderDiscount = promo;
    order.totalAmount = Math.min(Number(order.totalAmount) || total, total);
  }
  await syncMerchantPayouts(order, { keep });
  // Only finished/settled merchants left: the bill is exactly what they collected (ΣCOD == total).
  // If that's more than the re-priced total, the platform-funded promo shrinks to fit (never below 0).
  const frozen = (merchantId) => keep.includes(merchantId) || merchantSettlementLocked(order, merchantId);
  const hasOpenMerchant = active.some(i => i.assignedMerchantId && !frozen(idStr(i.assignedMerchantId)));
  const allAssigned = active.every(i => i.assignedMerchantId);
  if (active.length && allAssigned && !hasOpenMerchant) {
    const collected = round2((order.merchantPayouts || []).reduce((s, p) => s + (Number(p.codCollectionAmount) || 0), 0));
    const gap = round2(collected - order.totalAmount);
    if (gap > 0) order.appFirstOrderDiscount = Math.max(0, round2((order.appFirstOrderDiscount || 0) - gap));
    order.totalAmount = collected;
  }
}

/** Size label of an order line; legacy lines without variantLabel carry it in the name: "Steel (8mm)". */
function lineVariantLabel(item, merchantProduct) {
  if (item.variantLabel) return item.variantLabel;
  if (!merchantProduct?.variantPricing?.length) return null;
  return item.productName?.match(/\(([^)]+)\)$/)?.[1] || null;
}

/**
 * Atomically take qty from a merchant's stock for the line (the size's stock for sized products).
 * @returns {Promise<boolean>} false when the merchant doesn't have that much
 */
async function deductMerchantStock(merchantProduct, variantLabel, qty) {
  const res = variantLabel
    ? await MerchantProduct.updateOne(
      { _id: merchantProduct._id, variantPricing: { $elemMatch: { label: variantLabel, stock: { $gte: qty } } } },
      { $inc: { 'variantPricing.$.stock': -qty } })
    : await MerchantProduct.updateOne(
      { _id: merchantProduct._id, stock: { $gte: qty } },
      { $inc: { stock: -qty } });
  return res.modifiedCount === 1;
}

/** Plain copy of what restoreLineStock needs (taken before the line changes). */
const stockRef = (item) => ({
  assignedMerchantId: idStr(item.assignedMerchantId),
  productId: idStr(item.productId),
  variantLabel: item.variantLabel || null,
  productName: item.productName,
  quantity: item.quantity
});

/** Give a line's quantity back to its merchant (the size's stock for sized products). */
async function restoreLineStock(ref) {
  if (!ref.assignedMerchantId) return;
  const merchantProduct = await MerchantProduct.findOne({ merchantId: ref.assignedMerchantId, productId: ref.productId });
  if (!merchantProduct) return;
  const variantLabel = lineVariantLabel(ref, merchantProduct);
  if (variantLabel) {
    await MerchantProduct.updateOne(
      { _id: merchantProduct._id, 'variantPricing.label': variantLabel },
      { $inc: { 'variantPricing.$.stock': ref.quantity } });
  } else {
    await MerchantProduct.updateOne({ _id: merchantProduct._id }, { $inc: { stock: ref.quantity } });
  }
}

/**
 * Load → change → save one order with optimistic concurrency: the save only succeeds against the
 * version that was read, otherwise the whole step is re-run on fresh data. `mutate` must only
 * change the document; it returns { result, after } where `after` (stock moves etc.) runs once,
 * only after the save succeeded — so a retry never repeats a side effect.
 */
async function updateOrderWithRetry(orderId, mutate, attempts = 8) {
  for (let attempt = 1; ; attempt++) {
    const order = await Order.findById(orderId);
    if (!order) throw httpError(404, 'Order not found');
    const { result, after } = (await mutate(order)) || {};
    order.increment();
    try {
      await order.save();
    } catch (error) {
      if (error.name === 'VersionError' && attempt < attempts) continue;
      throw error;
    }
    if (after) await after();
    return { order, result };
  }
}

/** The merchant payout of this line is already in a weekly settlement (frozen). */
function merchantSettlementLocked(order, merchantId) {
  if (!merchantId) return false;
  const payout = (order.merchantPayouts || []).find(p => idStr(p.merchantId) === String(merchantId));
  return !!payout && (['processing', 'settled'].includes(payout.settlementStatus) || !!payout.settlementId);
}
const lineSettlementLocked = (order, item) => merchantSettlementLocked(order, idStr(item.assignedMerchantId));

const STATUS_RANK = { pending: 0, assigned: 1, processing: 2, shipped: 3, delivered: 4 };

/**
 * Why `status` can't be applied to the line, or null. Delivered/cancelled lines are final; a line
 * must have a merchant before it can move along; merchants only move forward; lines whose payout
 * is in a settlement are frozen.
 */
function itemTransitionError(order, item, status, role) {
  const from = item.itemStatus;
  if (from === status) return null;
  if (from === 'delivered' || from === 'cancelled') return `Item is already ${from}`;
  if (lineSettlementLocked(order, item)) return 'This item is part of a merchant settlement and can no longer be changed';
  if (status === 'cancelled') return null;
  if (status === 'pending') return 'An item cannot be moved back to pending';
  if (!item.assignedMerchantId) return 'Assign a merchant to this item first';
  if (role !== 'admin' && STATUS_RANK[status] < STATUS_RANK[from]) return `Item cannot go back from ${from} to ${status}`;
  return null;
}

/** Lifecycle event for an item status change. */
function itemStatusEvent(status, order) {
  switch (status) {
    case 'processing': return 'order_accepted';
    case 'shipped': return 'order_shipped';
    case 'delivered': return 'order_delivered';
    case 'cancelled': return order.orderStatus === 'cancelled' ? 'order_cancelled' : 'item_cancelled';
    default: return 'order_status_updated';
  }
}

/**
 * Apply validated item status changes to the document: delivery time; on cancel the order is
 * re-priced (never upwards) and payouts rebuilt; on delivery only the payouts are refreshed (the
 * bill stays as placed). Returns the stock to give back — run it only after the order saved.
 * @returns {Promise<Array>} stockRef()s of cancelled assigned lines
 */
async function applyItemStatuses(order, changes) {
  const keep = finishedMerchantIds(order);
  const restores = [];
  let cancelled = false;
  let delivered = false;
  for (const { item, status } of changes) {
    if (item.itemStatus === status) continue;
    if (status === 'cancelled') {
      if (item.assignedMerchantId) restores.push(stockRef(item));
      cancelled = true;
    }
    item.itemStatus = status;
    if (status === 'delivered') {
      item.deliveredAt = new Date();
      order.actualDeliveryDate = item.deliveredAt;
      delivered = true;
    }
  }
  order.orderStatus = Order.deriveOrderStatus(order.items);
  if (cancelled) await repriceAfterCancel(order, keep);
  else if (delivered) await syncMerchantPayouts(order);
  return restores;
}

/**
 * ---------------------------
 * CALCULATE CART TOTALS (for checkout preview)
 * ---------------------------
 */
// Guest-accessible: guests get the same settings-driven pricing as logged-in
// customers (fixes guests seeing hardcoded +18% GST). addressId is honored
// only for authenticated users to prevent address-ID probing.
router.post('/calculate-cart-totals', [
  optionalAuth,
  body('items').isArray({ min: 1 }).withMessage('At least one item is required'),
  body('items.*.productId').isMongoId().withMessage('Valid product ID is required'),
  body('items.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { items, addressId, deliveryAddressDetails, deliveryLocation, areaId: requestedAreaId } = req.body;

    const calc = await getPricingCalculator();

    // Same area rule as POST /orders: the delivery address decides; the client's areaId is only a
    // browsing estimate when no address is known yet (guest cart)
    const savedAddress = addressId && req.user ? await Address.findOne({ _id: addressId, user: req.user._id }) : null;
    const address = deliveryAddressForArea({ savedAddress, details: deliveryAddressDetails, location: deliveryLocation });
    const areaId = address
      ? await resolveDeliveryAreaId(address)
      : await resolvePricingAreaId({ areaId: requestedAreaId });
    const cityId = await cityIdFor(savedAddress);

    const { lines } = await priceOrderLines(items, { calc, areaId, cityId });
    const totals = calc.calculateOrderTotals(lines, { distance: req.user?.distance || 0 });

    // Same server-side rule as POST /orders, so the preview total matches the placed order.
    const appFirstOrderDiscount = await getAppFirstOrderDiscount({
      source: getOrderSource(req),
      customerId: req.user?.role === 'customer' ? req.user._id : null,
      subtotal: totals.goodsTotal // promo threshold on what the customer pays for goods, in every GST mode
    });

    res.json({
      success: true,
      items: lines.map(line => ({
        productId: line.productId,
        productName: line.productName,
        variantLabel: line.variantLabel,
        quantity: line.quantity,
        unit: line.unit,
        hsnCode: line.hsnCode,
        gstRate: line.gstRate,
        gstAmount: line.gstAmount,
        unitPrice: line.unitPrice,
        totalPrice: line.totalPrice,
        bulkDiscountPerUnit: line.bulkDiscountPerUnit
      })),
      subtotalBeforeGST: totals.subtotalBeforeGST,
      subtotal: totals.subtotal,
      tax: totals.tax,
      deliveryCharges: totals.deliveryCharges,
      platformFee: totals.platformFee,
      appFirstOrderDiscount,
      totalAmount: round2(totals.totalAmount - appFirstOrderDiscount),
      goodsTotal: totals.goodsTotal,
      belowMinimumOrder: !!totals.belowMinimumOrder,
      minimumOrderValue: calc.settings.minimumOrderValue || 0,
      gstBreakdown: publicGstBreakdown(totals.gstBreakdown),
      platformFeeBreakdown: totals.platformFeeBreakdown,
      breakdown: totals.breakdown
    });
  } catch (error) {
    sendError(res, error, 'Calculate cart totals error');
  }
});

/** Seller block for the order's bill (same defaults as GET /settings/public). */
function invoiceSnapshotFrom(settings) {
  const info = settings?.invoiceInfo || {};
  return {
    legalName: info.legalName || 'Chardeevari',
    address: info.address || '',
    gstin: info.gstin || '',
    stateCode: info.stateCode || '20',
    stateName: info.stateName || 'Jharkhand',
    phone: info.phone || ''
  };
}

/** Customer-facing GST breakdown: the merchant/platform GST split would reveal the platform margin. */
function publicGstBreakdown(gstBreakdown) {
  if (!gstBreakdown) return gstBreakdown;
  const { merchantGST, platformGST, ...rest } = gstBreakdown;
  return rest;
}

/** CityMaster id for a saved address's city (legacy city pricing), or null. */
async function cityIdFor(address) {
  if (!address?.city) return null;
  const CityMaster = require('../models/CityMaster');
  const escaped = address.city.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cityMaster = await CityMaster.findOne({ cityName: { $regex: new RegExp(`^${escaped}$`, 'i') } });
  return cityMaster ? cityMaster._id.toString() : null;
}

/**
 * ---------------------------
 * CREATE ORDER
 * ---------------------------
 */
router.post('/', [
  verifyToken,
  requireCustomer,
  body('items').isArray({ min: 1 }).withMessage('At least one item is required'),
  body('items.*.productId').isMongoId().withMessage('Valid product ID is required'),
  body('items.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be at least 1'),
  body('customerPhone').trim().notEmpty().withMessage('Phone number is required'),
  body('customerAddress').trim().notEmpty().withMessage('Address is required'),
  body('paymentMethod').optional().isIn(['cod', 'online', 'bank-transfer']).withMessage('Invalid payment method'),
  body('deliveryInstructions').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { items, customerPhone, customerAddress, customerArea, paymentMethod = 'cod', deliveryInstructions, deliveryLocation, addressId, deliveryAddressDetails } = req.body;

    // GST tax invoice (B2B): `gstInvoiceRequested` + buyer GSTIN; app builds released before it send `requireGSTBill` only
    const gstInvoiceRequested = !!(req.body.gstInvoiceRequested ?? req.body.requireGSTBill);
    // GSTIN is optional (B2C tax invoice); when given it must be a valid 15-character GSTIN
    const buyerGstin = gstInvoiceRequested ? String(req.body.buyerGstin || '').trim().toUpperCase() : '';
    if (buyerGstin && !GSTIN_RE.test(buyerGstin)) {
      return res.status(400).json({ message: 'Enter a valid 15-character GSTIN or leave it blank' });
    }

    const pricingCalculator = await getPricingCalculator();

    // Delivery area comes only from the delivery address (saved address, address details or the
    // delivery location's coordinates/pincode); a client-sent areaId is ignored. No area ⇒ default prices, no routing.
    const pricingAddress = addressId ? await Address.findOne({ _id: addressId, user: req.user._id }) : null;
    if (addressId && !pricingAddress) return res.status(400).json({ message: 'Delivery address not found' });
    const areaId = await resolveDeliveryAreaId(
      deliveryAddressForArea({ savedAddress: pricingAddress, details: deliveryAddressDetails, location: deliveryLocation })
    );
    const cityId = await cityIdFor(pricingAddress);

    const { lines: orderItems, products } = await priceOrderLines(items, { calc: pricingCalculator, areaId, cityId });
    const routingLines = orderItems.map((line, i) => ({ product: products[i], variantLabel: line.variantLabel, quantity: line.quantity }));
    const totalWeight = orderItems.reduce((sum, line) => sum + line.weight * line.quantity, 0);
    orderItems.forEach(line => { line.assignedMerchantId = null; line.itemStatus = 'pending'; });

    const totals = pricingCalculator.calculateOrderTotals(orderItems, { distance: req.user.distance || 0 });
    if (totals.belowMinimumOrder) {
      return res.status(400).json({
        message: `Minimum order value is ₹${pricingCalculator.settings.minimumOrderValue}. Please add more items.`,
        belowMinimumOrder: true,
        minimumOrderValue: pricingCalculator.settings.minimumOrderValue
      });
    }

    // App first-order promo (server-authoritative; platform-funded, GST untouched)
    const source = getOrderSource(req);
    const appFirstOrderDiscount = await getAppFirstOrderDiscount({
      source,
      customerId: req.user._id,
      subtotal: totals.goodsTotal // promo threshold on what the customer pays for goods, in every GST mode
    });
    const totalAmount = round2(totals.totalAmount - appFirstOrderDiscount);

    // The customer confirmed a total on the checkout screen; prices/settings changed since ⇒ ask to review
    const { expectedTotalAmount } = req.body;
    if (expectedTotalAmount != null && !(Math.abs(totalAmount - Number(expectedTotalAmount)) <= 0.005)) {
      return res.status(409).json({ code: 'PRICE_CHANGED', message: 'Prices changed — please review your order', totalAmount });
    }

    // Handle address creation/update - ensure we always have an addressId
    let finalAddressId = addressId;

    if (deliveryAddressDetails && !addressId) {
      // Create new address if no addressId provided (web app scenario)
      try {
        const { areaId: _clientAreaId, ...details } = deliveryAddressDetails;
        const newAddress = new Address({
          ...details,
          areaId, // server-resolved from the address, never the client's
          user: req.user._id,
          title: deliveryAddressDetails.title || 'Order Address',
          addressType: deliveryAddressDetails.addressType || 'other',
          deliveryInstructions: deliveryInstructions || deliveryAddressDetails.deliveryInstructions,
          isDefault: false
        });
        const createdAddress = await newAddress.save();
        finalAddressId = createdAddress._id;
      } catch (addressError) {
        console.error('Address creation error:', addressError);
        return res.status(400).json({ message: 'Failed to create delivery address' });
      }
    } else if (!finalAddressId && deliveryLocation) {
      // Address from the delivery location; city/state come from the resolved service area when missing
      const area = areaId ? await Area.findById(areaId).select('name cityName').lean() : null;
      const addressData = {
        fullName: deliveryLocation.receiverName || req.user.name,
        phoneNumber: deliveryLocation.receiverPhone || customerPhone,
        addressLine1: deliveryLocation.address || customerAddress,
        area: deliveryLocation.area || area?.name || req.user.area,
        city: deliveryLocation.city || area?.cityName || '',
        state: deliveryLocation.state || (area ? 'Jharkhand' : ''),
        pincode: deliveryLocation.pincode || '',
        coordinates: Array.isArray(deliveryLocation.coordinates)
          ? { longitude: deliveryLocation.coordinates[0], latitude: deliveryLocation.coordinates[1] }
          : undefined
      };
      const newAddress = new Address({
        ...addressData,
        areaId,
        user: req.user._id,
        title: 'Order Address',
        addressType: 'other',
        deliveryInstructions: deliveryInstructions || '',
        isDefault: false
      });
      const invalid = newAddress.validateSync();
      if (invalid) {
        const missing = Object.keys(invalid.errors).join(', ');
        return res.status(400).json({ message: `Delivery address is incomplete (${missing}). Please choose or add a full address.` });
      }
      finalAddressId = (await newAddress.save())._id;
    }

    // Ensure we have an address ID
    if (!finalAddressId) {
      return res.status(400).json({ message: 'Delivery address is required' });
    }

    // Delivery area name: the delivery address's area, else the resolved service area, else the profile/body
    const deliveryAddress = await Address.findById(finalAddressId);
    const resolvedArea = areaId ? await Area.findById(areaId).select('name').lean() : null;
    const finalCustomerArea = deliveryAddress?.area || deliveryLocation?.area || deliveryAddressDetails?.area ||
      resolvedArea?.name || req.user.area || customerArea || 'Unspecified';

    // Fetch address details to get coordinates
    let finalDeliveryLocation;
    if (finalAddressId) {
      const address = deliveryAddress;
      if (address) {
        // Convert coordinates from {latitude, longitude} to [longitude, latitude] GeoJSON format
        let coordinates = [0, 0];
        if (address.coordinates && address.coordinates.longitude && address.coordinates.latitude) {
          coordinates = [address.coordinates.longitude, address.coordinates.latitude];
        }

        finalDeliveryLocation = {
          type: 'Point',
          coordinates: coordinates,
          address: `${address.addressLine1}, ${address.addressLine2 || ''}, ${address.landmark || ''}, ${address.area}, ${address.city}, ${address.state} - ${address.pincode}`.replace(/,\s*,/g, ',').replace(/^,|,$/g, ''),
          area: address.area,
          pincode: address.pincode,
          city: address.city,
          state: address.state,
          isCurrentLocation: deliveryLocation?.isCurrentLocation || false,
          receiverName: address.fullName,
          receiverPhone: address.phoneNumber
        };
      }
    } else if (deliveryLocation && deliveryLocation.coordinates) {
      // Fallback to deliveryLocation if provided
      finalDeliveryLocation = {
        type: 'Point',
        coordinates: Array.isArray(deliveryLocation.coordinates) ? deliveryLocation.coordinates : [0, 0],
        address: deliveryLocation.address || customerAddress,
        area: deliveryLocation.area || customerArea,
        pincode: deliveryLocation.pincode || '',
        city: deliveryLocation.city || '',
        state: deliveryLocation.state || '',
        isCurrentLocation: deliveryLocation.isCurrentLocation || false,
        receiverName: deliveryLocation.receiverName || req.user.name,
        receiverPhone: deliveryLocation.receiverPhone || customerPhone
      };
    }

    // Route each line to the area partner (else a same-zone partner); unrouted lines stay in the claim pool
    const routingPlan = await planAreaRouting(areaId, routingLines);
    orderItems.forEach((item, i) => { item.routing = routingPlan[i].routing; });

    const order = new Order({
      customerId: req.user._id,
      customerName: req.user.name,
      customerPhone,
      customerAddress,
      customerArea: finalCustomerArea,
      deliveryAddressId: finalAddressId, // Always have an address ID now
      areaId,
      deliveryLocation: finalDeliveryLocation,
      items: orderItems,
      subtotal: totals.subtotal,
      subtotalBeforeGST: totals.subtotalBeforeGST, // Base amount before GST
      tax: totals.tax,
      deliveryCharge: totals.deliveryCharges,
      platformFee: totals.platformFee || 0,
      totalAmount,
      source,
      appFirstOrderDiscount,
      paymentMethod,
      deliveryInstructions,
      expectedDeliveryDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      pricingBreakdown: totals.breakdown, // Store pricing settings used
      gstBreakdown: totals.gstBreakdown,  // Store split GST breakdown
      deliverySplit: totals.deliverySplit,  // Store delivery fee split
      // Rates this order was priced with; re-pricing after a cancellation uses these, never today's settings
      pricingSnapshot: pricingCalculator.pricingSnapshot(),
      // Seller details as on the day of the order (bills are never re-issued with later settings)
      invoiceSnapshot: invoiceSnapshotFrom(pricingCalculator.settings),
      gstInvoiceRequested,
      requireGSTBill: gstInvoiceRequested,
      buyerGstin
    });

    await order.save();

    // Auto-assign routed lines through the normal assignment (stock, merchant price lock, payout)
    let placedOrder = order;
    const autoAssigned = [];
    for (let i = 0; i < routingPlan.length; i++) {
      const { merchant } = routingPlan[i];
      if (!merchant) continue;
      const itemId = order.items[i]._id;
      try {
        placedOrder = await assignMerchantToItem(order._id, itemId, merchant._id, { validateMerchant: true });
        autoAssigned.push({ itemId, merchantId: merchant._id, merchantName: merchant.businessName || merchant.name, routing: routingPlan[i].routing });
      } catch (assignError) {
        console.warn(`Area routing: could not assign item ${itemId} to ${merchant._id}: ${assignError.message}`);
        placedOrder = await Order.findOneAndUpdate(
          { _id: order._id, 'items._id': itemId },
          { $set: { 'items.$.routing': 'unassigned' } },
          { new: true }
        );
      }
    }

    console.log(`✅ Order ${order.orderNumber} saved with ${order.items.length} item(s):`);
    order.items.forEach((item, i) => {
      console.log(`   [${i+1}] ${item.productName} | variantLabel: ${item.variantLabel || 'none'} | qty: ${item.quantity} | price: ₹${item.unitPrice}`);
    });
    console.log(`   deliveryLocation: ${order.deliveryLocation?.coordinates || 'none'} (${order.deliveryLocation?.city || 'unknown'})`);

    // Send immediate response with cleaned order (but preserve internal data in DB)
    res.status(201).json({
      message: 'Order placed successfully',
      order: cleanOrderResponse(placedOrder, { viewer: viewerOf(req) }),
      // Include pricing breakdown in response for order confirmation
      pricingBreakdown: { ...totals, gstBreakdown: publicGstBreakdown(totals.gstBreakdown), deliverySplit: undefined, appFirstOrderDiscount, totalAmount }
    });

    // Handle all heavy operations in background (async, non-blocking)
    setImmediate(async () => {
      try {
        // Stock will be reserved when merchant accepts the order, not at placement
        // await reserveStockForOrder(order);

        // Background logging
        console.log(`📋 [Background] Logging order_created event for ${order.orderNumber}...`);
        await OrderLogService.logOrderEvent(
          'order_created',
          order,
          {
            userId: req.user._id,
            userType: 'customer',
            userName: req.user.name,
            userEmail: req.user.email,
            userPhone: req.user.phone || customerPhone
          },
          req,
          {
            metadata: {
              itemCount: orderItems.length,
              totalWeight: totalWeight,
              paymentMethod: paymentMethod,
              source,
              appFirstOrderDiscount
            }
          }
        );

        // Same assignment event as a manual assign, once per auto-routed line
        for (const assigned of autoAssigned) {
          await OrderLogService.logOrderEvent(
            'order_assigned',
            placedOrder,
            { userType: 'system', userName: `Area routing (${assigned.routing})`, merchantName: assigned.merchantName },
            req,
            {
              previousStatus: 'pending',
              metadata: {
                merchantId: assigned.merchantId,
                itemId: assigned.itemId,
                assignedBy: 'area-routing',
                routing: assigned.routing
              }
            }
          );
        }

        // Background abandoned cart conversion
        await AbandonedCartService.markAsConverted(req.user._id, order._id);

        // Alert the admin/owner about the new order (non-blocking, best-effort).
        // Primary channel: WhatsApp via MSG91. Email is opt-in (SMTP currently unreliable).
        try {
          const waResult = await MSG91Service.sendOrderAlertToAdmin(order);
          if (waResult.success) {
            console.log(`📲 [Background] New-order WhatsApp alert sent to admin for ${order.orderNumber} (${waResult.channel})`);
          } else {
            console.warn(`📲 [Background] New-order WhatsApp alert not sent for ${order.orderNumber}:`, waResult.error);
          }
        } catch (waError) {
          console.error('Admin new-order WhatsApp alert failed:', waError.message);
        }

        if (process.env.ADMIN_EMAIL_ALERTS_ENABLED === 'true') {
          try {
            const adminResult = await EmailService.sendNewOrderToAdmin(order);
            if (adminResult.success) {
              console.log(`📧 [Background] New-order admin email sent for ${order.orderNumber} (${adminResult.channel})`);
            } else {
              console.warn(`📧 [Background] New-order admin email not sent for ${order.orderNumber}: ${adminResult.error}`);
            }
          } catch (emailError) {
            console.error('Admin new-order email failed:', emailError.message);
          }
        }
      } catch (backgroundError) {
        console.error('Background operation failed during order creation:', backgroundError);
      }
    });
  } catch (error) {
    sendError(res, error, 'Place order error');
  }
});

/**
 * ---------------------------
 * APP FIRST-ORDER OFFER (₹50 off the first app order ≥ ₹1,000)
 * ---------------------------
 * `eligible` = the customer has no prior non-cancelled app order. The subtotal
 * threshold is applied at pricing time (calculate-cart-totals / POST /orders).
 */
router.get('/app-offer', [verifyToken, requireCustomer], async (req, res) => {
  try {
    res.json({
      eligible: await hasNoPriorAppOrder(req.user._id),
      amount: APP_FIRST_ORDER_DISCOUNT,
      minSubtotal: APP_FIRST_ORDER_MIN_SUBTOTAL
    });
  } catch (error) {
    console.error('App offer error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * ---------------------------
 * GET ORDERS (with role filters)
 * ---------------------------
 */
router.get('/', verifyToken, async (req, res) => {
  try {
    const { status } = req.query;
    // Pagination: ?page (1-based) & ?limit (default 10, max 100); ?q searches order number, customer name/phone
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const q = String(req.query.q || '').trim().slice(0, 60);
    let filter = {};

    // Filter based on role
    if (req.user.role === 'customer') {
      filter.customerId = req.user._id;
    } else if (req.user.role === 'merchant') {
      const merchant = await Merchant.findById(req.user._id);
      if (!merchant) return res.json({ orders: [], totalPages: 0, currentPage: page, total: 0 });
      // Only orders with lines assigned to this merchant
      filter['items.assignedMerchantId'] = merchant._id;

      // Also restrict to the merchant's city (aliases: same city can have multiple spellings)
      if (merchant.city) {
        const CITY_ALIASES = {
          'bangalore': ['bangalore', 'bengaluru', 'bengalooru'],
          'bengaluru': ['bangalore', 'bengaluru', 'bengalooru'],
          'mumbai': ['mumbai', 'bombay'],
          'bombay': ['mumbai', 'bombay'],
          'chennai': ['chennai', 'madras'],
          'madras': ['chennai', 'madras'],
          'kolkata': ['kolkata', 'calcutta'],
          'calcutta': ['kolkata', 'calcutta'],
        };
        const aliasNames = CITY_ALIASES[merchant.city.toLowerCase()] || [merchant.city.toLowerCase()];
        const cityAddresses = await Address.find({
          city: { $in: aliasNames.map(c => new RegExp(`^${c}$`, 'i')) }
        }).distinct('_id');
        filter.deliveryAddressId = { $in: cityAddresses };
      }
    }

    if (status) {
      filter['items.itemStatus'] = String(status); // match the updated field name
    }
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ orderNumber: re }, { customerName: re }, { customerPhone: re }];
    }

    // Fetch orders with pagination
    const orders = await Order.find(filter)
      .populate('customerId', 'name email')
      .populate('items.productId', 'name images')
      .populate('items.assignedMerchantId', 'name businessName contact area')
      .populate('deliveryAddressId', 'fullName phoneNumber addressLine1 addressLine2 landmark area city state pincode addressType title')
      .sort({ createdAt: -1 })
      .limit(limit)
      .skip((page - 1) * limit);

    const total = await Order.countDocuments(filter);

    // Merchants get only their own lines, their own stored payout (merchantPayout) and their share of the totals
    res.json({
      orders: cleanOrderResponse(orders, { viewer: viewerOf(req) }),
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      limit,
      total
    });
  } catch (error) {
    sendError(res, error, 'Get orders error');
  }
});


/**
 * ---------------------------
 * GET ORDER BY ID
 * ---------------------------
 */
router.get('/:id', verifyToken, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
      .populate('customerId', 'name email phone')
      .populate('items.productId', 'name images')
      .populate('items.assignedMerchantId', 'name businessName contact area')
      .populate('deliveryAddressId', 'fullName phoneNumber addressLine1 addressLine2 landmark area city state pincode addressType title');

    if (!order) return res.status(404).json({ message: 'Order not found' });

    if (req.user.role === 'customer' && order.customerId._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    if (req.user.role === 'merchant' && !order.items.some(i => idStr(i.assignedMerchantId) === String(req.user._id))) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    res.json({ order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
  } catch (error) {
    sendError(res, error, 'Get order error');
  }
});

/**
 * ---------------------------
 * ASSIGN MERCHANT TO ITEM
 * ---------------------------
 */
router.put('/:orderId/items/:itemId/assign', [
  verifyToken,
  requireMerchantOrAdmin,
], async (req, res) => {
  try {
    const { orderId, itemId } = req.params;
    let merchantId;

    if (req.user.role === 'merchant') {
      // merchant assigns only themselves
      const merchant = await Merchant.findById(req.user._id);
      if (!merchant) {
        return res.status(400).json({ message: 'Merchant not found' });
      }
      merchantId = merchant._id;
    } else if (req.user.role === 'admin') {
      // admin can choose merchant freely
      if (!req.body.merchantId) {
        return res.status(400).json({ message: 'merchantId is required for admin assignment' });
      }
      merchantId = req.body.merchantId;
    }

    const order = await assignMerchantToItem(orderId, itemId, merchantId, { validateMerchant: true, byMerchant: req.user.role === 'merchant' });

    // Send immediate response with cleaned order
    res.json({ message: "Merchant assigned successfully", order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });

    // Handle logging in background (async, non-blocking)
    setImmediate(async () => {
      try {
        // Get merchant phone from merchant record if user is a merchant
        let userPhone = req.user.phone;
        if (req.user.role === 'merchant') {
          const merchantUser = await Merchant.findById(req.user._id);
          if (merchantUser && merchantUser.contact?.phone) {
            userPhone = merchantUser.contact.phone;
          }
        }

        await OrderLogService.logOrderEvent(
          'order_assigned',
          order,
          {
            userId: req.user._id,
            userType: req.user.role,
            merchantName: req.user.name,
            merchantEmail: req.user.email,
            merchantPhone: userPhone
          },
          req,
          {
            previousStatus: 'pending',
            metadata: {
              merchantId: merchantId,
              itemId: itemId,
              assignedBy: req.user.role
            }
          }
        );
      } catch (backgroundError) {
        console.error('Background operation failed during merchant assignment:', backgroundError);
      }
    });
  } catch (error) {
    sendError(res, error, 'Assign item error');
  }
});

/**
 * ---------------------------
 * BULK ASSIGN MERCHANT TO ITEMS
 * ---------------------------
 */
router.put('/:orderId/items/bulk-assign', [
  verifyToken,
  requireMerchantOrAdmin,
  body('itemIds').isArray({ min: 1 }).withMessage('At least one item ID is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { orderId } = req.params;
    const { itemIds } = req.body;

    console.log(`\n🔵 BULK ASSIGN REQUEST:`, JSON.stringify({
      orderId,
      itemIds,
      merchantRole: req.user.role,
      merchantId: req.user._id
    }, null, 2));

    let merchantId;

    if (req.user.role === 'merchant') {
      const merchant = await Merchant.findById(req.user._id);
      if (!merchant) {
        return res.status(400).json({ message: 'Merchant not found' });
      }
      merchantId = merchant._id;
    } else if (req.user.role === 'admin') {
      if (!req.body.merchantId) {
        return res.status(400).json({ message: 'merchantId is required for admin assignment' });
      }
      merchantId = req.body.merchantId;
    }

    let order;
    const assignedItems = [];
    const failedItems = [];

    // Assign all items
    for (const itemId of itemIds) {
      try {
        order = await assignMerchantToItem(orderId, itemId, merchantId, { validateMerchant: true, byMerchant: req.user.role === 'merchant' });
        assignedItems.push(itemId);
      } catch (error) {
        console.error(`Failed to assign item ${itemId}:`, error.message);
        failedItems.push({ itemId, error: error.message });
        // Continue with other items even if one fails
      }
    }

    if (assignedItems.length === 0) {
      return res.status(400).json({
        message: 'Failed to assign any items',
        failedItems
      });
    }

    // Send immediate response with cleaned order
    res.json({
      message: `${assignedItems.length} item(s) assigned successfully${failedItems.length > 0 ? `, ${failedItems.length} failed` : ''}`,
      order: cleanOrderResponse(order, { viewer: viewerOf(req) }),
      assignedItemsCount: assignedItems.length,
      totalItemsCount: itemIds.length,
      failedItems: failedItems.length > 0 ? failedItems : undefined
    });

    // Handle logging in background
    setImmediate(async () => {
      try {
        let userPhone = req.user.phone;
        if (req.user.role === 'merchant') {
          const merchantUser = await Merchant.findById(req.user._id);
          if (merchantUser && merchantUser.contact?.phone) {
            userPhone = merchantUser.contact.phone;
          }
        }

        await OrderLogService.logOrderEvent(
          'order_assigned',
          order,
          {
            userId: req.user._id,
            userType: req.user.role,
            merchantName: req.user.name,
            merchantEmail: req.user.email,
            merchantPhone: userPhone
          },
          req,
          {
            previousStatus: 'pending',
            metadata: {
              merchantId: merchantId,
              itemIds: assignedItems,
              bulkAssignment: true,
              assignedBy: req.user.role
            }
          }
        );
      } catch (backgroundError) {
        console.error('Background operation failed during bulk assignment:', backgroundError);
      }
    });
  } catch (error) {
    sendError(res, error, 'Bulk assign items error');
  }
});


/**
 * ---------------------------
 * UPDATE ITEM STATUS
 * ---------------------------
 */
const logStatusEvent = (req, order, status, previousStatus, metadata) => setImmediate(async () => {
  try {
    await OrderLogService.logOrderEvent(
      itemStatusEvent(status, order),
      order,
      { userId: req.user._id, userType: req.user.role, userName: req.user.name, userEmail: req.user.email, userPhone: req.user.phone },
      req,
      { previousStatus, metadata: { status, statusChangedBy: req.user.role, ...metadata } }
    );
  } catch (backgroundError) {
    console.error('Background operation failed:', backgroundError);
  }
});

router.put('/:orderId/items/:itemId/status', [
  verifyToken,
  requireMerchantOrAdmin,
  body('status').isIn(['pending', 'assigned', 'processing', 'shipped', 'delivered', 'cancelled']).withMessage('Invalid status'),
  body('note').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { orderId, itemId } = req.params;
    const { status, note } = req.body;

    const { order, result: previousStatus } = await updateOrderWithRetry(orderId, async (order) => {
      const item = order.items.id(itemId);
      if (!item) throw httpError(404, 'Item not found');
      if (req.user.role === 'merchant' && idStr(item.assignedMerchantId) !== String(req.user._id)) {
        throw httpError(403, 'Not authorized');
      }
      const transitionError = itemTransitionError(order, item, status, req.user.role);
      if (transitionError) throw httpError(409, transitionError);

      const previous = item.itemStatus;
      const restores = await applyItemStatuses(order, [{ item, status }]);
      if (note) order.statusHistory.push({ status, timestamp: new Date(), note });
      // Expected delivery 90 minutes after the merchant confirms
      if (status === 'processing' && previous !== 'processing') {
        order.expectedDeliveryDate = new Date(Date.now() + 90 * 60 * 1000);
      }
      return { result: previous, after: () => Promise.all(restores.map(restoreLineStock)) };
    });

    res.json({ message: 'Item status updated successfully', order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
    logStatusEvent(req, order, status, previousStatus, { itemId, note });
  } catch (error) {
    sendError(res, error, 'Update item status error');
  }
});

/**
 * ---------------------------
 * BULK UPDATE ITEM STATUS
 * ---------------------------
 */
router.put('/:orderId/items/bulk-status', [
  verifyToken,
  requireMerchantOrAdmin,
  body('itemIds').isArray({ min: 1 }).withMessage('At least one item ID is required'),
  body('status').isIn(['pending', 'assigned', 'processing', 'shipped', 'delivered', 'cancelled']).withMessage('Invalid status'),
  body('note').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { orderId } = req.params;
    const { itemIds, status, note } = req.body;

    const { order, result } = await updateOrderWithRetry(orderId, async (order) => {
      const changes = [];
      const skippedItems = [];
      for (const itemId of itemIds) {
        const item = order.items.id(itemId);
        if (!item) {
          skippedItems.push({ itemId, reason: 'Item not found' });
          continue;
        }
        if (req.user.role === 'merchant' && idStr(item.assignedMerchantId) !== String(req.user._id)) {
          skippedItems.push({ itemId, reason: 'Not authorized' });
          continue;
        }
        const transitionError = itemTransitionError(order, item, status, req.user.role);
        if (transitionError) {
          skippedItems.push({ itemId, reason: transitionError });
          continue;
        }
        changes.push({ item, status });
      }
      if (changes.length === 0) throw httpError(400, 'No items were updated', { skippedItems });

      const restores = await applyItemStatuses(order, changes);
      if (note) order.statusHistory.push({ status, timestamp: new Date(), note });
      return {
        result: { updatedItems: changes.map(c => String(c.item._id)), skippedItems },
        after: () => Promise.all(restores.map(restoreLineStock))
      };
    });

    res.json({
      message: `${result.updatedItems.length} item(s) updated successfully`,
      order: cleanOrderResponse(order, { viewer: viewerOf(req) }),
      updatedItemsCount: result.updatedItems.length,
      totalItemsCount: itemIds.length,
      skippedItems: result.skippedItems.length ? result.skippedItems : undefined
    });
    logStatusEvent(req, order, status, 'various', { itemIds: result.updatedItems, note, bulkUpdate: true });
  } catch (error) {
    sendError(res, error, 'Bulk update item status error');
  }
});

/**
 * ---------------------------
 * UNDO A MISTAKEN DELIVERY (Admin)
 * ---------------------------
 * delivered → shipped. Not allowed once the merchant's payout is in a settlement.
 */
router.put('/admin/:orderId/items/:itemId/undo-delivery', [
  verifyToken,
  requireAdmin,
  body('reason').trim().notEmpty().withMessage('A reason is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array(), message: 'A reason is required' });

    const { orderId, itemId } = req.params;
    const { reason } = req.body;
    const { order } = await updateOrderWithRetry(orderId, async (order) => {
      const item = order.items.id(itemId);
      if (!item) throw httpError(404, 'Item not found');
      if (item.itemStatus !== 'delivered') throw httpError(400, 'Only a delivered item can be undone');
      if (lineSettlementLocked(order, item)) throw httpError(409, 'This item is part of a merchant settlement and can no longer be changed');

      item.itemStatus = 'shipped';
      item.deliveredAt = undefined;
      const stillDelivered = order.items.filter(i => i.itemStatus === 'delivered' && i.deliveredAt);
      order.actualDeliveryDate = stillDelivered.length
        ? new Date(Math.max(...stillDelivered.map(i => i.deliveredAt.getTime())))
        : undefined;
      order.orderStatus = Order.deriveOrderStatus(order.items);
      if (order.orderStatus !== 'delivered' && order.paymentStatus === 'paid' && order.paymentMethod === 'cod') {
        order.paymentStatus = 'pending';
      }
      order.statusHistory.push({ status: 'shipped', timestamp: new Date(), note: `Delivery undone: ${reason}` });
      await syncMerchantPayouts(order);
      return {};
    });

    res.json({ message: 'Delivery undone', order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
    setImmediate(async () => {
      try {
        await OrderLogService.logOrderEvent(
          'order_status_updated',
          order,
          { userId: req.user._id, userType: 'admin', userName: req.user.name, userEmail: req.user.email, userPhone: req.user.phone },
          req,
          { previousStatus: 'delivered', metadata: { itemId, status: 'shipped', undoDelivery: true, reason } }
        );
      } catch (backgroundError) {
        console.error('Background operation failed during undo delivery:', backgroundError);
      }
    });
  } catch (error) {
    sendError(res, error, 'Undo delivery error');
  }
});

/**
 * Cancel every line that can still be cancelled (not delivered/cancelled). Customers can't cancel
 * once any line has shipped or been delivered; lines frozen in a settlement block cancellation.
 * Re-prices the order (never upwards) and rebuilds payouts. Returns the cancelled line ids and the
 * stock to give back after the save.
 */
async function cancelOrderLines(order, role) {
  if (order.orderStatus === 'cancelled') throw httpError(400, 'Order is already cancelled');
  const open = order.items.filter(i => i.itemStatus !== 'delivered' && i.itemStatus !== 'cancelled');
  if (!open.length) throw httpError(400, 'Cannot cancel a delivered order');
  if (role === 'customer' && order.items.some(i => i.itemStatus === 'shipped' || i.itemStatus === 'delivered')) {
    throw httpError(400, 'This order has already been dispatched and can no longer be cancelled');
  }
  if (open.some(i => lineSettlementLocked(order, i))) {
    throw httpError(409, 'Part of this order is in a merchant settlement and can no longer be cancelled');
  }
  const itemIds = open.map(i => String(i._id));
  const restores = await applyItemStatuses(order, open.map(item => ({ item, status: 'cancelled' })));
  // A fully cancelled prepaid order is refunded ('cancelled' is not a paymentStatus; COD stays as is)
  if (order.orderStatus === 'cancelled' && order.paymentStatus === 'paid') order.paymentStatus = 'refunded';
  return { result: itemIds, after: () => Promise.all(restores.map(restoreLineStock)) };
}

const logOrderCancelled = (req, order, previousStatus, cancelledIds) => setImmediate(async () => {
  try {
    await OrderLogService.logOrderEvent(
      'order_cancelled',
      order,
      { userId: req.user._id, userType: req.user.role, userName: req.user.name, userEmail: req.user.email, userPhone: req.user.phone },
      req,
      { previousStatus, metadata: { cancelledBy: req.user.role, itemIds: cancelledIds, stockRestored: true } }
    );
  } catch (backgroundError) {
    console.error('Background operation failed during cancellation:', backgroundError);
  }
});

/**
 * ---------------------------
 * CANCEL ORDER (Customer)
 * ---------------------------
 */
router.put('/:id/cancel', [verifyToken, requireCustomer], async (req, res) => {
  try {
    let previousStatus;
    const { order, result: cancelledIds } = await updateOrderWithRetry(req.params.id, async (order) => {
      if (order.customerId.toString() !== req.user._id.toString()) throw httpError(403, 'Not authorized');
      previousStatus = order.orderStatus;
      return cancelOrderLines(order, 'customer');
    });
    res.json({ message: 'Order cancelled successfully', order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
    logOrderCancelled(req, order, previousStatus, cancelledIds);
  } catch (error) {
    sendError(res, error, 'Cancel order error');
  }
});

/**
 * ---------------------------
 * ADMIN CANCEL ORDER
 * ---------------------------
 */
router.put('/admin/:id/cancel', [verifyToken, requireAdmin], async (req, res) => {
  try {
    let previousStatus;
    const { order, result: cancelledIds } = await updateOrderWithRetry(req.params.id, async (order) => {
      previousStatus = order.orderStatus;
      return cancelOrderLines(order, 'admin');
    });
    res.json({ message: 'Order cancelled successfully by admin', order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
    logOrderCancelled(req, order, previousStatus, cancelledIds);
  } catch (error) {
    sendError(res, error, 'Admin cancel order error');
  }
});

router.put("/:orderId/assign-merchant", [verifyToken, requireAdmin], async (req, res) => {
  const { merchantId, itemId } = req.body;
  try {
    const order = await assignMerchantToItem(
      req.params.orderId,
      itemId,
      merchantId,
      { validateMerchant: !!merchantId, allowReassign: true }
    );

    res.json({ success: true, order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });
  } catch (error) {
    sendError(res, error, 'Assign merchant error');
  }
});

/**
 * Assign an order line to a merchant: takes the line's quantity from the merchant's stock for
 * that size, locks the merchant's own cost on the line, and rebuilds payouts and order status.
 * Without merchantId the partner is picked by the routing rule (area → zone → citywide).
 * options.byMerchant: the merchant takes the line itself (claim) — it must serve the order's area.
 * options.allowReassign (admin): move a line that is assigned but not yet shipped to another
 * merchant; the previous merchant gets its stock back.
 * A merchant whose payout on this order is already in a settlement can't take more of its lines.
 * @throws httpError(400/403/404/409) for business-rule failures
 */
async function assignMerchantToItem(orderId, itemId, merchantId, options = { validateMerchant: true }) {
  const order = await Order.findById(orderId);
  if (!order) throw httpError(404, 'Order not found');

  const item = order.items.id(itemId);
  if (!item) throw httpError(404, 'Order item not found');
  if (item.itemStatus === 'cancelled' || item.itemStatus === 'delivered') {
    throw httpError(409, `Item is already ${item.itemStatus}`);
  }

  const previousMerchantId = idStr(item.assignedMerchantId);
  if (previousMerchantId) {
    if (!options.allowReassign) throw httpError(409, 'Item already assigned to another merchant');
    if (item.itemStatus === 'shipped') throw httpError(409, 'A shipped item cannot be reassigned');
    if (lineSettlementLocked(order, item)) throw httpError(409, 'This item is part of a merchant settlement and can no longer be changed');
    if (merchantId && String(merchantId) === previousMerchantId) throw httpError(409, 'Item is already assigned to this merchant');
  }

  const product = await Product.findById(item.productId).populate('category', 'name');
  if (!product) throw httpError(400, 'Product no longer exists');
  const city = order.deliveryLocation?.city || null;

  let merchant;
  if (merchantId) {
    if (options.validateMerchant) {
      const productExists = await MerchantProduct.exists({ productId: item.productId, merchantId, enabled: true });
      if (!productExists) throw httpError(400, 'Selected merchant does not sell this product or is inactive');
    }
    merchant = await Merchant.findById(merchantId);
    if (!merchant) throw httpError(404, 'Merchant not found');
    if (!['approved', 'active'].includes(merchant.activeStatus) || merchant.isActive === false) {
      throw httpError(400, 'Selected merchant is not active');
    }
    if (options.byMerchant && !(await merchantServesOrder({ merchant, areaId: order.areaId, city, product }))) {
      throw httpError(403, 'This order is outside your delivery area');
    }
  } else {
    merchant = await pickRoutedMerchant({
      areaId: order.areaId, city, product, variantLabel: item.variantLabel || null, quantity: item.quantity,
      excludeIds: [previousMerchantId, ...order.merchantPayouts.filter(p => merchantSettlementLocked(order, p.merchantId)).map(p => p.merchantId)]
        .filter(Boolean)
    });
    if (!merchant) throw httpError(400, 'No partner serving this delivery area has enough stock for this item');
  }

  // Its payout on this order is frozen in a settlement: a new line could never be paid out or delivered
  if (merchantSettlementLocked(order, merchant._id)) {
    throw httpError(409, 'This merchant\'s payout for this order is already in a settlement; assign the item to another merchant');
  }

  const merchantProduct = await MerchantProduct.findOne({ productId: item.productId, merchantId: merchant._id, enabled: true });
  if (!merchantProduct) throw httpError(400, 'Merchant product not found');

  const variantLabel = lineVariantLabel(item, merchantProduct);
  const sizeEntry = variantLabel ? merchantProduct.variantPricing.find(v => v.label === variantLabel) : null;
  if (merchantProduct.variantPricing?.length && !sizeEntry) {
    throw httpError(400, `Merchant does not stock size ${variantLabel || '(none)'} of ${item.productName}`);
  }

  // Take the stock first (atomic, per size); give it back if the line can't be taken
  if (!(await deductMerchantStock(merchantProduct, variantLabel, item.quantity))) {
    const available = sizeEntry ? sizeEntry.stock : merchantProduct.stock;
    throw httpError(400, `Insufficient stock. Available: ${Math.max(0, available || 0)}, Required: ${item.quantity}`);
  }

  // The assigned merchant's own cost (ex-GST, capped at the line price); unknown cost stays unset
  const rawCost = sizeEntry ? sizeEntry.price : merchantProduct.price;
  const setFields = {
    'items.$[elem].assignedMerchantId': merchant._id,
    'items.$[elem].assignedMerchantName': merchant.name || merchant.businessName || '',
    'items.$[elem].itemStatus': 'assigned'
  };
  const unsetFields = {};
  if (rawCost > 0) {
    const cost = merchantUnitCost(rawCost, item, order.gstBreakdown?.mode || 'no-gst');
    setFields['items.$[elem].merchantUnitPrice'] = cost;
    setFields['items.$[elem].merchantTotalPrice'] = round2(cost * item.quantity);
  } else {
    unsetFields['items.$[elem].merchantUnitPrice'] = '';
    unsetFields['items.$[elem].merchantTotalPrice'] = '';
  }

  // Atomic: only while the line is still as we saw it (same merchant or none, not cancelled/shipped/delivered)
  // and the merchant's payout isn't locked; bumping the version makes concurrent saves of a stale
  // copy of this order fail and retry on fresh data.
  const assigned = await Order.findOneAndUpdate(
    {
      _id: orderId,
      items: { $elemMatch: { _id: item._id, assignedMerchantId: previousMerchantId ? item.assignedMerchantId : null, itemStatus: { $in: ['pending', 'approved', 'assigned', 'processing'] } } },
      merchantPayouts: { $not: { $elemMatch: { merchantId: merchant._id, $or: [{ settlementStatus: { $in: ['processing', 'settled'] } }, { settlementId: { $ne: null } }] } } }
    },
    { $set: setFields, ...(Object.keys(unsetFields).length ? { $unset: unsetFields } : {}), $inc: { __v: 1 } },
    { arrayFilters: [{ 'elem._id': item._id }], new: true }
  );
  if (!assigned) {
    await restoreLineStock({ ...stockRef(item), assignedMerchantId: String(merchant._id), variantLabel });
    throw httpError(409, 'Item was changed by someone else (already assigned, cancelled or settled); please refresh');
  }
  if (previousMerchantId) await restoreLineStock(stockRef(item)); // item still describes the previous assignment

  // Payouts and status from the committed assignment (retried if another change lands meanwhile)
  const { order: updated } = await updateOrderWithRetry(orderId, async (fresh) => {
    fresh.orderStatus = Order.deriveOrderStatus(fresh.items);
    await syncMerchantPayouts(fresh);
    return {};
  });
  return updated;
}


// Get unassigned orders (for merchants to claim)
router.get('/status/unassigned', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    const merchant = await Merchant.findById(req.user._id);
    if (!merchant) {
      return res.status(400).json({ message: 'Merchant not found' });
    }

    const merchantProducts = await MerchantProduct.find({
      merchantId: merchant._id,
      enabled: true,
      $or: [
        { stock: { $gt: 0 } },
        { 'variantPricing.stock': { $gt: 0 } }
      ]
    }).select('productId');

    const merchantProductIds = merchantProducts.map(mp => mp.productId.toString());

    if (merchantProductIds.length === 0) {
      return res.json([]); // No products in stock, nothing to assign
    }

    // Get delivery config settings for radius values
    const AppSettings = require('../models/AppSettings');
    const { calculateDistance } = require('../utils/locationUtils');
    const settings = await AppSettings.getSettings();
    const { maxDeliveryRadius = 10 } = settings.deliveryConfig || {};

    // Check if merchant has valid coordinates (not [0, 0])
    const hasValidCoords = merchant.location?.coordinates &&
      merchant.location.coordinates.length === 2 &&
      !(merchant.location.coordinates[0] === 0 && merchant.location.coordinates[1] === 0);

    console.log(`📍 Merchant ${merchant.businessName}: hasValidCoords=${hasValidCoords}, coords=${merchant.location?.coordinates}, radius=${maxDeliveryRadius}km`);

    let unassignedOrders = [];
    const orderDistances = new Map(); // Store distances for each order

    // Base filter for unassigned items that merchant can fulfill
    const baseItemFilter = {
      'items.itemStatus': 'pending',
      'items.assignedMerchantId': null,
      'items.productId': { $in: merchantProductIds }
    };

    if (hasValidCoords) {
      // ========== DISTANCE-BASED FILTERING ==========
      const [merchantLng, merchantLat] = merchant.location.coordinates;

      // Step 1: Find nearby orders using $geoNear aggregation
      const nearbyOrders = await Order.aggregate([
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [merchantLng, merchantLat] },
            distanceField: 'calculatedDistance',
            maxDistance: maxDeliveryRadius * 1000, // km to meters
            spherical: true,
            query: {
              $or: [
                { orderStatus: 'pending' },
                { orderStatus: 'processing' }
              ],
              ...baseItemFilter
            }
          }
        }
      ]);

      console.log(`📍 Found ${nearbyOrders.length} nearby orders within ${maxDeliveryRadius}km`);

      // Mark nearby orders with distance and isNearby flag
      const nearbyOrderIds = nearbyOrders.map(o => o._id.toString());
      nearbyOrders.forEach(order => {
        const distanceKm = Math.round((order.calculatedDistance / 1000) * 10) / 10; // Convert m to km, round to 1 decimal
        orderDistances.set(order._id.toString(), { distance: distanceKm, isNearby: true });
      });

      // Step 2: Find city-wide orders (beyond radius but same city)
      let cityOrders = [];
      if (merchant.city) {
        const _CITY_ALIASES_UNASSIGNED = {
          'bangalore': ['bangalore', 'bengaluru', 'bengalooru'],
          'bengaluru': ['bangalore', 'bengaluru', 'bengalooru'],
          'mumbai': ['mumbai', 'bombay'], 'bombay': ['mumbai', 'bombay'],
          'chennai': ['chennai', 'madras'], 'madras': ['chennai', 'madras'],
          'kolkata': ['kolkata', 'calcutta'], 'calcutta': ['kolkata', 'calcutta'],
        };
        const _cityAliases = _CITY_ALIASES_UNASSIGNED[merchant.city.toLowerCase()] || [merchant.city];
        cityOrders = await Order.find({
          'deliveryLocation.city': { $in: _cityAliases.map(c => new RegExp(`^${c}$`, 'i')) },
          $or: [
            { orderStatus: 'pending' },
            { orderStatus: 'processing' }
          ],
          ...baseItemFilter,
          _id: { $nin: nearbyOrderIds.map(id => require('mongoose').Types.ObjectId.createFromHexString(id)) }
        });

        console.log(`🏙️ Found ${cityOrders.length} additional city-wide orders in ${merchant.city}`);

        // Calculate distance for city orders using Haversine
        cityOrders.forEach(order => {
          const orderCoords = order.deliveryLocation?.coordinates;
          let distanceKm = null;

          if (orderCoords && orderCoords.length === 2 && !(orderCoords[0] === 0 && orderCoords[1] === 0)) {
            const [orderLng, orderLat] = orderCoords;
            distanceKm = calculateDistance(merchantLat, merchantLng, orderLat, orderLng);
            distanceKm = Math.round(distanceKm * 10) / 10; // Round to 1 decimal
          }

          orderDistances.set(order._id.toString(), { distance: distanceKm, isNearby: false });
        });
      }

      // Step 3: Combine nearby and city orders, then populate
      const allOrderIds = [...nearbyOrderIds, ...cityOrders.map(o => o._id.toString())];

      if (allOrderIds.length > 0) {
        unassignedOrders = await Order.find({
          _id: { $in: allOrderIds.map(id => require('mongoose').Types.ObjectId.createFromHexString(id)) }
        })
          .populate('customerId', 'name phone')
          .populate('deliveryAddressId', 'fullName phoneNumber addressLine1 addressLine2 landmark area city state pincode addressType title');
      }

    } else {
      // ========== FALLBACK: CITY-ONLY MATCHING ==========
      console.log(`⚠️ Merchant ${merchant.businessName} has no valid coordinates, falling back to city matching`);

      let cityAddressIds = null;
      if (merchant.city) {
        const _CA = { 'bangalore': ['bangalore', 'bengaluru', 'bengalooru'], 'bengaluru': ['bangalore', 'bengaluru', 'bengalooru'], 'mumbai': ['mumbai', 'bombay'], 'bombay': ['mumbai', 'bombay'], 'chennai': ['chennai', 'madras'], 'madras': ['chennai', 'madras'], 'kolkata': ['kolkata', 'calcutta'], 'calcutta': ['kolkata', 'calcutta'] };
        const _ca = _CA[merchant.city.toLowerCase()] || [merchant.city];
        const cityAddresses = await Address.find({
          city: { $in: _ca.map(c => new RegExp(`^${c}$`, 'i')) }
        }).distinct('_id');
        cityAddressIds = cityAddresses;
        console.log(`🏙️ Found ${cityAddressIds.length} addresses in ${merchant.city}`);
      }

      const orderFilter = {
        $or: [
          { orderStatus: 'pending' },
          { orderStatus: 'processing' }
        ],
        ...baseItemFilter
      };

      if (cityAddressIds && cityAddressIds.length > 0) {
        orderFilter.deliveryAddressId = { $in: cityAddressIds };
      }

      unassignedOrders = await Order.find(orderFilter)
        .populate('customerId', 'name phone')
        .populate('deliveryAddressId', 'fullName phoneNumber addressLine1 addressLine2 landmark area city state pincode addressType title');

      // For city-only fallback, all orders are considered "nearby" (no distance calculation)
      unassignedOrders.forEach(order => {
        orderDistances.set(order._id.toString(), { distance: null, isNearby: true });
      });
    }

    // ========== FILTER AND FORMAT RESPONSE ==========
    // Only lines this merchant may claim: it must serve the order's area/zone (or be a Ranchi citywide partner)
    const productCache = new Map();
    const productFor = async (id) => {
      const key = String(id);
      if (!productCache.has(key)) productCache.set(key, await Product.findById(id).select('category').populate('category', 'name').lean());
      return productCache.get(key);
    };
    const canClaim = async (order, item) => {
      const product = await productFor(item.productId);
      return !!product && merchantServesOrder({ merchant, areaId: order.areaId, city: order.deliveryLocation?.city || null, product });
    };
    const filteredOrders = await Promise.all(
      unassignedOrders.map(async (order) => {
        const orderObj = order.toObject();

        // Debug: Log each item's details
        console.log(`\n=== Order ${order._id} - Merchant: ${merchant.businessName} ===`);
        orderObj.items.forEach((item, index) => {
          const merchantSells = merchantProductIds.includes(item.productId.toString());
          console.log(`  Item ${index + 1}: ${item.productName}`);
          console.log(`    - ProductId: ${item.productId}`);
          console.log(`    - Status: ${item.itemStatus}`);
          console.log(`    - AssignedTo: ${item.assignedMerchantId || 'none'}`);
          console.log(`    - MerchantSells: ${merchantSells}`);
          console.log(`    - WillShow: ${merchantSells && item.itemStatus === 'pending' && item.assignedMerchantId === null}`);
        });

        const candidates = orderObj.items.filter(item =>
          merchantProductIds.includes(item.productId.toString()) &&
          item.itemStatus === 'pending' &&
          item.assignedMerchantId === null
        );
        const filteredItems = [];
        for (const item of candidates) {
          if (await canClaim(orderObj, item)) filteredItems.push(item);
        }

        console.log(`  >> Filtered: ${filteredItems.length} items will be shown`);

        // ESTIMATED payout if this merchant took the shown lines (they are unassigned, so assign them hypothetically)
        const shownIds = new Set(filteredItems.map(i => String(i._id)));
        const estimate = filteredItems.length
          ? await calculateMerchantPayout({
            ...orderObj,
            items: orderObj.items.map(i => (shownIds.has(String(i._id)) ? { ...i, assignedMerchantId: merchant._id } : i))
          }, merchant._id)
          : null;
        const estimatedPayout = estimate && (({ merchantItems, ...rest }) => rest)(estimate);

        // Get distance info for this order
        const distanceInfo = orderDistances.get(order._id.toString()) || { distance: null, isNearby: true };

        return {
          ...orderObj,
          items: filteredItems,
          merchantPayout: estimatedPayout,
          distance: distanceInfo.distance,
          isNearby: distanceInfo.isNearby
        };
      })
    );

    // Filter to only valid orders and sort (nearby first, then by distance)
    const validOrders = filteredOrders
      .filter(order => order.items.length > 0)
      .sort((a, b) => {
        // Nearby orders come first
        if (a.isNearby && !b.isNearby) return -1;
        if (!a.isNearby && b.isNearby) return 1;
        // Within same category, sort by distance (if available)
        if (a.distance !== null && b.distance !== null) {
          return a.distance - b.distance;
        }
        // If one has distance and one doesn't, distance comes first
        if (a.distance !== null) return -1;
        if (b.distance !== null) return 1;
        return 0;
      });

    const nearbyCount = validOrders.filter(o => o.isNearby).length;
    const farCount = validOrders.length - nearbyCount;
    console.log(`\n>> Returning ${validOrders.length} orders to merchant ${merchant.businessName} (${nearbyCount} nearby, ${farCount} city-wide)\n`);

    // Claim pool: whole-order payout data stays hidden; only this merchant's estimate is attached
    res.json(validOrders.map(order => ({
      ...cleanOrderResponse(order),
      merchantPayout: order.merchantPayout,
      distance: order.distance,
      isNearby: order.isNearby
    })));
  } catch (error) {
    console.error('Unassigned order fetch error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});









// POST /orders/:orderId/items/:itemId/reject
router.post("/:orderId/items/:itemId/reject", [verifyToken, requireMerchant], async (req, res) => {
  try {
    const { orderId, itemId } = req.params;
    await Order.updateOne(
      { _id: orderId, "items._id": itemId },
      { $addToSet: { "items.$.rejectedBy": req.user._id } }
    );
    res.json({ success: true });
  } catch (error) {
    console.error('Reject item error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});



// Merchant claims an unassigned item: same path as any assignment (size stock, cost lock, payout)
router.post('/claim', verifyToken, async (req, res) => {
  try {
    if (req.user.role !== 'merchant') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const { orderId, itemId } = req.body;
    const merchant = await Merchant.findById(req.user._id);

    if (!merchant) {
      return res.status(400).json({ message: 'Merchant not found' });
    }

    const order = await assignMerchantToItem(orderId, itemId, merchant._id, { validateMerchant: true, byMerchant: true });

    res.json({ message: 'Order claimed successfully', order: cleanOrderResponse(order, { viewer: viewerOf(req) }) });

    setImmediate(async () => {
      try {
        await OrderLogService.logOrderEvent(
          'order_claimed',
          order,
          {
            userId: req.user._id,
            userType: 'merchant',
            merchantName: merchant.name,
            merchantEmail: merchant.email,
            merchantPhone: merchant.phone
          },
          req,
          {
            previousStatus: 'pending',
            metadata: {
              merchantId: merchant._id,
              itemId: itemId,
              claimMethod: 'self_service'
            }
          }
        );
      } catch (backgroundError) {
        console.error('Background operation failed during order claim:', backgroundError);
      }
    });
  } catch (error) {
    sendError(res, error, 'Claim order error');
  }
});



/**
 * ---------------------------
 * GET ORDER LIFECYCLE (Admin)
 * ---------------------------
 */
router.get('/:orderId/lifecycle', verifyToken, async (req, res) => {
  try {
    const { orderId } = req.params;

    const order = await Order.findById(orderId)
      .select('orderNumber lifecycle customerId customerName orderStatus totalAmount items._id items.assignedMerchantId')
      .populate('customerId', 'name email phone')
      .lean();

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    // Customers see only their own orders; merchants only orders with their items.
    const userId = req.user._id.toString();
    const allowed =
      req.user.role === 'admin' ||
      (req.user.role === 'customer' && order.customerId?._id?.toString() === userId) ||
      (req.user.role === 'merchant' && order.items.some(i => i.assignedMerchantId?.toString() === userId));
    if (!allowed) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const lifecycle = lifecycleForViewer(order, viewerOf(req));
    // Merchants get no whole-order total and no customer contact details here
    res.json({
      success: true,
      order: req.user.role === 'merchant'
        ? { orderNumber: order.orderNumber, orderStatus: order.orderStatus, lifecycle }
        : {
          orderNumber: order.orderNumber,
          customerId: order.customerId,
          customerName: order.customerName,
          orderStatus: order.orderStatus,
          totalAmount: order.totalAmount,
          lifecycle
        }
    });
  } catch (error) {
    sendError(res, error, 'Error fetching order lifecycle');
  }
});

module.exports = router;
