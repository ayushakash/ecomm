/**
 * Bill / GST tax invoice markup for the WebView preview and expo-print, from utils/invoice.buildInvoice
 * (same model and layout as the web InvoiceDocument). GST charged ⇒ per-line HSN, taxable value and a rate-wise
 * CGST/SGST (or IGST) table, on a "Tax Invoice" when the seller has a GSTIN, else on a "Bill of Supply".
 * Labels follow the app language (orders:invoiceDoc.*); amount in words stays English, as on the web bill.
 */
import i18n from '../../../i18n';
import { formatRupees, type Invoice } from '../../../utils/invoice';

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const tr = (key: string, options?: Record<string, unknown>) => escapeHtml(i18n.t(`orders:invoiceDoc.${key}`, options));

const row = (label: string, value: string, cls = '') =>
  `<div class="total-row ${cls}"><span>${label}</span><span>${escapeHtml(value)}</span></div>`;

export function buildInvoiceHtml(invoice: Invoice, { sample = false } = {}): string {
  const { seller, buyer, showTax } = invoice;
  const title = invoice.kind === 'tax' ? tr('taxInvoice') : tr('billOfSupply');
  const multiplePartners = invoice.merchants.length > 1;

  const lines = invoice.lines
    .map(
      (l) => `<tr>
        <td>${l.sn}</td>
        <td class="strong">${escapeHtml(l.name)}${
          multiplePartners && l.soldBy ? `<p class="muted">${tr('fulfilledBy')}: ${escapeHtml(l.soldBy)}</p>` : ''}</td>
        ${showTax ? `<td>${escapeHtml(l.hsn || '—')}</td>` : ''}
        <td class="r">${escapeHtml(`${l.qty} ${l.unit ? i18n.t(`common:product.units.${l.unit}`, { defaultValue: l.unit }) : ''}`)}</td>
        <td class="r">${formatRupees(l.rate)}</td>
        ${showTax ? `<td class="r">${formatRupees(l.taxable)}</td><td class="r">${l.gstRate}% · ${formatRupees(l.gst)}</td>` : ''}
        <td class="r strong">${formatRupees(l.amount)}</td>
      </tr>`,
    )
    .join('');

  const rateTable = showTax
    ? `<div class="tax-summary"><h3>${tr('taxSummary')}</h3><table><tbody>${invoice.rateTable
        .map((r) =>
          `<tr><td>${tr('taxableValue')} (${r.rate}%)</td><td class="r">${formatRupees(r.taxable)}</td></tr>`
          + (invoice.interState
            ? `<tr><td>IGST @ ${r.rate}%</td><td class="r">${formatRupees(r.igst)}</td></tr>`
            : `<tr><td>CGST @ ${r.rate / 2}%</td><td class="r">${formatRupees(r.cgst)}</td></tr>`
              + `<tr><td>SGST @ ${r.rate / 2}%</td><td class="r">${formatRupees(r.sgst)}</td></tr>`))
        .join('')}</tbody></table></div>`
    : invoice.cancelled ? '' : `<p class="muted">${tr('noGstCharged')}</p>`;

  const platformFee = invoice.platformFeeTotal > 0
    ? invoice.platformFeeGst > 0
      ? row(tr('platformFee'), formatRupees(invoice.platformFeeBase)) + row(tr('platformFeeGst', { rate: 18 }), formatRupees(invoice.platformFeeGst))
      : row(tr('platformFee'), formatRupees(invoice.platformFeeTotal))
    : '';

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title} ${escapeHtml(invoice.number)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, Roboto, Arial, sans-serif; color: #0f172a; margin: 0; padding: 16px; font-size: 13px; }
  .invoice { max-width: 800px; margin: 0 auto; }
  p { margin: 2px 0; }
  .head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; border-bottom: 3px solid #1e293b; padding-bottom: 12px; margin-bottom: 12px; }
  .title { font-size: 20px; font-weight: 800; text-transform: uppercase; }
  .company { font-size: 18px; font-weight: 800; }
  .muted { color: #64748b; font-size: 12px; }
  h3 { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: #475569; margin: 0 0 6px; }
  .parties { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .strong { font-weight: 700; }
  .table-wrap { overflow-x: auto; margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { background: #f1f5f9; padding: 6px; text-align: left; border: 1px solid #cbd5e1; }
  td { padding: 6px; border: 1px solid #cbd5e1; vertical-align: top; }
  .r { text-align: right; }
  .bottom { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 16px; }
  .tax-summary { min-width: 220px; }
  .totals { margin-left: auto; min-width: 260px; }
  .total-row { display: flex; justify-content: space-between; padding: 4px 0; }
  .total-row span:last-child { font-weight: 600; }
  .total-row.grand { border-top: 2px solid #1e293b; margin-top: 4px; padding-top: 8px; font-size: 16px; font-weight: 800; }
  .footer { border-top: 1px solid #e2e8f0; margin-top: 16px; padding-top: 10px; }
  .banner { border-radius: 8px; padding: 8px; margin-bottom: 12px; }
  .sample { background: #fffbeb; border: 1px solid #fde68a; color: #b45309; }
  .cancelled { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; font-weight: 700; }
</style></head>
<body><div class="invoice">
  ${sample ? `<p class="banner sample">${tr('sampleNote')}</p>` : ''}
  ${invoice.cancelled ? `<p class="banner cancelled">${tr('cancelledNote')}</p>` : ''}
  <div class="head">
    <div>
      <p class="muted">${tr('seller')}</p>
      <p class="company">${escapeHtml(seller.legalName)}</p>
      ${seller.address ? `<p class="muted">${escapeHtml(seller.address)}</p>` : ''}
      ${seller.phone ? `<p class="muted">${tr('phone')}: ${escapeHtml(seller.phone)}</p>` : ''}
      ${seller.gstin ? `<p class="strong">GSTIN: ${escapeHtml(seller.gstin)}</p>` : ''}
      <p class="muted">${escapeHtml(seller.stateName)} (${escapeHtml(seller.stateCode)})</p>
    </div>
    <div style="text-align:right">
      <p class="title">${title}${invoice.cancelled ? ` · ${tr('cancelled')}` : ''}</p>
      <p>${tr('number')}: <b>${sample ? tr('sampleNumber') : escapeHtml(invoice.number)}</b></p>
      <p>${tr('date')}: ${escapeHtml(invoice.date.toLocaleDateString('en-IN'))}</p>
      <p>${tr('payment')}: ${escapeHtml(invoice.paymentMethod)}</p>
      <p>${tr('placeOfSupply')}: ${escapeHtml(`${invoice.placeOfSupply.name} (${invoice.placeOfSupply.code})`)}</p>
    </div>
  </div>

  <div class="parties">
    <div>
      <h3>${tr('billTo')}</h3>
      <p class="strong">${escapeHtml(buyer.name)}</p>
      ${buyer.address ? `<p>${escapeHtml(buyer.address)}</p>` : ''}
      ${buyer.phone ? `<p>${tr('phone')}: ${escapeHtml(buyer.phone)}</p>` : ''}
      ${buyer.gstin ? `<p class="strong">GSTIN: ${escapeHtml(buyer.gstin)}</p>` : ''}
    </div>
    ${invoice.merchants.length
      ? `<div style="text-align:right"><h3>${tr('fulfilledBy')}</h3>${invoice.merchants.map((m) => `<p>${escapeHtml(m)}</p>`).join('')}</div>`
      : ''}
  </div>

  ${invoice.lines.length ? `<div class="table-wrap"><table>
    <thead><tr><th>#</th><th>${tr('item')}</th>${showTax ? '<th>HSN</th>' : ''}<th class="r">${tr('qty')}</th><th class="r">${tr('rate')}</th>${
      showTax ? `<th class="r">${tr('taxableValue')}</th><th class="r">GST</th>` : ''}<th class="r">${tr('amount')}</th></tr></thead>
    <tbody>${lines}</tbody>
  </table></div>` : ''}

  <div class="bottom">
    ${rateTable}
    <div class="totals">
      ${showTax
        ? row(tr('taxableValue'), formatRupees(invoice.goodsTaxable)) + row(tr('totalGst'), formatRupees(invoice.goodsGst)) + row(tr('goodsTotal'), formatRupees(invoice.goodsTotal))
        : row(tr('goodsTotal'), formatRupees(invoice.goodsTotal))}
      ${invoice.delivery > 0 ? row(tr('delivery'), formatRupees(invoice.delivery)) : ''}
      ${platformFee}
      ${invoice.discount > 0 ? row(tr('appFirstOrder'), `−${formatRupees(invoice.discount)}`) : ''}
      ${row(tr('totalPayable'), formatRupees(invoice.grandTotal), 'grand')}
      <p class="muted" style="margin-top:6px">${tr('amountInWords')}</p>
      <p class="strong">${escapeHtml(invoice.amountInWords)}</p>
    </div>
  </div>

  <div class="footer">
    ${invoice.paymentMethod === 'COD' && !invoice.cancelled && invoice.grandTotal > 0 ? `<p class="muted">${tr('codNote')}</p>` : ''}
    <p class="muted">${tr('computerGenerated')}</p>
  </div>
</div></body></html>`;
}
