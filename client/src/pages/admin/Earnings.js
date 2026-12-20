import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { earningsAPI } from '../../services/api';
import { addDaysYmd, formatIstDate, istYmd, rupees } from '../../utils/finance';

// Money columns of the report; Net = Commission + Delivery + Platform fee − Promo (all excl. GST).
const COLUMNS = [
  { key: 'codCollected', label: 'GMV (delivered)' },
  { key: 'commission', label: 'Commission' },
  { key: 'deliveryRevenue', label: 'Delivery share' },
  { key: 'platformFeeRevenue', label: 'Platform fee' },
  { key: 'promoCost', label: 'Promo', negative: true },
  { key: 'netEarnings', label: 'Net earnings', strong: true },
  { key: 'gstPayable', label: 'GST payable' },
  { key: 'amountDue', label: 'Due from partners' }
];

const StatCard = ({ title, data }) => (
  <div className="bg-white rounded-lg shadow p-6 border border-gray-200">
    <h3 className="text-sm font-medium text-gray-600 uppercase mb-2">{title}</h3>
    <p className="text-3xl font-bold text-green-700">{rupees(data?.netEarnings)}</p>
    <p className="text-sm text-gray-500 mt-2">
      {data?.orders || 0} delivered orders · GMV {rupees(data?.codCollected)}
    </p>
    <p className="text-xs text-gray-500 mt-1">GST payable {rupees(data?.gstPayable)} (not earnings)</p>
  </div>
);

const MoneyCells = ({ row, bold }) => COLUMNS.map((c) => (
  <td
    key={c.key}
    className={`px-4 py-3 whitespace-nowrap text-sm text-right ${bold || c.strong ? 'font-semibold text-gray-900' : 'text-gray-600'}`}
  >
    {c.negative && row?.[c.key] ? `−${rupees(row[c.key])}` : rupees(row?.[c.key])}
  </td>
));

const BreakdownTable = ({ title, rows, labelOf }) => (
  <div className="bg-white rounded-lg shadow overflow-hidden">
    <h3 className="px-4 py-3 font-semibold border-b">{title}</h3>
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-gray-200 text-sm">
        <thead className="bg-gray-50">
          <tr>
            {['', 'Orders', 'GMV', 'Commission', 'Net earnings'].map((h) => (
              <th key={h} className="px-4 py-2 text-xs font-medium text-gray-500 uppercase text-right first:text-left">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-200">
          {rows.map((r) => (
            <tr key={labelOf(r)}>
              <td className="px-4 py-2 text-left font-medium text-gray-900">{labelOf(r)}</td>
              <td className="px-4 py-2 text-right">{r.orders}</td>
              <td className="px-4 py-2 text-right">{rupees(r.codCollected)}</td>
              <td className="px-4 py-2 text-right">{rupees(r.commission)}</td>
              <td className="px-4 py-2 text-right font-semibold">{rupees(r.netEarnings)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);

const Earnings = () => {
  const today = istYmd();
  const [period, setPeriod] = useState('day');
  const [startDate, setStartDate] = useState(addDaysYmd(today, -29));
  const [endDate, setEndDate] = useState(today);

  const { data: summary, isLoading: summaryLoading } = useQuery({
    queryKey: ['platform-earnings-summary'],
    queryFn: earningsAPI.getSummary
  });

  const validRange = Boolean(startDate && endDate && startDate <= endDate);
  const { data: report, isLoading: reportLoading, error } = useQuery({
    queryKey: ['platform-earnings', period, startDate, endDate],
    queryFn: () => earningsAPI.getReport({ period, startDate, endDate }),
    enabled: validRange
  });

  const formatPeriod = (key) => (period === 'month'
    ? formatIstDate(`${key}-01`, { day: undefined })
    : formatIstDate(key));

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Platform Earnings</h1>
        <p className="text-sm text-gray-600 mt-1">
          Delivered lines only, by delivery date (India time) — the same date partner settlements use.
          Net earnings = commission + delivery share + platform fee − promo.
          GST collected is payable to the government and shown separately.
        </p>
      </div>

      {summaryLoading ? (
        <div className="text-center py-8">Loading summary...</div>
      ) : summary && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <StatCard title="Delivered Today" data={summary.today} />
          <StatCard title="This Month" data={summary.thisMonth} />
          <StatCard title="Last Month" data={summary.lastMonth} />
          <StatCard title="All Time" data={summary.allTime} />
        </div>
      )}

      <div className="bg-white rounded-lg shadow p-6">
        <h2 className="text-lg font-semibold mb-4">Detailed Earnings Report</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="block text-sm font-medium text-gray-700">
            Group by
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="mt-1 w-full border border-gray-300 rounded-md px-3 py-2"
            >
              <option value="day">Day</option>
              <option value="month">Month</option>
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-700">
            From
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 w-full border border-gray-300 rounded-md px-3 py-2"
            />
          </label>
          <label className="block text-sm font-medium text-gray-700">
            To
            <input
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="mt-1 w-full border border-gray-300 rounded-md px-3 py-2"
            />
          </label>
        </div>
        {!validRange && <p className="text-sm text-red-600 mt-2">Choose a start date on or before the end date.</p>}
        {error && <p className="text-sm text-red-600 mt-2">{error.response?.data?.message || 'Could not load earnings'}</p>}
      </div>

      {reportLoading ? (
        <div className="text-center py-8">Loading earnings data...</div>
      ) : report?.groupedEarnings?.length > 0 ? (
        <>
          <div className="bg-white rounded-lg shadow overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Period</th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Orders</th>
                    {COLUMNS.map((c) => (
                      <th key={c.key} className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase whitespace-nowrap">
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {report.groupedEarnings.map((row) => (
                    <tr key={row.period} className="hover:bg-gray-50">
                      <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-gray-900">{formatPeriod(row.period)}</td>
                      <td className="px-4 py-3 text-right text-sm text-gray-600">{row.orders}</td>
                      <MoneyCells row={row} />
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-gray-100">
                  <tr>
                    <td className="px-4 py-3 text-sm font-bold text-gray-900">TOTAL</td>
                    <td className="px-4 py-3 text-right text-sm font-bold text-gray-900">{report.totals.orders}</td>
                    <MoneyCells row={report.totals} bold />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <BreakdownTable title="By zone" rows={report.byZone || []} labelOf={(r) => r.zone} />
            <BreakdownTable title="By area" rows={report.byArea || []} labelOf={(r) => `${r.area}${r.areaId ? ` (${r.zone})` : ''}`} />
          </div>
        </>
      ) : validRange && (
        <div className="bg-white rounded-lg shadow p-8 text-center text-gray-500">
          No delivered orders in the selected period
        </div>
      )}
    </div>
  );
};

export default Earnings;
