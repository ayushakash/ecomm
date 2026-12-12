const mongoose = require('mongoose');

// Ranchi delivery areas, grouped by zone. Area-wise pricing (Product.areaPricing)
// and partner seats (Merchant.areaId + materialGroups) key off these.
const ZONES = ['Central', 'North', 'East', 'South/West', 'Outskirts'];

const areaSchema = new mongoose.Schema({
  name: { type: String, required: [true, 'Area name is required'], unique: true, trim: true },
  zone: { type: String, required: [true, 'Zone is required'], enum: { values: ZONES, message: 'Unknown zone' } },
  cityName: { type: String, default: 'Ranchi', trim: true },
  isActive: { type: Boolean, default: true },
  displayOrder: { type: Number, default: 0 },
  center: {
    lat: { type: Number, min: -90, max: 90 },
    lng: { type: Number, min: -180, max: 180 }
  },
  radiusKm: { type: Number, default: 3, min: [0, 'Radius cannot be negative'] },
  pincodes: [{ type: String, trim: true, match: [/^\d{6}$/, 'Pincode must be 6 digits'] }]
}, { timestamps: true });

areaSchema.index({ zone: 1, displayOrder: 1 });
areaSchema.index({ pincodes: 1 });

const toRad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in km. */
function haversineKm(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

const zoneRank = (zone) => ZONES.indexOf(zone);

/** Stable sort by zone (ZONES order), then displayOrder when present; query with .sort({ displayOrder: 1, name: 1 }). */
function sortAreas(areas) {
  return areas.sort((a, b) => zoneRank(a.zone) - zoneRank(b.zone)
    || (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}

/**
 * Resolve the delivery area: nearest active area whose center is within radiusKm × 1.5,
 * else the first active area listing the pincode, else null. Returns a lean doc.
 */
areaSchema.statics.resolve = async function ({ lat, lng, pincode } = {}) {
  const la = Number(lat);
  const ln = Number(lng);
  const hasPoint = lat != null && lng != null && lat !== '' && lng !== '' && Number.isFinite(la) && Number.isFinite(ln);
  if (hasPoint) {
    const areas = await this.find({ isActive: true, 'center.lat': { $ne: null }, 'center.lng': { $ne: null } }).lean();
    let best = null;
    let bestKm = Infinity;
    for (const area of areas) {
      const km = haversineKm(la, ln, area.center.lat, area.center.lng);
      if (km <= (area.radiusKm ?? 3) * 1.5 && km < bestKm) {
        best = area;
        bestKm = km;
      }
    }
    if (best) return best;
  }
  const pin = pincode != null ? String(pincode).trim() : '';
  if (/^\d{6}$/.test(pin)) {
    const matches = await this.find({ isActive: true, pincodes: pin }).sort({ displayOrder: 1, name: 1 }).lean();
    if (matches.length) return sortAreas(matches)[0];
  }
  return null;
};

/** Area for a saved address: its areaId when set (and active), else resolved from coordinates/pincode. */
areaSchema.statics.forAddress = async function (address) {
  if (!address) return null;
  if (address.areaId) {
    const area = await this.findOne({ _id: address.areaId, isActive: true }).lean();
    if (area) return area;
  }
  return this.resolve({
    lat: address.coordinates?.latitude,
    lng: address.coordinates?.longitude,
    pincode: address.pincode
  });
};

const Area = mongoose.model('Area', areaSchema);
Area.ZONES = ZONES;
Area.haversineKm = haversineKm;
Area.sortAreas = sortAreas;

module.exports = Area;
