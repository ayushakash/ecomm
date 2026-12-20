import React, { useEffect, useState } from 'react';
import { formatIstDate, rupees } from '../../utils/finance';

const STATUS_STYLE = {
  pending: 'bg-yellow-100 text-yellow-800',
  processing: 'bg-blue-100 text-blue-800',
  settled: 'bg-green-100 text-green-800',
  paid: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-100 text-gray-600'
};

const LINE_STATUS_LABEL = { pending: 'Unsettled', processing: 'In settlement', settled: 'Settled' };
const SETTLEMENT_STATUS_LABEL = { pending: 'Awaiting payment', paid: 'Paid', cancelled: 'Cancelled' };

export const StatusPill = ({ status, settlement = false }) => (
  <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_STYLE[status] || 'bg-gray-100 text-gray-700'}`}>
    {(settlement ? SETTLEMENT_STATUS_LABEL : LINE_STATUS_LABEL)[status] || status}
  </span>
);

/**
 * Signed amount due (> 0: partner pays Chardeevari, < 0: Chardeevari pays the partner) in words,
 * for the merchant ('you') or the admin ('partner') — never a raw negative rupee figure.
 */
export const dueLabel = (amountDue, viewer = 'merchant') => {
  const amount = Number(amountDue) || 0;
  if (amount === 0) return 'Nothing due';
  if (viewer === 'admin') {
    return amount > 0 ? `Partner pays ${rupees(amount)}` : `Chardeevari pays partner ${rupees(-amount)}`;
  }
  return amount > 0 ? `Pay Chardeevari ${rupees(amount)}` : `Chardeevari pays you ${rupees(-amount)}`;
};

/** Pilot counter: delivered orders and free (0-commission) orders used. */
export const OrderCounter = ({ counter }) => {
  if (!counter) return null;
  const pilot = counter.commissionModel === 'pilot';
  return (
    <div className="text-sm text-gray-700">
      <span className="font-semibold">{counter.deliveredOrders}</span> delivered orders
      {pilot && (
        <>
          {' · '}free orders used <span className="font-semibold">{counter.freeOrdersUsed}/{counter.freeOrdersPerMerchant}</span>
          {counter.freeOrdersLeft > 0 && <span className="text-green-700"> ({counter.freeOrdersLeft} left, no commission)</span>}
        </>
      )}
    </div>
  );
};

/** Order-wise statement lines (delivered orders only). */
export const StatementTable = ({ lines = [], totals, showStatus = true }) => (
  <div className="overflow-x-auto">
    <table className="min-w-full divide-y divide-gray-200 text-sm">
      <thead className="bg-gray-50">
        <tr className="text-xs text-gray-500 uppercase">
          <th className="px-3 py-2 text-left">Order</th>
          <th className="px-3 py-2 text-left">Delivered</th>
          <th className="px-3 py-2 text-right">Cash collected</th>
          <th className="px-3 py-2 text-right">Commission</th>
          <th className="px-3 py-2 text-right">Delivery / fee / GST</th>
          <th className="px-3 py-2 text-right" title="Negative: Chardeevari owes the partner">Due to Chardeevari</th>
          <th className="px-3 py-2 text-right">You keep</th>
          {showStatus && <th className="px-3 py-2 text-left">Status</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100">
        {lines.map((l) => (
          <tr key={String(l.payoutId)}>
            <td className="px-3 py-2 font-medium text-gray-900 whitespace-nowrap">
              #{l.orderNumber}
              {l.freeOrder && <span className="ml-2 text-xs text-green-700">free order</span>}
            </td>
            <td className="px-3 py-2 whitespace-nowrap">{formatIstDate(l.deliveredAt)}</td>
            <td className="px-3 py-2 text-right">{rupees(l.codCollected)}</td>
            <td className="px-3 py-2 text-right">{rupees(l.commission)}</td>
            <td className="px-3 py-2 text-right">{rupees(l.platformShares)}</td>
            <td className="px-3 py-2 text-right font-semibold">{rupees(l.amountDue)}</td>
            <td className="px-3 py-2 text-right">{rupees(l.merchantNet)}</td>
            {showStatus && <td className="px-3 py-2"><StatusPill status={l.settlementStatus} /></td>}
          </tr>
        ))}
      </tbody>
      {totals && (
        <tfoot className="bg-gray-50 font-semibold">
          <tr>
            <td className="px-3 py-2" colSpan={2}>Total ({totals.orders} orders)</td>
            <td className="px-3 py-2 text-right">{rupees(totals.codCollected)}</td>
            <td className="px-3 py-2 text-right">{rupees(totals.commission)}</td>
            <td className="px-3 py-2 text-right">{rupees(totals.platformShares)}</td>
            <td className="px-3 py-2 text-right">{rupees(totals.amountDue)}</td>
            <td className="px-3 py-2 text-right">{rupees(totals.merchantNet)}</td>
            {showStatus && <td />}
          </tr>
        </tfoot>
      )}
    </table>
  </div>
);

const emptyDetails = { upiId: '', payoutUpiName: '', bankAccount: { holderName: '', number: '', ifsc: '' } };

/** UPI / bank details form; onSave(details) returns a promise. */
export const PaymentDetailsForm = ({ details, onSave, saving }) => {
  const [form, setForm] = useState(emptyDetails);
  useEffect(() => {
    if (details) setForm({ ...emptyDetails, ...details, bankAccount: { ...emptyDetails.bankAccount, ...details.bankAccount } });
  }, [details]);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setBank = (key) => (e) => setForm((f) => ({ ...f, bankAccount: { ...f.bankAccount, [key]: e.target.value } }));
  const input = 'mt-1 w-full border border-gray-300 rounded-md px-3 py-2 text-sm';

  return (
    <form
      className="grid grid-cols-1 md:grid-cols-2 gap-4"
      onSubmit={(e) => { e.preventDefault(); onSave(form); }}
    >
      <label className="text-sm font-medium text-gray-700">
        UPI ID
        <input className={input} value={form.upiId} onChange={set('upiId')} placeholder="name@okaxis" />
      </label>
      <label className="text-sm font-medium text-gray-700">
        Name on UPI
        <input className={input} value={form.payoutUpiName} onChange={set('payoutUpiName')} />
      </label>
      <label className="text-sm font-medium text-gray-700">
        Bank account holder (optional)
        <input className={input} value={form.bankAccount.holderName} onChange={setBank('holderName')} />
      </label>
      <label className="text-sm font-medium text-gray-700">
        Account number (optional)
        <input className={input} value={form.bankAccount.number} onChange={setBank('number')} inputMode="numeric" />
      </label>
      <label className="text-sm font-medium text-gray-700">
        IFSC (optional)
        <input className={input} value={form.bankAccount.ifsc} onChange={setBank('ifsc')} />
      </label>
      <div className="flex items-end">
        <button type="submit" disabled={saving} className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save payment details'}
        </button>
      </div>
    </form>
  );
};
