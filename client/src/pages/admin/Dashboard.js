import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  UsersIcon,
  ShoppingCartIcon,
  CurrencyRupeeIcon,
  ChartBarIcon
} from '@heroicons/react/24/outline';
import { orderAPI } from '../../services/api';
import { rupees } from '../../utils/finance';

const STATUS_LABELS = {
  pending: 'Pending',
  approved: 'Approved',
  assigned: 'Assigned',
  processing: 'Processing',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled'
};

/** "+12% vs yesterday" from the server's computed change; nothing when there is no base to compare. */
const changeLabel = (pct, versus) => (pct == null ? null : `${pct > 0 ? '+' : ''}${pct}% vs ${versus}`);

const AdminDashboard = () => {
  const { data: dashboard } = useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: () => orderAPI.getAdminDashboard(),
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    refetchInterval: false,
    staleTime: 5 * 60 * 1000, // 5 minutes
    cacheTime: 10 * 60 * 1000 // 10 minutes
  });

  const summary = dashboard?.summary || {};
  const earnings = dashboard?.earnings || {};
  const changes = dashboard?.changes || {};

  // Critical quick-view metrics for dashboard
  const criticalStats = [
    {
      name: "Today's Orders",
      value: summary.todaysOrders || 0,
      icon: ShoppingCartIcon,
      color: 'bg-blue-500',
      subtitle: `${summary.yesterdaysOrders || 0} yesterday (India time, excl. cancelled)`,
      change: changeLabel(changes.todaysOrders, 'yesterday'),
      isToday: true
    },
    {
      name: "Today's Delivered GMV",
      value: rupees(earnings.today?.codCollected),
      icon: CurrencyRupeeIcon,
      color: 'bg-green-500',
      subtitle: `Net earnings ${rupees(earnings.today?.netEarnings)} · AOV ${rupees(dashboard?.insights?.averageOrderValue)}`,
      change: changeLabel(changes.todaysGmv, 'yesterday'),
      isToday: true
    },
    {
      name: '🚨 Unassigned Items',
      value: summary.unassignedItems || 0,
      icon: ChartBarIcon,
      color: 'bg-red-500',
      subtitle: 'Lines with no partner yet',
      urgent: summary.unassignedItems > 0,
      actionable: true
    },
    {
      name: '⏳ Pending Approvals',
      value: summary.pendingMerchants || 0,
      icon: UsersIcon,
      color: 'bg-orange-500',
      subtitle: 'Partners awaiting approval',
      urgent: summary.pendingMerchants > 0,
      actionable: true
    }
  ];

  // Quick platform overview (non-urgent)
  const overviewStats = [
    {
      name: 'Approved Partners',
      value: summary.approvedMerchants || 0,
      subtitle: `${summary.activeThisWeek || 0} got orders in 7 days · ${dashboard?.insights?.merchantUtilization || 0}% utilisation · ${summary.totalMerchants || 0} registered`,
      color: 'bg-indigo-100 text-indigo-800'
    },
    {
      name: 'Total Products',
      value: summary.totalProducts || 0,
      subtitle: 'In catalog',
      color: 'bg-purple-100 text-purple-800'
    },
    {
      name: 'Last 7 Days Delivered GMV',
      value: rupees(earnings.week?.codCollected),
      subtitle: [
        `Net earnings ${rupees(earnings.week?.netEarnings)}`,
        changeLabel(changes.weeklyGmv, 'previous 7 days')
      ].filter(Boolean).join(' · '),
      color: 'bg-green-100 text-green-800'
    }
  ];

  // Recent activity and actionable items
  const actionItems = [
    {
      title: "Unassigned Orders",
      count: summary.unassignedOrders || 0,
      description: `Orders with items awaiting a partner (${summary.unassignedItems || 0} items)`,
      action: "Assign Now",
      link: "/admin/orders",
      urgent: summary.unassignedOrders > 0,
      color: "border-red-200 bg-red-50"
    },
    {
      title: "Pending Merchant Approvals",
      count: summary.pendingMerchants || 0,
      description: "New merchants awaiting approval",
      action: "Review Applications",
      link: "/admin/merchants",
      urgent: summary.pendingMerchants > 0,
      color: "border-orange-200 bg-orange-50"
    },
    {
      title: "Low Stock Alerts",
      count: summary.lowStockItems || 0,
      description: `Partner listings (each size counted) with under ${summary.lowStockThreshold || 10} in stock`,
      action: "View Products",
      link: "/admin/products",
      color: "border-yellow-200 bg-yellow-50"
    }
  ];

  const statusCounts = dashboard?.statusCounts || {};
  const zones = dashboard?.thisMonthByArea?.byZone || [];

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-7xl mx-auto px-4 md:px-8 space-y-8">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-gray-600">Today's critical metrics and action items</p>
        </div>
        <div className="flex items-center space-x-2 bg-blue-100 px-4 py-2 rounded-lg">
          <div className="w-3 h-3 bg-blue-500 rounded-full animate-pulse"></div>
          <span className="text-blue-700 font-medium">Live</span>
        </div>
      </div>

      {/* Critical Metrics - What Admin Needs to Know Right Now */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {criticalStats.map((stat) => (
          <div key={stat.name} className={`bg-white rounded-lg shadow-sm border-2 ${
            stat.urgent ? 'border-red-200 bg-red-50' : 
            stat.isToday ? 'border-blue-200 bg-blue-50' : 'border-gray-200'
          } p-6 hover:shadow-md transition-shadow`}>
            <div className="flex items-center justify-between">
              <div className="flex items-center">
                <div className={`p-3 rounded-lg ${stat.color}`}>
                  <stat.icon className="h-6 w-6 text-white" />
                </div>
                <div className="ml-4">
                  <p className="text-sm font-medium text-gray-600">{stat.name}</p>
                  <p className="text-2xl font-bold text-gray-900">{stat.value}</p>
                  <p className="text-xs text-gray-500">{stat.subtitle}</p>
                </div>
              </div>
              <div className="text-right">
                {stat.change && (
                  <div className={`text-xs px-2 py-1 rounded mb-1 ${
                    stat.change.startsWith('-') ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'
                  }`}>
                    {stat.change}
                  </div>
                )}
                {stat.urgent && (
                  <div className="text-xs bg-red-100 text-red-800 px-2 py-1 rounded animate-pulse">
                    ACTION NEEDED
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Action Items - Things Admin Needs to Do */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-6 flex items-center">
          ⚡ Action Items
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {actionItems.map((item, index) => (
            <div key={index} className={`p-6 rounded-lg border-2 ${item.color} ${
              item.urgent ? 'ring-2 ring-red-200' : ''
            }`}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-semibold text-gray-900 flex items-center">
                  {item.urgent && <span className="text-red-500 mr-2">🚨</span>}
                  {item.title}
                </h3>
                <span className={`text-2xl font-bold ${
                  item.urgent ? 'text-red-600' : 'text-gray-700'
                }`}>
                  {item.count}
                </span>
              </div>
              <p className="text-sm text-gray-600 mb-4">{item.description}</p>
              <button 
                onClick={() => window.location.href = item.link}
                className={`w-full px-4 py-2 rounded-lg font-medium transition-colors ${
                  item.urgent 
                    ? 'bg-red-600 hover:bg-red-700 text-white' 
                    : 'bg-blue-600 hover:bg-blue-700 text-white'
                }`}
              >
                {item.action}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Orders by status (all orders) */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Orders by Status</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {Object.entries(STATUS_LABELS).map(([status, label]) => (
            <div key={status} className="text-center p-3 rounded-lg bg-gray-50">
              <div className="text-2xl font-bold text-gray-900">{statusCounts[status] || 0}</div>
              <div className="text-xs text-gray-600">{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* This month by zone */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-lg font-semibold text-gray-900">This Month by Zone (delivered)</h2>
          <button
            onClick={() => window.location.href = '/admin/earnings'}
            className="text-blue-600 hover:text-blue-800 font-medium text-sm"
          >
            Earnings by area →
          </button>
        </div>
        {zones.length === 0 ? (
          <p className="text-gray-500 text-sm">No delivered orders this month yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="text-left py-2">Zone</th>
                  <th className="text-right py-2">Orders</th>
                  <th className="text-right py-2">GMV</th>
                  <th className="text-right py-2">Commission</th>
                  <th className="text-right py-2">Net earnings</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {zones.map((z) => (
                  <tr key={z.zone}>
                    <td className="py-2 font-medium text-gray-900">{z.zone}</td>
                    <td className="py-2 text-right">{z.orders}</td>
                    <td className="py-2 text-right">{rupees(z.codCollected)}</td>
                    <td className="py-2 text-right">{rupees(z.commission)}</td>
                    <td className="py-2 text-right font-semibold">{rupees(z.netEarnings)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick Platform Health Overview */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-6">Platform Health</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {overviewStats.map((stat, index) => (
            <div key={index} className="text-center p-4 rounded-lg bg-gray-50">
              <div className={`inline-flex px-4 py-2 rounded-full ${stat.color} font-bold text-3xl mb-2`}>
                {stat.value}
              </div>
              <p className="font-medium text-gray-900">{stat.name}</p>
              <p className="text-sm text-gray-500">{stat.subtitle}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Quick Access to Recent Orders - Only Most Critical */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-lg font-semibold text-gray-900">Recent Critical Orders</h2>
          <button 
            onClick={() => window.location.href = '/admin/orders'}
            className="text-blue-600 hover:text-blue-800 font-medium text-sm"
          >
            View All Orders →
          </button>
        </div>
        <div className="space-y-3">
          {dashboard?.recentOrders?.slice(0, 3).map((order) => (
            <div key={order._id} className="flex justify-between items-center p-3 bg-gray-50 rounded-lg">
              <div>
                <p className="font-medium text-gray-900">Order #{order.orderNumber}</p>
                <p className="text-sm text-gray-600">{order.customerName}</p>
              </div>
              <div className="text-right">
                <p className="font-bold text-gray-900">{rupees(order.totalAmount)}</p>
                <span className={`text-xs px-2 py-1 rounded-full ${
                  order.orderStatus === 'pending' ? 'bg-yellow-100 text-yellow-800' :
                  order.orderStatus === 'processing' ? 'bg-blue-100 text-blue-800' :
                  'bg-green-100 text-green-800'
                }`}>
                  {order.orderStatus}
                </span>
              </div>
            </div>
          )) || <p className="text-gray-500">No recent orders</p>}
        </div>
      </div>

      {/* Quick Navigation to Other Sections */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-6">Quick Navigation</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
          <button 
            onClick={() => window.location.href = '/admin/analytics'}
            className="p-4 text-center bg-blue-50 hover:bg-blue-100 rounded-lg border border-blue-200 transition-colors"
          >
            <div className="text-2xl mb-2">📊</div>
            <div className="font-medium text-gray-900">Detailed Analytics</div>
            <div className="text-xs text-gray-500">Charts & Trends</div>
          </button>
          
          <button 
            onClick={() => window.location.href = '/admin/users'}
            className="p-4 text-center bg-green-50 hover:bg-green-100 rounded-lg border border-green-200 transition-colors"
          >
            <div className="text-2xl mb-2">👥</div>
            <div className="font-medium text-gray-900">User Management</div>
            <div className="text-xs text-gray-500">Customers & Roles</div>
          </button>
          
          <button 
            onClick={() => window.location.href = '/admin/merchants'}
            className="p-4 text-center bg-purple-50 hover:bg-purple-100 rounded-lg border border-purple-200 transition-colors"
          >
            <div className="text-2xl mb-2">🏪</div>
            <div className="font-medium text-gray-900">Merchants</div>
            <div className="text-xs text-gray-500">Approvals & Management</div>
          </button>
          
          <button 
            onClick={() => window.location.href = '/admin/products'}
            className="p-4 text-center bg-orange-50 hover:bg-orange-100 rounded-lg border border-orange-200 transition-colors"
          >
            <div className="text-2xl mb-2">📦</div>
            <div className="font-medium text-gray-900">Products</div>
            <div className="text-xs text-gray-500">Catalog & Inventory</div>
          </button>
        </div>
      </div>
      </div>
    </div>
  );
};

export default AdminDashboard;
