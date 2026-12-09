// Bulk (quantity) pricing. A product's `bulkTiers` kick in once the combined
// quantity of that product in the cart (all sizes together) reaches `minQty`.
// `bulkMode` decides how a tier lowers the unit price P the line resolves to
// (base, variant or city price):
//   flat    → P − discountPerUnit
//   percent → P × (1 − discountPercent/100), rounded to paise
//   perSize → the tier's price for the line's size, if lower than P
// Never above P, never below 0. The server applies the same rule at checkout
// and stays the source of truth for totals.

const MODES = ['flat', 'percent', 'perSize'];

/** 'flat' | 'percent' | 'perSize' for a product or cart item. */
export const bulkMode = (product) => (MODES.includes(product?.bulkMode) ? product.bulkMode : 'flat');

const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));

/** Valid tiers (minQty ≥ 2), ascending by minQty. Works on products and cart items. */
export const bulkTiers = (product) =>
  (product?.bulkTiers || [])
    .filter((t) => Number.isInteger(Number(t?.minQty)) && Number(t.minQty) >= 2)
    .map((t) => ({
      minQty: Number(t.minQty),
      discountPerUnit: Math.max(0, num(t.discountPerUnit) || 0),
      discountPercent: Math.min(90, Math.max(0, num(t.discountPercent) || 0)),
      variantPrices: (t.variantPrices || [])
        .filter((v) => v?.label && num(v.price) >= 0)
        .map((v) => ({ label: v.label, price: Number(v.price) })),
    }))
    .sort((a, b) => a.minQty - b.minQty);

/** Does this tier discount anything at all (regardless of price)? */
const tierDiscounts = (mode, t) =>
  mode === 'percent' ? t.discountPercent > 0 : mode === 'perSize' ? t.variantPrices.length > 0 : t.discountPerUnit > 0;

/** Tiers that actually discount something — what the UI lists. */
export const displayTiers = (product) => {
  const mode = bulkMode(product);
  return bulkTiers(product).filter((t) => tierDiscounts(mode, t));
};

export const hasBulkTiers = (product) => displayTiers(product).length > 0;

/** Tier with the highest minQty ≤ qty, or null. */
export const getBulkTier = (product, qty) =>
  bulkTiers(product).filter((t) => t.minQty <= qty).pop() || null;

/** Unit price under a given tier for normal unit price P and size label. */
export const tierUnitPrice = (product, tier, unitPrice, variantLabel) => {
  const p = Number(unitPrice || 0);
  if (!tier) return p;
  const mode = bulkMode(product);
  let price = p;
  if (mode === 'percent') price = Math.round(p * (1 - tier.discountPercent / 100) * 100) / 100;
  else if (mode === 'perSize') {
    const v = tier.variantPrices.find((x) => x.label === variantLabel);
    if (v && v.price < p) price = v.price;
  } else price = p - tier.discountPerUnit;
  return Math.min(p, Math.max(0, price));
};

/** Bulk unit price for the given group quantity (all sizes of the product). */
export const bulkUnitPrice = (product, unitPrice, groupQty, variantLabel) =>
  tierUnitPrice(product, getBulkTier(product, groupQty), unitPrice, variantLabel);

/** Next tier above qty that lowers this size's unit price further, or null. */
export const nextTier = (product, qty, unitPrice, variantLabel) => {
  const current = bulkUnitPrice(product, unitPrice, qty, variantLabel);
  return (
    bulkTiers(product).find(
      (t) => t.minQty > qty && tierUnitPrice(product, t, unitPrice, variantLabel) < current
    ) || null
  );
};

/** Tier with the biggest saving off unitPrice for this size (lowest minQty on ties). */
export const bestTier = (product, unitPrice, variantLabel) => {
  let best = null;
  let bestOff = 0;
  displayTiers(product).forEach((t) => {
    const off = Number(unitPrice || 0) - tierUnitPrice(product, t, unitPrice, variantLabel);
    if (off > bestOff) { best = t; bestOff = off; }
  });
  return best;
};

/** Lowest perSize price in a tier (the "from ₹Y" label), or null. */
export const lowestTierPrice = (tier) =>
  tier?.variantPrices?.length ? Math.min(...tier.variantPrices.map((v) => v.price)) : null;

/** Map productId → combined quantity of all cart lines of that product. */
export const groupQuantities = (items) => {
  const map = new Map();
  (items || []).forEach((i) => map.set(i._id, (map.get(i._id) || 0) + Number(i.quantity || 0)));
  return map;
};

/** Line total for a cart item ({ price, quantity, bulkTiers, bulkMode, variantLabel }). */
export const lineTotal = (item, groupQty = item.quantity) =>
  bulkUnitPrice(item, item.price, groupQty, item.variantLabel) * item.quantity;
