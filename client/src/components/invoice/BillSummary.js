import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatRupees } from '../../utils/invoice';

const Line = ({ label, value, className = 'text-gray-700', negative }) => (
  <div className={`flex justify-between ${className}`}>
    <span>{label}:</span>
    <span className="font-medium">{negative ? '−' : ''}{formatRupees(value)}</span>
  </div>
);

/**
 * Order money summary with the same figures as the bill (utils/invoice.buildInvoice):
 * taxable value and rate-wise GST only when the order carries GST, then delivery, platform fee, promo, total.
 */
const BillSummary = ({ bill }) => {
  const { t } = useTranslation('orders');
  const { t: ti } = useTranslation('invoice');
  if (bill.cancelled) {
    return (
      <div className="flex justify-between text-sm font-semibold text-red-700">
        <span>{ti('cancelled')}</span>
        <span>{formatRupees(0)}</span>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-sm">
      {bill.goodsGst > 0 ? (
        <>
          <Line label={t('price.taxable')} value={bill.goodsTaxable} />
          {bill.taxSummary.map((r) => (
            <Line key={r.rate} label={ti('summary.gstRate', { rate: r.rate })} value={r.gst} />
          ))}
          <Line label={t('price.subtotalIncGst')} value={bill.goodsTotal} className="text-gray-900 font-semibold" />
        </>
      ) : (
        <Line label={t('price.subtotal')} value={bill.goodsTotal} />
      )}
      <div className="flex justify-between text-gray-700">
        <span>{t('price.deliveryCharge')}:</span>
        <span className="font-medium">{bill.delivery > 0 ? formatRupees(bill.delivery) : t('price.free')}</span>
      </div>
      {bill.platformFeeTotal > 0 && <Line label={t('price.platformFee')} value={bill.platformFeeTotal} />}
      {bill.discount > 0 && <Line label={t('price.appFirstOrder')} value={bill.discount} className="text-green-700" negative />}
      <div className="flex justify-between text-base font-bold text-gray-900 border-t border-gray-300 pt-2">
        <span>{t('price.totalAmount')}:</span>
        <span>{formatRupees(bill.grandTotal)}</span>
      </div>
    </div>
  );
};

export default BillSummary;
