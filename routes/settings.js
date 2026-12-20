const express = require('express');
const { body, validationResult } = require('express-validator');
const AppSettings = require('../models/AppSettings');
const { verifyToken, requireAdmin } = require('../middleware/auth');
const { getPricingCalculator } = require('../utils/pricingUtils');
const Area = require('../models/Area');
const Merchant = require('../models/Merchant');
const { GST_STATES } = require('../utils/gstStates');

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
      AppSettings.findOne().select('bulkOrderPhone serviceAreasNote minimumOrderValue callOrderPhone invoiceInfo gstMode gstDisplayMode').lean(),
      getServedAreas()
    ]);
    res.json({
      bulkOrderPhone: settings?.bulkOrderPhone || '',
      serviceAreasNote: settings?.serviceAreasNote || '',
      minimumOrderValue: settings?.minimumOrderValue ?? 0,
      callOrderPhone: settings?.callOrderPhone || '',
      gstMode: settings?.gstMode || 'no-gst',
      gstDisplayMode: settings?.gstDisplayMode || 'exclusive',
      invoiceInfo: {
        legalName: settings?.invoiceInfo?.legalName || 'Chardeevari',
        address: settings?.invoiceInfo?.address || '',
        gstin: settings?.invoiceInfo?.gstin || '',
        stateCode: settings?.invoiceInfo?.stateCode || '20',
        stateName: settings?.invoiceInfo?.stateName || 'Jharkhand',
        phone: settings?.invoiceInfo?.phone || ''
      },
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
    
    // For non-admin users, only return limited settings (never commission rules or margins);
    // the platform's UPI payee is for partners paying their dues only
    if (req.user.role !== 'admin') {
      return res.json({
        deliveryConfig: settings.deliveryConfig,
        minimumOrderValue: settings.minimumOrderValue,
        gstMode: settings.gstMode,
        gstDisplayMode: settings.gstDisplayMode,
        applyGSTOnPlatformFee: settings.applyGSTOnPlatformFee,
        ...(req.user.role === 'merchant' ? { settlementUpi: settings.settlementUpi } : {})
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
  // Nested settings must be objects (a scalar would replace the whole group)
  ...['deliveryConfig', 'deliveryConfig.deliveryHours', 'deliveryFeeSplit', 'whatsappBills', 'whatsappChat', 'invoiceInfo', 'settlementUpi']
    .map(path => body(path).optional().isObject().withMessage(`${path} must be an object`)),
  ...['perKmRate', 'baseDistance', 'perKgRate', 'freeWeightLimit', 'maxDeliveryRadius', 'maxExpandedRadius']
    .map(field => body(`deliveryConfig.${field}`).optional().isFloat({ min: 0 }).withMessage(`${field} must be 0 or more`)),
  body('deliveryConfig.minimumMerchantsBeforeExpand').optional().isInt({ min: 0 }).withMessage('minimumMerchantsBeforeExpand must be a whole number, 0 or more'),
  body('deliveryConfig.fallbackStrategy').optional().isIn(['expand', 'city-wide', 'none']).withMessage('fallbackStrategy must be expand, city-wide or none'),
  body('deliveryConfig.enablePincodeGrouping').optional().isBoolean().withMessage('enablePincodeGrouping must be true/false'),
  body('deliveryConfig.deliveryHours.startHour').optional().isInt({ min: 0, max: 23 }).withMessage('Delivery start hour must be 0–23'),
  body('deliveryConfig.deliveryHours.endHour').optional().isInt({ min: 1, max: 24 }).withMessage('Delivery end hour must be 1–24')
    .custom((end, { req }) => {
      const start = req.body.deliveryConfig?.deliveryHours?.startHour;
      if (start !== undefined && Number(end) <= Number(start)) throw new Error('Delivery end hour must be after the start hour');
      return true;
    }),
  body('deliveryConfig.type').optional().isIn(['fixed', 'threshold', 'distance', 'weight']).withMessage('Invalid delivery type'),
  body('deliveryConfig.fixedCharge').optional().isFloat({ min: 0 }).withMessage('Fixed charge must be positive'),
  body('deliveryConfig.freeDeliveryThreshold').optional().isFloat({ min: 0 }).withMessage('Free delivery threshold must be positive'),
  body('deliveryConfig.chargeForBelowThreshold').optional().isFloat({ min: 0 }).withMessage('Below threshold charge must be positive'),
  body('gstDisplayMode').optional().isIn(['inclusive', 'exclusive', 'no-display']).withMessage('Invalid GST display mode'),
  body('stockValidationMode').optional().isIn(['admin', 'merchant']).withMessage('Invalid stock validation mode'),
  body('minimumOrderValue').optional().isFloat({ min: 0 }).withMessage('Minimum order value must be positive'),
  body('platformFeeRate').optional().isFloat({ min: 0, max: 0.1 }).withMessage('Platform fee rate must be between 0 and 0.1 (10%)'),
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
  // Commission (pilot model) and billing
  body('commissionModel').optional().isIn(['markup', 'pilot']).withMessage('Commission model must be markup or pilot'),
  body('commissionRules').optional().isArray({ max: 100 }).withMessage('commissionRules must be a list of at most 100 rules').bail()
    .custom((rules) => {
      if (!rules.every(r => r && typeof r === 'object' && !Array.isArray(r))) throw new Error('Every commission rule must be an object');
      const names = rules.map(r => String(r.category || '').trim().toLowerCase());
      if (new Set(names).size !== names.length) throw new Error('Each category can have only one commission rule');
      return true;
    }),
  body('commissionRules.*.category').isString().trim().notEmpty().withMessage('Every commission rule needs a category'),
  body('commissionRules.*.type').isIn(['perUnit', 'percent']).withMessage('Commission rule type must be perUnit or percent'),
  body('commissionRules.*.value').isFloat({ min: 0 }).withMessage('Commission value must be 0 or more').toFloat()
    .custom((value, { req, path }) => {
      const idx = Number(path.match(/\[(\d+)\]/)[1]);
      if (req.body.commissionRules[idx]?.type === 'percent' && value > 100) throw new Error('Commission percent must be at most 100');
      return true;
    }),
  body('freeOrdersPerMerchant').optional().isInt({ min: 0, max: 100000 }).withMessage('Free orders per partner must be a whole number, 0 or more').toInt(),
  body('invoiceInfo.legalName').optional().isString().trim().isLength({ max: 120 }).withMessage('Legal name: max 120 characters'),
  body('invoiceInfo.address').optional().isString().trim().isLength({ max: 300 }).withMessage('Address: max 300 characters'),
  body('invoiceInfo.gstin').optional().isString().trim().toUpperCase()
    .matches(/^$|^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/).withMessage('GSTIN must be blank or a valid 15-character GSTIN')
    .custom(gstin => !gstin || GST_STATES[gstin.slice(0, 2)] !== undefined).withMessage('GSTIN starts with an unknown state code'),
  body('invoiceInfo.stateCode').optional().isString().trim().matches(/^$|^\d{2}$/).withMessage('State code is 2 digits'),
  body('invoiceInfo.stateName').optional().isString().trim().isLength({ max: 60 }).withMessage('State name: max 60 characters'),
  body('invoiceInfo.phone').optional().isString().trim().isLength({ max: 20 }).withMessage('Phone: max 20 characters'),
  body('settlementUpi.upiId').optional().isString().trim().matches(/^$|^[\w.\-]{2,256}@[a-zA-Z]{2,64}$/).withMessage('UPI ID like name@bank'),
  body('settlementUpi.payeeName').optional().isString().trim().isLength({ max: 100 }).withMessage('Payee name: max 100 characters'),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      const list = errors.array();
      return res.status(400).json({ message: list[0].msg, errors: list });
    }

    // Delivery split percentages (after merging with the stored ones) must sum to 100
    if (req.body.deliveryFeeSplit) {
      const current = (await AppSettings.getSettings()).deliveryFeeSplit || {};
      const merchantPercent = Number(req.body.deliveryFeeSplit.merchantPercent ?? current.merchantPercent ?? 0);
      const platformPercent = Number(req.body.deliveryFeeSplit.platformPercent ?? current.platformPercent ?? 0);
      if (merchantPercent + platformPercent !== 100) {
        return res.status(400).json({
          message: 'Delivery fee split percentages must sum to 100%',
          errors: [{ msg: 'merchantPercent + platformPercent must equal 100' }]
        });
      }
    }

    // A GSTIN fixes the seller's state
    if (req.body.invoiceInfo?.gstin) {
      req.body.invoiceInfo.stateCode = req.body.invoiceInfo.gstin.slice(0, 2);
      req.body.invoiceInfo.stateName = GST_STATES[req.body.invoiceInfo.stateCode];
    }

    const settings = await AppSettings.updateSettings(req.body, req.user._id);
    res.json({ message: 'Settings updated successfully', settings });
  } catch (error) {
    // Model rules (ranges, split = 100 %) and bad values → 400 with the rule's own message
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      const messages = error.errors
        ? Object.values(error.errors).map(e => (e.name === 'CastError' ? `${e.path} has an invalid value` : e.message))
        : [`${error.path} has an invalid value`];
      return res.status(400).json({ message: messages[0], errors: messages.map(msg => ({ msg })) });
    }
    console.error('Update settings error:', error);
    res.status(500).json({ message: 'Server error' });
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
    
    // orderValue = what the customer pays for the goods (GST included when charged) — the free-delivery base
    const preview = orderValues.map(value => {
      const deliveryCharges = pricingCalculator.calculateDeliveryCharges(value);
      return { orderValue: value, deliveryCharges, total: value + deliveryCharges };
    });

    res.json({
      deliveryConfig: pricingCalculator.settings.deliveryConfig,
      preview
    });
  } catch (error) {
    console.error('Delivery preview error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;