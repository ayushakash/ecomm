import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  CheckCircleIcon,
  ShoppingBagIcon,
  HomeIcon,
  ClockIcon,
  MapPinIcon
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import InvoiceModal, { useInvoiceInfo } from '../../components/invoice/InvoiceModal';
import BillSummary from '../../components/invoice/BillSummary';
import { buildInvoice } from '../../utils/invoice';

const OrderSuccess = () => {
  const { t } = useTranslation('checkout');
  const { t: ti } = useTranslation('invoice');
  const navigate = useNavigate();
  const location = useLocation();
  const orderData = location.state?.orderData;
  const invoiceInfo = useInvoiceInfo();
  const [showBill, setShowBill] = useState(false);
  const bill = orderData?.items ? buildInvoice(orderData, invoiceInfo) : null;

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center px-4">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-lg p-8 text-center">
        {/* Success Icon */}
        <div className="flex justify-center mb-6">
          <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center">
            <CheckCircleIcon className="w-12 h-12 text-green-600" />
          </div>
        </div>

        {/* Success Message */}
        <h1 className="text-2xl font-bold text-gray-900 mb-2">
          {t('success.title')}
        </h1>
        <p className="text-gray-600 mb-6">
          {t('success.message')}
        </p>

        {/* Order Details */}
        {orderData && (
          <div className="bg-gray-50 rounded-lg p-4 mb-6 text-left">
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm font-medium text-gray-700">{t('success.orderNumber')}</span>
              <span className="text-sm font-bold text-gray-900">{orderData.orderNumber || t('success.generating')}</span>
            </div>
            {bill && (
              <div className="mb-3">
                <BillSummary bill={bill} />
                <button onClick={() => setShowBill(true)} className="mt-2 text-sm font-semibold text-blue-700 hover:underline">
                  {ti('view')}
                </button>
              </div>
            )}
            <div className="flex items-start justify-between">
              <span className="text-sm font-medium text-gray-700">{t('success.deliveryTo')}</span>
              <span className="text-sm text-gray-900 text-right flex-1 ml-2">
                {orderData.customerAddress || t('success.selectedAddress')}
              </span>
            </div>
          </div>
        )}

        {/* Only claim free delivery when this order really had none */}
        {bill && bill.delivery === 0 && (
          <div className="grid grid-cols-1 gap-3 mb-8">
            <div className="flex items-center p-3 bg-green-50 rounded-lg">
              <MapPinIcon className="w-5 h-5 text-green-600 mr-3" />
              <div className="text-left">
                <p className="text-sm font-medium text-green-900">{t('success.freeDelivery')}</p>
                <p className="text-xs text-green-700">{t('success.noExtraCharges')}</p>
              </div>
            </div>
          </div>
        )}
        {showBill && <InvoiceModal order={orderData} onClose={() => setShowBill(false)} />}

        {/* Action Buttons */}
        <div className="space-y-3">
          <button
            onClick={() => navigate('/profile/orders')}
            className="w-full bg-blue-600 text-white py-3 px-6 rounded-lg font-medium hover:bg-blue-700 transition-colors flex items-center justify-center"
          >
            <ShoppingBagIcon className="w-5 h-5 mr-2" />
            {t('success.viewOrders')}
          </button>

          <button
            onClick={() => navigate('/')}
            className="w-full bg-gray-100 text-gray-700 py-3 px-6 rounded-lg font-medium hover:bg-gray-200 transition-colors flex items-center justify-center"
          >
            <HomeIcon className="w-5 h-5 mr-2" />
            {t('success.continueShopping')}
          </button>
        </div>

        {/* Additional Info */}
        <div className="mt-6 pt-6 border-t border-gray-200">
          <p className="text-xs text-gray-500">
            {t('success.updatesInfo')}
          </p>
        </div>
      </div>
    </div>
  );
};

export default OrderSuccess;