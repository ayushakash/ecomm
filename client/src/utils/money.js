/** Rupee amounts as charged: rounded to paise, always shown with both paise digits. */

export const round2 = (n) => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

/** 1023.7 → "₹1,023.70" (en-IN grouping). Use for every order/bill/payout amount. */
export const formatRupees = (n) =>
  `₹${round2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
