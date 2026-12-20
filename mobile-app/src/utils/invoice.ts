/**
 * Customer bill / GST tax invoice built from a stored order (or a checkout preview shaped like one).
 * Port of client/src/utils/invoice.js — keep the two in step. Money rules mirror the server
 * (utils/pricingUtils.js lineTax): GST per line rounded to paise, added on top in 'exclusive' mode and
 * contained in the line in 'inclusive' mode. Totals come from the order, so the bill equals what is charged.
 * Seller: the order's invoiceSnapshot (taken at placement), else current AppSettings.invoiceInfo (older orders).
 * Seller GSTIN + GST charged ⇒ "Tax Invoice"; otherwise "Bill of Supply" (tax lines still shown if GST was charged).
 * Place of supply = delivery state (IGST Act s.10(1)(a)); CGST+SGST when it equals the seller's state, else IGST.
 */
import type { CartTotals, GstType, InvoiceInfo } from '../types/models';

export const round2 = (n: unknown): number => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

/** ₹ with en-IN grouping and paise: 1023.7 → "₹1,023.70". */
export const formatRupees = (n: unknown): string =>
  `₹${round2(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** GST state codes (first two digits of a GSTIN). */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

const normState = (s: unknown) => String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
const STATE_BY_NAME: Record<string, string> = {
  ...Object.fromEntries(Object.entries(GST_STATES).map(([code, name]) => [normState(name), code])),
  orissa: '21',
  jh: '20',
};

/** GST state code of a state name ("Jharkhand" → "20"), or '' when unknown. */
export const stateCodeOf = (name: unknown): string => STATE_BY_NAME[normState(name)] || '';

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** Normalised 15-character GSTIN, or '' when the input isn't one. */
export const normalizeGstin = (value: unknown): string => {
  const v = String(value ?? '').trim().toUpperCase();
  return GSTIN_RE.test(v) ? v : '';
};

export const DEFAULT_INVOICE_INFO: InvoiceInfo = {
  legalName: 'Chardeevari',
  address: '',
  gstin: '',
  stateCode: '20',
  stateName: 'Jharkhand',
  phone: '',
};

export const PLATFORM_FEE_GST_RATE = 18;

/** A priced line: stored order item or calculate-cart-totals line. */
export interface TaxableLine {
  totalPrice?: number;
  unitPrice?: number;
  quantity?: number;
  gstRate?: number;
  /** GST computed once at pricing (lines priced since the GST rounding fix). */
  gstAmount?: number;
}

/** Same rule as the server (utils/pricingUtils.js lineTax): { base, gst } of one priced line. */
export const lineTax = (item: TaxableLine, gstMode: GstType | undefined) => {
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

const splitTax = (gst: number, interState: boolean) => {
  if (interState) return { cgst: 0, sgst: 0, igst: round2(gst) };
  const cgst = round2(gst / 2);
  return { cgst, sgst: round2(gst - cgst), igst: 0 };
};

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

const belowHundred = (n: number): string => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const belowThousand = (n: number): string => {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
};

/** Whole number in Indian words (crore / lakh / thousand). */
export const integerToWords = (num: number): string => {
  let n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero';
  const parts: string[] = [];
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
export const amountInWords = (amount: number): string => {
  const paiseTotal = Math.round(round2(amount) * 100);
  const rupees = Math.floor(paiseTotal / 100);
  const paise = paiseTotal % 100;
  return `Rupees ${integerToWords(rupees)}${paise ? ` and ${belowHundred(paise)} Paise` : ''} Only`;
};

/** What buildInvoice reads from an order (stored order or checkout preview). */
export interface InvoiceSource {
  items?: (TaxableLine & {
    productName: string;
    variantLabel?: string | null;
    quantity: number;
    unit?: string;
    unitPrice: number;
    hsnCode?: string;
    itemStatus?: string;
    assignedMerchantName?: string;
    assignedMerchantId?: unknown;
  })[];
  orderStatus?: string;
  invoiceSnapshot?: Partial<InvoiceInfo>;
  deliveryAddressId?: unknown;
  deliveryLocation?: { state?: string } | null;
  /** Checkout preview: state of the selected address. */
  deliveryState?: string;
  deliveryCharge?: number;
  platformFee?: number;
  appFirstOrderDiscount?: number;
  totalAmount?: number;
  gstBreakdown?: { mode?: GstType; platformFeeGST?: number };
  gstInvoiceRequested?: boolean;
  buyerGstin?: string;
  orderNumber?: string;
  createdAt?: string | Date;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  paymentMethod?: string;
}

export interface InvoiceLine {
  sn: number;
  name: string;
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
  taxable: number;
  gstRate: number;
  gst: number;
  cgst: number;
  sgst: number;
  igst: number;
  amount: number;
  soldBy: string;
}

export interface TaxRateRow { rate: number; taxable: number; cgst: number; sgst: number; igst: number; gst: number }

export interface Invoice {
  kind: 'tax' | 'supply';
  cancelled: boolean;
  /** GST was charged on this order (tax columns and rate table are printed). */
  showTax: boolean;
  /** GST charged but no seller GSTIN configured. */
  sellerGstinMissing: boolean;
  mode: GstType;
  seller: InvoiceInfo;
  buyer: { name: string; phone: string; address: string; gstin: string };
  placeOfSupply: { code: string; name: string };
  number: string;
  date: Date;
  paymentMethod: string;
  interState: boolean;
  lines: InvoiceLine[];
  /** Goods GST by rate. */
  taxSummary: TaxRateRow[];
  /** Printed rate table: goods + platform fee GST. */
  rateTable: TaxRateRow[];
  goodsTaxable: number;
  goodsGst: number;
  goodsTotal: number;
  delivery: number;
  platformFeeBase: number;
  platformFeeGst: number;
  platformFeeTotal: number;
  discount: number;
  totalTax: number;
  taxTotals: { cgst: number; sgst: number; igst: number };
  grandTotal: number;
  amountInWords: string;
  merchants: string[];
}

const deliveryStateOf = (order: InvoiceSource): string => {
  const addr = order.deliveryAddressId;
  const addrState = addr && typeof addr === 'object' && 'state' in addr ? String((addr as { state?: string }).state || '') : '';
  return addrState || order.deliveryLocation?.state || order.deliveryState || '';
};

const partnerOf = (item: NonNullable<InvoiceSource['items']>[number]): string => {
  const m = item.assignedMerchantId;
  if (m && typeof m === 'object') {
    const { businessName, name } = m as { businessName?: string; name?: string };
    if (businessName || name) return String(businessName || name);
  }
  return item.assignedMerchantName || '';
};

/** @param currentInvoiceInfo AppSettings.invoiceInfo, used only when the order has no invoiceSnapshot. */
export function buildInvoice(order: InvoiceSource, currentInvoiceInfo?: Partial<InvoiceInfo>): Invoice {
  const seller: InvoiceInfo = { ...DEFAULT_INVOICE_INFO, ...(order.invoiceSnapshot || currentInvoiceInfo || {}) };
  seller.gstin = normalizeGstin(seller.gstin);
  if (seller.gstin) seller.stateCode = seller.gstin.slice(0, 2);
  seller.stateName = GST_STATES[seller.stateCode] || seller.stateName;
  const mode = order.gstBreakdown?.mode || 'no-gst';

  const items = order.items || [];
  const cancelled = order.orderStatus === 'cancelled' || (items.length > 0 && items.every((i) => i.itemStatus === 'cancelled'));

  const placeCode = stateCodeOf(deliveryStateOf(order)) || seller.stateCode;
  const interState = placeCode !== seller.stateCode;
  const buyerGstin = order.gstInvoiceRequested ? normalizeGstin(order.buyerGstin) : '';

  const priced = cancelled ? [] : items.filter((i) => i.itemStatus !== 'cancelled');
  const draft = priced.map((item, index) => {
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

  const goodsTaxable = round2(draft.reduce((s, l) => s + l.taxable, 0));
  const goodsGst = round2(draft.reduce((s, l) => s + l.gst, 0));
  const goodsTotal = round2(goodsTaxable + goodsGst);
  // A fully cancelled order owes nothing, whatever totals it still stores
  const delivery = cancelled ? 0 : round2(order.deliveryCharge ?? 0);
  const platformFeeTotal = cancelled ? 0 : round2(order.platformFee || 0);
  const platformFeeGst = cancelled ? 0 : round2(order.gstBreakdown?.platformFeeGST || 0);
  const platformFeeBase = round2(platformFeeTotal - platformFeeGst);
  const discount = cancelled ? 0 : round2(order.appFirstOrderDiscount || 0);
  const grandTotal = cancelled ? 0 : round2(order.totalAmount ?? goodsTotal + delivery + platformFeeTotal - discount);
  const showTax = goodsGst > 0 || platformFeeGst > 0;
  // Tax columns: ex-GST unit rate. Otherwise the per-unit price the customer pays.
  const lines: InvoiceLine[] = draft.map((l) => ({ ...l, rate: round2((showTax ? l.taxable : l.amount) / (l.qty || 1)) }));

  const addRow = (map: Map<number, TaxRateRow>, rate: number, taxable: number, gst: number) => {
    const row = map.get(rate) || { rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, gst: 0 };
    const split = splitTax(gst, interState);
    map.set(rate, {
      rate,
      taxable: round2(row.taxable + taxable),
      cgst: round2(row.cgst + split.cgst),
      sgst: round2(row.sgst + split.sgst),
      igst: round2(row.igst + split.igst),
      gst: round2(row.gst + gst),
    });
  };
  const goodsByRate = new Map<number, TaxRateRow>();
  lines.forEach((l) => addRow(goodsByRate, l.gstRate, l.taxable, l.gst));
  const allByRate = new Map(goodsByRate);
  if (platformFeeGst > 0) addRow(allByRate, PLATFORM_FEE_GST_RATE, platformFeeBase, platformFeeGst);
  const sortRows = (map: Map<number, TaxRateRow>) => [...map.values()].filter((r) => r.gst > 0).sort((a, b) => a.rate - b.rate);
  const rateTable = sortRows(allByRate);

  return {
    kind: seller.gstin && showTax ? 'tax' : 'supply',
    cancelled,
    showTax,
    sellerGstinMissing: !seller.gstin && showTax,
    mode,
    seller,
    buyer: {
      name: order.customerName || '',
      phone: order.customerPhone || '',
      address: order.customerAddress || '',
      gstin: buyerGstin,
    },
    placeOfSupply: { code: placeCode, name: GST_STATES[placeCode] || '' },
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

/** Order-shaped source for the checkout sample invoice, from the calculate-cart-totals response. */
export const previewToOrder = (
  pricing: CartTotals | undefined,
  buyer: Pick<
    InvoiceSource,
    'customerName' | 'customerPhone' | 'customerAddress' | 'paymentMethod' | 'gstInvoiceRequested' | 'buyerGstin' | 'deliveryState' | 'invoiceSnapshot'
  >,
): InvoiceSource => ({
  ...buyer,
  items: pricing?.items || [],
  deliveryCharge: pricing?.deliveryCharges,
  platformFee: pricing?.platformFee,
  appFirstOrderDiscount: pricing?.appFirstOrderDiscount,
  totalAmount: pricing?.totalAmount,
  gstBreakdown: {
    mode: pricing?.gstBreakdown?.mode,
    platformFeeGST: pricing?.platformFeeBreakdown?.gst ?? pricing?.gstBreakdown?.platformFeeGST,
  },
  createdAt: new Date(),
});
