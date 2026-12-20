const express = require('express');
const { body, validationResult } = require('express-validator');
const Product = require('../models/Product');
const Merchant = require('../models/Merchant');
const { verifyToken, requireMerchantOrAdmin, requireAdmin, optionalAuth } = require('../middleware/auth');
const MerchantProduct = require('../models/MerchantProduct');
const Category = require('../models/Category');
const mongoose = require("mongoose");
const { getPricingCalculator, resolvePricingAreaId } = require('../utils/pricingUtils');
const Area = require('../models/Area');
const { isProductAvailable, availableProductIds } = require('../utils/productAvailability');

const router = express.Router();

// Bulk pricing: bulkMode flat|percent|perSize; tiers [{ minQty: int ≥ 2, discountPerUnit?: ₹ ≥ 0,
// discountPercent?: 0–90, variantPrices?: [{ label, price ≥ 0 }] }] (mode/variant rules checked by the model)
const bulkTierValidators = [
  body('bulkMode').optional().isIn(['flat', 'percent', 'perSize']).withMessage('Bulk mode must be flat, percent or perSize'),
  body('bulkTiers').optional().isArray().withMessage('Bulk tiers must be a list'),
  body('bulkTiers.*.minQty').isInt({ min: 2 }).withMessage('Bulk tier min qty must be a whole number of at least 2').toInt(),
  body('bulkTiers.*.discountPerUnit').optional().isFloat({ min: 0 }).withMessage('Bulk tier discount must be 0 or more').toFloat(),
  body('bulkTiers.*.discountPercent').optional().isFloat({ min: 0, max: 90 }).withMessage('Bulk tier % off must be between 0 and 90').toFloat(),
  body('bulkTiers.*.variantPrices').optional().isArray().withMessage('Bulk tier size prices must be a list'),
  body('bulkTiers.*.variantPrices.*.label').isString().trim().notEmpty().withMessage('Bulk tier size price needs a size label'),
  body('bulkTiers.*.variantPrices.*.price').isFloat({ gt: 0 }).withMessage('Bulk tier size price must be more than ₹0').toFloat(),
];

/**
 * Check a partner's cost/stock for a catalogue product. Products without sizes: price > 0.
 * Products with sizes: stock/price live on the sizes only; each size entry must exist on the product,
 * appear once, and have price > 0 and whole stock ≥ 0. Sizes left at price 0 and stock 0 are "not sold" and dropped.
 * @returns {{ error: string|null, variantPricing: object[]|undefined }}
 */
function checkMerchantPricing(product, { price, stock, variantPricing }) {
  const fail = (error) => ({ error, variantPricing: undefined });
  const labels = new Set((product.variants || []).map((v) => v.label));
  if (labels.size) {
    if (Number(price) > 0 || Number(stock) > 0) return fail('This product has sizes: set price and stock per size');
  } else if (price !== undefined && price !== null && !(Number(price) > 0)) {
    return fail('Price must be more than ₹0');
  }
  if (variantPricing === undefined) return { error: null, variantPricing: undefined };
  if (!Array.isArray(variantPricing)) return fail('Size prices must be a list');
  if (variantPricing.length && !labels.size) return fail('This product has no sizes');
  const seen = new Set();
  const kept = [];
  for (const vp of variantPricing) {
    const label = String(vp?.label ?? '').trim();
    if (!labels.has(label)) return fail(`"${label}" is not a size of this product`);
    if (seen.has(label)) return fail(`Size "${label}" is listed twice`);
    seen.add(label);
    const sizePrice = Number(vp.price || 0);
    const sizeStock = Number(vp.stock ?? 0);
    if (!Number.isInteger(sizeStock) || sizeStock < 0) return fail(`Stock for ${label} must be a whole number of 0 or more`);
    if (!(sizePrice > 0)) {
      if (sizeStock === 0) continue; // size not sold by this partner
      return fail(`Price for ${label} must be more than ₹0`);
    }
    kept.push({ ...(vp._id ? { _id: vp._id } : {}), label, price: sizePrice, stock: sizeStock });
  }
  return { error: null, variantPricing: kept };
}

// Area-wise prices: [{ areaId (existing Area), price?: ₹ ≥ 0, variantPrices?: [{ label, price ≥ 0 }], isAvailable? }]
// (one entry per area and size labels checked by the model)
const areaPricingValidators = [
  body('areaPricing').optional().isArray().withMessage('Area prices must be a list'),
  body('areaPricing.*.areaId')
    .isMongoId().withMessage('Area price needs a valid area').bail()
    .custom(async (areaId) => {
      if (!(await Area.exists({ _id: areaId }))) throw new Error('Unknown area');
      return true;
    }),
  body('areaPricing.*.price').optional({ values: 'null' }).isFloat({ gt: 0 }).withMessage('Area price must be more than ₹0').toFloat(),
  body('areaPricing.*.variantPrices').optional().isArray().withMessage('Area size prices must be a list'),
  body('areaPricing.*.variantPrices.*.label').isString().trim().notEmpty().withMessage('Area size price needs a size label'),
  body('areaPricing.*.variantPrices.*.price').isFloat({ gt: 0 }).withMessage('Area size price must be more than ₹0').toFloat(),
  body('areaPricing.*.isAvailable').optional().isBoolean().withMessage('Area availability must be true or false').toBoolean(),
];

// @route   POST /api/products
/**
 * POST /products
 * - Admin: Creates a new master product (auto SKU generated in schema)
 * - Merchant: Links an existing master product to their inventory with price & stock
 */
router.post(
  "/",
  [
    verifyToken,
    requireMerchantOrAdmin,

    // Common validation
    body("category").optional().notEmpty().withMessage("Category is required"),
    body("name").optional().notEmpty().withMessage("Product name is required"),

    // Admin/Merchant-specific
    body("price")
      .optional()
      .isFloat({ min: 0 })
      .withMessage("Price must be a positive number"),
    body("stock")
      .optional()
      .isInt({ min: 0 })
      .withMessage("Stock must be a non-negative integer"),
    body("unit")
      .optional()
      .isString()
      .withMessage("Unit must be a string"),
    ...bulkTierValidators,
    ...areaPricingValidators,
  ],
  async (req, res) => {
     console.log("REQ BODY", req.body);
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
      }

      const { category, name, description, images, specifications, tags, price, mrp, unit, gstRate, gstType, hsnCode, variants, bulkMode, bulkTiers, areaPricing } = req.body;

      console.log('📥 Received images:', images);
      console.log('📥 Images type:', typeof images);
      console.log('📥 Images is array:', Array.isArray(images));

      // ---------------- Admin Flow ----------------
      if (req.user.role === "admin") {
        // Validate category
        const categoryExists = await Category.findById(category);
        if (!categoryExists) {
          return res.status(404).json({ message: "Category not found" });
        }

        const processedImages = Array.isArray(images) ? images : images ? [images] : [];
        console.log('✅ Processed images:', processedImages);

        const newProduct = new Product({
          name,
          description,
          category,
          images: processedImages,
          specifications: specifications || {},
          tags: tags || [],
          price: price || 0,
          mrp: mrp || 0,
          unit: unit || "",
          gstRate: gstRate !== undefined && gstRate !== '' ? Number(gstRate) : 18,
          gstType: gstType || 'exclusive',
          hsnCode: hsnCode || '',
          variants: variants || [],
          bulkMode: bulkMode || 'flat',
          bulkTiers: bulkTiers || [],
          areaPricing: areaPricing || [],
          enabled: true,
        });

        const savedProduct = await newProduct.save();

        return res.status(201).json({
          message: "✅ Product created successfully in master catalog",
          product: savedProduct,
        });
      }

      // ---------------- Merchant Flow ----------------
      if (req.user.role === "merchant") {
        const { productId, price, stock, variantPricing } = req.body;

        if (!productId) {
          return res.status(400).json({ message: "Product ID (from master catalog) is required" });
        }

        const product = await Product.findById(productId);
        if (!product) {
          return res.status(404).json({ message: "Product not found in catalog" });
        }

        const hasVariants = product.variants && product.variants.length > 0;

        // Validate based on product type
        if (hasVariants) {
          if (!variantPricing || variantPricing.length === 0) {
            return res.status(400).json({ message: "Please set price and stock for each variant" });
          }
        } else {
          if (price === undefined || stock === undefined) {
            return res.status(400).json({ message: "Price and Stock are required" });
          }
        }
        const checked = checkMerchantPricing(product, { price, stock: hasVariants ? undefined : stock, variantPricing });
        if (checked.error) return res.status(400).json({ message: checked.error });
        if (hasVariants && !checked.variantPricing.length) {
          return res.status(400).json({ message: "Please set price and stock for each variant" });
        }

        const merchant = await Merchant.findById(req.user._id);
        if (!merchant) {
          return res.status(400).json({ message: "Merchant profile not found" });
        }

        let merchantProduct = await MerchantProduct.findOne({
          merchantId: merchant._id,
          productId: product._id,
        });

        if (merchantProduct) {
          if (hasVariants) {
            merchantProduct.variantPricing = checked.variantPricing;
            merchantProduct.price = 0;
            merchantProduct.stock = 0;
          } else {
            merchantProduct.price = price;
            merchantProduct.stock = stock;
          }
          merchantProduct.enabled = true;
          await merchantProduct.save();
          return res.status(200).json({
            message: "✅ Merchant product updated successfully",
            merchantProduct: await merchantProduct.populate("productId"),
          });
        }

        merchantProduct = new MerchantProduct({
          merchantId: merchant._id,
          productId: product._id,
          price: hasVariants ? 0 : price,
          stock: hasVariants ? 0 : stock,
          variantPricing: hasVariants ? checked.variantPricing : [],
        });

        await merchantProduct.save();

        return res.status(201).json({
          message: "✅ Product added to merchant inventory successfully",
          merchantProduct: await merchantProduct.populate("productId"),
        });
      }
    } catch (error) {
      console.error("Add product error:", error);
      if (error.name === "ValidationError") {
        const fields = Object.values(error.errors).map((e) => e.message).join("; ");
        return res.status(400).json({ message: fields });
      }
      res.status(500).json({ message: "Server error" });
    }
  }
);





// @route   GET /api/products
// @desc    Get products with filtering
// @access  Public (with optional authentication)
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { page = 1, category, search, minPrice, maxPrice, merchantIds, cityId, areaId: requestedAreaId } = req.query;
    const role = req.user?.role || 'guest';
    // Admin lists the whole catalogue (client-side search/paging); shoppers page through at most 100
    const maxLimit = role === 'admin' ? 1000 : 100;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), maxLimit);
    const skip = (Math.max(parseInt(page, 10) || 1, 1) - 1) * limit;

    if (role === 'merchant') {
  // Get merchant profile from user
  const merchant = await Merchant.findById(req.user._id);
  if (!merchant) {
    return res.status(400).json({ message: "Merchant profile not found" });
  }

  // Fetch merchant’s products
  const merchantProducts = await MerchantProduct.find({ merchantId: merchant._id })
    .populate({
      path: 'productId',
      populate: { path: 'category', select: 'name' }
    })
    .skip(skip)
    .limit(parseInt(limit))
    .lean();

  const products = merchantProducts.map(mp => ({
    ...mp.productId,
    myStock: mp.stock,
    price: mp.price,
    enabled: mp.enabled,
  }));

  return res.json({
    products,
    totalProducts: merchantProducts.length,
    totalPages: Math.ceil(merchantProducts.length / limit),
    currentPage: parseInt(page)
  });
} else {
      // ---- Admin / Customer flow (existing logic) ----
      const productFilter = {};
      if (category) productFilter.category = category;
      if (search) {
        productFilter.$or = [
          { name: { $regex: search, $options: 'i' } },
          { description: { $regex: search, $options: 'i' } },
          { 'specifications.brand': { $regex: search, $options: 'i' } },
          { 'specifications.grade': { $regex: search, $options: 'i' } },
          { tags: { $regex: search, $options: 'i' } }
        ];
      }
      
      // For customers and guests: only enabled products that an active merchant stocks
      // (with an area: a partner serving that area, and not marked unavailable there).
      // Filtered before paging so pages and counts match.
      const isShopper = role === 'customer' || role === 'guest';
      // Area-wise prices/availability for customers/guests; unknown or no area ⇒ citywide
      const areaId = isShopper ? await resolvePricingAreaId({ areaId: requestedAreaId }) : null;
      if (isShopper) {
        productFilter.enabled = true;
        const merchantIdsArray = merchantIds
          ? (Array.isArray(merchantIds) ? merchantIds : merchantIds.split(','))
          : null;
        productFilter._id = { $in: await availableProductIds({ areaId, merchantIds: merchantIdsArray }) };
      }

      // Apply price filtering
      if (minPrice || maxPrice) {
        productFilter.price = {};
        if (minPrice) productFilter.price.$gte = parseFloat(minPrice);
        if (maxPrice) productFilter.price.$lte = parseFloat(maxPrice);
      }

      // Dynamic sorting based on sortBy parameter
      let sortOptions = { createdAt: -1 }; // default sort
      if (req.query.sortBy) {
        switch (req.query.sortBy) {
          case 'name':
            sortOptions = { name: 1 };
            break;
          case 'price':
            sortOptions = { price: 1 };
            break;
          case 'createdAt':
          case 'latest':
            sortOptions = { createdAt: -1 };
            break;
          default:
            sortOptions = { createdAt: -1 };
        }
      }

      const products = await Product.find(productFilter)
        .populate('category', 'name')
        .sort(sortOptions)
        .skip(skip)
        .limit(parseInt(limit))
        .lean();
      const totalProducts = await Product.countDocuments(productFilter);

      // Get pricing calculator for centralized pricing logic
      const pricingCalculator = await getPricingCalculator();

      for (let i = 0; i < products.length; i++) {
        const product = products[i];
        if (role === 'admin' || role === 'customer' || role === 'guest') {
          // Use centralized stock calculation
          product.totalStock = await pricingCalculator.getTotalStock(product._id);

          // Price, size prices and bulk tiers on the basis customers pay (area + GST mode)
          if (isShopper) {
            products[i] = pricingCalculator.toDisplayProduct(product, { areaId, cityId });
          }
        }
      }

      return res.json({
        products,
        totalProducts,
        totalPages: Math.ceil(totalProducts / limit),
        currentPage: parseInt(page)
      });
    }

  } catch (error) {
    console.error('Get products error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});





// @route   GET /api/products/categories
// @desc    Get all product categories
// @access  Public
router.get('/categories', async (req, res) => {
  try {
    const categories = await Category.find().sort({ name: 1 });
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Master products for adding inventory
router.get('/master-products', verifyToken, async (req, res) => {
  try {
    const { category, search, page = 1, limit = 50 } = req.query;
    const skip = (page - 1) * limit;

    const filter = {};
    if (category) filter.category = category;
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { 'specifications.brand': { $regex: search, $options: 'i' } },
        { 'specifications.grade': { $regex: search, $options: 'i' } },
        { tags: { $regex: search, $options: 'i' } }
      ];
    }

    const products = await Product.find(filter)
      .select("_id name variants") // id + name + variants for merchant pricing
      .sort({ name: 1 })
      .skip(skip)
      .limit(parseInt(limit))
      .lean();

    res.json({
      products,
      totalProducts: await Product.countDocuments(filter),
    });
  } catch (error) {
    console.error("Get master products error:", error);
    res.status(500).json({ message: "Server error" });
  }
});


// @route   GET /api/products/:id
// @desc    Get product by ID
// @access  Public
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id)
      .populate('category', 'name');

    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    const role = req.user?.role || 'guest';

    const areaId = await resolvePricingAreaId({ areaId: req.query.areaId });

    // For customers and guests, verify that at least one active merchant has this product
    // (one serving their area when an area is given)
    if (role === 'customer' || role === 'guest') {
      if (!(await isProductAvailable(product._id))) {
        return res.status(404).json({ message: 'Product not available' });
      }
      if (areaId && !(await isProductAvailable(product._id, areaId))) {
        return res.status(404).json({ message: 'Not available in your area', notInArea: true });
      }
    }

    // Get pricing calculator for centralized pricing logic
    const pricingCalculator = await getPricingCalculator();

    // Calculate total stock and display price
    const totalStock = await pricingCalculator.getTotalStock(product._id);

    const productObj = product.toObject();

    // Enrich variants with real stock from MerchantProduct.variantPricing
    if (productObj.variants && productObj.variants.length > 0) {
      const merchantProducts = await MerchantProduct.find({
        productId: product._id,
        enabled: true
      });

      // Sum stock per variant label across all merchants. Only partner stock counts:
      // Product.variants[].stock is a catalogue field nobody can sell from.
      const variantStockMap = {};
      for (const mp of merchantProducts) {
        for (const vp of mp.variantPricing || []) {
          variantStockMap[vp.label] = (variantStockMap[vp.label] || 0) + Math.max(0, vp.stock || 0);
        }
      }

      productObj.variants = productObj.variants.map(v => ({
        ...v,
        stock: variantStockMap[v.label] || 0
      }));
    }

    const productWithStockAndPrice = {
      ...pricingCalculator.toDisplayProduct(productObj, { areaId }),
      totalStock
    };

    res.json(productWithStockAndPrice);
  } catch (error) {
    console.error('Get product error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   PUT /api/products/:id
// @desc    Update product
// @access  Private (Merchant or Admin)
router.put('/:id', [
  verifyToken,
  requireMerchantOrAdmin,
  body('name').optional().trim().isLength({ min: 2 }).withMessage('Product name must be at least 2 characters'),
  body('description').optional().trim().isLength({ min: 10 }).withMessage('Description must be at least 10 characters'),
  body('category')
    .optional()
    .custom((value) => {
      if (!value) return true;
      const val = typeof value === 'string' ? value.trim() : value.toString();
      if (!mongoose.Types.ObjectId.isValid(val)) {
        throw new Error('Invalid category ID');
      }
      return true;
    }),
  body('price').optional().isFloat({ min: 0 }).withMessage('Price must be a positive number'),
  body('unit').optional().isIn(['kg', 'ton', 'bag', 'piece', 'cubic-meter', 'sq-ft']).withMessage('Invalid unit'),
  body('enabled').optional().isBoolean().withMessage('Enabled must be a boolean'),
  ...bulkTierValidators,
  ...areaPricingValidators
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    // ----------------- Permission check -----------------
    if (req.user.role === 'merchant') {
      const merchant = await Merchant.findById(req.user._id);
      if (!merchant || product.merchantId?.toString() !== merchant._id.toString()) {
        return res.status(403).json({ message: 'Not authorized to update this product' });
      }
    }
    // Admin bypasses merchant check

    // ----------------- Update allowed fields -----------------
    // Stock is not a catalogue field: partners hold it (MerchantProduct)
    const allowedUpdates = [
      'name', 'description', 'category', 'price', 'mrp', 'unit',
      'enabled', 'images', 'specifications', 'tags',
      'gstRate', 'gstType', 'hsnCode', 'variants', 'bulkMode', 'bulkTiers', 'areaPricing'
    ];

    allowedUpdates.forEach(field => {
      if (req.body[field] !== undefined) {
        // Convert price to float if provided as string
        if (field === 'price') {
          product[field] = parseFloat(req.body[field]);
        } else {
          product[field] = req.body[field];
        }
      }
    });

    await product.save();

    res.json({
      message: 'Product updated successfully',
      product
    });
  } catch (error) {
    console.error('Update product error:', error);
    if (error.name === 'ValidationError') {
      const fields = Object.values(error.errors).map((e) => e.message).join('; ');
      return res.status(400).json({ message: fields });
    }
    res.status(500).json({ message: 'Server error' });
  }
});


// @route   PUT /api/products/:id/stock
// @desc    Update a merchant's price/stock for a product. Admins pass merchantId and may add the product to that merchant.
// @access  Private (Merchant self, or Admin for any merchant)
router.put('/:id/stock', [
  verifyToken,
  requireMerchantOrAdmin,
body('stock')
    .optional()
    .customSanitizer(value => {
      if (typeof value === 'string') return parseInt(value, 10);
      return value;
    })
    .isInt({ min: 0 }).withMessage('Stock must be a non-negative integer'),
 body('price')
    .optional()
    .customSanitizer(value => {
      if (typeof value === 'string') return parseFloat(value);
      return value;
    })
    .isFloat({ min: 0 }).withMessage('Price must be a positive number'),
  body('enabled').optional({ nullable: true }).toBoolean().isBoolean().withMessage('Enabled must be true or false')
], async (req, res) => {
  try {

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { stock, price, enabled, variantPricing } = req.body;

    const merchantId = req.user.role === 'admin' ? (req.body.merchantId || req.query.merchantId) : req.user._id;
    if (!merchantId) return res.status(400).json({ message: "merchantId is required" });
    const merchant = await Merchant.findById(merchantId);
    if (!merchant) return res.status(400).json({ message: "Merchant profile not found" });

    const product = await Product.findById(req.params.id).select('variants').lean();
    if (!product) return res.status(404).json({ message: "Product not found" });
    const checked = checkMerchantPricing(product, { price, stock, variantPricing });
    if (checked.error) return res.status(400).json({ message: checked.error });

    let merchantProduct = await MerchantProduct.findOne({
      merchantId: merchant._id,
      productId: req.params.id
    });
    if (!merchantProduct && req.user.role === 'admin') {
      merchantProduct = new MerchantProduct({ merchantId: merchant._id, productId: req.params.id });
    }
    if (!merchantProduct) return res.status(404).json({ message: "Merchant product not found" });

    // Update only fields provided
    if (checked.variantPricing !== undefined) merchantProduct.variantPricing = checked.variantPricing;
    if (stock !== undefined) merchantProduct.stock = stock;
    if (price !== undefined) merchantProduct.price = price;
    if (enabled !== undefined) merchantProduct.enabled = enabled;

    await merchantProduct.save();

    res.json({
      message: "Product updated successfully",
      merchantProduct
    });
  } catch (error) {
    console.error('Update product error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors).map((e) => e.message).join('; ') });
    }
    res.status(500).json({ message: 'Server error' });
  }
});





// @route   PUT /api/products/:id/enable
// @desc    Enable/disable product
// @access  Private (Merchant or Admin)
router.put('/:id/enable', [
  verifyToken,
  requireMerchantOrAdmin,
  body('enabled').isBoolean().withMessage('Enabled must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Catalogue products belong to the admin; partners switch their own listing via PUT /:id/stock {enabled}
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized to update this product' });
    }

    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    product.enabled = req.body.enabled;
    await product.save();

    res.json({
      message: `Product ${req.body.enabled ? 'enabled' : 'disabled'} successfully`,
      product
    });
  } catch (error) {
    console.error('Toggle product enable error:', error);
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: Object.values(error.errors).map((e) => e.message).join('; ') });
    }
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   DELETE /api/products/:id
// @desc    Delete product
// @access  Private (Merchant or Admin)
router.delete('/:id', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized to delete this product' });
    }

    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Product not found' });
    }

    await Product.findByIdAndDelete(req.params.id);
    // Partner listings of a deleted product can never be sold; orders keep their own item snapshot
    await MerchantProduct.deleteMany({ productId: product._id });

    res.json({ message: 'Product deleted successfully' });
  } catch (error) {
    console.error('Delete product error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/products/merchant/my
// @desc    Get current merchant's products
// @access  Private (Merchant only)
router.get('/merchant/my', [verifyToken, requireMerchantOrAdmin], async (req, res) => {
  try {
    let merchantId = req.query.merchantId;

    if (req.user.role === 'merchant') {
      const merchant = await Merchant.findById(req.user._id);
      if (!merchant) {
        return res.status(400).json({ message: 'Merchant profile not found' });
      }
      merchantId = merchant._id;
    }

    const { page = 1, limit = 10, enabled } = req.query;
    
    const filter = { merchantId };
    if (enabled !== undefined) filter.enabled = enabled === 'true';

    const merchantProducts = await MerchantProduct.find(filter)
      .populate({
        path: 'productId',
        populate: { path: 'category' }
      })
      .sort({ createdAt: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .exec();

    const total = await MerchantProduct.countDocuments(filter);

    // Transform data to match expected frontend format, filtering out null products
    const products = merchantProducts
      .filter(mp => mp.productId) // Filter out entries where productId is null
      .map(mp => ({
        _id: mp.productId._id,
        name: mp.productId.name,
        description: mp.productId.description,
        category: mp.productId.category,
        images: mp.productId.images,
        specifications: mp.productId.specifications,
        tags: mp.productId.tags,
        unit: mp.productId.unit,
        variants: mp.productId.variants || [],       // master product variant definitions
        sellingPrice: mp.productId.price, // admin selling price (products without sizes)
        price: mp.price,
        myStock: mp.stock,
        variantPricing: mp.variantPricing || [],     // merchant's per-variant pricing
        enabled: mp.enabled,
        merchantProductId: mp._id
      }));

    res.json({
      products,
      totalPages: Math.ceil(total / limit),
      currentPage: parseInt(page),
      total
    });
  } catch (error) {
    console.error('Get merchant products error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});



// Add new category
router.post("/categories", [verifyToken, requireAdmin], async (req, res) => {
  try {
    const { name, description } = req.body;
    const category = new Category({ name, description });
    await category.save();
    res.status(201).json(category);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
