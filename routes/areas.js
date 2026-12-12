const express = require('express');
const mongoose = require('mongoose');
const { body, validationResult } = require('express-validator');
const Area = require('../models/Area');
const Merchant = require('../models/Merchant');
const { verifyToken, requireAdmin } = require('../middleware/auth');

const router = express.Router();

const PUBLIC_FIELDS = '_id name zone center radiusKm pincodes';

const areaValidators = (isUpdate) => {
  const required = (chain) => (isUpdate ? chain.optional() : chain);
  return [
    required(body('name')).trim().notEmpty().withMessage('Area name is required'),
    required(body('zone')).isIn(Area.ZONES).withMessage(`Zone must be one of: ${Area.ZONES.join(', ')}`),
    body('cityName').optional().trim().notEmpty().withMessage('City cannot be empty'),
    body('isActive').optional().isBoolean().withMessage('Active must be true or false').toBoolean(),
    body('displayOrder').optional().isInt().withMessage('Display order must be a whole number').toInt(),
    body('center.lat').optional({ values: 'null' }).isFloat({ min: -90, max: 90 }).withMessage('Latitude must be between -90 and 90').toFloat(),
    body('center.lng').optional({ values: 'null' }).isFloat({ min: -180, max: 180 }).withMessage('Longitude must be between -180 and 180').toFloat(),
    body('radiusKm').optional().isFloat({ min: 0, max: 50 }).withMessage('Radius must be between 0 and 50 km').toFloat(),
    body('pincodes').optional().isArray().withMessage('Pincodes must be a list'),
    body('pincodes.*').trim().matches(/^\d{6}$/).withMessage('Pincode must be 6 digits'),
  ];
};

const EDITABLE = ['name', 'zone', 'cityName', 'isActive', 'displayOrder', 'center', 'radiusKm', 'pincodes'];

const sendValidationErrors = (req, res) => {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ errors: errors.array() });
  return true;
};

const handleWriteError = (res, error, label) => {
  if (error.code === 11000) return res.status(400).json({ message: 'An area with this name already exists' });
  if (error.name === 'ValidationError') {
    return res.status(400).json({ message: Object.values(error.errors).map((e) => e.message).join('; ') });
  }
  console.error(`${label} error:`, error);
  return res.status(500).json({ message: 'Server error' });
};

// @route   GET /api/areas
// @desc    Active areas sorted by zone then display order (admin: ?all=true includes inactive, all fields)
// @access  Public
router.get('/', async (req, res, next) => {
  if (req.query.all === 'true') return next();
  try {
    const areas = await Area.find({ isActive: true }).select(PUBLIC_FIELDS).sort({ displayOrder: 1, name: 1 }).lean();
    res.json({ areas: Area.sortAreas(areas) });
  } catch (error) {
    console.error('Get areas error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

router.get('/', [verifyToken, requireAdmin], async (req, res) => {
  try {
    const areas = await Area.find().sort({ displayOrder: 1, name: 1 }).lean();
    res.json({ areas: Area.sortAreas(areas) });
  } catch (error) {
    console.error('Get all areas error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/areas/resolve?lat=&lng=&pincode=
// @desc    Nearest active area within 1.5 × its radius, else pincode match, else null
// @access  Public
router.get('/resolve', async (req, res) => {
  try {
    const { lat, lng, pincode } = req.query;
    const area = await Area.resolve({ lat, lng, pincode });
    res.json({ area: area ? { _id: area._id, name: area.name, zone: area.zone, center: area.center, radiusKm: area.radiusKm, pincodes: area.pincodes } : null });
  } catch (error) {
    console.error('Resolve area error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   GET /api/areas/:id/seats
// @desc    Partner seat per material group in the area: taken when an approved partner already holds it
// @access  Public
router.get('/:id/seats', async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid area ID' });
    const area = await Area.findById(req.params.id).select('_id').lean();
    if (!area) return res.status(404).json({ message: 'Area not found' });
    res.json({ areaId: area._id, seats: await Merchant.areaSeats(area._id) });
  } catch (error) {
    console.error('Area seats error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// @route   POST /api/areas
// @access  Private (Admin)
router.post('/', [verifyToken, requireAdmin, ...areaValidators(false)], async (req, res) => {
  if (sendValidationErrors(req, res)) return;
  try {
    const data = {};
    for (const field of EDITABLE) if (req.body[field] !== undefined) data[field] = req.body[field];
    const area = await Area.create(data);
    res.status(201).json({ area });
  } catch (error) {
    handleWriteError(res, error, 'Create area');
  }
});

// @route   PUT /api/areas/:id
// @access  Private (Admin)
router.put('/:id', [verifyToken, requireAdmin, ...areaValidators(true)], async (req, res) => {
  if (sendValidationErrors(req, res)) return;
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid area ID' });
    const area = await Area.findById(req.params.id);
    if (!area) return res.status(404).json({ message: 'Area not found' });
    for (const field of EDITABLE) if (req.body[field] !== undefined) area[field] = req.body[field];
    await area.save();
    res.json({ area });
  } catch (error) {
    handleWriteError(res, error, 'Update area');
  }
});

// @route   DELETE /api/areas/:id
// @desc    Delete an area that no partner, address or product price uses (deactivate it otherwise)
// @access  Private (Admin)
router.delete('/:id', [verifyToken, requireAdmin], async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({ message: 'Invalid area ID' });
    const id = req.params.id;
    const [merchant, address, product] = await Promise.all([
      Merchant.exists({ areaId: id }),
      Address.exists({ areaId: id }),
      Product.exists({ 'areaPricing.areaId': id }),
    ]);
    if (merchant || address || product) {
      return res.status(400).json({ message: 'Area is in use by partners, addresses or area prices — mark it inactive instead' });
    }
    const deleted = await Area.findByIdAndDelete(id);
    if (!deleted) return res.status(404).json({ message: 'Area not found' });
    res.json({ message: 'Area deleted' });
  } catch (error) {
    console.error('Delete area error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
