const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// Partner material groups — an area has one seat per group
const MATERIAL_GROUPS = ['cement_tmt', 'sand_gitti_bricks'];

const merchantSchema = new mongoose.Schema({
  // Basic User fields (similar to User schema)
  name: {
    type: String,
    required: [true, 'Name is required'],
    trim: true
  },
  email: {
    type: String,
    lowercase: true,
    trim: true,
    sparse: true,
    match: [/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/, 'Please enter a valid email']
  },
  password: {
    type: String,
    minlength: [6, 'Password must be at least 6 characters']
  },
  phone: {
    type: String,
    unique: true,
    required: [true, 'Phone number is required'],
    trim: true,
    match: [/^[6-9]\d{9}$/, 'Please enter a valid 10-digit mobile number']
  },
  role: {
    type: String,
    default: 'merchant'
  },
  isActive: {
    type: Boolean,
    default: true
  },
  // OTP-related fields (same as User)
  otp: {
    type: String
  },
  otpExpiry: {
    type: Date
  },
  isPhoneVerified: {
    type: Boolean,
    default: false
  },
  refreshToken: {
    type: String
  },

  // Merchant-specific fields
  businessName: {
    type: String,
    required: [true, 'Business name is required'],
    trim: true
  },
  contactPersonName: {
    type: String,
    required: [true, 'Contact person name is required'],
    trim: true
  },
  area: {
    type: String,
    required: [true, 'Area is required'],
    trim: true
  },
  // Ranchi area (models/Area) the partner serves; optional for partners registered before areas
  areaId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Area'
  },
  // Material groups the partner supplies; one approved partner per area per group ("seat")
  materialGroups: {
    type: [{ type: String, enum: { values: MATERIAL_GROUPS, message: 'Unknown material group' } }],
    default: undefined
  },
  // Signed up while a selected group's seat in the area was already taken; admin decides
  waitlist: {
    type: Boolean,
    default: false
  },
  address: {
    type: String,
    required: [true, 'Address is required'],
    trim: true
  },
  city: {
    type: String,
    required: [true, 'City is required'],
    trim: true
  },
  state: {
    type: String,
    required: [true, 'State is required'],
    trim: true
  },
  pincode: {
    type: String,
    required: [true, 'Pincode is required'],
    trim: true,
    match: [/^\d{6}$/, 'Please enter a valid 6-digit pincode']
  },
  businessType: {
    type: String,
    required: [true, 'Business type is required'],
    trim: true
  },
  activeStatus: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'suspended'],
    default: 'pending'
  },
  documents: {
    gstNumber: {
      type: String,
      trim: true
    },
    panNumber: {
      type: String,
      trim: true
    },
    businessLicense: {
      type: String,
      trim: true
    }
  },
  rating: {
    type: Number,
    default: 0,
    min: 0,
    max: 5
  },
  totalOrders: {
    type: Number,
    default: 0
  },
  completedOrders: {
    type: Number,
    default: 0
  },
  // Payment details for weekly settlements (platform pays here when it owes the partner).
  // select:false — only the settlement routes read them (+upiId …), never public merchant listings.
  upiId: {
    type: String,
    trim: true,
    default: '',
    select: false,
    match: [/^$|^[\w.-]{2,256}@[a-zA-Z]{2,64}$/, 'Please enter a valid UPI ID (name@bank)']
  },
  payoutUpiName: {
    type: String,
    trim: true,
    default: '',
    select: false
  },
  bankAccount: {
    holderName: { type: String, trim: true, default: '', select: false },
    number: { type: String, trim: true, default: '', select: false, match: [/^$|^\d{9,18}$/, 'Bank account number must be 9-18 digits'] },
    ifsc: { type: String, trim: true, uppercase: true, default: '', select: false, match: [/^$|^[A-Z]{4}0[A-Z0-9]{6}$/, 'Please enter a valid IFSC'] }
  },
  // Location and GPS coordinates
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
  },
  // Max distance (in km) this merchant delivers from its location.
  // Used for nearest-merchant matching ($geoNear vs this radius).
  deliveryRadius: {
    type: Number,
    default: 5,
    min: [0, 'Delivery radius cannot be negative'],
    max: [100, 'Delivery radius cannot exceed 100 km'],
  },
  // Merchant availability and capacity
  availability: {
    isActive: { type: Boolean, default: true },
    maxDailyOrders: { type: Number, default: 10 },
    currentDayOrders: { type: Number, default: 0 },
    lastOrderAt: Date,
    workingHours: {
      start: { type: String, default: "09:00" },
      end: { type: String, default: "18:00" },
      days: { type: [String], default: ["mon", "tue", "wed", "thu", "fri", "sat"] }
    }
  },

  // Push notification settings
  deviceTokens: [{
    token: { type: String, required: true },
    deviceId: { type: String, required: true },
    platform: { type: String, enum: ['ios', 'android'], required: true },
    isActive: { type: Boolean, default: true },
    lastUsed: { type: Date, default: Date.now }
  }],

  notificationSettings: {
    pushEnabled: { type: Boolean, default: true },
    newOrders: { type: Boolean, default: true },
    orderUpdates: { type: Boolean, default: true },
    quietHoursStart: { type: String, default: "22:00" },
    quietHoursEnd: { type: String, default: "08:00" },
    quietHoursEnabled: { type: Boolean, default: false }
  }
}, {
  timestamps: true
});

// Normalize city name variants to standard form before saving
const CITY_NORMALIZE_MAP = {
  'bengaluru': 'Bangalore', 'bangaluru': 'Bangalore', 'bengalore': 'Bangalore',
  'bombay': 'Mumbai',
  'madras': 'Chennai',
  'calcutta': 'Kolkata',
  'new delhi': 'Delhi',
  'poona': 'Pune',
  'cochin': 'Kochi',
  'trivandrum': 'Thiruvananthapuram',
};

merchantSchema.pre('save', async function(next) {
  // Normalize city name
  if (this.isModified('city') && this.city) {
    const normalized = CITY_NORMALIZE_MAP[this.city.toLowerCase().trim()];
    if (normalized) this.city = normalized;
  }

  // Hash password
  if (!this.isModified('password')) return next();
  try {
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare password method (same as User schema)
merchantSchema.methods.comparePassword = async function(candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// Generate and save OTP (same as User schema)
merchantSchema.methods.generateOTP = function() {
  // Use real 6-digit OTP when MSG91_OTP_ENABLED=true, otherwise use 1234 for development
  const useRealOTP = process.env.MSG91_OTP_ENABLED === 'true';

  if (useRealOTP) {
    // Generate random 6-digit OTP
    this.otp = Math.floor(100000 + Math.random() * 900000).toString();
  } else {
    // Fallback to 1234 for development/testing
    this.otp = '1234';
  }

  const otpExpiryMinutes = parseInt(process.env.OTP_EXPIRY_MINUTES) || 10;
  this.otpExpiry = new Date(Date.now() + otpExpiryMinutes * 60 * 1000);
  return this.otp;
};

// Verify OTP (same as User schema)
merchantSchema.methods.verifyOTP = function(candidateOTP) {
  if (!this.otp || !this.otpExpiry) return false;
  if (this.otpExpiry < new Date()) return false;
  return this.otp === candidateOTP;
};

// Clear OTP after verification (same as User schema)
merchantSchema.methods.clearOTP = function() {
  this.otp = undefined;
  this.otpExpiry = undefined;
};

// Remove sensitive data from JSON response (same as User schema)
merchantSchema.methods.toJSON = function() {
  const merchant = this.toObject();
  delete merchant.password;
  delete merchant.refreshToken;
  delete merchant.otp;
  delete merchant.otpExpiry;
  return merchant;
};

/**
 * Seat status per material group in an area: taken when an approved/active partner
 * with that areaId already supplies the group.
 * @returns {Promise<Object<string, {taken: boolean}>>}
 */
merchantSchema.statics.areaSeats = async function (areaId, { excludeId } = {}) {
  const filter = {
    areaId,
    activeStatus: { $in: ['approved', 'active'] },
    isActive: true
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const takenGroups = new Set(await this.distinct('materialGroups', filter));
  return Object.fromEntries(MATERIAL_GROUPS.map((group) => [group, { taken: takenGroups.has(group) }]));
};

/**
 * Set waitlist: true when a selected material group's seat in this partner's area is already held
 * by another approved partner (no groups selected = all groups). No area ⇒ not waitlisted.
 */
merchantSchema.methods.refreshAreaWaitlist = async function () {
  if (!this.areaId) {
    this.waitlist = false;
    return this.waitlist;
  }
  const seats = await this.constructor.areaSeats(this.areaId, { excludeId: this._id });
  const groups = this.materialGroups?.length ? this.materialGroups : MATERIAL_GROUPS;
  this.waitlist = groups.some((group) => seats[group].taken);
  return this.waitlist;
};

merchantSchema.index({ areaId: 1, activeStatus: 1 });

// Index for area-based queries
merchantSchema.index({ area: 1, activeStatus: 1 });

// Index for geospatial queries
merchantSchema.index({ location: '2dsphere' });

// Index for availability queries
merchantSchema.index({ 'availability.isActive': 1, 'availability.currentDayOrders': 1 });

// Compound index for city-based merchant filtering (most common query)
merchantSchema.index({ city: 1, activeStatus: 1, 'availability.isActive': 1 });

// Compound index for state-level fallback queries
merchantSchema.index({ state: 1, activeStatus: 1, 'availability.isActive': 1 });

// Index for phone-based queries (for login)
merchantSchema.index({ phone: 1 });

// Create sparse unique index for email (allows multiple null/undefined values)
merchantSchema.index({ email: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Merchant', merchantSchema);
module.exports.MATERIAL_GROUPS = MATERIAL_GROUPS;
