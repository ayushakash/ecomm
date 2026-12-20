import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { settlementAPI } from '../../services/api';
import { addDaysYmd, formatIstDate, istWeekStartYmd, rupees, upiPayLink } from '../../utils/finance';
import {
  OrderCounter, PaymentDetailsForm, StatementTable, StatusPill, dueLabel
} from '../../components/settlements/SettlementParts';

const errorMessage = (error, fallback) => error?.response?.data?.message || fallback;

// Full class names so Tailwind keeps them
const TONES = {
  gray: 'bg-gray-50 border-gray-200 text-gray-800',
  red: 'bg-red-50 border-red-200 text-red-800',
  green: 'bg-green-50 border-green-200 text-green-800',
  blue: 'bg-blue-50 border-blue-200 text-blue-800'
};

const Card = ({ title, amount, subtitle, tone = 'gray' }) => (
  <div className={`rounded-lg p-4 border ${TONES[tone]}`}>
    <p className="text-xs text-gray-600 mb-1">{title}</p>
    <p className="text-2xl font-bold">{amount}</p>
    {subtitle && <p className="text-xs text-gray-500 mt-1">{subtitle}</p>}
  </div>
);

/**
 * Merchant payouts: what is due to the platform for DELIVERED orders (settled weekly by UPI),
 * the weekly statement and past settlements. Orders not delivered yet are shown but never asked for.
 */
const Payouts = () => {
  const queryClient = useQueryClient();
  const [weekStart, setWeekStart] = useState(istWeekStartYmd());
  const weekEnd = addDaysYmd(weekStart, 6);
  const thisWeek = istWeekStartYmd();

  const { data: summary, isLoading } = useQuery({
    queryKey: ['merchant-settlement-summary'],
    queryFn: () => settlementAPI.getSummary()
  });
  const { data: statement, isLoading: statementLoading } = useQuery({
    queryKey: ['merchant-statement', weekStart],
    queryFn: () => settlementAPI.getStatement({ from: weekStart, to: weekEnd })
  });
  const { data: settlements = [] } = useQuery({
    queryKey: ['merchant-settlements'],
    queryFn: () => settlementAPI.list()
  });

  const saveDetails = useMutation({
    mutationFn: settlementAPI.savePaymentDetails,
    onSuccess: () => {
      toast.success('Payment details saved');
      queryClient.invalidateQueries({ queryKey: ['merchant-settlement-summary'] });
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not save payment details'))
  });

  const due = summary?.due?.amountDue || 0;
  const payTo = summary?.payTo;
  const openSettlements = settlements.filter((s) => s.status === 'pending');
  const toPay = openSettlements.filter((s) => s.totals.amountDue > 0);

  return (
    <div className="p-6 space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Payouts & Settlements</h1>
        <p className="text-sm text-gray-600 mt-1">
          You collect cash on delivery and pay Chardeevari its share weekly by UPI. When Chardeevari owes you
          (for example a free order with an app discount), it pays you instead. Only delivered orders are due.
        </p>
      </div>

      {isLoading ? (
        <div className="text-center py-8">Loading...</div>
      ) : summary && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card
              title="Due now (delivered, not settled)"
              amount={dueLabel(due)}
              subtitle={`${summary.due.orders} orders · cash collected ${rupees(summary.due.codCollected)}`}
              tone={due > 0 ? 'red' : 'green'}
            />
            <Card
              title="In settlement (awaiting payment)"
              amount={dueLabel(summary.inSettlement.amountDue)}
              subtitle={`${summary.inSettlement.orders} orders`}
              tone="blue"
            />
            <Card
              title="Settled so far (net paid to Chardeevari)"
              amount={rupees(summary.settled.amountDue)}
              subtitle={`${summary.settled.orders} orders · you kept ${rupees(summary.settled.merchantNet)}`}
              tone="green"
            />
            <Card
              title="Not delivered yet (not due)"
              amount={`${summary.upcoming.orders} orders`}
              subtitle={`After delivery: ${dueLabel(summary.upcoming.amountDue)}`}
            />
          </div>

          <div className="bg-white rounded-lg shadow p-4 flex flex-wrap items-center justify-between gap-3">
            <OrderCounter counter={summary.counter} />
            {toPay.length > 0 && payTo?.upiId && (
              <div className="text-sm">
                Pay settlements to UPI <span className="font-mono font-semibold">{payTo.upiId}</span>
                {payTo.payeeName && ` (${payTo.payeeName})`}
              </div>
            )}
          </div>
        </>
      )}

      {openSettlements.length > 0 && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 space-y-2">
          <h2 className="font-semibold">Open settlements</h2>
          {openSettlements.map((s) => (
            <div key={s._id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {formatIstDate(s.fromDate)} – {formatIstDate(s.toDate)} · {s.totals.orders} orders ·{' '}
                <span className="font-semibold">{dueLabel(s.totals.amountDue)}</span>
              </span>
              {s.totals.amountDue > 0 && payTo?.upiId && (
                <a
                  href={upiPayLink({
                    upiId: payTo.upiId,
                    payeeName: payTo.payeeName,
                    amount: s.totals.amountDue,
                    note: `Settlement ${s.fromDate} to ${s.toDate}`
                  })}
                  className="bg-green-600 text-white px-3 py-1.5 rounded-md hover:bg-green-700"
                >
                  Pay {rupees(s.totals.amountDue)} by UPI
                </a>
              )}
              {s.totals.amountDue < 0 && (
                <span className="text-xs text-gray-700">
                  {summary?.merchant?.upiId
                    ? <>Chardeevari will pay to your UPI <span className="font-mono">{summary.merchant.upiId}</span></>
                    : 'Add your UPI ID below so Chardeevari can pay you'}
                </span>
              )}
            </div>
          ))}
          {toPay.length > 0 && (
            <p className="text-xs text-gray-600">After paying, share the UPI reference with the Chardeevari team so they can mark it paid.</p>
          )}
        </div>
      )}

      <div className="bg-white rounded-lg shadow">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b">
          <h2 className="text-lg font-semibold">
            Weekly statement: {formatIstDate(weekStart)} – {formatIstDate(weekEnd)}
          </h2>
          <div className="flex gap-2">
            <button className="px-3 py-1.5 border rounded-md text-sm" onClick={() => setWeekStart(addDaysYmd(weekStart, -7))}>
              ← Previous week
            </button>
            <button
              className="px-3 py-1.5 border rounded-md text-sm disabled:opacity-40"
              disabled={weekStart >= thisWeek}
              onClick={() => setWeekStart(addDaysYmd(weekStart, 7))}
            >
              Next week →
            </button>
          </div>
        </div>
        {statementLoading ? (
          <div className="p-6 text-center">Loading statement...</div>
        ) : statement?.lines?.length ? (
          <>
            <StatementTable lines={statement.lines} totals={statement.totals} />
            <p className="px-4 py-3 text-sm text-gray-700 border-t">
              Still unsettled this week: <span className="font-semibold">{dueLabel(statement.unsettled.amountDue)}</span>
              {' '}({statement.unsettled.orders} orders)
            </p>
          </>
        ) : (
          <div className="p-6 text-center text-gray-500">No delivered orders this week</div>
        )}
      </div>

      <div className="bg-white rounded-lg shadow">
        <h2 className="text-lg font-semibold px-4 py-3 border-b">Settlement history</h2>
        {settlements.length === 0 ? (
          <div className="p-6 text-center text-gray-500">No settlements yet</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="px-3 py-2 text-left">Period</th>
                  <th className="px-3 py-2 text-right">Orders</th>
                  <th className="px-3 py-2 text-right">Commission</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">Paid on / UPI ref</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {settlements.map((s) => (
                  <tr key={s._id}>
                    <td className="px-3 py-2 whitespace-nowrap">{formatIstDate(s.fromDate)} – {formatIstDate(s.toDate)}</td>
                    <td className="px-3 py-2 text-right">{s.totals.orders}</td>
                    <td className="px-3 py-2 text-right">{rupees(s.totals.commission)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{dueLabel(s.totals.amountDue)}</td>
                    <td className="px-3 py-2"><StatusPill status={s.status} settlement /></td>
                    <td className="px-3 py-2">{s.paidAt ? `${formatIstDate(s.paidAt)} · ${s.upiRef || '—'}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-white rounded-lg shadow p-4">
        <h2 className="text-lg font-semibold mb-1">Your payment details</h2>
        <p className="text-sm text-gray-600 mb-4">Used when the platform owes you money in a settlement.</p>
        <PaymentDetailsForm
          details={summary?.merchant}
          onSave={(details) => saveDetails.mutate(details)}
          saving={saveDetails.isPending}
        />
      </div>
    </div>
  );
};

export default Payouts;
