const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const mongoose = require('mongoose');
const Product = require('../models/Product');

// API key for external price sync (e.g. n8n / scripts), from env PRICE_SYNC_API_KEY only.
// Sent as `x-api-key: <key>` or `Authorization: Bearer <key>`. Unset ⇒ the endpoint is disabled.
const keyMatches = (given, expected) => {
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const requireApiKey = (req, res, next) => {
  const expected = process.env.PRICE_SYNC_API_KEY;
  if (!expected) {
    return res.status(503).json({ message: 'Price sync is disabled (PRICE_SYNC_API_KEY not set)' });
  }
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const key = req.headers['x-api-key'] || bearer;
  if (!key || !keyMatches(key, expected)) {
    return res.status(401).json({ message: 'Invalid or missing API key' });
  }
  next();
};

// Round-trippable shape: the GET response objects are valid PUT payloads.
const toPriceView = (p) => ({
  _id: p._id,
  name: p.name,
  sku: p.sku,
  unit: p.unit,
  enabled: p.enabled,
  price: p.price,
  mrp: p.mrp,
  variants: (p.variants || []).map((v) => ({
    _id: v._id,
    label: v.label,
    sku: v.sku,
    price: v.price,
    stock: v.stock,
  })),
  cityPricing: (p.cityPricing || []).map((c) => ({
    cityId: c.cityId?._id || c.cityId,
    cityName: c.cityId?.name,
    price: c.price,
    isAvailable: c.isAvailable,
  })),
  // Area overrides (Ranchi areas): a price for the product and/or per size
  areaPricing: (p.areaPricing || []).map((a) => ({
    areaId: a.areaId?._id || a.areaId,
    areaName: a.areaId?.name,
    price: a.price,
    variantPrices: a.variantPrices || [],
    isAvailable: a.isAvailable,
  })),
  // Read-only here: bulk tiers are edited in Admin → Products (listed so price changes can be checked against them)
  bulkMode: p.bulkMode,
  bulkTiers: p.bulkTiers || [],
});

// @route   GET /api/price-sync/products
// @desc    All products with every admin-set price (base, variants, per-city, per-area) and bulk tiers
// @access  Static API key
router.get('/products', requireApiKey, async (req, res) => {
  try {
    const products = await Product.find()
      .select('name sku unit enabled price mrp variants cityPricing areaPricing bulkMode bulkTiers')
      .populate('cityPricing.cityId', 'name')
      .populate('areaPricing.areaId', 'name')
      .sort({ name: 1 })
      .lean();
    res.json({ count: products.length, products: products.map(toPriceView) });
  } catch (err) {
    console.error('Price sync GET error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// Selling prices must be positive rupees with at most 2 decimals (paise), like the Excel import; MRP may be 0 (= hidden)
const hasPaiseOnly = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
const isValidPrice = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0 && hasPaiseOnly(n);
const isValidMrp = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && hasPaiseOnly(n);

// @route   PUT /api/price-sync/products
// @desc    Update prices only. Body = one product or an array in the GET shape;
//          every non-price field is ignored, so "copy response, edit price, send
//          back" is safe. Matches product by _id (fallback sku), variant by _id
//          (fallback label/sku), city price by cityId.
// @access  Static API key
router.put('/products', requireApiKey, async (req, res) => {
  const items = Array.isArray(req.body) ? req.body : req.body?.products || [req.body];
  if (!items.length || !items.every((i) => i && typeof i === 'object')) {
    return res.status(400).json({ message: 'Body must be a product object or array of them' });
  }

  const results = [];
  for (const item of items) {
    const ref = item._id || item.sku || '(unknown)';
    try {
      const product = item._id && mongoose.Types.ObjectId.isValid(item._id)
        ? await Product.findById(item._id)
        : item.sku
          ? await Product.findOne({ sku: item.sku })
          : null;
      if (!product) {
        results.push({ product: ref, status: 'not_found' });
        continue;
      }

      const changes = [];

      if (item.price !== undefined && item.price !== product.price) {
        if (!isValidPrice(item.price)) throw new Error(`invalid price: ${item.price}`);
        changes.push(`price ${product.price} -> ${item.price}`);
        product.price = item.price;
      }

      if (item.mrp !== undefined && item.mrp !== product.mrp) {
        if (!isValidMrp(item.mrp)) throw new Error(`invalid mrp: ${item.mrp}`);
        changes.push(`mrp ${product.mrp} -> ${item.mrp}`);
        product.mrp = item.mrp;
      }

      for (const v of item.variants || []) {
        const target = product.variants.find(
          (pv) =>
            (v._id && pv._id.equals(v._id)) ||
            (v.sku && pv.sku && pv.sku === v.sku) ||
            (v.label && pv.label === v.label)
        );
        if (!target) {
          results.push({ product: ref, status: 'variant_not_found', variant: v._id || v.label || v.sku });
          continue;
        }
        if (v.price !== undefined && v.price !== target.price) {
          if (!isValidPrice(v.price)) throw new Error(`invalid variant price: ${v.price}`);
          changes.push(`variant ${target.label} ${target.price} -> ${v.price}`);
          target.price = v.price;
        }
      }

      for (const c of item.cityPricing || []) {
        if (!c.cityId) continue;
        const target = product.cityPricing.find((pc) => String(pc.cityId) === String(c.cityId));
        if (!target) {
          results.push({ product: ref, status: 'city_price_not_found', cityId: c.cityId });
          continue;
        }
        if (c.price !== undefined && c.price !== target.price) {
          if (!isValidPrice(c.price)) throw new Error(`invalid city price: ${c.price}`);
          changes.push(`city ${c.cityId} ${target.price} -> ${c.price}`);
          target.price = c.price;
        }
      }

      for (const a of item.areaPricing || []) {
        if (!a.areaId) continue;
        const target = product.areaPricing.find((pa) => String(pa.areaId) === String(a.areaId));
        if (!target) {
          results.push({ product: ref, status: 'area_price_not_found', areaId: a.areaId });
          continue;
        }
        if (a.price !== undefined && a.price !== null && a.price !== target.price) {
          if (!isValidPrice(a.price)) throw new Error(`invalid area price: ${a.price}`);
          changes.push(`area ${a.areaId} ${target.price ?? '-'} -> ${a.price}`);
          target.price = a.price;
        }
        for (const vp of a.variantPrices || []) {
          const size = (target.variantPrices || []).find((x) => x.label === vp.label);
          if (!size) {
            results.push({ product: ref, status: 'area_variant_not_found', areaId: a.areaId, variant: vp.label });
            continue;
          }
          if (vp.price !== undefined && vp.price !== size.price) {
            if (!isValidPrice(vp.price)) throw new Error(`invalid area size price: ${vp.price}`);
            changes.push(`area ${a.areaId} ${size.label} ${size.price} -> ${vp.price}`);
            size.price = vp.price;
          }
        }
      }

      if (changes.length) {
        await product.save(); // model checks price > 0 for enabled products and MRP ≥ price
        results.push({ product: ref, status: 'updated', changes });
      } else {
        results.push({ product: ref, status: 'unchanged' });
      }
    } catch (err) {
      results.push({ product: ref, status: 'error', message: err.message });
    }
  }

  const updated = results.filter((r) => r.status === 'updated').length;
  res.json({ updated, total: items.length, results });
});

module.exports = router;
