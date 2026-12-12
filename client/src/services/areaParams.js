import api from './api';

// Ranchi areas (zone → area) for area-wise pricing. Area is optional
// everywhere: with no areaId the server returns today's default prices.

export const ZONE_ORDER = ['Central', 'North', 'East', 'South/West', 'Outskirts'];

export const MATERIAL_GROUPS = ['cement_tmt', 'sand_gitti_bricks'];

export const getAreas = () => api.get('/api/areas').then(res => res.data);

/** Nearest area for coordinates/pincode; resolves to null when unknown. */
export const resolveArea = ({ lat, lng, pincode } = {}) => {
  const params = {};
  if (lat != null && lng != null) { params.lat = lat; params.lng = lng; }
  if (pincode) params.pincode = pincode;
  if (!Object.keys(params).length) return Promise.resolve(null);
  return api.get('/api/areas/resolve', { params }).then(res => {
    const data = res.data;
    return data?.area !== undefined ? data.area : data;
  });
};

export const getAreaSeats = (areaId) => api.get(`/api/areas/${areaId}/seats`).then(res => res.data);

/** Normalise GET /api/areas payload (array or { areas }) to an array. */
export const toAreaList = (data) => (Array.isArray(data) ? data : data?.areas || []);

/** Group areas by zone in ZONE_ORDER (unknown zones last). */
export const groupAreasByZone = (areas) => {
  const groups = new Map();
  areas.forEach(a => {
    if (!groups.has(a.zone)) groups.set(a.zone, []);
    groups.get(a.zone).push(a);
  });
  const rank = z => (ZONE_ORDER.indexOf(z) === -1 ? ZONE_ORDER.length : ZONE_ORDER.indexOf(z));
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([zone, list]) => ({ zone, areas: list }));
};

/** Adds `areaId` to request params only when an area is resolved. */
export const withArea = (params, areaId) => (areaId ? { ...params, areaId } : params);
