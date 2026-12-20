import React, { useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import InvoiceModal, { useInvoiceInfo } from '../invoice/InvoiceModal';
import BillSummary from '../invoice/BillSummary';
import { buildInvoice, formatRupees } from '../../utils/invoice';
import { useTranslation } from 'react-i18next';

const OrderDetailsModal = ({ show, onHide, order }) => {
  const { t } = useTranslation('orders');
  const [showInvoice, setShowInvoice] = useState(false);
  const invoiceInfo = useInvoiceInfo();

  if (!show || !order) return null;

  const bill = buildInvoice(order, invoiceInfo);

  const getStatusColor = (status) => {
    switch (status) {
      case "pending":
        return "bg-yellow-100 text-yellow-800";
      case "assigned":
        return "bg-blue-100 text-blue-800";
      case "processing":
        return "bg-purple-100 text-purple-800";
      case "shipped":
        return "bg-indigo-100 text-indigo-800";
      case "delivered":
        return "bg-green-100 text-green-800";
      case "cancelled":
        return "bg-red-100 text-red-800";
      default:
        return "bg-gray-100 text-gray-800";
    }
  };

  const deliveryAddress = order.deliveryAddressId || {};

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] overflow-hidden flex flex-col">
        {/* Header */}
        <div className="bg-gradient-to-r from-primary-600 to-primary-700 px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold text-white">{t('modal.title')}</h2>
            <p className="text-primary-100 text-sm">#{order.orderNumber}</p>
          </div>
          <button
            onClick={onHide}
            className="text-white hover:bg-white/20 rounded-full p-2 transition-colors"
          >
            <XMarkIcon className="w-6 h-6" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Order Summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-blue-50 p-4 rounded-xl border border-blue-200">
              <div className="text-sm text-blue-600 font-medium mb-1">{t('modal.orderStatus')}</div>
              <span className={`inline-block px-3 py-1 rounded-full text-sm font-semibold ${getStatusColor(order.orderStatus)}`}>
                {order.orderStatus && t(`status.${order.orderStatus}`, { defaultValue: order.orderStatus })}
              </span>
            </div>
            <div className="bg-green-50 p-4 rounded-xl border border-green-200">
              <div className="text-sm text-green-600 font-medium mb-1">{t('price.totalAmount')}</div>
              <div className="text-2xl font-bold text-gray-900">{formatRupees(bill.grandTotal)}</div>
            </div>
            <div className="bg-purple-50 p-4 rounded-xl border border-purple-200">
              <div className="text-sm text-purple-600 font-medium mb-1">{t('payment.method')}</div>
              <div className="text-lg font-semibold text-gray-900">{order.paymentMethod?.toUpperCase() || 'COD'}</div>
            </div>
            <div className="bg-orange-50 p-4 rounded-xl border border-orange-200">
              <div className="text-sm text-orange-600 font-medium mb-1">{t('modal.orderDate')}</div>
              <div className="text-sm font-semibold text-gray-900">
                {new Date(order.createdAt).toLocaleDateString()}
              </div>
              <div className="text-xs text-gray-600">
                {new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
          </div>

          {/* Customer & Delivery Information */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Customer Details */}
            <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
              <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
                <svg className="w-5 h-5 mr-2 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
                {t('modal.customerInfo')}
              </h3>
              <div className="space-y-2">
                <div>
                  <span className="text-sm text-gray-500">{t('detail.name')}:</span>
                  <p className="text-gray-900 font-medium">{order.customerName}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-500">{t('detail.phone')}:</span>
                  <p className="text-gray-900 font-medium">{order.customerPhone}</p>
                </div>
                <div>
                  <span className="text-sm text-gray-500">{t('modal.email')}:</span>
                  <p className="text-gray-900 font-medium">{order.customerId?.email || t('modal.na')}</p>
                </div>
              </div>
            </div>

            {/* Delivery Address */}
            <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
              <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
                <svg className="w-5 h-5 mr-2 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                {t('address.title')}
              </h3>
              <div className="space-y-1">
                <p className="text-gray-900 font-medium">{deliveryAddress.fullName || order.customerName}</p>
                <p className="text-gray-700">{deliveryAddress.addressLine1}</p>
                {deliveryAddress.addressLine2 && <p className="text-gray-700">{deliveryAddress.addressLine2}</p>}
                {deliveryAddress.landmark && <p className="text-gray-700">{t('address.landmark', { landmark: deliveryAddress.landmark })}</p>}
                <p className="text-gray-700">{deliveryAddress.area}, {deliveryAddress.city}</p>
                <p className="text-gray-700">{deliveryAddress.state} - {deliveryAddress.pincode}</p>
                {order.deliveryInstructions && (
                  <div className="mt-2 pt-2 border-t border-gray-200">
                    <span className="text-sm text-gray-500">{t('modal.instructions')}</span>
                    <p className="text-gray-900">{order.deliveryInstructions}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Order Items */}
          <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
            <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
              <svg className="w-5 h-5 mr-2 text-primary-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
              </svg>
              {t('modal.itemsCount', { count: order.items?.length || 0 })}
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-white border-b-2 border-gray-300">
                  <tr>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">{t('items.product')}</th>
                    <th className="px-4 py-3 text-center text-sm font-semibold text-gray-700">{t('items.quantity')}</th>
                    <th className="px-4 py-3 text-right text-sm font-semibold text-gray-700">{t('items.unitPrice')}</th>
                    <th className="px-4 py-3 text-right text-sm font-semibold text-gray-700">{t('price.total')}</th>
                    <th className="px-4 py-3 text-center text-sm font-semibold text-gray-700">{t('items.status')}</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-gray-700">{t('items.merchant')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {order.items?.map((item, index) => (
                    <tr key={item._id || index} className="bg-white hover:bg-gray-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-gray-900">{item.productName}</div>
                        <div className="text-xs text-gray-500">{item.unit || t('items.unit')}</div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="bg-blue-100 text-blue-800 px-3 py-1 rounded-full font-semibold">
                          {item.quantity}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right text-gray-700">
                        {formatRupees(item.unitPrice)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-gray-900">
                        {formatRupees(item.totalPrice ?? (item.unitPrice || 0) * (item.quantity || 0))}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className={`px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(item.itemStatus)}`}>
                          {item.itemStatus && t(`status.${item.itemStatus}`, { defaultValue: item.itemStatus })}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {item.assignedMerchantId ? (
                          <div className="text-sm">
                            <div className="font-medium text-gray-900">
                              {item.assignedMerchantId.businessName || item.assignedMerchantId.name}
                            </div>
                            <div className="text-xs text-gray-500">{item.assignedMerchantId.name}</div>
                          </div>
                        ) : (
                          <span className="text-sm text-red-600 font-medium">{t('items.unassigned')}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pricing Breakdown (same figures as the bill) */}
          <div className="bg-gray-50 p-5 rounded-xl border border-gray-200">
            <h3 className="text-lg font-bold text-gray-900 mb-4">{t('price.title')}</h3>
            <BillSummary bill={bill} />
          </div>

          {/* GST Invoice Required */}
          {(order.gstInvoiceRequested || order.requireGSTBill) && (
            <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-r-xl">
              <span className="font-semibold text-amber-800">{t('modal.gst.requested')}</span>
              {order.buyerGstin && <span className="ml-2 text-amber-900">GSTIN: {order.buyerGstin}</span>}
            </div>
          )}

          <button
            onClick={() => setShowInvoice(true)}
            className="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700"
          >
            {bill.kind === 'tax' ? t('modal.gst.preview') : t('modal.gst.previewBill')}
          </button>
        </div>

        {/* Footer */}
        <div className="bg-gray-50 px-6 py-4 border-t border-gray-200">
          <div className="flex justify-end gap-3">
            <button
              onClick={onHide}
              className="px-6 py-2 bg-gray-200 text-gray-700 rounded-lg font-medium hover:bg-gray-300 transition-colors"
            >
              {t('close')}
            </button>
          </div>
        </div>
      </div>

      {showInvoice && <InvoiceModal admin order={order} onClose={() => setShowInvoice(false)} />}
    </div>
  );
};

export default OrderDetailsModal;
