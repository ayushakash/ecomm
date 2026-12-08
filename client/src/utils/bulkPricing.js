// Bulk (quantity) pricing: a product's `bulkTiers` take a flat ₹ off per unit
// once a cart line reaches `minQty`. The tier applies to whatever unit price the
// line resolves to (base, variant or city price). The server applies the same
// rule at checkout and stays the source of truth for totals.

/** Valid tiers (minQty ≥ 2), ascending by minQty. Works on products and cart items. */
export const bulkTiers = (product) =>
  (product?.bulkTiers || [])
    .filter((t) => Number.isInteger(Number(t?.minQty)) && Number(t.minQty) >= 2 && Number(t?.discountPerUnit) >= 0)
    .map((t) => ({ minQty: Number(t.minQty), discountPerUnit: Number(t.discountPerUnit) }))
    .sort((a, b) => a.minQty - b.minQty);

/** Tiers that actually discount something — what the UI lists. */
export const displayTiers = (product) => bulkTiers(product).filter((t) => t.discountPerUnit > 0);

export const hasBulkTiers = (product) => displayTiers(product).length > 0;

/** Tier with the highest minQty ≤ qty, or null. */
export const getBulkTier = (product, qty) =>
  bulkTiers(product).filter((t) => t.minQty <= qty).pop() || null;

/** max(0, unitPrice − tier discount) for the given quantity. */
export const bulkUnitPrice = (product, unitPrice, qty) =>
  Math.max(0, Number(unitPrice || 0) - (getBulkTier(product, qty)?.discountPerUnit || 0));

/** Next tier above qty that lowers the unit price further, or null. */
export const nextTier = (product, qty) => {
  const current = getBulkTier(product, qty)?.discountPerUnit || 0;
  return bulkTiers(product).find((t) => t.minQty > qty && t.discountPerUnit > current) || null;
};

/** Biggest per-unit discount (lowest minQty on ties) — the card badge. */
export const bestTier = (product) =>
  displayTiers(product).reduce((best, t) => (!best || t.discountPerUnit > best.discountPerUnit ? t : best), null);

/** Line total for a cart item ({ price, quantity, bulkTiers }). */
export const lineTotal = (item) => bulkUnitPrice(item, item.price, item.quantity) * item.quantity;
