const express = require('express');
const router = express.Router();
const { verifyToken, requireAdmin } = require('../middleware/auth');
const { sumEntries, groupEntries } = require('../utils/earningsUtils');
const { deliveredEntries, areaBreakdown, earningsSummary } = require('../utils/financeReports');
const { istRange, istYmd, istYm, istMonthStart } = require('../utils/istDate');

/**
 * Platform earnings = what the platform keeps from DELIVERED lines (stored merchant payouts):
 * commission + delivery share + platform fee (excl. GST) − platform-funded promo = net earnings.
 * GST collected on the platform's share is reported separately as gstPayable (owed to the government).
 * Money is earned on the IST day the merchant's share was delivered (the same date weekly settlements use).
 */

/**
 * GET /api/platform-earnings?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&period=day|month
 * Dates are inclusive IST days; default = 1st of the current IST month → today.
 */
router.get('/', [verifyToken, requireAdmin], async (req, res) => {
  try {
    const period = req.query.period === 'month' ? 'month' : 'day';
    const startDate = req.query.startDate || istYmd(istMonthStart(new Date()));
    const endDate = req.query.endDate || istYmd(new Date());
    const range = istRange(startDate, endDate);

    const entries = await deliveredEntries(range);
    const keyOf = period === 'month' ? (e) => istYm(e.state.deliveredAt) : (e) => istYmd(e.state.deliveredAt);
    const groupedEarnings = groupEntries(entries, keyOf)
      .map(({ key, ...sums }) => ({ period: key, ...sums }))
      .sort((a, b) => b.period.localeCompare(a.period));

    res.json({
      success: true,
      period,
      dateRange: { startDate, endDate },
      totals: sumEntries(entries),
      groupedEarnings,
      ...(await areaBreakdown(entries))
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ message: error.message });
    console.error('Platform earnings error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

/**
 * GET /api/platform-earnings/summary
 * Today / yesterday / this month / last month / all time (IST).
 */
router.get('/summary', [verifyToken, requireAdmin], async (req, res) => {
  try {
    res.json({ success: true, summary: await earningsSummary() });
  } catch (error) {
    console.error('Platform earnings summary error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
