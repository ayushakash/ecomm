import axios from 'axios';
import { toast } from 'react-hot-toast';
import { getBackendUrlSync } from '../utils/getBackendUrl';
import compressImage from '../utils/compressImage';

const api = axios.create({
  baseURL: getBackendUrlSync(),
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor
api.interceptors.response.use(
  (response) => {
    return response;
  },
  async (error) => {
    const originalRequest = error.config;

    // Handle 401 errors (unauthorized)
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;

      try {
        const refreshToken = localStorage.getItem('refreshToken');
        if (refreshToken) {
          const response = await axios.post(
            `${getBackendUrlSync()}/api/auth/refresh`,
            { refreshToken }
          );

          const { accessToken, refreshToken: newRefreshToken } = response.data;
          localStorage.setItem('accessToken', accessToken);
          localStorage.setItem('refreshToken', newRefreshToken);

          // Retry the original request
          originalRequest.headers.Authorization = `Bearer ${accessToken}`;
          return api(originalRequest);
        }
      } catch (refreshError) {
        // Refresh token failed, redirect to login
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        window.location.href = '/login';
        return Promise.reject(refreshError);
      }
    }

    // Handle other errors
    const message = error.response?.data?.message || 'Something went wrong';
    
    // Don't show toast for 404 errors or validation errors
    if (error.response?.status !== 404 && error.response?.status !== 422) {
      toast.error(message);
    }

    return Promise.reject(error);
  }
);

// API endpoints
export const authAPI = {
  login: (credentials) => api.post('/api/auth/login', credentials),
  register: (userData) => api.post('/api/auth/register', userData),
  logout: () => api.post('/api/auth/logout'),
  refresh: (refreshToken) => api.post('/api/auth/refresh', { refreshToken }),
  me: () => api.get('/api/auth/me'),
  sendChangeEmailOTP: (email) => api.post('/api/auth/change-email/send-otp', { email }),
  verifyChangeEmail: (email, otp) => api.post('/api/auth/change-email/verify', { email, otp }),
  impersonate: (merchantId) => api.post(`/api/auth/impersonate/${merchantId}`).then(res => res.data),
};

export const userAPI = {
  getProfile: () => api.get('/api/users/profile'),
  updateProfile: (profileData) => api.put('/api/users/profile', profileData),
  getUsers: (params) => api.get('/api/users', { params }).then(res => res.data),
  updateUserStatus: (userId, status) => api.put(`/api/users/${userId}/status`, status),
  updateUserRole: (userId, role) => api.put(`/api/users/${userId}/role`, role),
  getAreas: () => api.get('/api/users/areas'),
};

export const merchantAPI = {
  onboard: (merchantData) => api.post('/api/merchants/onboard', merchantData),
  getMerchants: (params) => api.get('/api/merchants', { params }).then(res => res.data),
  getMerchantsByArea: (area) => api.get(`/api/merchants/area/${area}`),
  getMerchant: (id) => api.get(`/api/merchants/${id}`),
  updateMerchantStatus: (id, status) => api.put(`/api/merchants/${id}/status`, status),
  updateMerchant: (id, data) => api.put(`/api/merchants/${id}`, data).then(res => res.data),
  updateProfile: (profileData) => api.put('/api/merchants/profile', profileData).then(res => res.data),
  getProfile: () => api.get('/api/merchants/profile/me').then(res => res.data),
  getMerchantsByProduct: (productId) => api.get(`/api/merchants/product/${productId}`).then(res => res.data),
  getNearbyMerchants: (locationData) => api.post('/api/merchants/nearby', locationData).then(res => res.data),
  getAvailableCities: () => api.get('/api/merchants/available-cities').then(res => res.data),
};

export const productAPI = {
  getProducts: (params) => api.get('/api/products', { params }).then(res => res.data),
  getMasterProducts: (params) => api.get('/api/products/master-products', { params }).then(res => res.data),
  getProduct: (id, areaId) => api.get(`/api/products/${id}`, areaId ? { params: { areaId } } : undefined),
  getById: (id, areaId) => api.get(`/api/products/${id}`, areaId ? { params: { areaId } } : undefined).then(res => res.data),
  createProduct: (productData) => api.post('/api/products', productData),
  updateProduct: (id, productData) => api.put(`/api/products/${id}`, productData),
  deleteProduct: (id) => api.delete(`/api/products/${id}`),
  updateStock: (id, data) => api.put(`/api/products/${id}/stock`, data),
  toggleProduct: (id, enabled) => api.put(`/api/products/${id}/enable`, { enabled }),
  getCategories: () => api.get('/api/products/categories').then(res => res.data),
  addCategories: (category) => api.post('/api/products/categories',category).then(res => res.data),
  getMerchantProducts: (params) => api.get('/api/products/merchant/my', { params }).then(res => res.data),
};

const uploadExcel = (url, file, params) => {
  const form = new FormData();
  form.append('file', file);
  return api
    .post(url, form, { params, headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000 })
    .then(res => res.data)
    // 422 = rows failed validation; the body lists them, so hand it back instead of throwing
    .catch(err => { if (err.response?.status === 422) return err.response.data; throw err; });
};

const downloadExcel = async (url, params) => {
  const res = await api.get(url, { params, responseType: 'blob', timeout: 120000 });
  const name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] || '')?.[1] || 'export.xlsx';
  const href = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
};

// Excel import/export. Stock calls take merchantId only when an admin acts for a merchant.
export const excelAPI = {
  exportCatalog: () => downloadExcel('/api/product-excel/catalog/export'),
  importCatalog: (file, dryRun) => uploadExcel('/api/product-excel/catalog/import', file, { dryRun }),
  exportStock: ({ merchantId, scope } = {}) => downloadExcel('/api/product-excel/stock/export', { merchantId, scope }),
  importStock: (file, dryRun, merchantId) => uploadExcel('/api/product-excel/stock/import', file, { dryRun, merchantId }),
};

/** Admin image upload (MinIO via /api/upload); returns the public URL. Shared by banners and professionals.
 *  Photos are shrunk in the browser first so phone-camera images fit the server's 5 MB limit. */
const uploadImage = async (file) => {
  const form = new FormData();
  form.append('image', await compressImage(file));
  return api
    .post('/api/upload/single-product-image', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 })
    .then(res => res.data.url);
};

export const bannerAPI = {
  getAll: () => api.get('/api/banners/admin').then(res => res.data.banners),
  create: (banner) => api.post('/api/banners', banner).then(res => res.data.banner),
  update: (id, banner) => api.put(`/api/banners/${id}`, banner).then(res => res.data.banner),
  remove: (id) => api.delete(`/api/banners/${id}`).then(res => res.data),
  uploadImage,
};

export const professionalAPI = {
  meta: () => api.get('/api/professionals/meta').then(res => res.data),
  getAll: () => api.get('/api/professionals').then(res => res.data.professionals),
  create: (data) => api.post('/api/professionals', data).then(res => res.data.professional),
  update: (id, data) => api.put(`/api/professionals/${id}`, data).then(res => res.data.professional),
  remove: (id) => api.delete(`/api/professionals/${id}`).then(res => res.data),
  uploadImage,
};

export const pushCampaignAPI = {
  getAll: () => api.get('/api/push-campaigns').then(res => res.data.campaigns),
  audience: (params) => api.get('/api/push-campaigns/audience', { params }).then(res => res.data),
  send: (campaign) => api.post('/api/push-campaigns', campaign, { timeout: 60000 }).then(res => res.data.campaign),
};

export const orderAPI = {
  createOrder: (orderData) => api.post('/api/orders', orderData),
  calculateCartTotals: (items, customerArea, addressId, areaId) => api.post('/api/orders/calculate-cart-totals', { items, customerArea, addressId, ...(areaId ? { areaId } : {}) }).then(res => res.data),
  getOrders: (params) => api.get('/api/orders', { params }).then(res => res.data),
  getOrder: (id) => api.get(`/api/orders/${id}`).then(res => res.data.order),
  updateOrderStatus: (id, status, note) => api.put(`/api/orders/${id}/status`, { status, note }),
  updateOrderItemStatus: (orderId, itemId, status, note) => api.put(`/api/orders/${orderId}/items/${itemId}/status`, { status, note }),
  bulkUpdateOrderItemsStatus: (orderId, itemIds, status, note = '') => api.put(`/api/orders/${orderId}/items/bulk-status`, { itemIds, status, note }),
  cancelOrder: (id) => api.put(`/api/orders/${id}/cancel`),
  adminCancelOrder: (id) => api.put(`/api/orders/admin/${id}/cancel`),
  getAdminDashboard: () => api.get('/api/analytics/admin-dashboard').then(res => res.data),
  getMerchantDashboard: () => api.get('/api/analytics/merchant-dashboard').then(res => res.data),
  getMerchantAnalytics: () => api.get('/api/analytics/merchant-summary').then(res => res.data),
  adminUndoDelivery: (orderId, itemId, reason) => api.put(`/api/orders/admin/${orderId}/items/${itemId}/undo-delivery`, { reason }).then(res => res.data),
  assignItem: (orderId, itemId) =>api.put(`/api/orders/${orderId}/items/${itemId}/assign`),
  bulkAssignItems: (orderId, itemIds) => api.put(`/api/orders/${orderId}/items/bulk-assign`, { itemIds }),
  autoAssignItem: (orderId, itemId, merchantId) =>api.put(`/api/orders/${orderId}/assign-merchant`, { itemId, merchantId }),
  getUnassignedOrders: () =>api.get(`/api/orders/status/unassigned`).then(res => res.data),
  respondToOrder: (orderId, itemId, action) =>api.post('/api/orders/respond', { orderId, itemId, action }).then(res => res.data),
  rejectItem: (orderId, itemId) =>api.post(`/api/orders/${orderId}/items/${itemId}/reject`),
  getOrderLifecycle: (orderId) => api.get(`/api/orders/${orderId}/lifecycle`).then(res => res.data)
};

// Platform earnings (admin) — dates are inclusive IST days 'YYYY-MM-DD'
export const earningsAPI = {
  getSummary: () => api.get('/api/platform-earnings/summary').then(res => res.data.summary),
  getReport: (params) => api.get('/api/platform-earnings', { params }).then(res => res.data)
};

// Merchant COD settlements. Merchants get their own data; admins pass merchantId.
export const settlementAPI = {
  getSummary: (params) => api.get('/api/settlements/summary', { params }).then(res => res.data),
  getStatement: (params) => api.get('/api/settlements/statement', { params }).then(res => res.data),
  getDues: (params) => api.get('/api/settlements/dues', { params }).then(res => res.data),
  list: (params) => api.get('/api/settlements', { params }).then(res => res.data.settlements),
  get: (id) => api.get(`/api/settlements/${id}`).then(res => res.data),
  create: (data) => api.post('/api/settlements', data).then(res => res.data.settlement),
  pay: (id, data) => api.put(`/api/settlements/${id}/pay`, data).then(res => res.data.settlement),
  cancel: (id, reason) => api.put(`/api/settlements/${id}/cancel`, { reason }).then(res => res.data.settlement),
  savePaymentDetails: (details) => api.put('/api/settlements/payment-details', details).then(res => res.data.paymentDetails),
  saveMerchantPaymentDetails: (merchantId, details) =>
    api.put(`/api/settlements/merchants/${merchantId}/payment-details`, details).then(res => res.data.paymentDetails)
};

export const abandonedCartAPI = {
  track: (cartItems, guestId) => api.post('/api/abandoned-carts/track', { cartItems, guestId }).then(res => res.data),
  getAnalytics: (params) => api.get('/api/abandoned-carts/analytics', { params }).then(res => res.data),
  getAll: (params) => api.get('/api/abandoned-carts/all', { params }).then(res => res.data)
};

export const settingsAPI = {
  getPublic: () => api.get('/api/settings/public').then(res => res.data),
  getSettings: () => api.get('/api/settings').then(res => res.data),
  updateSettings: (settings) => api.put('/api/settings', settings).then(res => res.data),
  calculatePricing: (items, customerData) => api.post('/api/settings/calculate-pricing', { items, customerData }).then(res => res.data),
  getDeliveryPreview: () => api.get('/api/settings/delivery-preview').then(res => res.data)
};

export const whatsappBillAPI = {
  preview: (file) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/api/whatsapp-bills/preview', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000 }).then(res => res.data);
  },
  send: (bills) => api.post('/api/whatsapp-bills/send', { bills }).then(res => res.data),
  batch: (id) => api.get(`/api/whatsapp-bills/batch/${id}`).then(res => res.data),
  history: (params) => api.get('/api/whatsapp-bills/history', { params }).then(res => res.data),
  optOuts: () => api.get('/api/whatsapp-bills/opt-outs').then(res => res.data.items),
  addOptOut: (phone, note) => api.post('/api/whatsapp-bills/opt-outs', { phone, note }).then(res => res.data),
  removeOptOut: (phone) => api.delete(`/api/whatsapp-bills/opt-outs/${phone}`).then(res => res.data),
};

export const whatsappChatAPI = {
  chats: (q) => api.get('/api/whatsapp-chat/chats', { params: { q: q || undefined } }).then(res => res.data.chats),
  unread: () => api.get('/api/whatsapp-chat/unread').then(res => res.data.unread),
  messages: (phone) => api.get(`/api/whatsapp-chat/chats/${phone}/messages`).then(res => res.data),
  reply: (phone, text) => api.post(`/api/whatsapp-chat/chats/${phone}/messages`, { text }).then(res => res.data.message),
};

export const whatsappTemplateAPI = {
  getAll: () => api.get('/api/whatsapp-templates').then(res => res.data.templates),
  add: (template) => api.post('/api/whatsapp-templates', template, { timeout: 30000 }).then(res => res.data.template),
  update: (id, changes) => api.put(`/api/whatsapp-templates/${id}`, changes).then(res => res.data.template),
  refresh: (id) => api.post(`/api/whatsapp-templates/${id}/refresh`, null, { timeout: 30000 }).then(res => res.data.template),
  remove: (id) => api.delete(`/api/whatsapp-templates/${id}`).then(res => res.data),
};

export const campaignAPI = {
  getAll: () => api.get('/api/campaigns').then(res => res.data.campaigns),
  get: (id) => api.get(`/api/campaigns/${id}`).then(res => res.data.campaign),
  audience: (params) => api.get('/api/campaigns/audience', { params, timeout: 30000 }).then(res => res.data),
  emailStatus: () => api.get('/api/campaigns/email-status').then(res => res.data),
  emailPreview: (content) => api.post('/api/campaigns/email-preview', content).then(res => res.data.html),
  sendWhatsApp: (data) => api.post('/api/campaigns/whatsapp', data, { timeout: 60000 }).then(res => res.data.campaign),
  sendEmail: (data) => api.post('/api/campaigns/email', data, { timeout: 60000 }).then(res => res.data.campaign),
  continue: (id) => api.post(`/api/campaigns/${id}/continue`, null, { timeout: 60000 }).then(res => res.data.campaign),
};

export const shopContactAPI = {
  list: (params) => api.get('/api/shop-contacts', { params }).then(res => res.data),
  import: (file) => {
    const form = new FormData();
    form.append('file', file);
    return api.post('/api/shop-contacts/import', form, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000 }).then(res => res.data);
  },
  optOut: (id) => api.put(`/api/shop-contacts/${id}/opt-out`).then(res => res.data.contact),
};

export const addressAPI = {
  getAllAddresses: () => api.get('/api/addresses').then(res => ({ addresses: res.data.data })),
  getAddress: (id) => api.get(`/api/addresses/${id}`).then(res => res.data.data),
  createAddress: (addressData) => api.post('/api/addresses', addressData).then(res => res.data.data),
  updateAddress: (id, addressData) => api.put(`/api/addresses/${id}`, addressData).then(res => res.data.data),
  deleteAddress: (id) => api.delete(`/api/addresses/${id}`).then(res => res.data),
  setDefaultAddress: (id) => api.put(`/api/addresses/${id}/default`).then(res => res.data.data),
  getDefaultAddress: () => api.get('/api/addresses/default/get').then(res => res.data.data)
};

export const reviewAPI = {
  getProductReviews: (productId, params = {}) => api.get(`/api/reviews/product/${productId}`, { params }).then(res => res.data),
  createReview: (reviewData) => api.post('/api/reviews', reviewData).then(res => res.data),
  updateReview: (reviewId, reviewData) => api.put(`/api/reviews/${reviewId}`, reviewData).then(res => res.data),
  deleteReview: (reviewId) => api.delete(`/api/reviews/${reviewId}`).then(res => res.data),
  markHelpful: (reviewId) => api.post(`/api/reviews/${reviewId}/helpful`).then(res => res.data),
  markUnhelpful: (reviewId) => api.post(`/api/reviews/${reviewId}/unhelpful`).then(res => res.data),
  getPendingReviews: (params = {}) => api.get('/api/reviews/admin/pending', { params }).then(res => res.data),
  approveReview: (reviewId) => api.put(`/api/reviews/admin/${reviewId}/approve`).then(res => res.data),
  rejectReview: (reviewId) => api.put(`/api/reviews/admin/${reviewId}/reject`).then(res => res.data)
};

export const cityAPI = {
  getAllCities: (params = {}) => api.get('/api/cities', { params }).then(res => res.data),
  getCity: (id) => api.get(`/api/cities/${id}`).then(res => res.data),
  createCity: (cityData) => api.post('/api/cities', cityData).then(res => res.data),
  updateCity: (id, cityData) => api.put(`/api/cities/${id}`, cityData).then(res => res.data),
  deleteCity: (id) => api.delete(`/api/cities/${id}`).then(res => res.data),
  bulkCreateCities: (cities) => api.post('/api/cities/bulk', { cities }).then(res => res.data)
};

export const areaRequestAPI = {
  create: (data) => api.post('/api/area-requests', data).then(res => res.data),
  list: (params = {}) => api.get('/api/area-requests', { params }).then(res => res.data),
  export: (params = {}) => api.get('/api/area-requests/export', { params, responseType: 'blob', timeout: 120000 }).then(res => res.data),
  remove: (id) => api.delete(`/api/area-requests/${id}`).then(res => res.data),
};

// Ranchi areas (zone → area) for area-wise pricing and partner seats
export const areaAPI = {
  list: () => api.get('/api/areas').then(res => res.data),
  listAll: () => api.get('/api/areas', { params: { all: true } }).then(res => res.data),
  resolve: (params) => api.get('/api/areas/resolve', { params }).then(res => res.data),
  seats: (id) => api.get(`/api/areas/${id}/seats`).then(res => res.data),
  create: (data) => api.post('/api/areas', data).then(res => res.data),
  update: (id, data) => api.put(`/api/areas/${id}`, data).then(res => res.data),
  remove: (id) => api.delete(`/api/areas/${id}`).then(res => res.data),
};

export default api;
