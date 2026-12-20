/**
 * Customer bill / GST tax invoice built from a stored order (or a checkout preview shaped like one).
 * Money rules mirror the server (utils/pricingUtils.js lineTax): GST is worked out per line and rounded
 * to paise; in 'exclusive' mode it is added on top of the line, in 'inclusive' mode it is inside it.
 * Totals always come from the order itself, so the bill equals what the customer is charged.
 *
 * Seller: the order's invoiceSnapshot (taken at placement), else current AppSettings.invoiceInfo (older orders).
 * Seller GSTIN + GST charged ⇒ "Tax Invoice"; otherwise "Bill of Supply" (tax lines still shown if GST was charged).
 * Place of supply = delivery state (IGST Act s.10(1)(a)); CGST+SGST when it equals the seller's state, else IGST.
 */
import { round2, formatRupees } from './money';

export { round2, formatRupees };

/** GST state codes (first two digits of a GSTIN). */
export const GST_STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

const normState = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
const STATE_BY_NAME = Object.fromEntries(Object.entries(GST_STATES).map(([code, name]) => [normState(name), code]));
STATE_BY_NAME.orissa = '21';
STATE_BY_NAME.jh = '20';

/** GST state code of a state name ("Jharkhand" → "20"), or '' when unknown. */
export const stateCodeOf = (name) => STATE_BY_NAME[normState(name)] || '';

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Normalised 15-character GSTIN, or '' when the input isn't one. */
export const normalizeGstin = (value) => {
  const v = String(value || '').trim().toUpperCase();
  return GSTIN_RE.test(v) ? v : '';
};

export const DEFAULT_INVOICE_INFO = {
  legalName: 'Chardeevari',
  address: '',
  gstin: '',
  stateCode: '20',
  stateName: 'Jharkhand',
  phone: '',
};

export const PLATFORM_FEE_GST_RATE = 18;

/**
 * Same rule as the server (utils/pricingUtils.js lineTax): { base, gst } of one priced line.
 * Lines priced since the GST rounding fix carry the GST computed once at pricing (gstAmount); older ones are derived.
 * @param {{ totalPrice?: number, unitPrice?: number, quantity?: number, gstRate?: number, gstAmount?: number }} item
 */
export const lineTax = (item, gstMode) => {
  const total = round2(item.totalPrice ?? (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0));
  if (gstMode !== 'exclusive' && gstMode !== 'inclusive') return { base: total, gst: 0 };
  if (item.gstAmount != null) {
    const gst = round2(item.gstAmount);
    return gstMode === 'exclusive' ? { base: total, gst } : { base: round2(total - gst), gst };
  }
  const rate = (Number(item.gstRate) || 0) / 100;
  if (gstMode === 'exclusive') return { base: total, gst: round2(total * rate) };
  const base = round2(total / (1 + rate));
  return { base, gst: round2(total - base) };
};

/** Splits one GST amount into CGST + SGST (intra-state) or IGST (inter-state); paise go to SGST. */
const splitTax = (gst, interState) => {
  if (interState) return { cgst: 0, sgst: 0, igst: round2(gst) };
  const cgst = round2(gst / 2);
  return { cgst, sgst: round2(gst - cgst), igst: 0 };
};

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const belowHundred = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const belowThousand = (n) => {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
};

/** Whole number in Indian words (crore / lakh / thousand). */
export const integerToWords = (num) => {
  let n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore) parts.push(`${integerToWords(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n) parts.push(belowThousand(n));
  return parts.join(' ');
};

/** 1023.7 → "Rupees One Thousand Twenty Three and Seventy Paise Only" */
export const amountInWords = (amount) => {
  const paiseTotal = Math.round(round2(amount) * 100);
  const rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;
  return `Rupees ${integerToWords(rupees)}${paise ? ` and ${belowHundred(paise)} Paise` : ''} Only`;
};

/**
 * Order-shaped object for the checkout sample invoice, from the calculate-cart-totals response.
 * @param {object} pricing - POST /api/orders/calculate-cart-totals response (items[] with gstRate/unit/hsnCode)
 * @param {{ customerName?: string, customerPhone?: string, customerAddress?: string, paymentMethod?: string,
 *   gstInvoiceRequested?: boolean, buyerGstin?: string }} buyer
 */
export const previewToOrder = (pricing, buyer = {}) => ({
  // buyer may carry deliveryState (the selected address's state) for the place of supply
  ...buyer,
  items: pricing?.items || [],
  subtotal: pricing?.subtotal,
  tax: pricing?.tax,
  deliveryCharge: pricing?.deliveryCharges,
  platformFee: pricing?.platformFee,
  appFirstOrderDiscount: pricing?.appFirstOrderDiscount,
  totalAmount: pricing?.totalAmount,
  gstBreakdown: { ...(pricing?.gstBreakdown || {}), platformFeeGST: pricing?.platformFeeBreakdown?.gst ?? pricing?.gstBreakdown?.platformFeeGST },
  createdAt: new Date(),
});

/** Delivery state of an order: populated address, the order's delivery location, or a preview's deliveryState. */
const deliveryStateOf = (order) =>
  (order.deliveryAddressId && typeof order.deliveryAddressId === 'object' && order.deliveryAddressId.state)
  || order.deliveryLocation?.state
  || order.deliveryState
  || '';

/** Partner fulfilling a line: populated assignedMerchantId (API) or the stored name. */
const partnerOf = (item) => {
  const m = item.assignedMerchantId;
  return (m && typeof m === 'object' && (m.businessName || m.name)) || item.assignedMerchantName || '';
};

/**
 * @param {object} order - stored order (or preview): items[{productName, variantLabel, quantity, unit, unitPrice,
 *   totalPrice, gstRate, hsnCode, itemStatus, assignedMerchantId|assignedMerchantName}], deliveryCharge, platformFee,
 *   appFirstOrderDiscount, totalAmount, orderStatus, gstBreakdown{mode, platformFeeGST}, invoiceSnapshot,
 *   gstInvoiceRequested, buyerGstin, deliveryAddressId{state}|deliveryLocation{state}|deliveryState,
 *   orderNumber, createdAt, customerName, customerPhone, customerAddress, paymentMethod
 * @param {object} [currentInvoiceInfo] - AppSettings.invoiceInfo, used only when the order has no snapshot
 */
export function buildInvoice(order, currentInvoiceInfo) {
  const seller = { ...DEFAULT_INVOICE_INFO, ...(order.invoiceSnapshot || currentInvoiceInfo || {}) };
  seller.gstin = normalizeGstin(seller.gstin);
  if (seller.gstin) seller.stateCode = seller.gstin.slice(0, 2);
  seller.stateName = GST_STATES[seller.stateCode] || seller.stateName;
  const mode = order.gstBreakdown?.mode || 'no-gst';

  const items = order.items || [];
  const cancelled = order.orderStatus === 'cancelled' || (items.length > 0 && items.every((i) => i.itemStatus === 'cancelled'));

  const placeCode = stateCodeOf(deliveryStateOf(order)) || seller.stateCode;
  const placeOfSupply = { code: placeCode, name: GST_STATES[placeCode] || '' };
  const interState = placeCode !== seller.stateCode;
  const buyerGstin = order.gstInvoiceRequested ? normalizeGstin(order.buyerGstin) : '';

  const lines = cancelled ? [] : items.filter((i) => i.itemStatus !== 'cancelled').map((item, index) => {
    const qty = Number(item.quantity) || 0;
    const rate = Number(item.gstRate) || 0;
    const { base, gst } = lineTax(item, mode);
    return {
      sn: index + 1,
      name: item.variantLabel && !String(item.productName || '').includes(item.variantLabel)
        ? `${item.productName} (${item.variantLabel})`
        : item.productName,
      hsn: item.hsnCode || '',
      qty,
      unit: item.unit || '',
      taxable: base,
      gstRate: rate,
      gst,
      ...splitTax(gst, interState),
      amount: round2(base + gst),
      soldBy: partnerOf(item),
    };
  });

  const goodsTaxable = round2(lines.reduce((s, l) => s + l.taxable, 0));
  const goodsGst = round2(lines.reduce((s, l) => s + l.gst, 0));
  const goodsTotal = round2(goodsTaxable + goodsGst);

  // A fully cancelled order owes nothing, whatever totals it still stores
  const delivery = cancelled ? 0 : round2(order.deliveryCharge ?? order.deliveryCharges ?? 0);
  const platformFeeTotal = cancelled ? 0 : round2(order.platformFee || 0);
  const platformFeeGst = cancelled ? 0 : round2(order.gstBreakdown?.platformFeeGST || 0);
  const platformFeeBase = round2(platformFeeTotal - platformFeeGst);
  const discount = cancelled ? 0 : round2(order.appFirstOrderDiscount || 0);
  const grandTotal = cancelled ? 0 : round2(order.totalAmount ?? goodsTotal + delivery + platformFeeTotal - discount);

  // GST shown whenever the order carries it; "Tax Invoice" only when the seller has a GSTIN
  const showTax = goodsGst > 0 || platformFeeGst > 0;
  // Tax columns: ex-GST rate and taxable value. Otherwise the per-unit price the customer pays.
  lines.forEach((l) => { l.rate = round2((showTax ? l.taxable : l.amount) / (l.qty || 1)); });

  const addRow = (map, rate, taxable, gst) => {
    const row = map.get(rate) || { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0 };
    const split = splitTax(gst, interState);
    row.taxable = round2(row.taxable + taxable);
    row.cgst = round2(row.cgst + split.cgst);
    row.sgst = round2(row.sgst + split.sgst);
    row.igst = round2(row.igst + split.igst);
    row.gst = round2(row.gst + gst);
    map.set(rate, row);
  };
  const goodsByRate = new Map();
  lines.forEach((l) => addRow(goodsByRate, l.gstRate, l.taxable, l.gst));
  // Printed rate table also covers the platform fee's GST
  const allByRate = new Map([...goodsByRate].map(([k, v]) => [k, { ...v }]));
  if (platformFeeGst > 0) addRow(allByRate, PLATFORM_FEE_GST_RATE, platformFeeBase, platformFeeGst);
  const sortRows = (map) => [...map.values()].filter((r) => r.gst > 0).sort((a, b) => a.rate - b.rate);
  const rateTable = sortRows(allByRate);

  return {
    kind: seller.gstin && showTax ? 'tax' : 'supply',
    cancelled,
    showTax,
    // GST was charged but no seller GSTIN is configured (warn admins; customers see a bill of supply with the tax lines)
    sellerGstinMissing: !seller.gstin && showTax,
    mode,
    seller,
    buyer: {
      name: order.customerName || '',
      phone: order.customerPhone || '',
      address: order.customerAddress || '',
      gstin: buyerGstin,
    },
    placeOfSupply,
    number: order.orderNumber || '',
    date: order.createdAt ? new Date(order.createdAt) : new Date(),
    paymentMethod: (order.paymentMethod || 'cod').toUpperCase(),
    interState,
    lines,
    taxSummary: sortRows(goodsByRate),
    rateTable,
    goodsTaxable,
    goodsGst,
    goodsTotal,
    delivery,
    platformFeeBase,
    platformFeeGst,
    platformFeeTotal,
    discount,
    totalTax: round2(goodsGst + platformFeeGst),
    taxTotals: {
      cgst: round2(rateTable.reduce((s, r) => s + r.cgst, 0)),
      sgst: round2(rateTable.reduce((s, r) => s + r.sgst, 0)),
      igst: round2(rateTable.reduce((s, r) => s + r.igst, 0)),
    },
    grandTotal,
    amountInWords: amountInWords(grandTotal),
    merchants: [...new Set(lines.map((l) => l.soldBy).filter(Boolean))],
  };
}
