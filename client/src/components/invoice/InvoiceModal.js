import React, { useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { settingsAPI } from '../../services/api';
import { buildInvoice } from '../../utils/invoice';
import InvoiceDocument from './InvoiceDocument';

/** Seller details for bills (AppSettings.invoiceInfo), shared with the header's public-settings query. */
export const useInvoiceInfo = () => {
  const { data } = useQuery({
    queryKey: ['public-settings'],
    queryFn: () => settingsAPI.getPublic(),
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  return data?.invoiceInfo;
};

/** Opens the bill in a print window that reuses this page's stylesheets. */
function printNode(node, title) {
  const win = window.open('', '', 'height=900,width=900');
  if (!win) return;
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((el) => el.outerHTML).join('');
  win.document.write(`<html><head><title>${title}</title>${styles}</head><body style="padding:24px">${node.innerHTML}</body></html>`);
  win.document.close();
  setTimeout(() => {
    win.print();
    win.close();
  }, 300);
}

/**
 * Customer bill / GST tax invoice for an order (admin, customer order pages) or a checkout preview (sample).
 * Seller details come from the order's invoiceSnapshot; current settings only for orders placed before snapshots.
 * @param {{ order: object|null, onClose: () => void, sample?: boolean, admin?: boolean }} props
 */
const InvoiceModal = ({ order, onClose, sample = false, admin = false }) => {
  const { t } = useTranslation('invoice');
  const invoiceInfo = useInvoiceInfo();
  const contentRef = useRef(null);
  const invoice = useMemo(() => (order ? buildInvoice(order, invoiceInfo) : null), [order, invoiceInfo]);
  if (!invoice) return null;

  const title = sample ? t('sampleTitle') : `${invoice.kind === 'tax' ? t('taxInvoice') : t('billOfSupply')} ${invoice.number}`;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 border-b border-gray-200">
          <h2 className="text-lg font-bold text-gray-900">{title}</h2>
          <button onClick={onClose} aria-label={t('close')} className="p-2 rounded-full hover:bg-gray-100">
            <XMarkIcon className="w-6 h-6" />
          </button>
        </div>
        {sample && <p className="px-4 sm:px-6 pt-3 text-xs text-amber-700">{t('sampleNote')}</p>}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6" ref={contentRef}>
          <InvoiceDocument invoice={invoice} sample={sample} admin={admin} />
        </div>
        <div className="flex justify-end gap-3 px-4 sm:px-6 py-3 border-t border-gray-200 bg-gray-50 rounded-b-xl">
          <button onClick={onClose} className="px-4 py-2 rounded-lg bg-gray-200 text-gray-800 font-medium hover:bg-gray-300">
            {t('close')}
          </button>
          {!sample && (
            <button
              onClick={() => printNode(contentRef.current, title)}
              className="px-4 py-2 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700"
            >
              {t('print')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default InvoiceModal;
