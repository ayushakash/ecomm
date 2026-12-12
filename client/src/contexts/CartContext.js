import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { toast } from 'react-hot-toast';
import { abandonedCartAPI, productAPI } from '../services/api';
import { useLocation } from './LocationContext';
import analytics from '../services/analytics';
import { priceUnit } from '../utils/rates';
import { groupQuantities, lineTotal } from '../utils/bulkPricing';

const CartContext = createContext();

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
};

// Build a unique key for a cart item
// variant products: "productId_8mm", plain products: "productId"
const buildCartKey = (productId, variantLabel) =>
  variantLabel ? `${productId}_${variantLabel}` : productId;

// Stable anonymous id so guest carts can be tracked server-side
const getGuestId = () => {
  let id = localStorage.getItem('guestCartId');
  if (!id) {
    id = (crypto.randomUUID?.() || `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    localStorage.setItem('guestCartId', id);
  }
  return id;
};

export const CartProvider = ({ children }) => {
  const [cart, setCart] = useState([]);
  const { areaId } = useLocation();
  const [cartCity, setCartCity] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isInitialized, setIsInitialized] = useState(false);

  // Load cart from localStorage on mount
  useEffect(() => {
    const savedCart = localStorage.getItem('cart');
    const savedCartCity = localStorage.getItem('cartCity');
    if (savedCart) {
      try {
        setCart(JSON.parse(savedCart));
        if (savedCartCity) setCartCity(savedCartCity);
      } catch (error) {
        console.error('Error loading cart from localStorage:', error);
        setCart([]);
        setCartCity(null);
      }
    }
    setIsInitialized(true);
  }, []);

  // Save cart to localStorage whenever it changes
  useEffect(() => {
    if (isInitialized) {
      localStorage.setItem('cart', JSON.stringify(cart));
      if (cartCity) {
        localStorage.setItem('cartCity', cartCity);
      } else {
        localStorage.removeItem('cartCity');
      }
    }
  }, [cart, cartCity, isInitialized]);

  // Saved carts can outlive products (deleted/disabled in admin). Such items make
  // cart totals and checkout fail with "Product … not found", so drop them once on
  // load. A 404 from the product endpoint is silent (no global toast). The same
  // fetch refreshes each item's bulk tiers (carts saved before tiers existed or
  // changed since).
  const validatedRef = useRef(false);
  useEffect(() => {
    if (!isInitialized || validatedRef.current || cart.length === 0) return;
    validatedRef.current = true;
    const ids = [...new Set(cart.map(item => item._id))];
    Promise.all(ids.map(id =>
      productAPI.getById(id, areaId)
        .then(p => ({ id, ok: p && p.enabled !== false, bulkTiers: p?.bulkTiers || [], bulkMode: p?.bulkMode || 'flat' }))
        .catch(err => ({ id, ok: err?.response?.status !== 404 }))
    )).then(results => {
      const tiersById = new Map(results.filter(r => r.bulkTiers).map(r => [r.id, { bulkTiers: r.bulkTiers, bulkMode: r.bulkMode }]));
      if (tiersById.size) {
        setCart(prev => prev.map(item =>
          tiersById.has(item._id) ? { ...item, ...tiersById.get(item._id) } : item
        ));
      }
      const gone = new Set(results.filter(r => !r.ok).map(r => r.id));
      if (!gone.size) return;
      const removed = cart.filter(item => gone.has(item._id));
      setCart(prev => prev.filter(item => !gone.has(item._id)));
      analytics.trackEvent('cart_items_unavailable', { count: removed.length });
      toast(`${removed.map(i => i.name).join(', ')} is no longer available and was removed from your cart.`, { icon: 'ℹ️' });
    });
  }, [isInitialized, cart]);

  // Mirror cart to the server (abandoned-cart tracking) — debounced, silent.
  // Logged-in users are identified by their token; guests by guestCartId.
  const trackTimer = useRef(null);
  useEffect(() => {
    if (!isInitialized) return;
    clearTimeout(trackTimer.current);
    trackTimer.current = setTimeout(() => {
      const items = cart.map(item => ({
        productId: item._id,
        productName: item.name,
        variantLabel: item.variantLabel || undefined,
        quantity: item.quantity,
        price: item.price
      }));
      abandonedCartAPI.track(items, getGuestId()).catch(() => {});
    }, 4000);
    return () => clearTimeout(trackTimer.current);
  }, [cart, isInitialized]);

  /**
   * Add a product to cart.
   * @param {Object} product  - product document
   * @param {number} quantity
   * @param {string|null} city
   * @param {Object|null} variant - { label, price, stock, sku } — null for non-variant products
   */
  const addToCart = (product, quantity = 1, city = null, variant = null) => {
    const cartKey = buildCartKey(product._id, variant?.label);

    setCart(prevCart => {
      const existingItem = prevCart.find(item => item.cartKey === cartKey);

      if (existingItem) {
        return prevCart.map(item =>
          item.cartKey === cartKey
            ? { ...item, quantity: item.quantity + quantity, bulkTiers: product.bulkTiers || [], bulkMode: product.bulkMode || 'flat' }
            : item
        );
      }

      return [...prevCart, {
        cartKey,
        _id: product._id,
        name: product.name,
        variantLabel: variant?.label || null,
        price: variant ? variant.price : product.price,
        unit: variant ? priceUnit(product, variant) : product.unit,
        quantity,
        images: product.images || [],
        stock: variant ? variant.stock : (product.totalStock || product.stock),
        sku: variant?.sku || product.sku,
        weight: product.weight || 0,
        gstRate: product.gstRate,
        gstType: product.gstType,
        bulkTiers: product.bulkTiers || [],
        bulkMode: product.bulkMode || 'flat',
      }];
    });

    if (city && !cartCity) setCartCity(city);
  };

  const setCartCityIfEmpty = (city) => {
    if (!cartCity && city) setCartCity(city);
  };

  // All removal/update operations use cartKey
  const removeFromCart = (cartKey) => {
    setCart(prevCart => prevCart.filter(item => item.cartKey !== cartKey));
  };

  const updateQuantity = (cartKey, quantity) => {
    if (quantity <= 0) {
      removeFromCart(cartKey);
      return;
    }
    setCart(prevCart =>
      prevCart.map(item =>
        item.cartKey === cartKey ? { ...item, quantity } : item
      )
    );
  };

  const clearCart = () => {
    setCart([]);
    setCartCity(null);
  };

  // Client-side estimate (base/variant price less bulk tier); the cart page shows
  // the server's calculate-cart-totals numbers when available.
  // Tier quantity is the combined quantity of every line of the same product.
  const getCartTotal = () => {
    const groups = groupQuantities(cart);
    return cart.reduce((total, item) => total + lineTotal(item, groups.get(item._id)), 0);
  };

  const getCartCount = () => cart.length;

  // Look up by cartKey (preferred) or productId+variantLabel
  const getCartItem = (productId, variantLabel = null) => {
    const cartKey = buildCartKey(productId, variantLabel);
    return cart.find(item => item.cartKey === cartKey);
  };

  const isInCart = (productId) =>
    cart.some(item => item._id === productId);

  // Sync cart prices from backend
  const syncCartPrices = async (productAPI) => {
    if (cart.length === 0) return;
    try {
      const productIds = [...new Set(cart.map(item => item._id))];
      const freshProducts = await Promise.all(
        productIds.map(async (id) => {
          try {
            const response = await productAPI.getProduct(id, areaId);
            return response.data;
          } catch {
            return null;
          }
        })
      );

      let updatedCount = 0;
      setCart(prevCart =>
        prevCart.map(item => {
          const freshProduct = freshProducts.find(p => p && p._id === item._id);
          if (!freshProduct) return item;

          // For variant items, find the matching variant price
          let freshPrice = freshProduct.price;
          if (item.variantLabel && freshProduct.variants?.length) {
            const freshVariant = freshProduct.variants.find(v => v.label === item.variantLabel);
            if (freshVariant) freshPrice = freshVariant.price;
          }

          const freshTiers = freshProduct.bulkTiers || [];
          const freshMode = freshProduct.bulkMode || 'flat';
          const tiersChanged = JSON.stringify(freshTiers) !== JSON.stringify(item.bulkTiers || [])
            || freshMode !== (item.bulkMode || 'flat');
          if (freshPrice !== item.price || tiersChanged) {
            if (freshPrice !== item.price) updatedCount++;
            return { ...item, price: freshPrice, bulkTiers: freshTiers, bulkMode: freshMode };
          }
          return item;
        })
      );

      if (updatedCount > 0) {
        console.log(`✅ Updated ${updatedCount} product price(s) in cart`);
      }
    } catch (error) {
      console.error('Error syncing cart prices:', error);
    }
  };

  const value = {
    cart,
    cartCity,
    setCartCityIfEmpty,
    loading,
    setLoading,
    addToCart,
    removeFromCart,
    updateQuantity,
    clearCart,
    getCartTotal,
    getCartCount,
    getCartItem,
    isInCart,
    syncCartPrices,
  };

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
};
