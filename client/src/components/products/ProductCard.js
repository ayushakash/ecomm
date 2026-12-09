import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { PlusIcon, MinusIcon, PencilIcon } from '@heroicons/react/24/solid';
import { CubeIcon } from '@heroicons/react/24/outline';
import { useCart } from '../../contexts/CartContext';
import { useLocation } from '../../contexts/LocationContext';
import { useAuth } from '../../contexts/AuthContext';
import analytics from '../../services/analytics';
import { useTranslation } from 'react-i18next';
import { effectivePrice, formatINR, priceUnit } from '../../utils/rates';
import { bulkMode, displayTiers, getBulkTier, hasBulkTiers, lowestTierPrice, nextTier, tierUnitPrice } from '../../utils/bulkPricing';
import { IMAGE_SIZES, productImageProps } from '../../utils/productImage';

const ProductCard = ({ product, priority = false }) => {
  const { addToCart, removeFromCart, updateQuantity, getCartItem, cartCity, clearCart } = useCart();
  const { selectedAddress, selectedCity } = useLocation();
  const { user } = useAuth();
  const { t } = useTranslation(['common', 'rates']);

  const hasVariants = product.variants && product.variants.length > 0;
  const cartItem = getCartItem(product._id); // for non-variant products only
  const minVariantPrice = hasVariants ? effectivePrice(product) ?? 0 : null;
  const shownUnit = priceUnit(product);
  // Tier cards: products with discounting bulk tiers get the "buy more, pay less" layout
  const isTierCard = hasBulkTiers(product);
  const mode = bulkMode(product);
  const unitLabel = (u) => (u ? t(`rates:units.${u}`, { defaultValue: u }) : '');
  const tierUnit = unitLabel(shownUnit);
  const basePrice = hasVariants ? minVariantPrice : (cartItem?.price ?? product.price);
  const cardTiers = isTierCard ? displayTiers(product).slice(-3) : [];
  const cartQty = cartItem?.quantity || 0;
  const appliedTier = cartQty ? getBulkTier(product, cartQty) : null;
  const upcomingTier = cartQty ? nextTier(product, cartQty, basePrice) : null;
  const tierPrice = (tier) => tierUnitPrice(product, tier, basePrice);
  // Ribbon: biggest flat ₹ / % off; per-size rates only say "bulk rate"
  const cardTiersAll = isTierCard ? displayTiers(product) : [];
  const ribbon = !isTierCard ? '' : mode === 'percent'
    ? t('productCard.bulkRibbonPercent', { percent: Math.max(...cardTiersAll.map((x) => x.discountPercent)) })
    : mode === 'perSize'
      ? t('productCard.bulkRibbonPlain')
      : t('productCard.bulkRibbon', { amount: Math.max(...cardTiersAll.map((x) => x.discountPerUnit)).toLocaleString('en-IN') });
  // Variant cards can't show one final price: say what each tier takes off
  const tierVariantText = (tier) => mode === 'percent'
    ? t('productCard.tierOffPercent', { percent: tier.discountPercent })
    : mode === 'perSize'
      ? t('productCard.tierFrom', { price: formatINR(lowestTierPrice(tier)) })
      : t('productCard.tierOff', { amount: formatINR(tier.discountPerUnit), unit: tierUnit });

  const getCurrentCity = () =>
    user && selectedAddress ? selectedAddress.city : (selectedCity ? selectedCity.city : null);

  const addQty = (qty) => {
    if (product.totalStock <= 0) return;
    const currentCity = getCurrentCity();
    if (cartCity && currentCity && cartCity.toLowerCase() !== currentCity.toLowerCase()) {
      if (!window.confirm(t('productCard.cityChangeConfirm', { cartCity, currentCity }))) return;
      clearCart();
    }
    addToCart(product, qty, currentCity);
    analytics.trackAddToCart(product, qty);
  };

  const handleAdd = (e) => {
    e.preventDefault();
    e.stopPropagation();
    addQty(1);
  };

  // Tier cards: set the line to an exact quantity (adds the line when missing)
  const setCardQty = (qty) => {
    const clamped = Math.min(product.totalStock, qty);
    if (clamped < 1) return;
    if (cartItem) updateQuantity(product._id, clamped);
    else addQty(clamped);
  };

  const handleTierTap = (e, tier) => {
    e.preventDefault();
    e.stopPropagation();
    setCardQty(tier.minQty);
  };

  const handleChip = (e, step) => {
    e.preventDefault();
    e.stopPropagation();
    setCardQty(cartQty + step);
  };

  const handleIncrement = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (cartItem && cartItem.quantity < product.totalStock) {
      updateQuantity(product._id, cartItem.quantity + 1);
    }
  };

  const handleDecrement = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!cartItem) return;
    if (cartItem.quantity <= 1) {
      removeFromCart(product._id);
    } else {
      updateQuantity(product._id, cartItem.quantity - 1);
    }
  };

  // Editable quantity in the middle of the stepper
  const [qtyInput, setQtyInput] = useState('');

  useEffect(() => {
    if (cartItem) setQtyInput(String(cartItem.quantity));
  }, [cartItem?.quantity]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleQtyChange = (e) => setQtyInput(e.target.value.replace(/[^0-9]/g, ''));

  const commitQty = () => {
    const n = parseInt(qtyInput, 10);
    if (!n || n < 1) {
      setQtyInput(String(cartItem?.quantity ?? '')); // revert empty/invalid input
      return;
    }
    const clamped = Math.min(product.totalStock, n);
    updateQuantity(product._id, clamped);
    setQtyInput(String(clamped));
  };

  return (
    <div className="group relative bg-white rounded-2xl shadow-[0_2px_8px_-4px_rgba(16,24,40,0.12)] hover:shadow-md transition-shadow duration-200 overflow-hidden border border-[#E7E9ED] flex flex-col">
      {/* Clickable area — image + info text (no nested <a> inside) */}
      <Link to={`/products/${product._id}`} className="block">
        {/* Product Image */}
        <div className="relative aspect-square overflow-hidden bg-[#F3F4F6]">
          {product.images && product.images.length > 0 ? (
            <img
              {...productImageProps(product.images[0], IMAGE_SIZES.card)}
              alt={product.name}
              width={320}
              height={320}
              loading={priority ? 'eager' : 'lazy'}
              decoding={priority ? 'sync' : 'async'}
              fetchpriority={priority ? 'high' : 'auto'}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-gray-100">
              <CubeIcon className="h-12 w-12 text-gray-300" />
            </div>
          )}

          {/* Bulk rate ribbon */}
          {isTierCard && (
            <div className="absolute top-2 left-0 z-10">
              <span className="block bg-green-600 text-white pl-2 pr-2.5 py-0.5 rounded-r-full text-xs font-bold shadow-sm">
                {ribbon}
              </span>
            </div>
          )}

          {/* Low stock badge */}
          {product.totalStock > 0 && product.totalStock <= 10 && (
            <div className={`absolute top-2 z-10 ${isTierCard ? 'right-2' : 'left-2'}`}>
              <span className="bg-brand-500 text-white px-2 py-0.5 rounded-full text-xs font-bold">
                {t('productCard.onlyLeft', { count: product.totalStock })}
              </span>
            </div>
          )}

          {/* Out of Stock overlay */}
          {product.totalStock <= 0 && (
            <div className="absolute inset-0 bg-ink-900/55 flex items-center justify-center">
              <span className="bg-danger-500 text-white px-4 py-1.5 rounded-full text-xs font-extrabold tracking-wide">
                {t('productCard.outOfStock')}
              </span>
            </div>
          )}
        </div>

        {/* Product Info */}
        <div className="px-3 pt-3 pb-1">
          {/* Price */}
          <div className="flex items-baseline gap-1 mb-0.5">
            {hasVariants ? (
              <>
                <span className="text-xs text-gray-400 font-semibold">{t('productCard.from')}</span>
                <span className="text-lg font-extrabold text-ink-700 tracking-tight">
                  ₹{minVariantPrice.toLocaleString()}
                </span>
                {shownUnit && (
                  <span className="text-xs text-gray-400 font-semibold">/{shownUnit}</span>
                )}
              </>
            ) : (
              <>
                {product.mrp > product.price && (
                  <span className="text-xs text-gray-400 font-semibold line-through">
                    ₹{product.mrp.toLocaleString()}
                  </span>
                )}
                <span className="text-lg font-extrabold text-ink-700 tracking-tight">
                  ₹{product.price.toLocaleString()}
                </span>
                {product.unit && (
                  <span className="text-xs text-gray-400 font-semibold">/{product.unit}</span>
                )}
                {product.mrp > product.price && (
                  <span className="ml-0.5 text-[10px] font-bold text-green-700 bg-green-50 px-1.5 py-0.5 rounded-full">
                    {Math.round((1 - product.price / product.mrp) * 100)}% {t('productCard.off')}
                  </span>
                )}
              </>
            )}
          </div>

          {/* Product Name */}
          <p className="text-[13.5px] font-bold text-ink-700 line-clamp-2 leading-snug">
            {product.name}
          </p>
          {hasVariants && (
            <p className="text-xs text-brand-600 font-semibold mt-0.5">
              {t('productCard.sizesAvailable', { count: product.variants.length })}
            </p>
          )}
          <p className="text-[11px] text-gray-400 font-medium mt-1">
            {t('productCard.deliveryNote')}
          </p>
        </div>
      </Link>

      {/* ADD / Counter — outside the wrapping <Link> to avoid nested <a> */}
      <div className="px-3 pb-3 mt-auto flex flex-col gap-2">
        {/* Bulk tiers: "buy more, pay less" */}
        {isTierCard && (
          <div className="rounded-xl border border-green-500 bg-green-50/40 p-2">
            <p className="text-[11px] font-extrabold text-green-700 mb-1.5">{t('productCard.tierTitle')}</p>
            <div className="flex flex-col gap-1 sm:grid sm:grid-cols-3 sm:gap-1.5">
              {cardTiers.map((tier) => {
                const active = appliedTier?.minQty === tier.minQty;
                const box = `min-w-0 flex items-center justify-between gap-1 sm:block rounded-lg bg-white px-2 sm:px-1 py-1 sm:py-1.5 text-left sm:text-center transition-colors ${
                  active ? 'border-2 border-green-600 bg-green-50' : 'border border-green-200 hover:border-green-400'
                }`;
                const inner = (
                  <>
                    <span className="block whitespace-nowrap sm:truncate text-[11px] sm:text-[10.5px] font-semibold text-gray-600">
                      {t('productCard.tierLabel', { qty: tier.minQty, unit: tierUnit })}
                    </span>
                    <span className="block whitespace-nowrap text-[13px] font-extrabold text-green-700">
                      {hasVariants ? tierVariantText(tier) : formatINR(tierPrice(tier))}
                    </span>
                  </>
                );
                return hasVariants ? (
                  <Link key={tier.minQty} to={`/products/${product._id}`} className={box}>{inner}</Link>
                ) : (
                  <button
                    key={tier.minQty}
                    type="button"
                    disabled={product.totalStock <= 0}
                    aria-pressed={active}
                    onClick={(e) => handleTierTap(e, tier)}
                    className={`${box} disabled:opacity-50`}
                  >
                    {inner}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Live tier result */}
        {isTierCard && !hasVariants && cartQty > 1 && (
          <div className={`text-[11.5px] leading-snug rounded-lg border px-2 py-1.5 ${appliedTier ? 'border-green-500 bg-green-50' : 'border-gray-200 bg-white'}`}>
            <p className={`font-bold ${appliedTier ? 'text-green-700' : 'text-ink-700'}`}>
              {t(appliedTier ? 'productCard.tierApplied' : 'productCard.lineCalc', {
                price: formatINR(tierPrice(appliedTier)),
                qty: cartQty,
                total: formatINR(tierPrice(appliedTier) * cartQty),
              })}
            </p>
            {(appliedTier || upcomingTier) && (
              <p className="font-semibold">
                {appliedTier && (
                  <span className="text-green-700">{t('productCard.saving', { amount: formatINR((basePrice - tierPrice(appliedTier)) * cartQty) })}</span>
                )}
                {appliedTier && upcomingTier && <span className="text-gray-400"> · </span>}
                {upcomingTier && (
                  <button type="button" onClick={(e) => handleTierTap(e, upcomingTier)} className="text-brand-600 hover:underline">
                    {t('productCard.nextTier', {
                      count: upcomingTier.minQty - cartQty,
                      price: formatINR(tierPrice(upcomingTier)),
                      unit: tierUnit,
                    })}
                  </button>
                )}
              </p>
            )}
          </div>
        )}

        {/* ADD / Counter / Options button — full width to match design */}
        {product.totalStock > 0 && (
          hasVariants ? (
            <Link
              to={`/products/${product._id}`}
              className="w-full h-[38px] flex items-center justify-center bg-white text-brand-600 border border-brand-200 rounded-xl text-sm font-bold hover:bg-brand-50 transition-colors active:translate-y-px"
            >
              {t('productCard.chooseOptions')}
            </Link>
          ) : cartItem ? (
            <div className="flex items-center justify-between bg-white rounded-xl border border-[#E7E9ED] overflow-hidden h-11 focus-within:border-brand-400 focus-within:ring-2 focus-within:ring-brand-400 transition-colors">
              <button
                onClick={handleDecrement}
                className="w-11 h-full shrink-0 flex items-center justify-center text-ink-700 hover:bg-gray-50 transition-colors"
              >
                <MinusIcon className="h-5 w-5" />
              </button>
              <input
                type="text"
                inputMode="numeric"
                aria-label={t('productCard.quantity')}
                value={qtyInput}
                onChange={handleQtyChange}
                onBlur={commitQty}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="flex-1 min-w-0 px-1 text-center text-base font-extrabold text-ink-700 bg-transparent outline-none focus:outline-none focus:ring-0 caret-brand-500"
              />
              {isTierCard && (
                <PencilIcon aria-label={t('productCard.editQty')} className="hidden sm:block h-3.5 w-3.5 shrink-0 text-gray-400 -ml-5 mr-1.5 pointer-events-none" />
              )}
              <button
                onClick={handleIncrement}
                disabled={cartItem.quantity >= product.totalStock}
                className="w-11 h-full shrink-0 flex items-center justify-center text-ink-700 hover:bg-gray-50 disabled:opacity-40 transition-colors"
              >
                <PlusIcon className="h-5 w-5" />
              </button>
            </div>
          ) : (
            <button
              onClick={handleAdd}
              className="w-full h-[38px] bg-brand-500 hover:bg-brand-600 text-white rounded-xl text-sm font-bold shadow-[0_4px_10px_-4px_rgba(241,140,52,0.7)] transition-colors active:translate-y-px"
            >
              {t('productCard.add')}
            </button>
          )
        )}

        {/* Quick-add chips */}
        {isTierCard && !hasVariants && product.totalStock > 0 && (
          <div className="grid grid-cols-3 gap-1.5">
            {[10, 25, 50].map((step) => (
              <button
                key={step}
                type="button"
                aria-label={t('productCard.addChip', { count: step })}
                disabled={cartQty >= product.totalStock}
                onClick={(e) => handleChip(e, step)}
                className="h-10 rounded-xl border border-green-300 bg-white text-sm font-extrabold text-green-700 hover:bg-green-50 disabled:opacity-40 transition-colors active:translate-y-px"
              >
                +{step}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default ProductCard;
