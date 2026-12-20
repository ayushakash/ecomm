import { useQuery } from '@tanstack/react-query';
import React, { useState, useEffect, useRef } from 'react';
import { productAPI } from '../services/api';
import {
  FunnelIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  MapPinIcon,
  ArrowPathIcon,
  BoltIcon,
  BanknotesIcon,
  CheckBadgeIcon,
  PhoneIcon
} from '@heroicons/react/24/outline';
import ProductCard from '../components/products/ProductCard';
import ProductCardSkeleton from '../components/products/ProductCardSkeleton';
import { useLocation } from '../contexts/LocationContext';
import { useAuth } from '../contexts/AuthContext';
import { Link } from 'react-router-dom';
import SEO from '../components/SEO/SEO';
import { AreaRequestButton } from '../components/AreaRequestModal';
import PlayStoreBadge from '../components/PlayStoreBadge';
import { useTranslation } from 'react-i18next';
import { useBulkWhatsApp } from '../hooks/useBulkWhatsApp';
import { landingForCategory, LANDING_CONFIGS, BRAND_CONFIGS } from './landing/landingConfig';

const Home = () => {
  const { t } = useTranslation('home');
  const { t: tl } = useTranslation('landing');
  const { user } = useAuth();
  const { selectedAddress, merchantIds, isLoadingMerchants, locationInfo, selectedCity, cityMerchantIds, addresses, setSelectedAddress, requestLocationPermission, areaId, area } = useLocation();
  const { number: waNumber, callNumber } = useBulkWhatsApp();
  const [detectingLocation, setDetectingLocation] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [priceRange, setPriceRange] = useState({ min: '', max: '' });
  const [showPriceFilter, setShowPriceFilter] = useState(false);
  const [showAddressModal, setShowAddressModal] = useState(false);
  const categoryScrollRef = useRef(null);
  const rateLinksRef = useRef(null);

  // The rate/brand link block is a closed <details> on phones; desktop shows it open.
  // Not during prerender, so the snapshot (served to phones too) stays closed.
  useEffect(() => {
    if (navigator.userAgent !== 'ReactSnap' && window.matchMedia('(min-width: 768px)').matches && rateLinksRef.current) {
      rateLinksRef.current.open = true;
    }
  }, []);

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Close price filter when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (showPriceFilter && !event.target.closest('.price-filter-container')) {
        setShowPriceFilter(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPriceFilter]);
  // Determine which merchant IDs to use for filtering
  const activeMerchantIds = merchantIds.length > 0
    ? merchantIds        // Logged-in user with address: address-based merchants
    : cityMerchantIds.length > 0
      ? cityMerchantIds  // City selected (guest or logged-in with no address): city merchants
      : undefined;       // No location set — no filter, show all

  // Fetch all products - with location filtering for logged-in users or city filtering for guests
  const { data: productsData, isLoading: productsLoading } = useQuery({
    queryKey: ['products', selectedCategory, sortBy, debouncedSearchQuery, priceRange, merchantIds, cityMerchantIds, areaId],
    queryFn: () => productAPI.getProducts({
      category: selectedCategory !== 'all' ? selectedCategory : undefined,
      search: debouncedSearchQuery || undefined,
      sortBy: sortBy,
      minPrice: priceRange.min || undefined,
      maxPrice: priceRange.max || undefined,
      merchantIds: activeMerchantIds,
      // The catalogue is small: show every product on one page instead of paginating.
      limit: 100,
      ...(areaId ? { areaId } : {}),
    }),
    enabled: true, // Always fetch; activeMerchantIds handles filtering
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnReconnect: false,
  });

  // Fetch categories
  const { data: categoriesData } = useQuery({
    queryKey: ['categories'],
    queryFn: () => productAPI.getCategories(),
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnReconnect: false,
  });

  const handleCategoryChange = (categoryId) => {
    setSelectedCategory(categoryId);
  };

  const handleSearch = (e) => {
    e.preventDefault();
  };

  const scrollCategories = (direction) => {
    if (categoryScrollRef.current) {
      const scrollAmount = 300;
      if (direction === 'left') {
        categoryScrollRef.current.scrollBy({ left: -scrollAmount, behavior: 'smooth' });
      } else {
        categoryScrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
      }
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <SEO
        title="Cement & Sariya Shop in Ranchi – 60 Min Delivery"
        description="Order cement, sariya, balu, eent and gitti in Ranchi at today's rate. About 60-min delivery in Kadru, Harmu, Ashok Nagar, Doranda. Free delivery on ₹1,000+. Cash on delivery."
        keywords="building material shop Ranchi, building material Ranchi, construction material supplier Ranchi, building material Kadru, building material Harmu, building material Doranda, building material Ashok Nagar"
      />
      {/* Hero Banner */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-6">
        <div
          className="relative overflow-hidden rounded-[22px] text-white px-4 py-4 sm:px-9 sm:py-9 shadow-[0_16px_30px_-16px_rgba(30,42,58,0.6)]"
          style={{ background: 'radial-gradient(120% 140% at 85% 0%,#2C3E54 0%,#1E2A3A 55%)' }}
        >
          {/* orange glow */}
          <div
            className="pointer-events-none absolute -right-7 -top-7 w-40 h-40 rounded-full"
            style={{ background: 'radial-gradient(circle,rgba(241,140,52,.32),transparent 70%)' }}
          />
          <div className="relative max-w-2xl">
            <span className="hidden sm:inline-flex items-center gap-1.5 bg-brand-500/15 border border-brand-500/40 text-brand-300 text-[11px] font-bold px-2.5 py-1.5 rounded-full tracking-wide">
              {t('hero.badge')}
            </span>
            <h1 className="sm:mt-3 text-xl sm:text-4xl font-extrabold leading-tight tracking-tight">
              {t('hero.titlePrefix')}<span className="text-brand-400">{t('hero.titleCity')}</span>{t('hero.titleSuffix')}
            </h1>
            <p className="hidden sm:block mt-2 text-sm sm:text-base text-[#B7C0CC] leading-relaxed">
              {t('hero.subtitle')}
            </p>
            <div className="mt-3 sm:mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="inline-flex items-center gap-2 bg-success-400/15 border border-success-500/45 px-3 py-1.5 rounded-xl">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M3 13h11V6H3v7Zm11-4h4l3 3v2h-7V9Z" stroke="#4ADE80" strokeWidth="1.8" strokeLinejoin="round"/><circle cx="7" cy="17.5" r="2" stroke="#4ADE80" strokeWidth="1.8"/><circle cx="17.5" cy="17.5" r="2" stroke="#4ADE80" strokeWidth="1.8"/></svg>
                <span className="text-xs font-bold text-success-300">{t('hero.fastDelivery')}</span>
              </div>
              <Link to="/aaj-ka-rate" className="text-xs sm:text-sm font-bold text-brand-300 hover:text-brand-200">{t('hero.aajKaRate')}</Link>
            </div>
            <div className="mt-3 sm:mt-4 flex items-center gap-3">
              <PlayStoreBadge placement="home_hero" className="h-9 sm:h-12" />
              <div className="min-w-0 leading-tight">
                <p className="text-sm font-bold text-white">{t('hero.appTitle')}</p>
                <p className="hidden sm:block text-xs text-[#B7C0CC]">{t('hero.appLine')}</p>
              </div>
            </div>
          </div>
        </div>

        {/* trust strip (phones get a slim one-line version below the categories) */}
        <div className="mt-3 hidden md:grid grid-cols-3 gap-3">
          {[
            { id: 'fast', c: 'text-success-600' },
            { id: 'cod', c: 'text-ink-700' },
            { id: 'genuine', c: 'text-ink-700' },
          ].map((s) => (
            <div key={s.id} className="bg-white border border-[#E7E9ED] rounded-2xl py-2.5 px-2 text-center">
              <div className={`text-base sm:text-xl font-extrabold ${s.c}`}>{t(`trust.${s.id}.value`)}</div>
              <div className="text-[10px] sm:text-xs font-semibold text-gray-500 leading-tight mt-0.5">{t(`trust.${s.id}.line1`)}<br />{t(`trust.${s.id}.line2`)}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Search Bar & Filter - Combined in one line */}
      <div className="bg-white shadow-sm sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
          <div className="flex items-center gap-3">
            {/* Search Bar */}
            <form onSubmit={handleSearch} className="relative flex-1">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('search.placeholder')}
                className="w-full pl-12 pr-4 py-3 border border-[#E7E9ED] rounded-2xl focus:ring-2 focus:ring-brand-400 focus:border-brand-400 text-sm"
              />
              <MagnifyingGlassIcon className="absolute left-4 top-1/2 transform -translate-y-1/2 h-5 w-5 text-gray-400" />
            </form>

            {/* Price Filter */}
            <div className="relative price-filter-container">
              <button
                onClick={() => setShowPriceFilter(!showPriceFilter)}
                className={`flex items-center gap-2 px-4 py-3 rounded-2xl text-sm font-semibold transition-colors whitespace-nowrap ${
                  (priceRange.min || priceRange.max)
                    ? 'bg-brand-50 border border-brand-200 text-brand-600'
                    : 'bg-white border border-[#E7E9ED] text-ink-700 hover:bg-gray-50'
                }`}
              >
                <FunnelIcon className="h-5 w-5" />
                <span className="hidden sm:inline">{t('filter.button')}</span>
                {(priceRange.min || priceRange.max) && (
                  <span className="hidden sm:inline bg-primary-100 text-primary-800 px-2 py-0.5 rounded text-xs">
                    ₹{priceRange.min || '0'} - ₹{priceRange.max || '∞'}
                  </span>
                )}
              </button>

              {showPriceFilter && (
                <div className="absolute top-full right-0 mt-2 bg-white border border-gray-300 rounded-lg shadow-lg p-4 z-10 min-w-[320px]">
                  <h4 className="font-medium text-gray-900 mb-3">{t('filter.priceRange')}</h4>

                  {/* Preset Price Ranges */}
                  <div className="grid grid-cols-2 gap-2 mb-4">
                    {[
                      { id: 'under500', min: '', max: '500' },
                      { id: 'r500to1000', min: '500', max: '1000' },
                      { id: 'r1000to5000', min: '1000', max: '5000' },
                      { id: 'above5000', min: '5000', max: '' }
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        onClick={() => setPriceRange({ min: preset.min, max: preset.max })}
                        className={`px-3 py-2 text-xs border rounded-lg transition-colors ${
                          priceRange.min === preset.min && priceRange.max === preset.max
                            ? 'bg-primary-100 border-primary-300 text-primary-700'
                            : 'border-gray-300 hover:bg-gray-50'
                        }`}
                      >
                        {t(`filter.presets.${preset.id}`)}
                      </button>
                    ))}
                  </div>

                  {/* Custom Range Inputs */}
                  <div className="flex items-center gap-3 mb-4">
                    <div className="flex-1">
                      <label className="block text-xs text-gray-600 mb-1">{t('filter.min')}</label>
                      <input
                        type="number"
                        placeholder="0"
                        value={priceRange.min}
                        onChange={(e) => setPriceRange(prev => ({ ...prev, min: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                      />
                    </div>
                    <div className="text-gray-500 mt-6">-</div>
                    <div className="flex-1">
                      <label className="block text-xs text-gray-600 mb-1">{t('filter.max')}</label>
                      <input
                        type="number"
                        placeholder="∞"
                        value={priceRange.max}
                        onChange={(e) => setPriceRange(prev => ({ ...prev, max: e.target.value }))}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                      />
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        setPriceRange({ min: '', max: '' });
                        setShowPriceFilter(false);
                      }}
                      className="flex-1 px-3 py-2 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50"
                    >
                      {t('filter.clear')}
                    </button>
                    <button
                      onClick={() => setShowPriceFilter(false)}
                      className="flex-1 px-3 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700"
                    >
                      {t('filter.apply')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Show message if user is logged in but no address and no city selected */}
      {user && !selectedAddress && !selectedCity && (
        <div className="bg-gradient-to-r from-primary-600 via-primary-700 to-primary-800">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              {/* Icon + Text */}
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 bg-white/20 backdrop-blur-sm rounded-2xl flex items-center justify-center flex-shrink-0 shadow-inner">
                  <MapPinIcon className="w-6 h-6 text-white" />
                </div>
                <div>
                  <p className="font-semibold text-white text-base leading-tight">{t('location.selectTitle')}</p>
                  <p className="text-sm text-primary-100 mt-0.5">{t('location.selectSubtitle')}</p>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2.5 w-full sm:w-auto">
                <button
                  onClick={async () => {
                    setDetectingLocation(true);
                    try { await requestLocationPermission(); } catch {}
                    finally { setDetectingLocation(false); }
                  }}
                  disabled={detectingLocation}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-2 bg-white/15 hover:bg-white/25 border border-white/30 text-white px-4 py-2.5 rounded-xl transition-all text-sm font-medium whitespace-nowrap disabled:opacity-60 backdrop-blur-sm"
                >
                  {detectingLocation ? (
                    <><ArrowPathIcon className="h-4 w-4 animate-spin" /> {t('location.detecting')}</>
                  ) : (
                    <><ArrowPathIcon className="h-4 w-4" /> {t('location.useCurrent')}</>
                  )}
                </button>
                <Link
                  to="/profile/addresses"
                  className="flex-1 sm:flex-none flex items-center justify-center bg-white text-primary-700 font-semibold px-4 py-2.5 rounded-xl hover:bg-primary-50 transition-all text-sm whitespace-nowrap shadow-md hover:shadow-lg"
                >
                  {t('location.addAddress')}
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Show message if address selected but no merchants available */}
      {user && selectedAddress && merchantIds.length === 0 && !isLoadingMerchants && (
        <div className="bg-white border-b border-gray-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
              <div className="flex items-center justify-between flex-col sm:flex-row gap-3">
                <div className="flex items-center">
                  <MapPinIcon className="w-6 h-6 text-yellow-600 mr-3 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-yellow-900">
                      {t('location.noMerchantsIn', { area: selectedAddress.area, city: selectedAddress.city })}
                    </p>
                    <p className="text-xs text-yellow-700">
                      {t('location.noMerchantsHint')}
                    </p>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
                  <AreaRequestButton className="!rounded-lg !px-4 !py-2" />
                  {addresses.length > 1 ? (
                    <button
                      onClick={() => setShowAddressModal(true)}
                      className="bg-yellow-600 text-white px-4 py-2 rounded-lg hover:bg-yellow-700 transition-colors text-sm font-medium whitespace-nowrap"
                    >
                      {t('location.changeAddress')}
                    </button>
                  ) : (
                    <Link
                      to="/profile/addresses"
                      className="bg-yellow-600 text-white px-4 py-2 rounded-lg hover:bg-yellow-700 transition-colors text-sm font-medium whitespace-nowrap text-center"
                    >
                      {t('location.addNewAddress')}
                    </Link>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Categories Section - Mobile Optimized */}
      <div className="bg-white border-b border-gray-200 py-4">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-extrabold text-ink-700 tracking-tight">{t('categories.title')}</h2>
            <div className="flex gap-2 md:hidden">
              <button
                onClick={() => scrollCategories('left')}
                className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <ChevronLeftIcon className="h-4 w-4 text-gray-600" />
              </button>
              <button
                onClick={() => scrollCategories('right')}
                className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
              >
                <ChevronRightIcon className="h-4 w-4 text-gray-600" />
              </button>
            </div>
          </div>

          {/* Categories Scroll Container */}
          <div className="relative">
            <div
              ref={categoryScrollRef}
              className="flex gap-3 overflow-x-auto scrollbar-hide pb-2"
              style={{ scrollBehavior: 'smooth' }}
            >
              {/* All Products */}
              <button
                onClick={() => handleCategoryChange('all')}
                className={`px-4 py-2.5 rounded-full text-sm font-bold transition-all flex-shrink-0 whitespace-nowrap border ${
                  selectedCategory === 'all'
                    ? 'bg-ink-700 border-ink-700 text-white'
                    : 'bg-white border-[#E7E9ED] text-gray-600 hover:bg-gray-50'
                }`}
              >
                {t('categories.all')}
              </button>

              {/* Aaj ka rate + categories that have a rate page are real links (crawlable);
                  the rest filter this list in place. */}
              <Link
                to="/aaj-ka-rate"
                className="px-4 py-2.5 rounded-full text-sm font-bold transition-all flex-shrink-0 whitespace-nowrap border bg-white border-brand-500/40 text-brand-600 hover:bg-gray-50"
              >
                {t('categories.aajKaRate')}
              </Link>
              {categoriesData?.map((category) => {
                const landing = landingForCategory(category.name);
                if (landing) {
                  return (
                    <Link
                      key={category._id}
                      to={`/${landing.slug}`}
                      className="px-4 py-2.5 rounded-full text-sm font-bold transition-all flex-shrink-0 whitespace-nowrap border bg-white border-[#E7E9ED] text-gray-600 hover:bg-gray-50"
                    >
                      {tl(`pages.${landing.key}.linkLabel`)}
                    </Link>
                  );
                }
                return (
                  <button
                    key={category._id}
                    onClick={() => handleCategoryChange(category._id)}
                    className={`px-4 py-2.5 rounded-full text-sm font-bold transition-all flex-shrink-0 whitespace-nowrap border capitalize ${
                      selectedCategory === category._id
                        ? 'bg-ink-700 border-ink-700 text-white'
                        : 'bg-white border-[#E7E9ED] text-gray-600 hover:bg-gray-50'
                    }`}
                  >
                    {category.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      {/* Phones: one slim bulk-rate line + one slim trust line instead of the cards below
          (the floating WhatsApp button covers ordering). */}
      <div className="md:hidden px-4 pt-3 space-y-2">
        <div className="flex items-center gap-2">
          <Link to="/products" className="flex-1 min-w-0 truncate rounded-xl bg-green-50 border border-green-200 px-3 py-2 text-sm font-bold text-green-800">
            {t('promo.bulkLine')}
          </Link>
          {callNumber && (
            <a
              href={`tel:+${callNumber}`}
              aria-label={t('promo.call')}
              className="flex-shrink-0 flex h-9 w-9 items-center justify-center rounded-xl bg-brand-500 text-white"
            >
              <PhoneIcon className="h-4 w-4" />
            </a>
          )}
        </div>
        <ul className="flex items-center justify-between gap-1 text-[11px] font-semibold text-gray-600 whitespace-nowrap">
          <li className="flex items-center gap-1"><BoltIcon className="h-3.5 w-3.5 text-success-600" aria-hidden="true" />{t('trustShort.fast')}</li>
          <li className="flex items-center gap-1"><BanknotesIcon className="h-3.5 w-3.5 text-ink-700" aria-hidden="true" />{t('trustShort.cod')}</li>
          <li className="flex items-center gap-1"><CheckBadgeIcon className="h-3.5 w-3.5 text-ink-700" aria-hidden="true" />{t('trustShort.genuine')}</li>
        </ul>
      </div>

      {/* Bulk-rate strip + plain order card (mirrors the app home; no price claims) — desktop */}
      <div className="hidden md:grid max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 gap-3 md:grid-cols-2">
        <div className="rounded-2xl bg-gradient-to-br from-ink-800 to-ink-700 p-5 text-white">
          <p className="text-xl font-extrabold">
            {t('promo.bulkTitle')} <span className="text-brand-400">{t('promo.bulkHighlight')}</span>
          </p>
          <p className="mt-1 text-sm text-white/75">{t('promo.bulkBody')}</p>
          <Link to="/products" className="mt-3 inline-flex items-center rounded-full bg-brand-500 px-5 py-2 text-sm font-bold text-white hover:bg-brand-600">
            {t('promo.shopNow')}
          </Link>
        </div>
        {(waNumber || callNumber) && (
          <div className="rounded-2xl bg-gradient-to-br from-ink-800 to-ink-700 p-5 text-white">
            <p className="text-xl font-extrabold">{t('promo.orderTitle')}</p>
            <p className="mt-1 text-sm text-white/75">{t('promo.orderBody')}</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {waNumber && (
                <a
                  href={`https://wa.me/${waNumber}?text=${encodeURIComponent(t('promo.orderMessage'))}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-green-500 py-2.5 text-center text-sm font-bold text-white hover:bg-green-600"
                >
                  WhatsApp
                </a>
              )}
              {callNumber && (
                <a href={`tel:+${callNumber}`} className="rounded-xl bg-brand-500 py-2.5 text-center text-sm font-bold text-white hover:bg-brand-600">
                  {t('promo.call')}
                </a>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Results Summary */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-3 md:py-6">
        <div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-ink-700 tracking-tight">
            {selectedCategory === 'all' ? t('results.allMaterials') : categoriesData?.find(cat => cat._id === selectedCategory)?.name || t('results.products')}
          </h2>
          <p className="text-sm text-gray-500 mt-1">
            {t('results.found', { count: productsData?.totalProducts || 0 })}
          </p>
        </div>
      </div>

      {/* Products Grid */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-8 md:pb-16">
        {productsLoading || isLoadingMerchants ? (
          <div className="grid gap-3 sm:gap-6 grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {[...Array(8)].map((_, i) => <ProductCardSkeleton key={i} />)}
          </div>
        ) : !isLoadingMerchants && ((selectedCity && cityMerchantIds.length === 0) || (user && selectedAddress && merchantIds.length === 0)) ? (
          <div className="text-center py-20">
            <div className="w-24 h-24 mx-auto bg-orange-50 rounded-full flex items-center justify-center mb-5">
              <MapPinIcon className="w-12 h-12 text-orange-400" />
            </div>
            <h3 className="text-xl font-semibold text-gray-900 mb-2">
              {t('empty.noMerchantsTitle', { city: selectedAddress?.city || selectedCity?.city })}
            </h3>
            <p className="text-gray-500 mb-8 max-w-sm mx-auto text-sm">
              {t('empty.noMerchantsText')}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              {user ? (
                <Link
                  to="/profile/addresses"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-primary-600 text-white rounded-xl text-sm font-semibold hover:bg-primary-700 transition-colors"
                >
                  <MapPinIcon className="w-4 h-4" />
                  {t('empty.tryAddress')}
                </Link>
              ) : (
                <button
                  onClick={() => document.querySelector('.location-dropdown-container button')?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-primary-600 text-white rounded-xl text-sm font-semibold hover:bg-primary-700 transition-colors"
                >
                  <MapPinIcon className="w-4 h-4" />
                  {t('empty.selectCity')}
                </button>
              )}
              <AreaRequestButton />
            </div>
          </div>
        ) : productsData?.products?.length === 0 ? (
          // With an area and no filters, nothing is sold in that area yet
          areaId && selectedCategory === 'all' && !debouncedSearchQuery ? (
            <div className="text-center py-16" data-testid="area-empty">
              <div className="w-24 h-24 mx-auto bg-amber-50 rounded-full flex items-center justify-center mb-4">
                <span className="text-3xl">📍</span>
              </div>
              <h3 className="text-xl font-semibold text-gray-900 mb-2">{t('empty.notInAreaTitle', { area: area?.name || '' })}</h3>
              <p className="text-gray-600 mb-6">{t('empty.notInAreaText')}</p>
            </div>
          ) : (
            <div className="text-center py-16">
              <div className="w-24 h-24 mx-auto bg-gray-100 rounded-full flex items-center justify-center mb-4">
                <span className="text-gray-400 text-3xl">🔍</span>
              </div>
              <h3 className="text-xl font-semibold text-gray-900 mb-2">{t('empty.noProductsTitle')}</h3>
              <p className="text-gray-600 mb-6">
                {t('empty.noProductsText')}
              </p>
            </div>
          )
        ) : (
          <div className="grid gap-3 sm:gap-6 grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {productsData?.products?.map((product, index) => (
              <ProductCard
                key={product._id}
                product={product}
                viewMode="grid"
                priority={index === 0}
              />
            ))}
          </div>
        )}
      </div>

      {/* Crawlable links to every rate and brand page (keyword anchor text), so the
          rate pages, not the homepage, rank for "cement rate in Ranchi" etc.
          Always in the DOM; a closed <details> on phones, opened on desktop (see effect). */}
      <nav aria-labelledby="home-rate-links" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-4 md:pb-16">
        <details ref={rateLinksRef} className="group">
        <summary className="md:hidden list-none [&::-webkit-details-marker]:hidden flex items-center justify-between cursor-pointer rounded-xl border border-[#E7E9ED] bg-white px-4 py-3 text-sm font-bold text-ink-700">
          {t('rateLinks.mobileToggle')}
          <ChevronDownIcon className="h-4 w-4 text-gray-500 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
          <h2 id="home-rate-links" className="mt-4 md:mt-0 text-lg font-extrabold text-ink-700 tracking-tight">{t('rateLinks.title')}</h2>
          <ul className="mt-3 flex flex-wrap gap-2.5">
            <li>
              <Link to="/aaj-ka-rate" className="inline-block px-4 py-2.5 rounded-full text-sm font-bold border border-brand-500/40 bg-white text-brand-600 hover:bg-gray-50">
                {tl('related.aajKaRate')}
              </Link>
            </li>
            {Object.values(LANDING_CONFIGS).map((c) => (
              <li key={c.key}>
                <Link to={`/${c.slug}`} className="inline-block px-4 py-2.5 rounded-full text-sm font-bold border border-[#E7E9ED] bg-white text-gray-600 hover:bg-gray-50 hover:text-ink-700">
                  {tl(`pages.${c.key}.linkLabel`)}
                </Link>
              </li>
            ))}
          </ul>
          <h3 className="mt-5 text-base font-extrabold text-ink-700 tracking-tight">{t('rateLinks.brandsTitle')}</h3>
          <ul className="mt-3 flex flex-wrap gap-2.5">
            {Object.values(BRAND_CONFIGS).map((c) => (
              <li key={c.key}>
                <Link to={`/${c.slug}`} className="inline-block px-4 py-2.5 rounded-full text-sm font-bold border border-[#E7E9ED] bg-white text-gray-600 hover:bg-gray-50 hover:text-ink-700">
                  {tl(`pages.${c.key}.linkLabel`)}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      </nav>

      {/* Address Selection Modal */}
      {showAddressModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-hidden">
            {/* Modal Header */}
            <div className="bg-primary-700 px-6 py-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold text-white">{t('addressModal.title')}</h2>
                <button
                  onClick={() => setShowAddressModal(false)}
                  className="text-white hover:text-gray-200 transition-colors"
                >
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <p className="text-gray-100 text-sm mt-1">
                {t('addressModal.subtitle')}
              </p>
            </div>

            {/* Addresses List */}
            <div className="overflow-y-auto max-h-[calc(90vh-180px)] p-6">
              <div className="space-y-3">
                {addresses.filter(addr => addr._id !== selectedAddress?._id).map((address) => (
                  <button
                    key={address._id}
                    onClick={() => {
                      setSelectedAddress(address);
                      setShowAddressModal(false);
                    }}
                    className="w-full text-left p-4 border-2 border-gray-200 rounded-lg hover:border-primary-500 hover:bg-primary-50 transition-all group"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-2">
                          <MapPinIcon className="w-5 h-5 text-primary-600 flex-shrink-0" />
                          <span className="text-base font-semibold text-gray-900">{address.title}</span>
                          {address.isDefault && (
                            <span className="bg-green-100 text-green-800 px-2 py-0.5 rounded text-xs font-medium">
                              {t('addressModal.default')}
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-gray-700 mb-1">
                          {address.addressLine1}
                          {address.addressLine2 && `, ${address.addressLine2}`}
                        </p>
                        <p className="text-sm text-gray-600">
                          {address.area}, {address.city}, {address.state} - {address.pincode}
                        </p>
                        {address.phoneNumber && (
                          <p className="text-sm text-gray-500 mt-1">
                            📞 {address.phoneNumber}
                          </p>
                        )}
                      </div>
                      <div className="ml-3 flex-shrink-0">
                        <div className="w-8 h-8 rounded-full border-2 border-gray-300 group-hover:border-primary-600 group-hover:bg-primary-600 flex items-center justify-center transition-all">
                          <svg className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-opacity" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                          </svg>
                        </div>
                      </div>
                    </div>
                  </button>
                ))}

                {addresses.length <= 1 && (
                  <div className="text-center py-8">
                    <MapPinIcon className="w-16 h-16 text-gray-300 mx-auto mb-3" />
                    <p className="text-gray-600 mb-4">{t('addressModal.noOther')}</p>
                    <Link
                      to="/profile/addresses"
                      className="inline-block bg-primary-600 text-white px-6 py-2 rounded-lg hover:bg-primary-700 transition-colors"
                      onClick={() => setShowAddressModal(false)}
                    >
                      {t('location.addNewAddress')}
                    </Link>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="border-t border-gray-200 px-6 py-4 bg-gray-50">
              <div className="flex items-center justify-between gap-3">
                <Link
                  to="/profile/addresses"
                  className="text-primary-600 hover:text-primary-700 text-sm font-medium"
                  onClick={() => setShowAddressModal(false)}
                >
                  {t('addressModal.manage')}
                </Link>
                <button
                  onClick={() => setShowAddressModal(false)}
                  className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 transition-colors text-sm font-medium"
                >
                  {t('addressModal.cancel')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;
