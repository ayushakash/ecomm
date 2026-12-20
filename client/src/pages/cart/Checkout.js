import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../../contexts/CartContext';
import { useAuth } from '../../contexts/AuthContext';
import { useLocation } from '../../contexts/LocationContext';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { orderAPI, addressAPI } from '../../services/api';
import { reverseGeocode } from '../../services/geocodingService';
import toast from 'react-hot-toast';
import { useTranslation, Trans } from 'react-i18next';
import LocationConfirmation from '../../components/location/LocationConfirmation';
import AddressFormModal from '../../components/modals/AddressFormModal';
import analytics from '../../services/analytics';
import { isWithinDeliveryHours, getDeliveryWindowMessage, DELIVERY_WINDOW_LABEL } from '../../utils/deliveryHours';
import { bulkUnitPrice, groupQuantities, lineTotal } from '../../utils/bulkPricing';
import { formatAmount, freeDeliveryShortfall, serverLine, showGstIncludedNote, showGstLines } from '../../utils/pricingUtils';
import { formatRupees, normalizeGstin, previewToOrder } from '../../utils/invoice';
import InvoiceModal from '../../components/invoice/InvoiceModal';
import {
  MapPinIcon,
  PlusIcon,
  PencilIcon,
  HomeIcon,
  BuildingOfficeIcon,
  UserIcon,
  ExclamationTriangleIcon,
  TrashIcon,
  ArrowPathIcon,
  PhoneIcon,
  DocumentTextIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline';


const Checkout = () => {
  const { t } = useTranslation('checkout');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { cart, clearCart, cartCity, applyServerPrices } = useCart();
  // Bulk tiers count all sizes of a product together
  const groupQty = groupQuantities(cart);
  const { user, setUser, sendLinkPhoneOTP, linkPhone } = useAuth();
  const { selectedAddress: contextSelectedAddress, merchantIds, setSelectedAddress: setContextAddress, areaId: contextAreaId } = useLocation();
  
  const [formData, setFormData] = useState({
    customerName: user?.name || '',
    customerPhone: user?.phone || '',
    customerAddress: user?.address || '',
    customerArea: user?.area || '',
    deliveryInstructions: '',
    paymentMethod: 'cod'
  });

  const [deliveryLocation, setDeliveryLocation] = useState(null);
  const [showLocationStep, setShowLocationStep] = useState(false);
  const [gettingLocation, setGettingLocation] = useState(false);
  const [selectedAddress, setSelectedAddress] = useState(null);
  // Context area belongs to the context address; for any other address the
  // server derives the area from addressId. Unresolved ⇒ default prices.
  const areaId = !selectedAddress || selectedAddress._id === contextSelectedAddress?._id ? contextAreaId : null;
  const [showAddressSelection, setShowAddressSelection] = useState(false);
  const [showAddAddressForm, setShowAddAddressForm] = useState(false);
  const [requireGSTBill, setRequireGSTBill] = useState(false);
  const [buyerGstin, setBuyerGstin] = useState('');
  const [showInvoice, setShowInvoice] = useState(false);

  // Phone verification modal state (for Google-auth users without a phone)
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [phoneModalStep, setPhoneModalStep] = useState(1); // 1: enter phone, 2: enter OTP
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneOtp, setPhoneOtp] = useState('');
  const [phoneModalLoading, setPhoneModalLoading] = useState(false);
  const [phoneModalError, setPhoneModalError] = useState('');
  const [devOtp, setDevOtp] = useState('');

  // Prepare items for cart totals calculation (send product IDs + variant label)
  const cartItems = useMemo(() =>
    cart.map(item => ({
      productId: item._id,
      quantity: item.quantity,
      variantLabel: item.variantLabel || null
    })), [cart]
  );

  // Server pricing for the selected address — always fresh (admin price edits, address/area changes)
  const { data: pricingData, isLoading: pricingLoading, refetch: refetchPricing } = useQuery({
    queryKey: ['checkout-pricing', cartItems, selectedAddress?._id, areaId],
    queryFn: () => orderAPI.calculateCartTotals(cartItems, formData.customerArea, selectedAddress?._id, areaId),
    enabled: cart.length > 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true
  });

  // The server's prices become the cart's; tell the customer when one moved
  useEffect(() => {
    if (!pricingData) return;
    applyServerPrices(pricingData).forEach((c) => {
      toast(t('summary.priceChanged', {
        name: c.variantLabel ? `${c.name} (${c.variantLabel})` : c.name,
        from: formatAmount(c.from),
        to: formatAmount(c.to)
      }), { icon: '⚠️', duration: 6000 });
    });
  }, [pricingData]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch saved addresses
  const { data: addressesData, isLoading: addressesLoading, refetch: refetchAddresses } = useQuery({
    queryKey: ['addresses'],
    queryFn: () => addressAPI.getAllAddresses(),
    enabled: !!user,
  });

  // Get default address
  const { data: defaultAddressData } = useQuery({
    queryKey: ['default-address'],
    queryFn: () => addressAPI.getDefaultAddress(),
    enabled: !!user,
  });

  // Auto-select the address the cart was priced for (header selection), else the default, else the first
  useEffect(() => {
    const list = addressesData?.addresses || [];
    if (list.length > 0 && !selectedAddress) {
      setSelectedAddress(
        list.find(addr => addr._id === contextSelectedAddress?._id)
        || list.find(addr => addr.isDefault)
        || list[0]
      );
    }
  }, [addressesData, selectedAddress, contextSelectedAddress]);

  // Track begin checkout when page loads with cart items
  useEffect(() => {
    if (cart && cart.length > 0) {
      const subtotal = cart.reduce((sum, item) => sum + lineTotal(item, groupQty.get(item._id)), 0);
      analytics.trackBeginCheckout(cart, subtotal);
    }
  }, []); // Only track once when component mounts

  const subtotal = cart.reduce((sum, item) => sum + lineTotal(item, groupQty.get(item._id)), 0);

  // A GST invoice only exists when GST is charged
  const gstCharged = !!pricingData && pricingData.gstBreakdown?.mode !== 'no-gst';
  const wantsGstInvoice = requireGSTBill && gstCharged;

  // Use dynamic pricing from backend (no fallback to avoid incorrect calculations)
  const finalPricing = pricingData || {
    subtotal: 0,
    subtotalBeforeGST: 0,
    tax: 0,
    deliveryCharges: 0,
    platformFee: 0,
    totalAmount: 0,
    gstBreakdown: {
      mode: 'no-gst',
      merchantGST: 0,
      platformGST: 0,
      totalGST: 0,
      isDummyGST: false
    }
  };

    const createOrderMutation = useMutation({
    mutationFn: (orderData) => orderAPI.createOrder(orderData),
    onSuccess: (res) => {

      const newOrder = res.data.order || res.data;

      // Track purchase in analytics
      analytics.trackPurchase({
        orderId: newOrder._id || newOrder.orderId,
        items: newOrder.items || cart,
        totalAmount: newOrder.totalAmount || finalPricing.totalAmount,
        tax: newOrder.tax || finalPricing.tax,
        shipping: newOrder.deliveryCharges || finalPricing.deliveryCharges
      });

      clearCart();

      // Optimistically update the cache with the new order
      queryClient.setQueryData(['orders'], (oldData) => {
        if (oldData && oldData.orders) {
          return {
            ...oldData,
            orders: [newOrder, ...oldData.orders]
          };
        }
        return {
          orders: [newOrder],
          totalPages: 1,
          currentPage: 1,
          total: 1
        };
      });

      // Also refetch to ensure latest data
      queryClient.refetchQueries({
        queryKey: ['orders'],
        type: 'active'
      });

      // Navigate to order success page with order data
      navigate('/order-success', {
        state: {
          orderData: newOrder
        }
      });
    },
    onError: (err) => {
      console.error("❌ Order creation failed:", err.response?.data || err.message);
      analytics.trackEvent('order_failed', { status: err.response?.status || 0, reason: (err.response?.data?.message || err.message || '').slice(0, 100) });
      if (err.response?.status === 401) {
        toast.error(t('toast.loginToOrder'));
        navigate('/login');
      } else if (err.response?.status === 409 && err.response.data?.code === 'PRICE_CHANGED') {
        // Prices moved since the customer saw the total: show the new numbers, don't place silently
        refetchPricing();
        toast.error(t('toast.priceChanged'), { duration: 7000 });
      } else if (err.response?.status === 400 && err.response.data?.message) {
        toast.error(err.response.data.message, { duration: 6000 });
      } else {
        alert(t('toast.orderFailed'));
      }
    }
  });


  const handleLocationConfirm = (location) => {
    console.log('Location confirmed:', location);
    setDeliveryLocation(location);
    setShowLocationStep(false);
  };

  const getCurrentLocation = () => {
    setGettingLocation(true);

    if (!navigator.geolocation) {
      toast.error(t('location:errors.notSupported'));
      setGettingLocation(false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;

        // Reverse geocode to get address
        reverseGeocode(latitude, longitude)
          .then((address) => {
            setDeliveryLocation({
              coordinates: [longitude, latitude], // [lng, lat] format for MongoDB
              address: address,
              isCurrentLocation: true
            });
            toast.success(t('toast.currentLocationDetected'));
          })
          .catch((error) => {
            console.error('Reverse geocoding failed:', error);
            setDeliveryLocation({
              coordinates: [longitude, latitude], // [lng, lat] format for MongoDB
              address: `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
              isCurrentLocation: true
            });
            toast.success(t('toast.locationDetected'));
          })
          .finally(() => {
            setGettingLocation(false);
          });
      },
      (error) => {
        console.error('Error getting location:', error);
        let errorMessage = t('location:errors.unableToGet');

        switch (error.code) {
          case error.PERMISSION_DENIED:
            errorMessage = t('location:errors.denied');
            break;
          case error.POSITION_UNAVAILABLE:
            errorMessage = t('location:errors.unavailable');
            break;
          case error.TIMEOUT:
            errorMessage = t('location:errors.timeout');
            break;
        }

        toast.error(errorMessage);
        setGettingLocation(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 300000 // 5 minutes
      }
    );
  };


  // Helper functions for address handling
  const getAddressIcon = (type) => {
    switch (type) {
      case 'home':
        return HomeIcon;
      case 'office':
        return BuildingOfficeIcon;
      default:
        return MapPinIcon;
    }
  };

  const handleAddressSelect = (address) => {
    setSelectedAddress(address);
    // Also update the context to fetch nearby merchants
    setContextAddress(address);
  };

  const handleAddNewAddress = () => {
    analytics.trackEvent('checkout_add_address_click');
    setShowAddAddressForm(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    analytics.trackEvent('place_order_click', { value: finalPricing.totalAmount || subtotal });
    const blocked = (reason) => analytics.trackEvent('checkout_blocked', { reason });

    // Check if user is authenticated - if not, prompt for login
    if (!user) {
      blocked('not_logged_in');
      const shouldLogin = window.confirm(
        t('loginOrRegisterConfirm')
      );
      if (shouldLogin) {
        navigate('/login');
      } else {
        navigate('/register');
      }
      return;
    }

    // Google-auth users must verify phone before placing orders
    if (!user.phone) {
      blocked('phone_required');
      setShowPhoneModal(true);
      return;
    }

    if (!selectedAddress) {
      blocked('no_address');
      toast.error(t('toast.selectAddress'));
      return;
    }

    // CRITICAL: Check if cart city matches selected address city
    if (cartCity && selectedAddress.city) {
      if (cartCity.toLowerCase() !== selectedAddress.city.toLowerCase()) {
        blocked('city_mismatch');
        toast.error(
          t('toast.cityMismatch', { cartCity, addressCity: selectedAddress.city }),
          { duration: 5000 }
        );
        return;
      }
    }

    // Validate that cart items are from available merchants
    const unavailableItems = cart.filter(item => {
      // Check if item's merchant is in the available merchantIds
      return item.merchantId && !merchantIds.includes(item.merchantId);
    });

    if (unavailableItems.length > 0) {
      blocked('undeliverable_items');
      toast.error(t('toast.undeliverable', { count: unavailableItems.length }));
      return;
    }

    if (!pricingData) {
      blocked('pricing_not_ready');
      toast.error(t('toast.pricingNotReady'));
      return;
    }

    if (pricingData.belowMinimumOrder) {
      blocked('below_minimum');
      toast.error(t('toast.belowMinimum', { minimum: formatAmount(pricingData.minimumOrderValue) }));
      return;
    }

    const gstin = wantsGstInvoice && buyerGstin.trim() ? normalizeGstin(buyerGstin) : '';
    if (wantsGstInvoice && buyerGstin.trim() && !gstin) {
      blocked('invalid_gstin');
      toast.error(t('gst.invalidGstin'));
      return;
    }

    const orderData = {
      customerName: selectedAddress.fullName,
      customerPhone: selectedAddress.phoneNumber,
      customerAddress: `${selectedAddress.addressLine1}${selectedAddress.addressLine2 ? ', ' + selectedAddress.addressLine2 : ''}`,
      customerArea: selectedAddress.area,
      paymentMethod: formData.paymentMethod,
      deliveryInstructions: formData.deliveryInstructions,
      deliveryLocation: deliveryLocation || null,
      addressId: selectedAddress._id,
      gstInvoiceRequested: wantsGstInvoice,
      buyerGstin: gstin,
      // The server prices the order itself; it refuses (409) if the total moved from what the customer saw
      items: cartItems,
      expectedTotalAmount: pricingData.totalAmount
    };

    // Orders are accepted 24x7, but delivery only happens 8 AM - 7 PM.
    // If ordering outside the window, let the customer know when it'll arrive.
    if (!isWithinDeliveryHours()) {
      toast(getDeliveryWindowMessage(), { icon: '🕗', duration: 7000 });
    }

    createOrderMutation.mutate(orderData);
  };

  const handlePhoneSendOTP = async () => {
    if (!/^[6-9]\d{9}$/.test(phoneInput.trim())) {
      setPhoneModalError(t('phone.invalidNumber'));
      return;
    }
    setPhoneModalError('');
    setPhoneModalLoading(true);
    try {
      const result = await sendLinkPhoneOTP(phoneInput.trim());
      if (result.success) {
        if (result.otp) setDevOtp(result.otp); // dev mode
        setPhoneModalStep(2);
        toast.success(t('phone.otpSent', { phone: `+91${phoneInput}` }));
      }
    } finally {
      setPhoneModalLoading(false);
    }
  };

  const handlePhoneVerifyOTP = async () => {
    if (!/^\d{4,6}$/.test(phoneOtp.trim())) {
      setPhoneModalError(t('phone.invalidOtp'));
      return;
    }
    setPhoneModalError('');
    setPhoneModalLoading(true);
    try {
      const result = await linkPhone(phoneInput.trim(), phoneOtp.trim());
      if (result.success) {
        analytics.trackEvent('checkout_phone_linked');
        setShowPhoneModal(false);
        setPhoneModalStep(1);
        setPhoneInput('');
        setPhoneOtp('');
        setDevOtp('');
      }
    } finally {
      setPhoneModalLoading(false);
    }
  };

  const handleInputChange = (e) => {
    setFormData({
      ...formData,
      [e.target.name]: e.target.value
    });
  };

  if (cart.length === 0) {
    navigate('/cart');
    return null;
  }

  // Check for unavailable items
  const unavailableItems = cart.filter(item => {
    return item.merchantId && merchantIds.length > 0 && !merchantIds.includes(item.merchantId);
  });

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {/* Header */}
        <div className="bg-primary-700 rounded-xl shadow-lg p-6 mb-6 text-white">
          <h1 className="text-2xl font-bold">{t('header.title')}</h1>
          <p className="text-gray-200 text-sm mt-1">{t('header.subtitle')}</p>
        </div>

        {/* Outside delivery hours notice — orders accepted 24x7, delivery 8 AM - 7 PM */}
        {!isWithinDeliveryHours() && (
          <div className="mb-6 bg-blue-50 border-l-4 border-blue-400 p-4 sm:p-5 rounded-xl shadow-sm flex items-start gap-3">
            <span className="text-xl leading-none">🕗</span>
            <div>
              <p className="text-sm font-semibold text-blue-900">
                {t('deliveryHours.title')}
              </p>
              <p className="text-sm text-blue-700 mt-0.5">
                {getDeliveryWindowMessage()} {t('deliveryHours.label')}: <strong>{DELIVERY_WINDOW_LABEL}</strong>.
              </p>
            </div>
          </div>
        )}

        {/* Warning Banner for Unavailable Items */}
        {unavailableItems.length > 0 && selectedAddress && (
          <div className="mb-6 bg-yellow-50 border-l-4 border-yellow-400 p-4 sm:p-6 rounded-xl shadow-md">
            <div className="flex items-start">
              <ExclamationTriangleIcon className="h-6 w-6 text-yellow-400 mr-3 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h3 className="text-sm font-medium text-yellow-800 mb-1">
                  {t('unavailable.title')}
                </h3>
                <p className="text-sm text-yellow-700 mb-2">
                  <Trans t={t} i18nKey="unavailable.message" count={unavailableItems.length} values={{ place: `${selectedAddress.area}, ${selectedAddress.city}` }} components={{ b: <strong /> }} />
                </p>
                <ul className="list-disc list-inside text-xs text-yellow-600 space-y-1">
                  {unavailableItems.map(item => (
                    <li key={item._id}>{item.name}</li>
                  ))}
                </ul>
                <p className="text-xs text-yellow-600 mt-2">
                  {t('unavailable.hint')}
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Checkout Form */}
        <div className="order-2 lg:order-1 bg-white rounded-xl shadow-sm border border-gray-200 p-6">
          <h2 className="text-lg font-bold text-gray-900 mb-5">{t('deliveryDetails')}</h2>

          {/* City Mismatch Warning */}
          {cartCity && selectedAddress && selectedAddress.city &&
           cartCity.toLowerCase() !== selectedAddress.city.toLowerCase() && (
            <div className="bg-red-50 border-2 border-red-300 rounded-xl p-4 sm:p-6 mb-6 shadow-md">
              <div className="flex items-start">
                <ExclamationTriangleIcon className="w-6 h-6 text-red-600 mr-3 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h4 className="text-red-900 font-bold text-base mb-2">{t('cityMismatch.title')}</h4>
                  <p className="text-red-800 text-sm mb-4">
                    <Trans t={t} i18nKey="cityMismatch.message" values={{ cartCity, addressCity: selectedAddress.city }} components={{ b: <span className="font-bold bg-red-100 px-2 py-0.5 rounded" /> }} />
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={clearCart}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors text-sm font-semibold"
                    >
                      <TrashIcon className="h-4 w-4" />
                      {t('cityMismatch.clearCart')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const matchingAddress = addressesData?.addresses?.find(
                          addr => addr.city.toLowerCase() === cartCity.toLowerCase()
                        );
                        if (matchingAddress) {
                          setSelectedAddress(matchingAddress);
                          toast.success(t('cityMismatch.switched', { city: cartCity }));
                        } else {
                          toast.error(t('cityMismatch.noAddress', { city: cartCity }));
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-white border border-red-600 text-red-600 rounded-lg hover:bg-red-50 transition-colors text-sm font-semibold"
                    >
                      <ArrowPathIcon className="h-4 w-4" />
                      {t('cityMismatch.switch', { city: cartCity })}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Phone verification banner for Google-auth users */}
          {user && !user.phone && (
            <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl p-4">
              <div className="flex items-start gap-3">
                <PhoneIcon className="h-5 w-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="font-semibold text-amber-800 text-sm">{t('phone.requiredTitle')}</p>
                  <p className="text-xs text-amber-700 mt-1">
                    {t('phone.requiredMessage')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowPhoneModal(true)}
                    className="mt-3 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold rounded-lg transition-colors"
                  >
                    {t('phone.verifyButton')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Address Selection Section */}
          {user && (
            <div className="mb-6">
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-base font-semibold text-gray-900">{t('addresses.selectTitle')}</h3>
                <button
                  type="button"
                  onClick={() => setShowAddAddressForm(true)}
                  className="text-primary-700 hover:text-primary-800 text-sm font-semibold flex items-center transition-colors"
                >
                  <PlusIcon className="w-4 h-4 mr-1" />
                  {t('addresses.addNew')}
                </button>
              </div>

              {/* Address List with Radio Buttons */}
              {addressesLoading ? (
                <div className="flex justify-center items-center py-8">
                  <span className="text-2xl animate-bounce">🏗️</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {addressesData?.addresses?.length > 0 ? (
                    addressesData.addresses.map((address) => {
                      const AddressIcon = getAddressIcon(address.addressType);
                      return (
                        <label
                          key={address._id}
                          className={`p-4 border-2 rounded-xl cursor-pointer transition-all duration-200 block ${
                            selectedAddress?._id === address._id
                              ? 'border-secondary-500 bg-secondary-50 shadow-md'
                              : 'border-gray-200 hover:border-secondary-300 hover:bg-gray-50 hover:shadow-sm'
                          }`}
                        >
                          <div className="flex items-start">
                            <input
                              type="radio"
                              name="selectedAddress"
                              value={address._id}
                              checked={selectedAddress?._id === address._id}
                              onChange={() => handleAddressSelect(address)}
                              className="mt-1 mr-3 h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300"
                            />
                            <div className="flex items-start flex-1">
                              <div className="p-2 bg-gray-100 rounded-lg mr-3">
                                <AddressIcon className="w-5 h-5 text-gray-600" />
                              </div>
                              <div className="flex-1">
                                <div className="flex items-center">
                                  <h4 className="font-medium text-gray-900">{address.title}</h4>
                                  {address.isDefault && (
                                    <span className="ml-2 bg-green-100 text-green-800 px-2 py-1 rounded text-xs">
                                      {t('addresses.default')}
                                    </span>
                                  )}
                                </div>
                                <p className="text-sm text-gray-600">{address.fullName}</p>
                                <p className="text-sm text-gray-600">{address.phoneNumber}</p>
                                <p className="text-sm text-gray-600">
                                  {address.addressLine1}
                                  {address.addressLine2 && `, ${address.addressLine2}`}
                                </p>
                                <p className="text-sm text-gray-600">
                                  {address.area}, {address.city} - {address.pincode}
                                </p>
                              </div>
                            </div>
                          </div>
                        </label>
                      );
                    })
                  ) : (
                    <div className="text-center py-8 border-2 border-dashed border-gray-300 rounded-xl bg-gradient-to-br from-gray-50 to-stone-50">
                      <MapPinIcon className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                      <p className="text-gray-600 font-medium mb-4">{t('addresses.none')}</p>
                      <button
                        type="button"
                        onClick={() => setShowAddAddressForm(true)}
                        className="inline-flex items-center text-primary-700 hover:text-primary-800 font-semibold transition-colors"
                      >
                        <PlusIcon className="w-5 h-5 mr-1" />
                        {t('addresses.addFirst')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t('form.instructions')}
              </label>
              <textarea
                name="deliveryInstructions"
                value={formData.deliveryInstructions}
                onChange={handleInputChange}
                rows={3}
                placeholder={t('form.instructionsPlaceholder')}
                className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-primary-500 transition-all duration-200"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t('form.paymentMethod')}
              </label>
              <select
                name="paymentMethod"
                value={formData.paymentMethod}
                onChange={handleInputChange}
                className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-primary-500 focus:border-primary-500 transition-all duration-200"
              >
                <option value="cod">{t('form.cod')}</option>
                <option value="" disabled>{t('form.onlineSoon')}</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={!selectedAddress || unavailableItems.length > 0}
              className={`w-full py-3.5 px-6 rounded-xl font-bold text-center transition-all duration-200 shadow-lg hover:shadow-xl transform hover:scale-105 ${
                !selectedAddress || unavailableItems.length > 0
                  ? 'bg-gray-300 text-gray-500 cursor-not-allowed shadow-none hover:scale-100'
                  : 'bg-primary-700 hover:bg-primary-800 text-white'
              }`}
            >
              {!selectedAddress
                ? t('form.selectAddressToContinue')
                : unavailableItems.length > 0
                ? t('form.removeUnavailable')
                : t('form.placeOrder')}
            </button>
          </form>
        </div>

        {/* Order Summary - first on mobile, right on desktop */}
        <div className="order-1 lg:order-2 bg-white rounded-xl shadow-sm border border-gray-200 p-6 lg:sticky lg:top-8 self-start">
          <h2 className="text-lg font-bold text-gray-900 mb-5">{t('summary.title')}</h2>
          
          {/* Cart Items */}
          <div className="space-y-4 mb-6">
            {cart.map((item, index) => {
              const line = serverLine(pricingData, item);
              const unitShown = line ? line.unitPrice : bulkUnitPrice(item, item.price, groupQty.get(item._id), item.variantLabel);
              const lineShown = line ? line.totalPrice : lineTotal(item, groupQty.get(item._id));
              return (
              <div key={item.cartKey} className={`pb-4 ${index !== cart.length - 1 ? 'border-b border-gray-100' : ''} hover:bg-gray-50 transition-all duration-200 p-3 rounded-xl`}>
                <div className="flex justify-between items-start gap-3">
                  <div className="flex-1">
                    <h3 className="font-bold text-gray-900 mb-1">
                      {item.name}
                      {item.variantLabel && (
                        <span className="ml-2 px-2 py-0.5 bg-primary-50 text-primary-700 text-xs font-semibold rounded-full">
                          {item.variantLabel}
                        </span>
                      )}
                    </h3>
                    <p className="text-sm text-gray-600">
                      {item.quantity} x {formatRupees(unitShown)} <span className="text-xs text-gray-500">{t('summary.perUnit', { unit: item.unit })}</span>
                    </p>
                  </div>
                  <span className="font-black text-lg text-primary-700">
                    {formatRupees(lineShown)}
                  </span>
                </div>
              </div>
              );
            })}
          </div>

          {/* Totals */}
          <div className="border-t-2 border-gray-200 pt-4 space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-gray-600">{t('summary.subtotal', { count: cart.length })}:</span>
              <span className="font-semibold text-gray-900">{formatRupees(finalPricing.subtotal)}</span>
            </div>

            {/* GST lines only when GST is charged and the display mode (or a GST invoice request) shows them */}
            {showGstLines(pricingData, wantsGstInvoice) && (
              <>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">└─ {t('summary.baseAmount')}:</span>
                  <span className="text-gray-500">{formatRupees(finalPricing.subtotalBeforeGST)}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">└─ GST:</span>
                  <span className="text-gray-500">{formatRupees(finalPricing.tax)}</span>
                </div>
              </>
            )}

            <div className="flex justify-between">
              <span className="text-gray-600">
                {t('summary.delivery')} {pricingData && pricingData.deliveryCharges === 0 ? `(${t('summary.free')})` : ''}:
              </span>
              <span className="font-medium">{formatRupees(finalPricing.deliveryCharges)}</span>
            </div>
            {freeDeliveryShortfall(pricingData) > 0 && (
              <div className="text-xs text-primary-700 bg-primary-50 rounded-lg px-3 py-2">
                {t('summary.addForFreeDelivery', { amount: formatAmount(freeDeliveryShortfall(pricingData)) })}
              </div>
            )}
            {finalPricing.platformFee > 0 && (
              <div className="flex justify-between">
                <span className="text-gray-600">{t('summary.platformFee')}:</span>
                <span className="font-medium">{formatRupees(finalPricing.platformFee)}</span>
              </div>
            )}
            {pricingData?.appFirstOrderDiscount > 0 && (
              <div className="flex justify-between text-green-700">
                <span>{t('summary.appFirstOrder')}:</span>
                <span className="font-medium">−{formatRupees(pricingData.appFirstOrderDiscount)}</span>
              </div>
            )}
            <div className="flex justify-between items-center text-lg sm:text-xl font-bold border-t-2 border-gray-300 pt-4 mt-3">
              <span className="text-gray-900">{t('summary.total')}:</span>
              <div className="text-right">
                <span className="text-2xl font-bold text-gray-900">{formatRupees(finalPricing.totalAmount)}</span>
                {pricingLoading && (
                  <div className="text-xs text-primary-600 mt-1 animate-pulse">{t('summary.updatingPrices')}</div>
                )}
              </div>
            </div>

            {/* Info message when no-display mode is active */}
            {showGstIncludedNote(pricingData, wantsGstInvoice) && (
              <div className="flex items-start gap-1.5 text-xs text-gray-500 bg-gray-50 p-3 rounded-lg">
                <InformationCircleIcon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                {t('summary.gstIncludedHint')}
              </div>
            )}
          </div>

          {/* GST Bill Checkbox — only when GST is charged */}
          {gstCharged && (
          <div className="border-t border-gray-100 pt-5 mt-5">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={requireGSTBill}
                onChange={(e) => setRequireGSTBill(e.target.checked)}
                className="mt-0.5 h-4 w-4 text-primary-700 border-gray-300 rounded focus:ring-primary-500 cursor-pointer"
              />
              <div>
                <div className="flex items-center gap-1.5">
                  <DocumentTextIcon className="h-4 w-4 text-gray-500" />
                  <span className="text-sm font-semibold text-gray-900">{t('gst.needInvoice')}</span>
                </div>
                <p className="text-xs text-gray-500 mt-0.5">
                  {t('gst.needInvoiceHint')}
                </p>
              </div>
            </label>
            {requireGSTBill && (
              <div className="mt-3">
                <label htmlFor="buyerGstin" className="block text-xs font-semibold text-gray-700 mb-1">{t('gst.buyerGstin')}</label>
                <input
                  id="buyerGstin"
                  type="text"
                  value={buyerGstin}
                  maxLength={15}
                  onChange={(e) => setBuyerGstin(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, ''))}
                  placeholder="20ABCDE1234F1Z5"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm uppercase tracking-wide focus:border-primary-500 focus:ring-primary-500"
                />
                <p className={`text-xs mt-1 ${buyerGstin && !normalizeGstin(buyerGstin) ? 'text-red-600' : 'text-gray-500'}`}>
                  {buyerGstin && !normalizeGstin(buyerGstin) ? t('gst.invalidGstin') : t('gst.buyerGstinHint')}
                </p>
              </div>
            )}
            {requireGSTBill && pricingData && (
              <button
                type="button"
                onClick={() => setShowInvoice(true)}
                className="mt-3 w-full inline-flex items-center justify-center gap-2 text-green-700 border border-green-200 bg-green-50 hover:bg-green-100 px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors"
              >
                <DocumentTextIcon className="h-4 w-4" />
                {t('gst.previewSample')}
              </button>
            )}
          </div>
          )}
        </div>
      </div>
    </div>

      {/* Address Selection Modal */}
      {showAddressSelection && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-primary-700 p-6 rounded-t-xl">
              <div className="flex justify-between items-center">
                <h2 className="text-xl font-bold text-white">{t('addresses.selectTitle')}</h2>
                <button
                  onClick={() => setShowAddressSelection(false)}
                  aria-label={t('close')}
                  className="text-white hover:text-gray-200 text-2xl font-bold transition-colors duration-150"
                >
                  ✕
                </button>
              </div>
            </div>
            <div className="p-6">

              {addressesLoading ? (
                <div className="flex justify-center items-center py-8">
                  <span className="text-2xl animate-bounce">🏗️</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {addressesData?.addresses?.length > 0 ? (
                    addressesData.addresses.map((address) => {
                      const AddressIcon = getAddressIcon(address.addressType);
                      return (
                        <label
                          key={address._id}
                          className={`p-4 border-2 rounded-xl cursor-pointer transition-all duration-200 block ${
                            selectedAddress?._id === address._id
                              ? 'border-secondary-500 bg-secondary-50 shadow-md'
                              : 'border-gray-200 hover:border-secondary-300 hover:bg-gray-50 hover:shadow-sm'
                          }`}
                        >
                          <div className="flex items-start">
                            <input
                              type="radio"
                              name="selectedAddress"
                              value={address._id}
                              checked={selectedAddress?._id === address._id}
                              onChange={() => handleAddressSelect(address)}
                              className="mt-1 mr-3 h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300"
                            />
                            <div className="flex items-start flex-1">
                              <div className="p-2 bg-gray-100 rounded-lg mr-3">
                                <AddressIcon className="w-5 h-5 text-gray-600" />
                              </div>
                              <div className="flex-1">
                                <div className="flex items-center">
                                  <h4 className="font-medium text-gray-900">{address.title}</h4>
                                  {address.isDefault && (
                                    <span className="ml-2 bg-green-100 text-green-800 px-2 py-1 rounded text-xs">
                                      {t('addresses.default')}
                                    </span>
                                  )}
                                </div>
                                <p className="text-sm text-gray-600">{address.fullName}</p>
                                <p className="text-sm text-gray-600">{address.phoneNumber}</p>
                                <p className="text-sm text-gray-600">
                                  {address.addressLine1}
                                  {address.addressLine2 && `, ${address.addressLine2}`}
                                </p>
                                <p className="text-sm text-gray-600">
                                  {address.area}, {address.city} - {address.pincode}
                                </p>
                              </div>
                            </div>
                          </div>
                        </label>
                      );
                    })
                  ) : (
                    <div className="text-center py-8">
                      <MapPinIcon className="w-12 h-12 text-gray-400 mx-auto mb-4" />
                      <p className="text-gray-500">{t('addresses.none')}</p>
                    </div>
                  )}

                  {/* Add New Address Button */}
                  <button
                    onClick={handleAddNewAddress}
                    className="w-full p-4 border border-dashed border-gray-300 rounded-xl hover:border-primary-400 hover:bg-primary-50 transition-colors flex items-center justify-center group"
                  >
                    <PlusIcon className="w-5 h-5 text-gray-400 group-hover:text-primary-700 mr-2 transition-colors" />
                    <span className="text-gray-600 group-hover:text-primary-700 font-semibold transition-colors">{t('addresses.addNewAddress')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AddressFormModal
        isOpen={showAddAddressForm}
        onClose={() => setShowAddAddressForm(false)}
        onSuccess={() => { analytics.trackEvent('checkout_address_added'); refetchAddresses(); }}
      />


      {/* Sample invoice: the server preview shaped like an order, seller details from settings */}
      {showInvoice && gstCharged && (
        <InvoiceModal
          sample
          onClose={() => setShowInvoice(false)}
          order={previewToOrder(pricingData, {
            customerName: selectedAddress?.fullName || user?.name,
            customerPhone: selectedAddress?.phoneNumber || user?.phone,
            customerAddress: selectedAddress
              ? `${selectedAddress.addressLine1}${selectedAddress.addressLine2 ? ', ' + selectedAddress.addressLine2 : ''}`
              : '',
            paymentMethod: formData.paymentMethod,
            deliveryState: selectedAddress?.state,
            gstInvoiceRequested: wantsGstInvoice,
            buyerGstin: wantsGstInvoice ? normalizeGstin(buyerGstin) : ''
          })}
        />
      )}

      {/* Phone Verification Modal — required for Google-auth users at checkout */}
      {showPhoneModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-60 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full mx-4 p-6">
            <h2 className="text-xl font-bold text-gray-900 mb-1">{t('phone.modalTitle')}</h2>
            <p className="text-sm text-gray-500 mb-6">
              {t('phone.modalSubtitle')}
            </p>

            {phoneModalStep === 1 ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    {t('phone.mobileNumber')}
                  </label>
                  <div className="flex">
                    <span className="inline-flex items-center px-3 rounded-l-md border border-r-0 border-gray-300 bg-gray-50 text-gray-500 text-sm">
                      +91
                    </span>
                    <input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => { setPhoneInput(e.target.value.replace(/\D/g, '')); setPhoneModalError(''); }}
                      maxLength={10}
                      placeholder={t('address.placeholders.phone')}
                      className="flex-1 px-3 py-2 border border-gray-300 rounded-r-md focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                    />
                  </div>
                  {phoneModalError && <p className="text-red-600 text-sm mt-1">{phoneModalError}</p>}
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setShowPhoneModal(false)}
                    className="flex-1 py-2 px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    onClick={handlePhoneSendOTP}
                    disabled={phoneModalLoading}
                    className="flex-1 py-2 px-4 bg-primary-600 hover:bg-primary-700 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                  >
                    {phoneModalLoading ? t('phone.sending') : t('phone.sendOtp')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-sm text-gray-600">
                  <Trans t={t} i18nKey="phone.enterOtpSent" values={{ phone: `+91${phoneInput}` }} components={{ b: <strong /> }} />
                </p>
                {devOtp && (
                  <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-sm text-yellow-800">
                    Dev OTP: <strong>{devOtp}</strong>
                  </div>
                )}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    OTP
                  </label>
                  <input
                    type="text"
                    value={phoneOtp}
                    onChange={(e) => { setPhoneOtp(e.target.value.replace(/\D/g, '')); setPhoneModalError(''); }}
                    maxLength={6}
                    placeholder={t('phone.enterOtp')}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-center text-lg font-mono tracking-widest focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                  />
                  {phoneModalError && <p className="text-red-600 text-sm mt-1">{phoneModalError}</p>}
                </div>
                <div className="flex justify-between text-sm mb-2">
                  <button
                    onClick={() => { setPhoneModalStep(1); setPhoneOtp(''); setPhoneModalError(''); }}
                    className="text-primary-600 hover:text-primary-500"
                  >
                    {t('phone.changeNumber')}
                  </button>
                  <button
                    onClick={handlePhoneSendOTP}
                    disabled={phoneModalLoading}
                    className="text-primary-600 hover:text-primary-500 underline disabled:opacity-50"
                  >
                    {t('phone.resendOtp')}
                  </button>
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setShowPhoneModal(false)}
                    className="flex-1 py-2 px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    onClick={handlePhoneVerifyOTP}
                    disabled={phoneModalLoading}
                    className="flex-1 py-2 px-4 bg-primary-600 hover:bg-primary-700 text-white rounded-lg text-sm font-medium disabled:opacity-50"
                  >
                    {phoneModalLoading ? t('phone.verifying') : t('phone.verifyContinue')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Checkout;
