/**
 * Quantity-tier ("bulk rate") pricing. Mirrors the server contract (utils/pricingUtils applyBulkTier):
 * the tier is picked by the combined quantity of every cart line of the product (all sizes together);
 * the effective tier is the one with the highest minQty ≤ that quantity. Modes:
 *  - flat:    max(0, P − discountPerUnit)
 *  - percent: round2(P × (1 − discountPercent/100))
 *  - perSize: variantPrices[label].price when present and < P, else P
 * Never above P, never below 0. Display only — payable totals come from the server.
 */
import type { BulkMode, BulkTier, CartItem } from '../types/models';

type Tiers = readonly BulkTier[] | null | undefined;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Price entry of a perSize tier for a variant label, if set. */
const perSizePrice = (tier: BulkTier, label: string | null | undefined): number | null => {
  if (!label) return null;
  const entry = tier.variantPrices?.find((v) => v.label === label);
  return entry && Number.isFinite(entry.price) && entry.price >= 0 ? entry.price : null;
};

const tierHasDiscount = (tier: BulkTier, mode: BulkMode): boolean => {
  if (mode === 'percent') return (tier.discountPercent ?? 0) > 0;
  if (mode === 'perSize') return (tier.variantPrices ?? []).some((v) => Number.isFinite(v.price) && v.price >= 0);
  return (tier.discountPerUnit ?? 0) > 0;
};

/** Valid tiers for the mode (minQty ≥ 2 with a discount), ascending by minQty. */
export const sortedTiers = (tiers: Tiers, mode: BulkMode = 'flat'): BulkTier[] =>
  (tiers ?? [])
    .filter((tier) => Number.isFinite(tier.minQty) && tier.minQty >= 2 && tierHasDiscount(tier, mode))
    .sort((a, b) => a.minQty - b.minQty);

/** Tier with the highest minQty ≤ quantity, or null. */
export const getBulkTier = (tiers: Tiers, quantity: number, mode: BulkMode = 'flat'): BulkTier | null => {
  let match: BulkTier | null = null;
  for (const tier of sortedTiers(tiers, mode)) {
    if (tier.minQty <= quantity) match = tier;
    else break;
  }
  return match;
};

/** Unit price under a specific tier (clamped to [0, unitPrice]). */
export const tierUnitPrice = (
  unitPrice: number,
  tier: BulkTier | null | undefined,
  mode: BulkMode = 'flat',
  variantLabel?: string | null,
): number => {
  if (!tier) return unitPrice;
  let price = unitPrice;
  if (mode === 'percent') price = round2(unitPrice * (1 - (tier.discountPercent ?? 0) / 100));
  else if (mode === 'perSize') {
    const sizePrice = perSizePrice(tier, variantLabel);
    price = sizePrice !== null && sizePrice < unitPrice ? sizePrice : unitPrice;
  } else price = unitPrice - (tier.discountPerUnit ?? 0);
  return Math.min(unitPrice, Math.max(0, price));
};

/** Unit price after the effective tier for `quantity` (group quantity of the product). */
export const bulkUnitPrice = (
  unitPrice: number,
  tiers: Tiers,
  quantity: number,
  mode: BulkMode = 'flat',
  variantLabel?: string | null,
): number => tierUnitPrice(unitPrice, getBulkTier(tiers, quantity, mode), mode, variantLabel);

/** First tier above the current quantity (the next one to unlock), or null. */
export const nextTier = (tiers: Tiers, quantity: number, mode: BulkMode = 'flat'): BulkTier | null =>
  sortedTiers(tiers, mode).find((tier) => tier.minQty > quantity) ?? null;

/** Strongest tier (for "Bulk rate" badges): largest ₹ / % off; perSize → highest minQty. */
export const bestTier = (tiers: Tiers, mode: BulkMode = 'flat'): BulkTier | null =>
  sortedTiers(tiers, mode).reduce<BulkTier | null>((best, tier) => {
    if (!best) return tier;
    if (mode === 'percent') return (tier.discountPercent ?? 0) > (best.discountPercent ?? 0) ? tier : best;
    if (mode === 'perSize') return tier;
    return (tier.discountPerUnit ?? 0) > (best.discountPerUnit ?? 0) ? tier : best;
  }, null);

/** Lowest perSize price set on a tier (for "from ₹X" card text), or null. */
export const lowestTierPrice = (tier: BulkTier): number | null => {
  const prices = (tier.variantPrices ?? []).map((v) => v.price).filter((p) => Number.isFinite(p) && p >= 0);
  return prices.length ? Math.min(...prices) : null;
};

/** Combined quantity of every cart line of a product (all sizes). */
export const groupQuantity = (cart: readonly Pick<CartItem, '_id' | 'quantity'>[], productId: string): number =>
  cart.reduce((n, item) => (item._id === productId ? n + item.quantity : n), 0);

type LineInput = Pick<CartItem, '_id' | 'price' | 'quantity' | 'bulkTiers' | 'bulkMode' | 'variantLabel'>;

/** Tier quantity for a line: group quantity when the cart is given, else the line's own quantity. */
export const lineTierQuantity = (item: LineInput, cart?: readonly LineInput[]): number =>
  cart ? groupQuantity(cart, item._id) : item.quantity;

/** Active tier for a cart line (by group quantity when the cart is given). */
export const lineTier = (item: LineInput, cart?: readonly LineInput[]): BulkTier | null =>
  getBulkTier(item.bulkTiers, lineTierQuantity(item, cart), item.bulkMode ?? 'flat');

/** Cart line unit price after its bulk tier. */
export const lineUnitPrice = (item: LineInput, cart?: readonly LineInput[]): number =>
  bulkUnitPrice(item.price, item.bulkTiers, lineTierQuantity(item, cart), item.bulkMode ?? 'flat', item.variantLabel);

/** Cart line total after its bulk tier. */
export const lineTotal = (item: LineInput, cart?: readonly LineInput[]): number => lineUnitPrice(item, cart) * item.quantity;
