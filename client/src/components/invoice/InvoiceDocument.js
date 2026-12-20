import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatRupees } from '../../utils/invoice';

const Row = ({ label, value, strong, negative }) => (
  <div className={`flex justify-between gap-4 py-1 ${strong ? 'border-t-2 border-gray-800 mt-1 pt-2 text-base font-bold' : ''}`}>
    <span className={strong ? '' : 'text-gray-600'}>{label}</span>
    <span className={strong ? '' : 'font-medium'}>{negative ? `−${formatRupees(value)}` : formatRupees(value)}</span>
  </div>
);

const Cell = ({ right, children, className = '' }) => (
  <td className={`border border-gray-300 px-2 py-2 ${right ? 'text-right' : ''} ${className}`}>{children}</td>
);

/**
 * Printable bill for one invoice model from utils/invoice.buildInvoice.
 * GST charged ⇒ per-line HSN, taxable value and a rate-wise CGST/SGST (or IGST) table, on a "Tax Invoice" when the
 * seller has a GSTIN, else on a "Bill of Supply". `admin` adds a warning when GST was charged without a seller GSTIN.
 */
const InvoiceDocument = ({ invoice, sample = false, admin = false }) => {
  const { t } = useTranslation('invoice');
  const unitLabel = (u) => (u ? t(`rates:units.${u}`, { defaultValue: u }) : '');
  const { seller, buyer, showTax } = invoice;
  const place = `${invoice.placeOfSupply.name} (${invoice.placeOfSupply.code})`;

  return (
    <div className="text-sm text-gray-800 space-y-5">
      {admin && invoice.sellerGstinMissing && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">{t('adminGstinMissing')}</p>
      )}
      {invoice.cancelled && (
        <p className="rounded-md border border-red-300 bg-red-50 p-2 font-semibold text-red-800">{t('cancelledNote')}</p>
      )}

      <div className="flex flex-wrap justify-between gap-4 border-b-2 border-gray-800 pb-4">
        <div>
          <p className="text-xs uppercase text-gray-500">{t('seller')}</p>
          <p className="text-lg font-bold">{seller.legalName}</p>
          {seller.address && <p className="text-gray-600 whitespace-pre-line">{seller.address}</p>}
          {seller.phone && <p className="text-gray-600">{t('phone')}: {seller.phone}</p>}
          {seller.gstin && <p className="font-semibold">{t('gstin')}: {seller.gstin}</p>}
          <p className="text-gray-600">{seller.stateName} ({seller.stateCode})</p>
        </div>
        <div className="text-right">
          <p className="text-xl font-bold uppercase">
            {invoice.kind === 'tax' ? t('taxInvoice') : t('billOfSupply')}
            {invoice.cancelled && <span className="ml-2 text-red-700">· {t('cancelled')}</span>}
          </p>
          <p className="text-gray-600">{t('number')}: <span className="font-semibold">{sample ? t('sampleNumber') : invoice.number}</span></p>
          <p className="text-gray-600">{t('date')}: {invoice.date.toLocaleDateString('en-IN')}</p>
          <p className="text-gray-600">{t('paymentMethod')}: {invoice.paymentMethod}</p>
          <p className="text-gray-600">{t('placeOfSupply')}: {place}</p>
        </div>
      </div>

      <div className="flex flex-wrap justify-between gap-4">
        <div>
          <p className="text-xs uppercase text-gray-500">{t('billTo')}</p>
          <p className="font-semibold">{buyer.name}</p>
          {buyer.address && <p className="text-gray-600">{buyer.address}</p>}
          {buyer.phone && <p className="text-gray-600">{t('phone')}: {buyer.phone}</p>}
          {buyer.gstin && <p className="font-semibold">{t('gstin')}: {buyer.gstin}</p>}
        </div>
        {invoice.merchants.length > 0 && (
          <div className="text-right">
            <p className="text-xs uppercase text-gray-500">{t('fulfilledBy')}</p>
            {invoice.merchants.map((m) => <p key={m}>{m}</p>)}
          </div>
        )}
      </div>

      {invoice.lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full border border-gray-300 text-xs sm:text-sm">
            <thead className="bg-gray-100">
              <tr>
                <th className="border border-gray-300 px-2 py-2 text-left">{t('table.sno')}</th>
                <th className="border border-gray-300 px-2 py-2 text-left">{t('table.item')}</th>
                {showTax && <th className="border border-gray-300 px-2 py-2 text-left">{t('table.hsn')}</th>}
                <th className="border border-gray-300 px-2 py-2 text-right">{t('table.qty')}</th>
                <th className="border border-gray-300 px-2 py-2 text-right">{t('table.rate')}</th>
                {showTax && <th className="border border-gray-300 px-2 py-2 text-right">{t('table.taxable')}</th>}
                {showTax && <th className="border border-gray-300 px-2 py-2 text-right">{t('table.gst')}</th>}
                <th className="border border-gray-300 px-2 py-2 text-right">{t('table.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((l) => (
                <tr key={l.sn}>
                  <Cell>{l.sn}</Cell>
                  <Cell>
                    {l.name}
                    {l.soldBy && invoice.merchants.length > 1 && <div className="text-xs text-gray-500">{t('fulfilledBy')}: {l.soldBy}</div>}
                  </Cell>
                  {showTax && <Cell>{l.hsn || '—'}</Cell>}
                  <Cell right className="whitespace-nowrap">{l.qty} {unitLabel(l.unit)}</Cell>
                  <Cell right>{formatRupees(l.rate)}</Cell>
                  {showTax && <Cell right>{formatRupees(l.taxable)}</Cell>}
                  {showTax && <Cell right className="whitespace-nowrap">{l.gstRate}% · {formatRupees(l.gst)}</Cell>}
                  <Cell right className="font-medium">{formatRupees(l.amount)}</Cell>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap justify-between gap-6">
        {showTax ? (
          <div className="min-w-[16rem]">
            <p className="font-semibold mb-1">{t('taxSummary')}</p>
            <table className="w-full border border-gray-300 text-xs">
              <tbody>
                {invoice.rateTable.map((r) => (
                  <React.Fragment key={r.rate}>
                    <tr>
                      <td className="border border-gray-300 px-2 py-1">{t('taxableValue')} ({r.rate}%)</td>
                      <td className="border border-gray-300 px-2 py-1 text-right">{formatRupees(r.taxable)}</td>
                    </tr>
                    {invoice.interState ? (
                      <tr>
                        <td className="border border-gray-300 px-2 py-1">{t('igst', { rate: r.rate })}</td>
                        <td className="border border-gray-300 px-2 py-1 text-right">{formatRupees(r.igst)}</td>
                      </tr>
                    ) : (
                      <>
                        <tr>
                          <td className="border border-gray-300 px-2 py-1">{t('cgst', { rate: r.rate / 2 })}</td>
                          <td className="border border-gray-300 px-2 py-1 text-right">{formatRupees(r.cgst)}</td>
                        </tr>
                        <tr>
                          <td className="border border-gray-300 px-2 py-1">{t('sgst', { rate: r.rate / 2 })}</td>
                          <td className="border border-gray-300 px-2 py-1 text-right">{formatRupees(r.sgst)}</td>
                        </tr>
                      </>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !invoice.cancelled && <p className="text-xs text-gray-500 max-w-xs">{t('noGstCharged')}</p>
        )}

        <div className="w-full sm:w-80">
          {showTax ? (
            <>
              <Row label={t('taxableValue')} value={invoice.goodsTaxable} />
              <Row label={t('totalTax')} value={invoice.goodsGst} />
              <Row label={t('goodsTotal')} value={invoice.goodsTotal} />
            </>
          ) : (
            <Row label={t('goodsTotal')} value={invoice.goodsTotal} />
          )}
          {invoice.delivery > 0 && <Row label={t('delivery')} value={invoice.delivery} />}
          {invoice.platformFeeTotal > 0 && (invoice.platformFeeGst > 0 ? (
            <>
              <Row label={t('platformFee')} value={invoice.platformFeeBase} />
              <Row label={t('platformFeeGst', { rate: 18 })} value={invoice.platformFeeGst} />
            </>
          ) : (
            <Row label={t('platformFee')} value={invoice.platformFeeTotal} />
          ))}
          {invoice.discount > 0 && <Row label={t('appFirstOrder')} value={invoice.discount} negative />}
          <Row label={t('grandTotal')} value={invoice.grandTotal} strong />
          <p className="mt-2 text-xs text-gray-500">{t('amountInWords')}</p>
          <p className="font-semibold">{invoice.amountInWords}</p>
        </div>
      </div>

      <div className="border-t border-gray-200 pt-3 text-xs text-gray-500 space-y-1">
        {invoice.paymentMethod === 'COD' && !invoice.cancelled && invoice.grandTotal > 0 && <p>{t('codNote')}</p>}
        <p>{t('computerGenerated')}</p>
      </div>
    </div>
  );
};

export default InvoiceDocument;
