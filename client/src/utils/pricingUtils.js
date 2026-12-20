/**
 * Cart / checkout money helpers. Every price and total shown comes from the server's
 * calculate-cart-totals response; these helpers only read it and format rupees to paise.
 */

/** Round to paise. */
export const round2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

/** "1,023.70" — amount to paise without the rupee sign (for i18n strings that add ₹ themselves). */
export const formatAmount = (n) =>
  round2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Server-priced line for a cart item ({ _id, variantLabel }) in a calculate-cart-totals response, or null. */
export const serverLine = (pricing, item) =>
  pricing?.items?.find(
    (l) => String(l.productId) === String(item._id) && (l.variantLabel || null) === (item.variantLabel || null)
  ) || null;

/** What the customer pays for the goods (GST included when charged): the free-delivery and minimum-order base. */
export const goodsTotal = (pricing) => {
  if (!pricing) return 0;
  if (pricing.goodsTotal != null) return pricing.goodsTotal;
  return round2(pricing.subtotal + (pricing.breakdown?.gstMode === 'exclusive' ? pricing.tax : 0));
};

/**
 * Show the base amount / GST lines? Always when GST is added on top (exclusive), or the lines would not add up;
 * with GST inside the prices (inclusive) gstDisplayMode 'no-display' hides them unless a GST invoice is wanted.
 */
export const showGstLines = (pricing, wantsInvoice = false) => {
  if (!pricing || !(pricing.tax > 0)) return false;
  const mode = pricing.breakdown?.gstMode;
  if (mode === 'exclusive') return true;
  return mode === 'inclusive' && (pricing.breakdown?.gstDisplayMode !== 'no-display' || wantsInvoice);
};

/** "Prices include GST" note: GST is inside the prices and its lines are hidden. */
export const showGstIncludedNote = (pricing, wantsInvoice = false) =>
  !!pricing && pricing.tax > 0 && pricing.breakdown?.gstMode === 'inclusive' && !showGstLines(pricing, wantsInvoice);

/** Free-delivery threshold still to reach (0 when not threshold-based or already free). */
export const freeDeliveryShortfall = (pricing) => {
  const config = pricing?.breakdown?.deliveryConfig;
  if (config?.type !== 'threshold' || !(config.freeDeliveryThreshold > 0) || !(pricing.deliveryCharges > 0)) return 0;
  return Math.max(0, round2(config.freeDeliveryThreshold - goodsTotal(pricing)));
};

/**
 * Format price for display (rate calculator; whole rupees)
 * @param {Number} price
 * @param {Boolean} includeCurrency
 * @returns {String}
 */
export const formatPrice = (price, includeCurrency = true) => {
  const formatted = Math.round(price).toLocaleString('en-IN');
  return includeCurrency ? `₹${formatted}` : formatted;
};
