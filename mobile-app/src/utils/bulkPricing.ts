/**
 * Quantity-tier ("bulk rate") pricing. Mirrors the server contract:
 * a tier gives a flat ₹ off per unit on whatever unit price the line resolves to
 * (base, variant or city price); the effective tier is the one with the highest
 * minQty ≤ quantity. Display only — payable totals come from the server.
 */
import type { BulkTier, CartItem } from '../types/models';

/** Valid tiers (minQty ≥ 2, discount > 0), ascending by minQty. */
export const sortedTiers = (tiers: readonly BulkTier[] | null | undefined): BulkTier[] =>
  (tiers ?? [])
    .filter((tier) => Number.isFinite(tier.minQty) && tier.minQty >= 2 && tier.discountPerUnit > 0)
    .sort((a, b) => a.minQty - b.minQty);

/** Tier with the highest minQty ≤ quantity, or null. */
export const getBulkTier = (tiers: readonly BulkTier[] | null | undefined, quantity: number): BulkTier | null => {
  let match: BulkTier | null = null;
  for (const tier of sortedTiers(tiers)) {
    if (tier.minQty <= quantity) match = tier;
    else break;
  }
  return match;
};

/** max(0, unitPrice − discountPerUnit) for the effective tier; unitPrice when no tier applies. */
export const bulkUnitPrice = (unitPrice: number, tiers: readonly BulkTier[] | null | undefined, quantity: number): number => {
  const tier = getBulkTier(tiers, quantity);
  return tier ? Math.max(0, unitPrice - tier.discountPerUnit) : unitPrice;
};

/** First tier above the current quantity (the next one to unlock), or null. */
export const nextTier = (tiers: readonly BulkTier[] | null | undefined, quantity: number): BulkTier | null =>
  sortedTiers(tiers).find((tier) => tier.minQty > quantity) ?? null;

/** Tier with the largest per-unit discount (for "Bulk rate" badges), or null. */
export const bestTier = (tiers: readonly BulkTier[] | null | undefined): BulkTier | null =>
  sortedTiers(tiers).reduce<BulkTier | null>((best, tier) => (!best || tier.discountPerUnit > best.discountPerUnit ? tier : best), null);

/** Cart line unit price after its bulk tier. */
export const lineUnitPrice = (item: Pick<CartItem, 'price' | 'quantity' | 'bulkTiers'>): number =>
  bulkUnitPrice(item.price, item.bulkTiers, item.quantity);

/** Cart line total after its bulk tier. */
export const lineTotal = (item: Pick<CartItem, 'price' | 'quantity' | 'bulkTiers'>): number =>
  lineUnitPrice(item) * item.quantity;
