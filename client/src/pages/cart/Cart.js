import React, { useMemo, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { TrashIcon, PlusIcon, MinusIcon, ArrowRightIcon, ShieldCheckIcon, ExclamationTriangleIcon, LockClosedIcon, InformationCircleIcon } from '@heroicons/react/24/outline';
import { ShoppingCartIcon } from '@heroicons/react/24/solid';
import { useCart } from '../../contexts/CartContext';
import { useQuery } from '@tanstack/react-query';
import { orderAPI, settingsAPI } from '../../services/api';
import { useLocation } from '../../contexts/LocationContext';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { useBulkWhatsApp } from '../../hooks/useBulkWhatsApp';
import { useTranslation } from 'react-i18next';
import analytics from '../../services/analytics';
import { IMAGE_SIZES, productImageProps } from '../../utils/productImage';
import { bulkUnitPrice, getBulkTier, groupQuantities, lineTotal, nextTier } from '../../utils/bulkPricing';
import { formatINR } from '../../utils/rates';
import { formatRupees } from '../../utils/invoice';
import { formatAmount, freeDeliveryShortfall, goodsTotal, serverLine, showGstIncludedNote, showGstLines } from '../../utils/pricingUtils';

/**
 * Boxed, typeable quantity between − and +. Keeps the typed text locally so the
 * field can be cleared while typing; commits on blur/Enter.
 */
const CartQtyInput = ({ quantity, onCommit, label }) => {
  const [text, setText] = useState(null);
  const commit = () => {
    const n = parseInt(text, 10);
    if (n >= 1 && n !== quantity) onCommit(n);
    setText(null);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={label}
      title={label}
      value={text ?? String(quantity)}
      onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ''))}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      className="w-14 h-9 text-center text-base font-bold bg-white border-x-2 border-gray-300 underline decoration-dotted decoration-gray-400 underline-offset-4 cursor-text focus:outline-none focus:bg-primary-50 caret-primary-600"
    />
  );
};

const Cart = () => {
  const { t } = useTranslation('cart');
  const { cart, removeFromCart, updateQuantity, clearCart, applyServerPrices } = useCart();
  // Same area rule as checkout: a selected delivery address decides the area (server-side via addressId)
  const { areaId, selectedAddress } = useLocation();
  // Bulk tiers count all sizes of a product together
  const groupQty = groupQuantities(cart);
  const { user } = useAuth();
  const navigate = useNavigate();
  const isLoggedIn = !!user;
  const { getCartWhatsAppLink, callNumber } = useBulkWhatsApp();

  // Prepare items for cart totals calculation (send product IDs + variant label)
  const cartItems = useMemo(() =>
    cart.map(item => ({
      productId: item._id,
      quantity: item.quantity,
      variantLabel: item.variantLabel || null
    })), [cart]
  );

  // Get dynamic pricing from backend (guests included — same settings-driven
  // GST/delivery as logged-in users; endpoint is guest-accessible)
  // Always fresh: admin price edits and area changes must show up here, not a cached price
  const pricingAddressId = isLoggedIn ? selectedAddress?._id || null : null;
  const { data: pricingData, isLoading: pricingLoading } = useQuery({
    queryKey: ['cart-pricing', cartItems, pricingAddressId, areaId],
    queryFn: () => orderAPI.calculateCartTotals(cartItems, null, pricingAddressId, areaId),
    enabled: cart.length > 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true
  });

  // The server's prices become the cart's; tell the customer when one moved
  useEffect(() => {
    if (!pricingData) return;
    applyServerPrices(pricingData).forEach((c) => {
      toast(t('item.priceChanged', {
        name: c.variantLabel ? `${c.name} (${c.variantLabel})` : c.name,
        from: formatAmount(c.from),
        to: formatAmount(c.to)
      }), { icon: '⚠️', duration: 6000 });
    });
  }, [pricingData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Minimum order value — public endpoint so guests see the gate BEFORE login
  const { data: settings } = useQuery({
    queryKey: ['public-settings'],
    queryFn: () => settingsAPI.getPublic(),
  });

  const total = cart.reduce((sum, item) => sum + lineTotal(item, groupQty.get(item._id)), 0);

  // While backend pricing loads, show subtotal only — never guess GST/delivery
  // client-side (a hardcoded fallback used to add +18% GST for guests).
  const finalPricing = pricingData || {
    subtotal: total,
    tax: 0,
    deliveryCharges: 0,
    platformFee: 0,
    totalAmount: total
  };

  // Same rule as the server: the goods total (GST included when charged) must reach the minimum
  const minimumOrderValue = pricingData?.minimumOrderValue ?? settings?.minimumOrderValue ?? 0;
  const goods = pricingData ? goodsTotal(pricingData) : total;
  const isMinimumOrderMet = pricingData ? !pricingData.belowMinimumOrder : goods >= minimumOrderValue;
  const freeDeliveryFor = freeDeliveryShortfall(pricingData);

  const handleCheckout = () => {
    analytics.trackEvent('cart_checkout_click', { logged_in: isLoggedIn, value: finalPricing.totalAmount, min_order_met: isMinimumOrderMet });
    if (!isLoggedIn) {
      localStorage.setItem('postLoginRedirect', '/checkout');
      navigate('/login');
      return;
    }
    if (!isMinimumOrderMet) {
      return; // Just prevent checkout without showing toast
    }
    navigate('/checkout');
  };

  if (cart.length === 0) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-gray-50 py-12">
        <div className="max-w-md mx-auto px-4 text-center">
          <div className="mb-8">
            <div className="w-28 h-28 mx-auto bg-primary-100 rounded-full flex items-center justify-center mb-6 shadow-lg">
              <ShoppingCartIcon className="w-14 h-14 text-primary-700" />
            </div>
            <h1 className="text-3xl sm:text-4xl font-bold text-primary-700 mb-3">{t('empty.title')}</h1>
            <p className="text-gray-600 text-lg">{t('empty.subtitle')}</p>
          </div>
          <Link
            to="/products"
            className="inline-flex items-center bg-primary-700 hover:bg-primary-800 text-white px-8 py-3.5 rounded-xl font-semibold transition-colors"
          >
            {t('empty.startShopping')}
            <ArrowRightIcon className="ml-2 h-5 w-5" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {/* Header */}
        <div className="bg-primary-700 rounded-xl shadow-lg p-4 sm:p-6 mb-6 text-white">
          <h1 className="text-2xl font-bold">{t('header.title')}</h1>
          <p className="text-primary-200 text-sm mt-0.5">{t('header.itemCount', { count: cart.length })}</p>
        </div>
        
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
          {/* Cart Items */}
          <div className="lg:col-span-8">
            <div className="bg-white rounded-xl shadow-lg border border-gray-100 overflow-hidden">
              {cart.map((item, index) => {
                const group = groupQty.get(item._id);
                // Server line when priced; client estimate while loading
                const line = serverLine(pricingData, item);
                const listUnit = line ? line.unitPrice + (line.bulkDiscountPerUnit || 0) : item.price;
                const unitNow = line ? line.unitPrice : bulkUnitPrice(item, item.price, group, item.variantLabel);
                const shownLineTotal = line ? line.totalPrice : lineTotal(item, group);
                const tier = unitNow < listUnit ? getBulkTier(item, group) : null;
                const upcoming = nextTier(item, group, item.price, item.variantLabel);
                return (
                <div key={item.cartKey} className={`p-3 sm:p-5 ${index !== cart.length - 1 ? 'border-b border-gray-100' : ''}`}>
                  <div className="flex gap-3">
                    {/* Product Image */}
                    <img
                      {...productImageProps(item.images?.[0] || '/placeholder-product.jpg', IMAGE_SIZES.thumb)}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                      className="w-16 h-16 sm:w-20 sm:h-20 object-cover rounded-lg border border-gray-200 flex-shrink-0"
                    />

                    {/* Content */}
                    <div className="flex-1 min-w-0">
                      {/* Name + delete */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-gray-900 leading-snug truncate">{item.name}</h3>
                          {item.variantLabel && (
                            <span className="inline-block mt-0.5 px-2 py-0.5 bg-primary-50 text-primary-700 text-xs font-semibold rounded-full">
                              {item.variantLabel}
                            </span>
                          )}
                          <p className="text-xs text-gray-500 mt-0.5">
                            {unitNow < listUnit && (
                              <span className="line-through mr-1">{formatINR(listUnit)}</span>
                            )}
                            <span className={unitNow < listUnit ? 'font-bold text-green-700' : ''}>{formatINR(unitNow)}</span> / {item.unit}
                          </p>
                          {tier && (
                            <span className="inline-block mt-1 px-2 py-0.5 bg-amber-100 text-amber-800 text-[11px] font-bold rounded-full">
                              {t('item.bulkApplied', { qty: tier.minQty, off: formatAmount(listUnit - unitNow), unit: item.unit })}
                            </span>
                          )}
                        </div>
                        <button
                          aria-label={t('item.remove')}
                          onClick={() => removeFromCart(item.cartKey)}
                          className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors flex-shrink-0"
                        >
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      </div>

                      {/* Qty stepper + total */}
                      <div className="flex items-center justify-between mt-2.5">
                        <div>
                          <div className="flex items-center border-2 border-gray-300 rounded-lg overflow-hidden focus-within:border-primary-500">
                            <button
                              onClick={() => updateQuantity(item.cartKey, Math.max(1, item.quantity - 1))}
                              disabled={item.quantity <= 1}
                              aria-label="-1"
                              className="w-9 h-9 flex items-center justify-center hover:bg-gray-100 disabled:opacity-40 transition-colors"
                            >
                              <MinusIcon className="h-4 w-4" />
                            </button>
                            <CartQtyInput
                              quantity={item.quantity}
                              label={t('item.quantity')}
                              onCommit={(n) => updateQuantity(item.cartKey, n)}
                            />
                            <button
                              onClick={() => updateQuantity(item.cartKey, item.quantity + 1)}
                              aria-label="+1"
                              className="w-9 h-9 flex items-center justify-center hover:bg-gray-100 transition-colors"
                            >
                              <PlusIcon className="h-4 w-4" />
                            </button>
                          </div>
                          <p className="mt-0.5 text-[10px] text-gray-400">✎ {t('item.typeHint')}</p>
                        </div>
                        <span className="text-base font-bold text-primary-700">
                          {formatRupees(shownLineTotal)}
                        </span>
                      </div>

                      {/* Nudge to the next bulk tier */}
                      {upcoming && (!item.stock || upcoming.minQty - group + item.quantity <= item.stock) && (
                        <button
                          type="button"
                          onClick={() => updateQuantity(item.cartKey, upcoming.minQty - group + item.quantity)}
                          className="mt-2 w-full text-left text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 hover:bg-amber-100 transition-colors"
                        >
                          {t('item.nextTier', {
                            count: upcoming.minQty - group,
                            price: formatINR(bulkUnitPrice(item, item.price, upcoming.minQty, item.variantLabel)),
                            unit: item.unit
                          })}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                );
              })}

              {/* Continue Shopping */}
              <div className="p-4 sm:p-5 border-t border-gray-100">
                <Link
                  to="/products"
                  className="inline-flex items-center text-sm text-primary-700 hover:text-primary-800 font-semibold transition-colors"
                >
                  <ArrowRightIcon className="h-4 w-4 mr-1.5 rotate-180" />
                  {t('continueShopping')}
                </Link>
              </div>
            </div>
          </div>

          {/* Order Summary */}
          <div className="lg:col-span-4">
            <div className="bg-white rounded-xl shadow-lg border border-gray-100 p-6 sticky top-8">
              <h2 className="text-lg font-bold text-gray-900 mb-5">{t('summary.title')}</h2>
              
              <div className="space-y-4 mb-6">
                <div className="flex justify-between items-center">
                  <span className="text-gray-600">{t('summary.subtotal', { count: cart.length })}</span>
                  <span className="font-semibold">{formatRupees(finalPricing.subtotal)}</span>
                </div>

                {/* GST lines only when GST is charged and the display mode shows it */}
                {showGstLines(pricingData) && (
                  <>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-500">└─ {t('summary.baseAmount')}</span>
                      <span className="text-gray-500">{formatRupees(finalPricing.subtotalBeforeGST)}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-600">GST</span>
                      <span className="font-semibold">{formatRupees(finalPricing.tax)}</span>
                    </div>
                  </>
                )}

                {/* Info when GST is inside the prices and its lines are hidden */}
                {showGstIncludedNote(pricingData) && (
                  <div className="flex items-start gap-1.5 text-xs text-gray-500 bg-gray-50 p-2 rounded-lg">
                    <InformationCircleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                    {t('summary.gstIncluded')}
                  </div>
                )}

                <div className="flex justify-between items-center">
                  <span className="text-gray-600 flex items-center">
                    {t('summary.delivery')}
                    {pricingData && pricingData.deliveryCharges === 0 && (
                      <span className="ml-2 text-green-600 text-sm font-medium bg-green-50 px-2 py-1 rounded-full">
                        {t('summary.free')}
                      </span>
                    )}
                  </span>
                  <span className="font-semibold">{formatRupees(finalPricing.deliveryCharges)}</span>
                </div>
                {freeDeliveryFor > 0 && (
                  <div className="text-xs text-primary-700 bg-primary-50 rounded-lg px-3 py-2">
                    {t('summary.addForFreeDelivery', { amount: formatAmount(freeDeliveryFor) })}
                  </div>
                )}

                {finalPricing.platformFee > 0 && (
                  <div className="flex justify-between items-center">
                    <span className="text-gray-600">{t('summary.platformFee')}</span>
                    <span className="font-semibold">{formatRupees(finalPricing.platformFee)}</span>
                  </div>
                )}

                {pricingData?.appFirstOrderDiscount > 0 && (
                  <div className="flex justify-between items-center text-green-700">
                    <span>{t('summary.appFirstOrder')}</span>
                    <span className="font-semibold">−{formatRupees(pricingData.appFirstOrderDiscount)}</span>
                  </div>
                )}
              </div>
              
              <div className="border-t border-gray-200 pt-4 mb-6">
                <div className="flex justify-between items-center">
                  <span className="text-xl font-semibold text-gray-900">{t('summary.total')}</span>
                  <div className="text-right">
                    <span className="text-2xl font-bold text-gray-900">
                      {formatRupees(finalPricing.totalAmount)}
                    </span>
                    {pricingLoading && (
                      <div className="text-xs text-primary-600 mt-1 animate-pulse">{t('summary.updatingPrices')}</div>
                    )}
                  </div>
                </div>
              </div>
              
              {/* Login Required Message */}
              {!isLoggedIn && (
                <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5">
                  <InformationCircleIcon className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-amber-800">{t('loginRequired.title')}</p>
                    <p className="text-xs text-amber-700 mt-0.5">{t('loginRequired.message')}</p>
                  </div>
                </div>
              )}

              {/* Minimum Order Warning */}
              {!isMinimumOrderMet && (
                <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex items-start">
                    <ExclamationTriangleIcon className="h-5 w-5 text-amber-500 mt-0.5 mr-3 flex-shrink-0" />
                    <div>
                      <h4 className="text-sm font-semibold text-amber-800">{t('minimumOrder.title')}</h4>
                      <p className="text-sm text-amber-700 mt-1">
                        {t('minimumOrder.message', { remaining: formatAmount(minimumOrderValue - goods), minimum: formatAmount(minimumOrderValue) })}
                      </p>
                    </div>
                  </div>
                </div>
              )}
              
              <div className="space-y-3">
                <button
                  onClick={handleCheckout}
                  disabled={!isMinimumOrderMet}
                  className={`w-full py-3.5 px-6 rounded-xl font-bold text-center transition-colors flex items-center justify-center gap-2 ${
                    isMinimumOrderMet
                      ? 'bg-primary-700 hover:bg-primary-800 text-white'
                      : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {!isMinimumOrderMet ? (
                    t('actions.minimumOrder', { minimum: formatAmount(minimumOrderValue) })
                  ) : !isLoggedIn ? (
                    <><LockClosedIcon className="h-4 w-4" /> {t('actions.loginToCheckout')}</>
                  ) : (
                    <>{t('actions.proceedToCheckout')} <ArrowRightIcon className="h-4 w-4" /></>
                  )}
                </button>

                {(() => {
                  const waLink = getCartWhatsAppLink(cart, finalPricing.totalAmount);
                  if (!waLink) return null;
                  return (
                    <a
                      href={waLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        analytics.trackEvent('whatsapp_order_click', { value: finalPricing.totalAmount, currency: 'INR' });
                        if (window.fbq) window.fbq('trackCustom', 'WhatsAppOrderClick', { value: finalPricing.totalAmount, currency: 'INR' });
                      }}
                      className="w-full py-3.5 px-6 rounded-xl font-bold text-center transition-colors flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 text-white"
                    >
                      <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                      {t('actions.whatsappOrder')}
                    </a>
                  );
                })()}

                {callNumber && (
                  <a
                    href={`tel:+${callNumber}`}
                    className="w-full py-3 px-6 rounded-xl font-semibold text-center transition-colors flex items-center justify-center gap-2 border-2 border-green-600 text-green-700 hover:bg-green-50"
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4"><path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>
                    {t('actions.callToOrder')}
                  </a>
                )}

                <button
                  onClick={clearCart}
                  className="w-full text-red-600 py-2.5 px-6 rounded-xl border border-red-200 hover:bg-red-50 font-semibold text-sm transition-colors flex items-center justify-center gap-2"
                >
                  <TrashIcon className="h-4 w-4" />
                  {t('actions.clearCart')}
                </button>
              </div>

            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Cart;
