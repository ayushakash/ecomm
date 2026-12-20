/**
 * Order Object Cleanup Utility v1.0
 *
 * Cleans order objects according to specifications:
 * - Removes unnecessary fields and metadata
 * - Standardizes date formats to ISO 8601
 * - Simplifies nested objects
 * - Removes empty arrays and ObjectId wrappers
 */

/**
 * Clean a single order object
 * @param {Object} order - Raw order object from database
 * @param {{role?: string, id?: string}} [viewer] - Who receives it. Payout data (merchant cost,
 *   platform commission, net payout) is platform-internal: admin sees every merchantPayouts entry,
 *   a merchant only its own entry (as merchantPayout) plus its own lines and their totals, anyone
 *   else (customers, unspecified) none.
 * @returns {Object} - Cleaned order object
 */
function cleanOrderObject(order, viewer = {}) {
  if (!order) return null;

  // Convert to plain object if it's a Mongoose document
  // IMPORTANT: If items array is already provided (pre-filtered), use it as-is
  const orderObj = order.toObject ? order.toObject() : order;

  // Preserve pre-filtered items if they exist (for merchant-specific views)
  const preFilteredItems = (!order.toObject && order.items) ? order.items : null;

  // Helper function to format dates to ISO 8601
  const formatDate = (date) => {
    if (!date) return null;
    if (typeof date === 'string') return date;
    if (date.$date) return new Date(date.$date).toISOString();
    return new Date(date).toISOString();
  };

  // Helper function to clean ObjectId wrappers
  const cleanObjectId = (id) => {
    if (!id) return null;
    if (typeof id === 'string') return id;
    if (id.$oid) return id.$oid;
    if (id._id) return id._id.toString();
    return id.toString();
  };

  // Clean statusHistory - remove _id fields
  const cleanStatusHistory = (history) => {
    if (!Array.isArray(history)) return [];
    return history.map(entry => ({
      status: entry.status,
      timestamp: formatDate(entry.timestamp),
      note: entry.note || undefined
    })).filter(entry => entry.status); // Remove entries without status
  };

  // Clean lifecycle - keep only specified fields
  const cleanLifecycle = (lifecycle) => {
    if (!Array.isArray(lifecycle)) return [];
    return lifecycle.map(event => {
      const cleanEvent = {
        eventType: event.eventType,
        timestamp: formatDate(event.timestamp),
        eventDescription: event.eventDescription
      };

      // Add triggeredBy fields if they exist
      if (event.triggeredBy) {
        if (event.triggeredBy.userId) cleanEvent.triggeredBy = {
          userId: cleanObjectId(event.triggeredBy.userId),
          userType: event.triggeredBy.userType,
          userName: event.triggeredBy.userName
        };
      }

      // Add notification field if it exists
      if (event.notification !== undefined) {
        cleanEvent.notification = event.notification;
      }

      return cleanEvent;
    }).filter(event => event.eventType); // Remove events without eventType
  };

  // Clean items - keep essential fields plus some for UI functionality
  const cleanItems = (items) => {
    if (!Array.isArray(items)) return [];
    return items.map(item => {
      const cleanedItem = {
        _id: cleanObjectId(item._id), // Keep _id for UI operations
        productName: item.productName,
        quantity: item.quantity,
        unit: item.unit, // Keep for UI display
        sku: item.sku, // Keep for UI display
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        bulkDiscountPerUnit: item.bulkDiscountPerUnit || 0, // ₹/unit bulk-tier discount already in unitPrice
        itemStatus: item.itemStatus, // Keep for UI status display
        routing: item.routing || 'unassigned', // area | zone | unassigned (placement routing)
        variantLabel: item.variantLabel || undefined,
        gstRate: item.gstRate, // effective rate charged on this line (invoices)
        gstType: item.gstType,
        gstAmount: item.gstAmount,
        hsnCode: item.hsnCode || undefined,
        assignedMerchantName: item.assignedMerchantName || undefined, // supplying partner ("fulfilled by" on bills)
        deliveredAt: formatDate(item.deliveredAt) || undefined,
      };

      // Handle productId (could be populated)
      if (item.productId) {
        if (typeof item.productId === 'object' && item.productId !== null) {
          cleanedItem.productId = {
            _id: cleanObjectId(item.productId._id || item.productId),
            name: item.productId.name,
            images: item.productId.images
          };
        } else {
          cleanedItem.productId = cleanObjectId(item.productId);
        }
      }

      // Handle assignedMerchantId (could be populated)
      if (item.assignedMerchantId) {
        if (typeof item.assignedMerchantId === 'object' && item.assignedMerchantId !== null) {
          cleanedItem.assignedMerchantId = {
            _id: cleanObjectId(item.assignedMerchantId._id || item.assignedMerchantId),
            name: item.assignedMerchantId.name,
            businessName: item.assignedMerchantId.businessName,
            contact: item.assignedMerchantId.contact,
            area: item.assignedMerchantId.area
          };
        } else {
          cleanedItem.assignedMerchantId = cleanObjectId(item.assignedMerchantId);
        }
      } else {
        cleanedItem.assignedMerchantId = null;
      }

      return cleanedItem;
    }).filter(item => item.productName); // Remove items without productName
  };

  // Build the cleaned order object
  const cleanedOrder = {
    _id: cleanObjectId(orderObj._id), // Keep _id for UI operations
    orderNumber: orderObj.orderNumber,
    customerName: orderObj.customerName,
    customerPhone: orderObj.customerPhone,
    customerAddress: orderObj.customerAddress,
    items: cleanItems(preFilteredItems || orderObj.items), // Use pre-filtered items if available
    subtotal: orderObj.subtotal,
    subtotalBeforeGST: orderObj.subtotalBeforeGST, // Base amount before GST (for proper checkout display)
    tax: orderObj.tax,
    deliveryCharge: orderObj.deliveryCharge,
    totalAmount: orderObj.totalAmount,
    source: orderObj.source,
    appFirstOrderDiscount: orderObj.appFirstOrderDiscount,
    orderStatus: orderObj.orderStatus,
    paymentStatus: orderObj.paymentStatus,
    paymentMethod: orderObj.paymentMethod,
    expectedDeliveryDate: formatDate(orderObj.expectedDeliveryDate),
    actualDeliveryDate: formatDate(orderObj.actualDeliveryDate),
    statusHistory: cleanStatusHistory(orderObj.statusHistory),
    lifecycle: cleanLifecycle(orderObj.lifecycle),
    createdAt: formatDate(orderObj.createdAt), // Keep for UI sorting/display
    updatedAt: formatDate(orderObj.updatedAt) // Keep for UI sorting/display
  };

  // Handle deliveryAddressId - should always be populated when fetching orders
  if (orderObj.deliveryAddressId) {
    if (typeof orderObj.deliveryAddressId === 'object' && orderObj.deliveryAddressId !== null) {
      // If populated, preserve the address data for UI
      cleanedOrder.deliveryAddressId = {
        _id: cleanObjectId(orderObj.deliveryAddressId._id || orderObj.deliveryAddressId),
        fullName: orderObj.deliveryAddressId.fullName,
        phoneNumber: orderObj.deliveryAddressId.phoneNumber,
        addressLine1: orderObj.deliveryAddressId.addressLine1,
        addressLine2: orderObj.deliveryAddressId.addressLine2,
        landmark: orderObj.deliveryAddressId.landmark,
        area: orderObj.deliveryAddressId.area,
        city: orderObj.deliveryAddressId.city,
        state: orderObj.deliveryAddressId.state,
        pincode: orderObj.deliveryAddressId.pincode,
        addressType: orderObj.deliveryAddressId.addressType,
        title: orderObj.deliveryAddressId.title
      };
    } else {
      // If just an ID, keep as string (shouldn't happen in normal fetching)
      cleanedOrder.deliveryAddressId = cleanObjectId(orderObj.deliveryAddressId);
    }
  }

  // No longer store deliveryLocation in orders - all address data comes from deliveryAddressId

  // Handle customerId (could be populated)
  if (orderObj.customerId) {
    if (typeof orderObj.customerId === 'object' && orderObj.customerId !== null) {
      cleanedOrder.customerId = {
        _id: cleanObjectId(orderObj.customerId._id || orderObj.customerId),
        name: orderObj.customerId.name,
        email: orderObj.customerId.email
      };
    } else {
      cleanedOrder.customerId = cleanObjectId(orderObj.customerId);
    }
  }

  // Always include customerArea for routing and logistics
  if (orderObj.customerArea) {
    cleanedOrder.customerArea = orderObj.customerArea;
  }

  // Preserve platform fee
  if (orderObj.platformFee !== undefined) {
    cleanedOrder.platformFee = orderObj.platformFee;
  }

  if (orderObj.gstInvoiceRequested) {
    cleanedOrder.gstInvoiceRequested = true;
    cleanedOrder.buyerGstin = orderObj.buyerGstin || '';
  }

  if (orderObj.areaId) cleanedOrder.areaId = cleanObjectId(orderObj.areaId);
  if (orderObj.invoiceSnapshot) cleanedOrder.invoiceSnapshot = orderObj.invoiceSnapshot;

  // GST mode/totals for bills; the merchant/platform split (reveals the margin) is admin-only
  if (orderObj.gstBreakdown) {
    const { merchantGST, platformGST, ...publicGst } = orderObj.gstBreakdown;
    cleanedOrder.gstBreakdown = viewer.role === 'admin' ? orderObj.gstBreakdown : publicGst;
  }

  if (viewer.role === 'admin') {
    cleanedOrder.merchantPayouts = orderObj.merchantPayouts; // Stored payout data (locked in at acceptance)
  } else if (viewer.role === 'merchant' && viewer.id) {
    scopeToMerchant(cleanedOrder, orderObj, String(viewer.id));
  }

  // Remove undefined and null values
  Object.keys(cleanedOrder).forEach(key => {
    if (cleanedOrder[key] === undefined || cleanedOrder[key] === null) {
      delete cleanedOrder[key];
    }
  });

  return cleanedOrder;
}

const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);

/**
 * Lifecycle as a merchant may see it: only events about the order as a whole or about its own
 * lines/assignments, with no request data, IPs, contact details, totals or other parties' names.
 */
function merchantLifecycle(orderObj, merchantId) {
  const ownItemIds = new Set((orderObj.items || [])
    .filter(i => idOf(i.assignedMerchantId) === merchantId).map(i => String(i._id)));
  const isOwn = (e) => {
    const m = e.metadata || {};
    if (m.merchantId != null) return idOf(m.merchantId) === merchantId;
    const ids = [m.itemId, ...(Array.isArray(m.itemIds) ? m.itemIds : [])].filter(Boolean).map(String);
    if (ids.length) return ids.some(id => ownItemIds.has(id));
    return idOf(e.triggeredBy?.userId) === merchantId || ['order_created', 'order_cancelled'].includes(e.eventType);
  };
  return (orderObj.lifecycle || []).filter(e => e.eventType && isOwn(e)).map(e => ({
    eventType: e.eventType,
    timestamp: e.timestamp ? new Date(e.timestamp).toISOString() : null,
    byYou: idOf(e.triggeredBy?.userId) === merchantId,
    userType: e.triggeredBy?.userType
  }));
}

/**
 * Lifecycle for the GET /:orderId/lifecycle endpoint: admin gets the raw events; a merchant the
 * merchantLifecycle view; a customer its own order's events without request data/IPs/merchant contacts.
 */
function lifecycleForViewer(orderObj, viewer = {}) {
  if (viewer.role === 'admin') return orderObj.lifecycle || [];
  if (viewer.role === 'merchant') return merchantLifecycle(orderObj, String(viewer.id));
  return (orderObj.lifecycle || []).filter(e => e.eventType).map(e => ({
    eventType: e.eventType,
    timestamp: e.timestamp ? new Date(e.timestamp).toISOString() : null,
    eventDescription: e.eventDescription,
    userType: e.triggeredBy?.userType
  }));
}
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Merchant view: only this merchant's lines, its own payout entry, and money totals for its
 * share (the customer's whole bill and other merchants' figures stay hidden).
 */
function scopeToMerchant(cleanedOrder, orderObj, merchantId) {
  cleanedOrder.items = cleanedOrder.items.filter(i => idOf(i.assignedMerchantId) === merchantId);
  const payout = (orderObj.merchantPayout && idOf(orderObj.merchantPayout.merchantId) === merchantId)
    ? orderObj.merchantPayout
    : (orderObj.merchantPayouts || []).find(p => idOf(p.merchantId) === merchantId);
  if (payout) cleanedOrder.merchantPayout = payout;
  else delete cleanedOrder.merchantPayout;
  cleanedOrder.lifecycle = merchantLifecycle(orderObj, merchantId);

  const itemsTotal = round2(cleanedOrder.items
    .filter(i => i.itemStatus !== 'cancelled')
    .reduce((sum, i) => sum + (i.totalPrice || 0), 0));
  cleanedOrder.subtotal = itemsTotal;
  cleanedOrder.totalAmount = payout ? payout.codCollectionAmount : itemsTotal;
  delete cleanedOrder.subtotalBeforeGST;
  delete cleanedOrder.tax;
  delete cleanedOrder.deliveryCharge;
  delete cleanedOrder.platformFee;
  delete cleanedOrder.appFirstOrderDiscount;
  delete cleanedOrder.gstBreakdown;
}

/**
 * Clean an array of order objects
 * @param {Array} orders - Array of raw order objects
 * @param {{role?: string, id?: string}} [viewer]
 * @returns {Array} - Array of cleaned order objects
 */
function cleanOrderArray(orders, viewer = {}) {
  if (!Array.isArray(orders)) return [];
  return orders.map(order => cleanOrderObject(order, viewer)).filter(order => order !== null);
}

/**
 * Clean order response data (handles both single orders and paginated responses)
 * @param {Object} responseData - Response data from API
 * @param {Object} options - Cleanup options
 * @param {{role?: string, id?: string}} [options.viewer] - Recipient (scopes payout data, see cleanOrderObject)
 * @returns {Object} - Cleaned response data
 */
function cleanOrderResponse(responseData, options = {}) {
  if (!responseData) return null;

  const { viewer = {} } = options;

  // Handle single order response
  if (responseData.order) {
    return {
      ...responseData,
      order: cleanOrderObject(responseData.order, viewer)
    };
  }

  // Handle paginated orders response
  if (responseData.orders) {
    return {
      ...responseData,
      orders: cleanOrderArray(responseData.orders, viewer)
    };
  }

  // Handle direct array of orders
  if (Array.isArray(responseData)) {
    return cleanOrderArray(responseData, viewer);
  }

  // Handle single order object
  return cleanOrderObject(responseData, viewer);
}

/**
 * Get internal order data without cleanup (for system operations)
 * @param {Object} orderData - Raw order data
 * @returns {Object} - Unmodified order data
 */
function getInternalOrderData(orderData) {
  return orderData;
}

module.exports = {
  lifecycleForViewer,
  cleanOrderObject,
  cleanOrderArray,
  cleanOrderResponse,
  getInternalOrderData
};