const express = require('express');
const { body, validationResult } = require('express-validator');
const Merchant = require('../models/Merchant');
const User = require('../models/User');
const { verifyToken, requireAdmin, requireMerchant, requireApprovedMerchant, optionalAuth } = require('../middleware/auth');
const Product = require('../models/Product');
const MerchantProduct = require('../models/MerchantProduct');
const AppSettings = require('../models/AppSettings');
const { findNearbyMerchants, getCityQuery } = require('../utils/locationUtils');
const mongoose = require('mongoose');
const Area = require('../models/Area');

// Optional Ranchi area + material groups on partner updates ('' / null clears the area)
const areaSeatValidators = [
  body('areaId').optional({ values: 'null' })
    .custom((value) => value === '' || mongoose.Types.ObjectId.isValid(value)).withMessage('Invalid area'),
  body('materialGroups').optional().isArray().withMessage('Material groups must be a list'),
  body('materialGroups.*').isIn(Merchant.MATERIAL_GROUPS).withMessage('Unknown material group'),
];

/**
 * Apply areaId/materialGroups from a request body. A pending partner's waitlist flag is recomputed
 * when either changes. Returns an error message for an unknown area (nothing applied), else null.
 */
async function applyAreaSeat(merchant, { areaId, materialGroups }) {
  if (areaId) {
    if (!(await Area.exists({ _id: areaId }))) return 'Unknown area';
    merchant.areaId = areaId;
  } else if (areaId !== undefined) {
    merchant.areaId = undefined;
  }
  if (materialGroups !== undefined) merchant.materialGroups = [...new Set(materialGroups)];
  if ((areaId !== undefined || materialGroups !== undefined) && merchant.activeStatus === 'pending') {
    await merchant.refreshAreaWaitlist();
  }
  return null;
}

const router = express.Router();

// Never sent to anyone; admins additionally see contact/KYC/push fields.
const SECRET_FIELDS = '-password -refreshToken -otp -otpExpiry';
const PUBLIC_FIELDS = `${SECRET_FIELDS} -email -documents -deviceTokens -notificationSettings`;
const merchantFieldsFor = (req) => (req.user?.role === 'admin' ? SECRET_FIELDS : PUBLIC_FIELDS);

// @route   POST /api/merchants/onboard
// @desc    Onboard a new merchant (legacy route - prefer /api/auth/register-merchant)
// @access  Private (Admin only)
router.post('/onboard', [
  verifyToken,
  requireAdmin,
  body('name').trim().isLength({ min: 2 }).withMessage('Contact name must be at least 2 characters'),
  body('businessName').trim().isLength({ min: 2 }).withMessage('Business name must be at least 2 characters'),
  body('phone').trim().notEmpty().withMessage('Phone number is required'),
  body('email').optional().isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('area').trim().notEmpty().withMessage('Area is required'),
  body('address').trim().notEmpty().withMessage('Address is required'),
  body('businessType').trim().notEmpty().withMessage('Business type is required'),
  body('documents.gstNumber').optional().trim(),
  body('documents.panNumber').optional().trim(),
  body('documents.businessLicense').optional().trim()
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const {
      name,
      businessName,
      phone,
      email,
      area,
      address,
      city,
      state,
      pincode,
      businessType,
      documents,
      latitude,
      longitude
    } = req.body;

    // Check if merchant already exists with this phone
    const existingMerchant = await Merchant.findOne({ phone });
    if (existingMerchant) {
      return res.status(400).json({ message: 'Merchant already exists with this phone number' });
    }

    // Create new merchant using unified schema
    const merchant = new Merchant({
      name,
      businessName,
      contactPersonName: name,
      phone,
      email: email || undefined,
      password: 'temp123456',
      role: 'merchant',
      isPhoneVerified: true,
      area,
      address,
      city: city || '',
      state: state || '',
      pincode: pincode || '',
      businessType,
      documents: documents || {},
      location: {
        type: 'Point',
        coordinates: [longitude || 0, latitude || 0]
      },
      activeStatus: 'approved' // Admin is directly onboarding, so approve
    });

    await merchant.save();

    res.status(201).json({
      message: 'Merchant onboarded successfully',
      merchant
    });
  } catch (error) {
    console.error('Merchant onboarding error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/merchants/available-cities
// @desc    Get list of unique cities where approved merchants are available
// @access  Public
router.get('/available-cities', async (req, res) => {
  try {
    // Get distinct cities from approved merchants
    const cities = await Merchant.aggregate([
      {
        $match: {
          activeStatus: 'approved',
          'availability.isActive': true,
          city: { $exists: true, $ne: '' }
        }
      },
      {
        $group: {
          _id: {
            city: { $toLower: '$city' },
            state: { $toLower: '$state' }
          },
          cityName: { $first: '$city' },
          stateName: { $first: '$state' },
          merchantCount: { $sum: 1 }
        }
      },
      {
        $project: {
          _id: 0,
          city: '$cityName',
          state: '$stateName',
          merchantCount: 1
        }
      },
      {
        $sort: { merchantCount: -1, city: 1 }
      }
    ]);

    res.json({
      success: true,
      cities,
      count: cities.length
    });
  } catch (error) {
    console.error('Get available cities error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST /api/merchants/nearby
// @desc    Get merchants near a given address with smart fallbacks
// @access  Public
router.post('/nearby', [
  body('addressId').optional().isMongoId().withMessage('Invalid address ID'),
  body('coordinates.latitude').optional().isFloat({ min: -90, max: 90 }).withMessage('Invalid latitude'),
  body('coordinates.longitude').optional().isFloat({ min: -180, max: 180 }).withMessage('Invalid longitude'),
  body('city').trim().notEmpty().withMessage('City is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { addressId, coordinates, city, state, area, pincode } = req.body;

    // If addressId provided, fetch the full address
    let address;
    if (addressId) {
      const Address = require('../models/Address');
      address = await Address.findById(addressId);
      if (!address) {
        return res.status(404).json({ message: 'Address not found' });
      }
    } else {
      // Use provided coordinates and location data
      // Coordinates are now OPTIONAL - will fall back to city-wide search
      address = {
        coordinates: coordinates || {}, // Can be empty
        city,
        state: state || '',
        area: area || '',
        pincode: pincode || ''
      };
    }

    // Get app settings
    const settings = await AppSettings.getSettings();

    // Find nearby merchants with smart fallbacks
    const merchants = await findNearbyMerchants(address, settings, Merchant);

    const hasCoordinates = address.coordinates && address.coordinates.latitude && address.coordinates.longitude;
    const nearbyCount = merchants.filter(m => m.isNearby).length;

    res.json({
      merchants,
      count: merchants.length,
      searchRadius: hasCoordinates ? settings.deliveryConfig.maxDeliveryRadius : 'city-wide',
      fallbackApplied: hasCoordinates && nearbyCount < settings.deliveryConfig.minimumMerchantsBeforeExpand,
      searchType: hasCoordinates ? 'radius-based' : 'city-wide',
      nearbyCount: nearbyCount,
      cityWideCount: merchants.length - nearbyCount
    });
  } catch (error) {
    console.error('Get nearby merchants error:', error);
    res.status(500).json({ message: error.message || 'Server error' });
  }
});

// @route   GET /api/merchants
// @desc    Get all merchants with filtering (admin) or public filtered by city
// @access  Private (Admin only) OR Public (when filtering by city with activeStatus=approved)
router.get('/', optionalAuth, async (req, res) => {
  try {
    const { area, status, city, state, activeStatus, page = 1, limit = 100 } = req.query;

    // If requesting city-specific approved merchants, allow public access
    const isPublicCityQuery = city && (activeStatus === 'approved' || (!activeStatus && !status));

    // Anything beyond the public approved-by-city listing is admin-only.
    if (!isPublicCityQuery && req.user?.role !== 'admin') {
      return res.status(req.user ? 403 : 401).json({ message: 'Access denied. Admin only.' });
    }

    const filter = {};
    if (area) filter.area = { $regex: area, $options: 'i' };
    if (req.query.areaId && mongoose.Types.ObjectId.isValid(req.query.areaId)) filter.areaId = req.query.areaId;
    if (city) filter.city = getCityQuery(city);
    if (state) filter.state = { $regex: new RegExp(`^${state}$`, 'i') };
    if (status) filter.activeStatus = status;
    if (activeStatus) filter.activeStatus = activeStatus;

    // Default to approved for public queries
    if (isPublicCityQuery && !filter.activeStatus) {
      filter.activeStatus = 'approved';
    }

    const merchants = await Merchant.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit * 1)
      .skip((page - 1) * limit)
      .select(merchantFieldsFor(req))
      .exec();

    const total = await Merchant.countDocuments(filter);

    res.json({
      merchants,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      total
    });
  } catch (error) {
    console.error('Get merchants error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/merchants/area/:area
// @desc    Get merchants by area (public)
// @access  Public
router.get('/area/:area', optionalAuth, async (req, res) => {
  try {
    const { area } = req.params;
    
    const merchants = await Merchant.find({
      area: { $regex: area, $options: 'i' },
      activeStatus: 'approved'
    }).select(merchantFieldsFor(req));

    res.json({ merchants });
  } catch (error) {
    console.error('Get merchants by area error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/merchants/:id
// @desc    Get merchant by ID
// @access  Private
router.get('/:id', verifyToken, async (req, res) => {
  try {
    const merchant = await Merchant.findById(req.params.id);

    if (!merchant) {
      return res.status(404).json({ message: 'Merchant not found' });
    }

    res.json({ merchant });
  } catch (error) {
    console.error('Get merchant error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   PUT /api/merchants/:id/status
// @desc    Update merchant status
// @access  Private (Admin only)
router.put('/:id/status', [
  verifyToken,
  requireAdmin,
  body('activeStatus').isIn(['pending', 'approved', 'rejected', 'suspended']).withMessage('Invalid status')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { activeStatus } = req.body;
    const { id } = req.params;

    const merchant = await Merchant.findById(id);
    if (!merchant) {
      return res.status(404).json({ message: 'Merchant not found' });
    }

    merchant.activeStatus = activeStatus;
    await merchant.save();

    res.json({
      message: 'Merchant status updated successfully',
      merchant
    });
  } catch (error) {
    console.error('Update merchant status error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   PUT /api/merchants/profile
// @desc    Update merchant profile (merchant only)
// @access  Private (Merchant only)
router.put('/profile', [
  verifyToken,
  requireMerchant,
  body('name').optional().trim().isLength({ min: 2 }).withMessage('Name must be at least 2 characters'),
  body('phone').optional().trim().notEmpty().withMessage('Phone number cannot be empty'),
  body('email').optional().isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('address').optional().trim().notEmpty().withMessage('Address cannot be empty'),
  body('businessType').optional().trim().notEmpty().withMessage('Business type cannot be empty'),
  ...areaSeatValidators
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const merchant = await Merchant.findById(req.user._id);
    if (!merchant) {
      return res.status(404).json({ message: 'Merchant profile not found' });
    }

    // Update allowed fields
    const allowedUpdates = ['name', 'phone', 'email', 'address', 'businessType', 'businessName'];
    allowedUpdates.forEach(field => {
      if (req.body[field] !== undefined) {
        merchant[field] = req.body[field];
      }
    });

    const areaError = await applyAreaSeat(merchant, req.body);
    if (areaError) return res.status(400).json({ message: areaError });

    await merchant.save();

    res.json({
      message: 'Profile updated successfully',
      merchant
    });
  } catch (error) {
    console.error('Update merchant profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/merchants/profile/me
// @desc    Get current merchant profile
// @access  Private (Merchant only)
router.get('/profile/me', [verifyToken, requireMerchant], async (req, res) => {
  try {
    const merchant = await Merchant.findById(req.user._id);

    if (!merchant) {
      return res.status(404).json({ message: 'Merchant profile not found' });
    }

    res.json({ merchant });
  } catch (error) {
    console.error('Get merchant profile error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/product/:productId', async (req, res) => {
  try {
    const { productId } = req.params;

    // Ensure it's a valid ObjectId
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ message: 'Invalid product ID' });
    }

    // Find all merchants selling this product through MerchantProduct junction table
    const merchantProducts = await MerchantProduct.find({ productId })
      .populate('merchantId', 'businessName contact area activeStatus')
      .exec();

    // Filter for only approved merchants
    const merchants = merchantProducts
      .filter(mp => mp.merchantId && mp.merchantId.activeStatus === 'approved')
      .map(mp => mp.merchantId);

    res.json(merchants);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   PUT /api/merchants/:id
// @desc    Update a merchant's location fields (admin only). Lets admins fix the
//          auto-geocoded area/city/state so the right city shows in the header dropdown.
// @access  Private (Admin only)
// NOTE: must stay below PUT /profile so it doesn't shadow that route.
router.put('/:id', [
  verifyToken,
  requireAdmin,
  body('area').optional().trim(),
  body('city').optional().trim(),
  body('state').optional().trim(),
  body('address').optional().trim(),
  body('pincode').optional().trim(),
  body('waitlist').optional().isBoolean().withMessage('Waitlist must be true or false').toBoolean(),
  ...areaSeatValidators
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const merchant = await Merchant.findById(req.params.id);
    if (!merchant) {
      return res.status(404).json({ message: 'Merchant not found' });
    }

    // Location fields + area seat; city normalization runs in the pre-save hook.
    const allowedUpdates = ['area', 'city', 'state', 'address', 'pincode'];
    allowedUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        merchant[field] = req.body[field];
      }
    });
    const areaError = await applyAreaSeat(merchant, req.body);
    if (areaError) return res.status(400).json({ message: areaError });
    // Admin decides waitlisted partners
    if (req.body.waitlist !== undefined) merchant.waitlist = req.body.waitlist;

    await merchant.save();

    res.json({
      message: 'Merchant updated successfully',
      merchant
    });
  } catch (error) {
    console.error('Update merchant (admin) error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
