import { amountInWords, buildInvoice, lineTax } from './invoice';

const SELLER = { legalName: 'Chardeevari Traders', gstin: '20AABCC1234D1ZK', stateCode: '20', stateName: 'Jharkhand' };

// 2 bags cement @ ₹380 (28 %) + delivery ₹50 + platform fee ₹0.90 incl. ₹0.14 GST, exclusive mode
const order = (over = {}) => ({
  orderNumber: 'ORD1',
  createdAt: '2026-12-20T10:00:00Z',
  orderStatus: 'approved',
  items: [{
    productName: 'Cement', quantity: 2, unit: 'bag', unitPrice: 380, totalPrice: 760, gstRate: 28, gstAmount: 212.8,
    hsnCode: '2523', itemStatus: 'assigned', assignedMerchantId: { _id: 'm1', businessName: 'Harmu Partner' },
  }],
  deliveryCharge: 50,
  platformFee: 0.9,
  totalAmount: 1023.7,
  gstBreakdown: { mode: 'exclusive', platformFeeGST: 0.14 },
  deliveryAddressId: { state: 'Jharkhand' },
  ...over,
});

describe('buildInvoice', () => {
  it('bills the stored order: tax invoice, intra-state CGST+SGST, partner named, total = order total', () => {
    const bill = buildInvoice(order(), SELLER);
    expect(bill.kind).toBe('tax');
    expect(bill.merchants).toEqual(['Harmu Partner']);
    expect(bill.placeOfSupply).toEqual({ code: '20', name: 'Jharkhand' });
    expect(bill.interState).toBe(false);
    expect(bill.lines[0]).toMatchObject({ taxable: 760, gst: 212.8, cgst: 106.4, sgst: 106.4, igst: 0, rate: 380 });
    expect(bill.rateTable.map((r) => [r.rate, r.taxable, r.gst])).toEqual([[18, 0.76, 0.14], [28, 760, 212.8]]);
    expect(bill.grandTotal).toBe(1023.7);
    expect(bill.amountInWords).toBe('Rupees One Thousand Twenty Three and Seventy Paise Only');
  });

  it('place of supply is the delivery state, not the buyer GSTIN state', () => {
    const local = buildInvoice(order({ gstInvoiceRequested: true, buyerGstin: '10AAACC1206D1ZK' }), SELLER);
    expect(local.interState).toBe(false);
    expect(local.buyer.gstin).toBe('10AAACC1206D1ZK');
    const bihar = buildInvoice(order({ deliveryAddressId: { state: 'Bihar' } }), SELLER);
    expect(bihar.interState).toBe(true);
    expect(bihar.lines[0]).toMatchObject({ cgst: 0, sgst: 0, igst: 212.8 });
  });

  it('prints the seller as snapshotted on the order, not the current settings', () => {
    const bill = buildInvoice(order({ invoiceSnapshot: { legalName: 'Old Name', gstin: '' } }), SELLER);
    expect(bill.seller.legalName).toBe('Old Name');
    expect(bill.kind).toBe('supply');
    // GST was charged: a bill of supply still shows it, and admins are warned
    expect(bill.showTax).toBe(true);
    expect(bill.sellerGstinMissing).toBe(true);
  });

  it('no-GST order: bill of supply with no tax lines even when the seller has a GSTIN', () => {
    const bill = buildInvoice(order({
      items: [{ productName: 'Cement', quantity: 2, unitPrice: 380, totalPrice: 760, gstRate: 28, itemStatus: 'assigned' }],
      platformFee: 0.76, totalAmount: 810.76, gstBreakdown: { mode: 'no-gst' },
    }), SELLER);
    expect(bill).toMatchObject({ kind: 'supply', showTax: false, sellerGstinMissing: false, goodsTotal: 760, grandTotal: 810.76 });
    expect(bill.seller.gstin).toBe('20AABCC1234D1ZK');
  });

  it('fully cancelled order owes nothing; partly cancelled shows only active lines', () => {
    const items = order().items;
    const all = buildInvoice(order({ orderStatus: 'cancelled', items: items.map((i) => ({ ...i, itemStatus: 'cancelled' })) }), SELLER);
    expect(all).toMatchObject({ cancelled: true, grandTotal: 0, delivery: 0, platformFeeTotal: 0, lines: [] });
    const part = buildInvoice(order({
      items: [...items, { productName: 'Sand', quantity: 1, unitPrice: 2000, totalPrice: 2000, gstRate: 5, itemStatus: 'cancelled' }],
    }), SELLER);
    expect(part.lines.map((l) => l.name)).toEqual(['Cement']);
    expect(part.cancelled).toBe(false);
  });
});

describe('lineTax', () => {
  it('uses the GST stored at pricing, else derives it like the server', () => {
    expect(lineTax({ totalPrice: 1050, gstAmount: 160.17 }, 'inclusive')).toEqual({ base: 889.83, gst: 160.17 });
    expect(lineTax({ totalPrice: 1050, gstRate: 18 }, 'inclusive')).toEqual({ base: 889.83, gst: 160.17 });
    expect(lineTax({ totalPrice: 100, gstRate: 18 }, 'no-gst')).toEqual({ base: 100, gst: 0 });
  });
});

describe('amountInWords', () => {
  it.each([
    [0.01, 'Rupees Zero and One Paise Only'],
    [100000, 'Rupees One Lakh Only'],
    [120000000, 'Rupees Twelve Crore Only'],
  ])('%p', (n, words) => expect(amountInWords(n)).toBe(words));
});
