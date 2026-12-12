const express = require('express');
const { body, validationResult } = require('express-validator');
const AppSettings = require('../models/AppSettings');
const { verifyToken, requireAdmin } = require('../middleware/auth');
const { getPricingCalculator } = require('../utils/pricingUtils');
const Area = require('../models/Area');
const Merchant = require('../models/Merchant');

const router = express.Router();

const BASE_SERVED_AREAS = ['Kadru', 'Harmu', 'Ashok Nagar', 'Doranda'];
const SERVED_AREAS_TTL_MS = 60 * 1000;
let servedAreasCache = { at: 0, value: null };

/** Base areas first, then every area with an approved/active, non-waitlisted partner (zone, displayOrder). */
async function computeServedAreas() {
  const areaIds = await Merchant.distinct('areaId', {
    areaId: { $ne: null },
    activeStatus: { $in: ['approved', 'active'] },
    isActive: true,
    waitlist: { $ne: true }
  });
  const areas = areaIds.length
    ? Area.sortAreas(await Area.find({ _id: { $in: areaIds } }).select('name zone displayOrder').sort({ displayOrder: 1, name: 1 }).lean())
    : [];
  return [...new Set([...BASE_SERVED_AREAS, ...areas.map((a) => a.name)])];
}

async function getServedAreas() {
  if (process.env.NODE_ENV === 'test') return computeServedAreas();
  if (servedAreasCache.value && Date.now() - servedAreasCache.at < SERVED_AREAS_TTL_MS) return servedAreasCache.value;
  servedAreasCache = { at: Date.now(), value: await computeServedAreas() };
  return servedAreasCache.value;
}

/**
 * GET /api/settings/public
 * No auth — returns ONLY public display fields from AppSettings, nothing else.
 */
router.get('/public', async (req, res) => {
  try {
    const [settings, servedAreas] = await Promise.all([
      AppSettings.findOne().select('bulkOrderPhone serviceAreasNote minimumOrderValue callOrderPhone').lean(),
      getServedAreas()
    ]);
    res.json({
      bulkOrderPhone: settings?.bulkOrderPhone || '',
      serviceAreasNote: settings?.serviceAreasNote || '',
      minimumOrderValue: settings?.minimumOrderValue ?? 0,
      callOrderPhone: settings?.callOrderPhone || '',
      servedAreas
    });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * GET /api/settings
 * Get current app settings
 */
router.get('/', verifyToken, async (req, res) => {
  try {
    const settings = await AppSettings.getSettings();
    
    // For non-admin users, only return limited settings
    if (req.user.role !== 'admin') {
      return res.json({
        taxRate: settings.taxRate,
        deliveryConfig: settings.deliveryConfig,
        minimumOrderValue: settings.minimumOrderValue,
        priceDisplayMode: settings.priceDisplayMode,
        gstMode: settings.gstMode,
        applyGSTOnPlatformFee: settings.applyGSTOnPlatformFee
      });
    }
    
    res.json(settings);
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * PUT /api/settings
 * Update app settings (Admin only)
 */
router.put('/', [
  verifyToken,
  requireAdmin,
  body('taxRate').optional().isFloat({ min: 0, max: 1 }).withMessage('Tax rate must be between 0 and 1'),
  body('deliveryConfig.type').optional().isIn(['fixed', 'threshold', 'distance', 'weight']).withMessage('Invalid delivery type'),
  body('deliveryConfig.fixedCharge').optional().isFloat({ min: 0 }).withMessage('Fixed charge must be positive'),
  body('deliveryConfig.freeDeliveryThreshold').optional().isFloat({ min: 0 }).withMessage('Free delivery threshold must be positive'),
  body('deliveryConfig.chargeForBelowThreshold').optional().isFloat({ min: 0 }).withMessage('Below threshold charge must be positive'),
  body('priceDisplayMode').optional().isIn(['admin', 'merchant', 'lowest']).withMessage('Invalid price display mode'),
  body('gstDisplayMode').optional().isIn(['inclusive', 'exclusive', 'no-display']).withMessage('Invalid GST display mode'),
  body('stockValidationMode').optional().isIn(['admin', 'merchant']).withMessage('Invalid stock validation mode'),
  body('minimumOrderValue').optional().isFloat({ min: 0 }).withMessage('Minimum order value must be positive'),
  // New GST split settings
  body('gstMode').optional().isIn(['no-gst', 'inclusive', 'exclusive']).withMessage('Invalid GST mode'),
  body('splitGSTEnabled').optional().isBoolean().withMessage('splitGSTEnabled must be boolean'),
  body('deliveryFeeSplit.merchantPercent').optional().isInt({ min: 0, max: 100 }).withMessage('Merchant delivery percent must be 0-100'),
  body('deliveryFeeSplit.platformPercent').optional().isInt({ min: 0, max: 100 }).withMessage('Platform delivery percent must be 0-100'),
  body('applyGSTOnPlatformFee').optional().isBoolean().withMessage('applyGSTOnPlatformFee must be boolean'),
  body('bulkOrderPhone').optional().isString().trim().withMessage('bulkOrderPhone must be a string'),
  body('callOrderPhone').optional().isString().trim().withMessage('callOrderPhone must be a string'),
  body('serviceAreasNote').optional().isString().trim().isLength({ max: 200 }).withMessage('serviceAreasNote must be a string of max 200 chars'),
  body('appLinkUrl').optional({ checkFalsy: true }).isURL({ protocols: ['http', 'https'], require_protocol: true }).withMessage('App link must be a full URL starting with https://'),
  body('whatsappBills.enabled').optional().isBoolean().withMessage('enabled must be true/false'),
  body('whatsappBills.traderName').optional().isString().trim().isLength({ min: 2, max: 60 }).withMessage('Trader name must be 2–60 characters'),
  body('whatsappBills.template').optional().matches(/^[a-z0-9_]{1,512}$/).withMessage('Template name uses lowercase letters, numbers and _ only'),
  body('whatsappBills.contactPhone').optional({ checkFalsy: true }).matches(/^\+?[\d\s-]{10,16}$/).withMessage('Contact number: 10-digit mobile, optionally with +91'),
  body('whatsappBills.language').optional().matches(/^[a-z]{2}(_[A-Z]{2})?$/).withMessage('Language code like en or en_US'),
  body('whatsappChat.autoReplyEnabled').optional().isBoolean().withMessage('autoReplyEnabled must be true/false'),
  body('whatsappChat.autoReplyText').optional().isString().trim().isLength({ min: 2, max: 1000 }).withMessage('Auto-reply text must be 2–1000 characters'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Additional validation: delivery split percentages must sum to 100
    if (req.body.deliveryFeeSplit) {
      const merchantPercent = req.body.deliveryFeeSplit.merchantPercent || 0;
      const platformPercent = req.body.deliveryFeeSplit.platformPercent || 0;
      if (merchantPercent + platformPercent !== 100) {
        return res.status(400).json({
          message: 'Delivery fee split percentages must sum to 100%',
          errors: [{ msg: 'merchantPercent + platformPercent must equal 100' }]
        });
      }
    }

    const settings = await AppSettings.updateSettings(req.body, req.user._id);
    res.json({ message: 'Settings updated successfully', settings });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * POST /api/settings/calculate-pricing
 * Calculate pricing for given items (for preview)
 */
router.post('/calculate-pricing', [
  verifyToken,
  body('items').isArray({ min: 1 }).withMessage('Items array is required'),
  body('items.*.price').isFloat({ min: 0 }).withMessage('Price must be positive'),
  body('items.*.quantity').isInt({ min: 1 }).withMessage('Quantity must be positive'),
  body('items.*.gstRate').optional().isInt({ min: 0, max: 100 }).withMessage('GST rate must be between 0 and 100'),
  body('items.*.gstType').optional().isIn(['inclusive', 'exclusive', 'no-gst']).withMessage('Invalid GST type'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { items, customerData } = req.body;
    const pricingCalculator = await getPricingCalculator();

    const totals = pricingCalculator.calculateOrderTotals(items, customerData);
    console.log("PRICING DESC",totals);
    res.json(totals);
  } catch (error) {
    console.error('Calculate pricing error:', error);
    res.status(400).json({ message: error.message || 'Calculation error' });
  }
});

/**
 * GET /api/settings/delivery-preview
 * Preview delivery charges for different order values
 */
router.get('/delivery-preview', verifyToken, async (req, res) => {
  try {
    const pricingCalculator = await getPricingCalculator();
    const orderValues = [100, 250, 500, 750, 1000, 1500, 2000];
    
    const preview = orderValues.map(value => ({
      orderValue: value,
      deliveryCharges: pricingCalculator.calculateDeliveryCharges(value),
      tax: pricingCalculator.calculateTax(value),
      total: value + pricingCalculator.calculateDeliveryCharges(value) + pricingCalculator.calculateTax(value)
    }));
    
    res.json({
      deliveryConfig: pricingCalculator.settings.deliveryConfig,
      taxRate: pricingCalculator.settings.taxRate,
      preview
    });
  } catch (error) {
    console.error('Delivery preview error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;