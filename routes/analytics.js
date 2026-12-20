const express = require('express');
const router = express.Router();
const Analytics = require('../models/Analytics');
const Order = require('../models/Order');
const Merchant = require('../models/Merchant');
const Product = require('../models/Product');
const { verifyToken, requireAdmin, requireMerchant } = require('../middleware/auth');
const { round2 } = require('../utils/money');
const { sumEntries, groupEntries } = require('../utils/earningsUtils');
const {
  LOW_STOCK_THRESHOLD, changePct, deliveredEntries, withinDelivered, areaBreakdown, lowStockListings,
  merchantOrderViews, sumViews, viewsDelivered, monthlyViews
} = require('../utils/financeReports');
const { istDayStart, istAddDays, istMonthStart, istYm } = require('../utils/istDate');
const { claimableOrdersFilter } = require('../utils/areaRouting');

/**
 * @route   POST /api/analytics/track
 * @desc    Track analytics event
 * @access  Public
 */
router.post('/track', async (req, res) => {
  try {
    const { eventType, searchTerm, productId, productName, category, metadata } = req.body;

    // Create analytics entry
    const analyticsEntry = new Analytics({
      eventType,
      searchTerm,
      productId,
      productName,
      category,
      userId: req.user?._id, // Optional - if user is logged in
      metadata
    });

    await analyticsEntry.save();

    res.status(201).json({
      success: true,
      message: 'Analytics tracked successfully'
    });
  } catch (error) {
    console.error('Analytics tracking error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to track analytics',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/search-terms
 * @desc    Get popular search terms with counts
 * @access  Admin
 */
router.get('/search-terms', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { limit = 20, days = 30 } = req.query;

    const dateFrom = new Date();
    dateFrom.setDate(dateFrom.getDate() - parseInt(days));

    const searchTerms = await Analytics.aggregate([
      {
        $match: {
          eventType: 'search',
          searchTerm: { $exists: true, $ne: null, $ne: '' },
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: { $toLower: '$searchTerm' },
          count: { $sum: 1 },
          lastSearched: { $max: '$timestamp' }
        }
      },
      {
        $sort: { count: -1 }
      },
      {
        $limit: parseInt(limit)
      },
      {
        $project: {
          _id: 0,
          searchTerm: '$_id',
          count: 1,
          lastSearched: 1
        }
      }
    ]);

    res.json({
      success: true,
      searchTerms,
      totalUnique: searchTerms.length
    });
  } catch (error) {
    console.error('Error fetching search terms:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch search terms',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/popular-products
 * @desc    Get most viewed/added products
 * @access  Admin
 */
router.get('/popular-products', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { eventType = 'product_view', limit = 10, days = 30 } = req.query;

    const dateFrom = new Date();
    dateFrom.setDate(dateFrom.getDate() - parseInt(days));

    const popularProducts = await Analytics.aggregate([
      {
        $match: {
          eventType,
          productId: { $exists: true, $ne: null },
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: '$productId',
          productName: { $first: '$productName' },
          category: { $first: '$category' },
          count: { $sum: 1 },
          lastEvent: { $max: '$timestamp' }
        }
      },
      {
        $sort: { count: -1 }
      },
      {
        $limit: parseInt(limit)
      },
      {
        $lookup: {
          from: 'products',
          localField: '_id',
          foreignField: '_id',
          as: 'product'
        }
      },
      {
        $unwind: {
          path: '$product',
          preserveNullAndEmptyArrays: true
        }
      },
      {
        $project: {
          _id: 0,
          productId: '$_id',
          productName: { $ifNull: ['$product.name', '$productName'] },
          category: { $ifNull: ['$product.category', '$category'] },
          count: 1,
          lastEvent: 1,
          currentPrice: '$product.price',
          image: { $arrayElemAt: ['$product.images', 0] }
        }
      }
    ]);

    res.json({
      success: true,
      products: popularProducts
    });
  } catch (error) {
    console.error('Error fetching popular products:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch popular products',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/overview
 * @desc    Get analytics overview/dashboard data
 * @access  Admin
 */
router.get('/overview', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { days = 30 } = req.query;

    const dateFrom = new Date();
    dateFrom.setDate(dateFrom.getDate() - parseInt(days));

    // Get counts for each event type
    const eventCounts = await Analytics.aggregate([
      {
        $match: {
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: '$eventType',
          count: { $sum: 1 }
        }
      }
    ]);

    // Get daily trend for searches
    const dailySearches = await Analytics.aggregate([
      {
        $match: {
          eventType: 'search',
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$timestamp' }
          },
          count: { $sum: 1 }
        }
      },
      {
        $sort: { _id: 1 }
      },
      {
        $project: {
          _id: 0,
          date: '$_id',
          count: 1
        }
      }
    ]);

    // Get top categories searched/viewed
    const topCategories = await Analytics.aggregate([
      {
        $match: {
          category: { $exists: true, $ne: null, $ne: '' },
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: '$category',
          count: { $sum: 1 }
        }
      },
      {
        $sort: { count: -1 }
      },
      {
        $limit: 10
      },
      {
        $project: {
          _id: 0,
          category: '$_id',
          count: 1
        }
      }
    ]);

    const overview = {
      eventCounts: eventCounts.reduce((acc, item) => {
        acc[item._id] = item.count;
        return acc;
      }, {}),
      dailySearches,
      topCategories
    };

    res.json({
      success: true,
      overview
    });
  } catch (error) {
    console.error('Error fetching analytics overview:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch analytics overview',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/calculator-usage
 * @desc    Get calculator usage statistics
 * @access  Admin
 */
router.get('/calculator-usage', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { days = 30 } = req.query;

    const dateFrom = new Date();
    dateFrom.setDate(dateFrom.getDate() - parseInt(days));

    const calculatorStats = await Analytics.aggregate([
      {
        $match: {
          eventType: 'calculator_use',
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: null,
          totalUsage: { $sum: 1 },
          avgArea: { $avg: '$metadata.area' },
          avgFloors: { $avg: '$metadata.floors' },
          avgCost: { $avg: '$metadata.totalCost' },
          totalEstimatedValue: { $sum: '$metadata.totalCost' }
        }
      }
    ]);

    // Daily usage trend
    const dailyUsage = await Analytics.aggregate([
      {
        $match: {
          eventType: 'calculator_use',
          timestamp: { $gte: dateFrom }
        }
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$timestamp' }
          },
          count: { $sum: 1 },
          avgCost: { $avg: '$metadata.totalCost' }
        }
      },
      {
        $sort: { _id: 1 }
      },
      {
        $project: {
          _id: 0,
          date: '$_id',
          count: 1,
          avgCost: { $round: ['$avgCost', 2] }
        }
      }
    ]);

    res.json({
      success: true,
      stats: calculatorStats[0] || {
        totalUsage: 0,
        avgArea: 0,
        avgFloors: 0,
        avgCost: 0,
        totalEstimatedValue: 0
      },
      dailyUsage
    });
  } catch (error) {
    console.error('Error fetching calculator usage:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch calculator usage',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/city-prices/:city
 * @desc    Get average material prices for a city
 * @access  Public
 */
router.get('/city-prices/:city', async (req, res) => {
  try {
    const { city } = req.params;
    const Merchant = require('../models/Merchant');
    const Product = require('../models/Product');

    // Find merchants in this city
    const merchants = await Merchant.find({
      'businessAddress.city': new RegExp(city, 'i'),
      activeStatus: 'approved',
      isActive: true
    }).select('_id');

    if (merchants.length === 0) {
      return res.json({
        success: true,
        city,
        merchantCount: 0,
        prices: null,
        message: 'No merchants found in this city'
      });
    }

    const merchantIds = merchants.map(m => m._id);

    // Broad keyword sets — covers branded names, regional names, common aliases
    const materials = {
      cement: ['cement', 'opc', 'ppc', 'psc', 'ultratech', 'ambuja', 'acc', 'shree', 'bangur', 'wonder', 'dalmia', 'birla', 'jk cement', 'prism', 'portland'],
      steel: ['steel', 'tmt', 'bar', 'rod', 'rebar', 'sariya', 'iron', 'tata steel', 'jsw', 'kamdhenu', 'shyam steel', 'vizag', 'sail', 'ductile', 'fe 500', 'fe500'],
      sand: ['sand', 'm-sand', 'msand', 'manufactured sand', 'river sand', 'fine aggregate', 'baalu', 'reti', 'silica sand', 'plastering sand', 'coarse sand'],
      aggregate: ['aggregate', 'stone', 'gravel', 'jalli', 'gitti', 'crushed stone', 'coarse aggregate', '20mm', '10mm', 'metal', 'bajri', 'stonechips', 'stone chips'],
      bricks: ['brick', 'bricks', 'red brick', 'fly ash brick', 'fly ash', 'aac block', 'aac', 'solid block', 'hollow block', 'clay brick', 'wire cut']
    };

    // Fallback defaults (used when no real merchant data found for a material)
    const defaults = {
      cement: { avg: 350, min: 340, max: 360 },
      steel:  { avg: 72,  min: 70,  max: 75  },
      sand:   { avg: 40,  min: 38,  max: 42  },
      aggregate: { avg: 70, min: 65, max: 75 },
      bricks: { avg: 10000, min: 9500, max: 10500 }
    };

    const prices = {};

    for (const [material, keywords] of Object.entries(materials)) {
      const regex = new RegExp(keywords.join('|'), 'i');

      const products = await Product.find({
        merchant: { $in: merchantIds },
        $or: [
          { name: regex },
          { category: regex },
          { description: regex }
        ],
        isActive: true,
        price: { $gt: 0 }
      }).select('price name');

      if (products.length > 0) {
        const priceValues = products.map(p => p.price);
        // Remove outliers: drop prices outside 2x of median to avoid garbage data
        const sorted = [...priceValues].sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        const filtered = priceValues.filter(p => p >= median * 0.3 && p <= median * 3);
        const finalPrices = filtered.length > 0 ? filtered : priceValues;

        prices[material] = {
          avg: Math.round(finalPrices.reduce((a, b) => a + b, 0) / finalPrices.length),
          min: Math.min(...finalPrices),
          max: Math.max(...finalPrices),
          count: finalPrices.length,
          isLive: true, // actual merchant data
          brands: [...new Set(products.map(p => p.name))].slice(0, 5)
        };
      } else {
        // No matching products — use defaults, flag as fallback
        prices[material] = { ...defaults[material], count: 0, isLive: false };
      }
    }

    res.json({
      success: true,
      city,
      merchantCount: merchants.length,
      lastUpdated: new Date(),
      prices
    });
  } catch (error) {
    console.error('Error fetching city prices:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch city prices',
      error: error.message
    });
  }
});

/**
 * @route   GET /api/analytics/admin-dashboard
 * @desc    Admin dashboard: orders placed per IST day; delivered GMV and platform earnings from stored
 *          payouts by IST delivery day (delivered lines only); unassigned lines, partner utilisation,
 *          low-stock partner listings, area/zone breakdown.
 * @access  Admin
 */
router.get('/admin-dashboard', verifyToken, requireAdmin, async (req, res) => {
  try {
    const now = new Date();
    const todayStart = istDayStart(now);
    const tomorrow = istAddDays(now, 1);
    const yesterdayStart = istAddDays(now, -1);
    const weekStart = istAddDays(now, -6);       // last 7 IST days incl. today
    const prevWeekStart = istAddDays(now, -13);
    const monthStart = istMonthStart(now);
    const trendStart = istMonthStart(now, -5);   // last 6 IST months incl. this one
    const placed = (start, end) => ({ createdAt: { $gte: start, $lt: end }, orderStatus: { $ne: 'cancelled' } });

    const [
      entries, statusRows, todaysOrders, yesterdaysOrders, weeklyOrders, prevWeeklyOrders,
      unassignedRows, unassignedOrders, totalMerchants, approvedIds, pendingMerchants, activeRows,
      totalProducts, topProducts, topMerchants, recentOrders
    ] = await Promise.all([
      deliveredEntries(),
      Order.aggregate([{ $group: { _id: '$orderStatus', count: { $sum: 1 } } }]),
      Order.countDocuments(placed(todayStart, tomorrow)),
      Order.countDocuments(placed(yesterdayStart, todayStart)),
      Order.countDocuments(placed(weekStart, tomorrow)),
      Order.countDocuments(placed(prevWeekStart, weekStart)),
      // Lines still waiting for a partner (no merchant, not cancelled/delivered)
      Order.aggregate([
        { $match: { items: { $elemMatch: { assignedMerchantId: null, itemStatus: { $nin: ['cancelled', 'delivered'] } } } } },
        { $unwind: '$items' },
        { $match: { 'items.assignedMerchantId': null, 'items.itemStatus': { $nin: ['cancelled', 'delivered'] } } },
        { $count: 'count' }
      ]),
      Order.countDocuments({ items: { $elemMatch: { assignedMerchantId: null, itemStatus: { $nin: ['cancelled', 'delivered'] } } } }),
      Merchant.countDocuments(),
      Merchant.distinct('_id', { activeStatus: 'approved' }),
      Merchant.countDocuments({ activeStatus: 'pending' }),
      // Partners with a line assigned in the last 7 days
      Order.aggregate([
        { $match: { createdAt: { $gte: weekStart } } },
        { $unwind: '$items' },
        { $match: { 'items.assignedMerchantId': { $ne: null }, 'items.itemStatus': { $ne: 'cancelled' } } },
        { $group: { _id: '$items.assignedMerchantId' } },
        { $count: 'count' }
      ]),
      Product.countDocuments(),
      Order.aggregate([
        { $unwind: '$items' },
        { $match: { 'items.itemStatus': 'delivered' } },
        {
          $group: {
            _id: '$items.productId',
            productName: { $first: '$items.productName' },
            totalSold: { $sum: '$items.quantity' },
            gmv: { $sum: '$items.totalPrice' }
          }
        },
        { $sort: { totalSold: -1 } },
        { $limit: 5 }
      ]),
      Order.aggregate([
        { $unwind: '$items' },
        { $match: { 'items.itemStatus': 'delivered', 'items.assignedMerchantId': { $ne: null } } },
        { $group: { _id: { m: '$items.assignedMerchantId', o: '$_id' }, gmv: { $sum: '$items.totalPrice' } } },
        { $group: { _id: '$_id.m', gmv: { $sum: '$gmv' }, deliveredOrders: { $sum: 1 } } },
        { $sort: { gmv: -1 } },
        { $limit: 5 },
        { $lookup: { from: 'merchants', localField: '_id', foreignField: '_id', as: 'merchant' } },
        { $unwind: '$merchant' },
        { $project: { gmv: 1, deliveredOrders: 1, businessName: '$merchant.businessName', name: '$merchant.name' } }
      ]),
      Order.find()
        .select('orderNumber customerName customerPhone totalAmount orderStatus createdAt items.productName')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
    ]);

    const approvedMerchants = approvedIds.length;
    const lowStockItems = await lowStockListings(approvedIds);
    const within = (start, end) => withinDelivered(entries, start, end);
    const earnings = {
      today: sumEntries(within(todayStart, tomorrow)),
      yesterday: sumEntries(within(yesterdayStart, todayStart)),
      week: sumEntries(within(weekStart, tomorrow)),
      prevWeek: sumEntries(within(prevWeekStart, weekStart)),
      thisMonth: sumEntries(within(monthStart, tomorrow)),
      allTime: sumEntries(entries)
    };
    const monthlyTrend = groupEntries(within(trendStart, tomorrow), (e) => istYm(e.state.deliveredAt))
      .map(({ key, ...sums }) => ({ month: key, ...sums }))
      .sort((a, b) => a.month.localeCompare(b.month));
    const activeThisWeek = activeRows[0]?.count || 0;

    res.json({
      summary: {
        todaysOrders,
        yesterdaysOrders,
        weeklyOrders,
        prevWeeklyOrders,
        unassignedItems: unassignedRows[0]?.count || 0,
        unassignedOrders,
        totalMerchants,
        approvedMerchants,
        pendingMerchants,
        activeThisWeek,
        totalProducts,
        lowStockItems,
        lowStockThreshold: LOW_STOCK_THRESHOLD
      },
      statusCounts: Object.fromEntries(statusRows.map((r) => [r._id, r.count])),
      earnings,
      changes: {
        todaysOrders: changePct(todaysOrders, yesterdaysOrders),
        todaysGmv: changePct(earnings.today.codCollected, earnings.yesterday.codCollected),
        weeklyOrders: changePct(weeklyOrders, prevWeeklyOrders),
        weeklyGmv: changePct(earnings.week.codCollected, earnings.prevWeek.codCollected)
      },
      insights: {
        // Delivered GMV ÷ delivered orders
        averageOrderValue: earnings.allTime.orders > 0 ? round2(earnings.allTime.codCollected / earnings.allTime.orders) : 0,
        // Approved partners that received a line in the last 7 days
        merchantUtilization: approvedMerchants > 0 ? Math.round((activeThisWeek / approvedMerchants) * 100) : 0
      },
      monthlyTrend,
      topProducts: topProducts.map((p) => ({ ...p, gmv: round2(p.gmv) })),
      topMerchants: topMerchants.map((m) => ({ ...m, gmv: round2(m.gmv) })),
      recentOrders,
      thisMonthByArea: await areaBreakdown(within(monthStart, tomorrow))
    });
  } catch (error) {
    console.error('Admin dashboard error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

const recentView = (v) => ({
  _id: v._id,
  orderNumber: v.orderNumber,
  customerName: v.customerName,
  amount: v.amount,          // this merchant's share (cash to collect), not the whole order
  stage: v.stage,
  createdAt: v.createdAt
});

const countStages = (views) => views.reduce((acc, v) => ({ ...acc, [v.stage]: (acc[v.stage] || 0) + 1 }),
  { new: 0, processing: 0, delivered: 0, cancelled: 0 });

/** Delivered ÷ finished (delivered or cancelled) orders, %; null before any order finished. */
const successRate = (stages) => {
  const finished = stages.delivered + stages.cancelled;
  return finished > 0 ? Math.round((stages.delivered / finished) * 100) : null;
};

/**
 * @route   GET /api/analytics/merchant-dashboard
 * @desc    Merchant's own dashboard. Counts are orders (not lines); money is the merchant's share from its
 *          stored payouts: cash collected and what it keeps (earnings), by IST delivery day.
 * @access  Merchant
 */
router.get('/merchant-dashboard', verifyToken, requireMerchant, async (req, res) => {
  try {
    const now = new Date();
    const todayStart = istDayStart(now);
    const tomorrow = istAddDays(now, 1);
    const yesterdayStart = istAddDays(now, -1);
    const [views, unassignedOrders, lowStockItems] = await Promise.all([
      merchantOrderViews(req.user._id),
      // Only orders this merchant may claim (its area/zone/citywide rule and products) — same pool as /orders/status/unassigned
      claimableOrdersFilter(req.user).then((filter) => Order.countDocuments(filter)),
      lowStockListings([req.user._id])
    ]);
    const stages = countStages(views);
    const today = sumViews(viewsDelivered(views, todayStart, tomorrow));
    const yesterday = sumViews(viewsDelivered(views, yesterdayStart, todayStart));
    const allTime = sumViews(views);

    res.json({
      summary: {
        todaysOrders: views.filter((v) => v.createdAt >= todayStart && v.createdAt < tomorrow && v.stage !== 'cancelled').length,
        newOrders: stages.new,
        processingOrders: stages.processing,
        unassignedOrders,
        lowStockItems,
        lowStockThreshold: LOW_STOCK_THRESHOLD,
        totalOrders: views.length,
        deliveredOrders: stages.delivered,
        successRate: successRate(stages)
      },
      today,
      yesterday,
      allTime,
      changes: { todaysEarnings: changePct(today.earnings, yesterday.earnings) },
      recentOrders: views.slice(0, 5).map(recentView)
    });
  } catch (error) {
    console.error('Merchant dashboard error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * @route   GET /api/analytics/merchant-summary
 * @desc    Merchant analytics: orders by stage, last 6 IST months of delivered orders and earnings,
 *          this vs previous IST calendar month.
 * @access  Merchant
 */
router.get('/merchant-summary', verifyToken, requireMerchant, async (req, res) => {
  try {
    const now = new Date();
    const views = await merchantOrderViews(req.user._id);
    const stages = countStages(views);
    const allTime = sumViews(views);
    const monthly = monthlyViews(views, 6, now);
    const thisMonth = monthly[monthly.length - 1];
    const lastMonth = monthly[monthly.length - 2];
    const best = monthly.reduce((max, m) => (m.earnings > (max?.earnings ?? 0) ? m : max), null);

    res.json({
      summary: {
        totalOrders: views.length,
        ...stages,
        collected: allTime.collected,
        earnings: allTime.earnings,
        dueToPlatform: allTime.dueToPlatform
      },
      monthly,
      insights: {
        averageOrderValue: allTime.orders > 0 ? round2(allTime.collected / allTime.orders) : 0,
        successRate: successRate(stages),
        bestMonth: best ? best.month : null,
        bestMonthEarnings: best ? best.earnings : 0,
        thisMonth,
        lastMonth,
        growthRate: changePct(thisMonth.earnings, lastMonth.earnings)
      },
      recentOrders: views.slice(0, 20).map(recentView)
    });
  } catch (error) {
    console.error('Merchant summary error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
