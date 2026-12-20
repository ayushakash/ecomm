/**
 * Price display helpers. Payable totals and line prices always come from the backend
 * (orderAPI.calculateCartTotals); nothing here computes GST.
 */
import type { Product } from '../types/models';

/**
 * ₹ with en-IN grouping. Whole rupees print without decimals, anything with paise prints both digits,
 * so the amount shown is exactly the amount charged: 125000 → "₹1,25,000", 1023.7 → "₹1,023.70".
 */
export const formatPrice = (price: number, includeCurrency = true): string => {
  const paise = Math.round((price || 0) * 100);
  const digits = paise % 100 === 0 ? 0 : 2;
  const formatted = (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return includeCurrency ? `₹${formatted}` : formatted;
};

/** Cheapest variant price, or product.price for non-variant products. */
export const getStartingPrice = (product: Pick<Product, 'price' | 'variants'>): number =>
  product.variants?.length ? Math.min(...product.variants.map((v) => v.price)) : product.price;

/** Whole-percent discount vs MRP, or 0 when MRP is absent/not higher. */
export const getDiscountPercent = (price: number, mrp?: number): number =>
  mrp && mrp > price ? Math.round((1 - price / mrp) * 100) : 0;
