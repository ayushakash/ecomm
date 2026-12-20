import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { settlementAPI } from '../../services/api';
import { formatIstDate, istYmd, rupees, upiPayLink } from '../../utils/finance';
import {
  OrderCounter, PaymentDetailsForm, StatementTable, StatusPill, dueLabel
} from '../../components/settlements/SettlementParts';

const errorMessage = (error, fallback) => error?.response?.data?.message || fallback;
const input = 'border border-gray-300 rounded-md px-2 py-1.5 text-sm';

/**
 * Create-settlement form for one merchant, with a statement preview of the chosen period.
 * Defaults to every due payout: oldest unsettled delivery day → today (the partner card's "Due").
 */
const CreateSettlement = ({ merchant, onDone }) => {
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState(() => ({ from: merchant.oldestUnsettled || istYmd(), to: istYmd() }));
  const [notes, setNotes] = useState('');
  const valid = period.from && period.to && period.from <= period.to;

  const { data: preview, isLoading } = useQuery({
    queryKey: ['admin-statement', merchant.merchantId, period.from, period.to],
    queryFn: () => settlementAPI.getStatement({ merchantId: merchant.merchantId, from: period.from, to: period.to }),
    enabled: Boolean(valid)
  });
  const unsettledLines = (preview?.lines || []).filter((l) => l.settlementStatus === 'pending' && !l.settlementId);

  const create = useMutation({
    mutationFn: () => settlementAPI.create({ merchantId: merchant.merchantId, ...period, notes }),
    onSuccess: (s) => {
      toast.success(`Settlement created: ${dueLabel(s.totals.amountDue, 'admin')}`);
      queryClient.invalidateQueries({ queryKey: ['settlement-dues'] });
      queryClient.invalidateQueries({ queryKey: ['settlements'] });
      onDone();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not create settlement'))
  });

  return (
    <div className="bg-gray-50 border rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">From<br /><input type="date" className={input} value={period.from} max={period.to}
          onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} /></label>
        <label className="text-sm">To<br /><input type="date" className={input} value={period.to} min={period.from} max={istYmd()}
          onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} /></label>
        <label className="text-sm flex-1 min-w-[12rem]">Notes<br /><input className={`${input} w-full`} value={notes}
          onChange={(e) => setNotes(e.target.value)} /></label>
        <button
          className="bg-blue-600 text-white px-4 py-2 rounded-md text-sm disabled:opacity-50"
          disabled={!valid || !unsettledLines.length || create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? 'Creating…' : `Create settlement (${unsettledLines.length} orders)`}
        </button>
        <button className="px-3 py-2 text-sm border rounded-md" onClick={onDone}>Close</button>
      </div>
      <p className="text-xs text-gray-600">Orders delivered in this period (India time) that are not settled yet. Undelivered orders are never included.</p>
      {isLoading ? <p className="text-sm">Loading…</p> : <StatementTable lines={preview?.lines || []} totals={preview?.totals} />}
    </div>
  );
};

/** Mark-paid / cancel controls and lines of one settlement. */
const SettlementRow = ({ settlement }) => {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [upiRef, setUpiRef] = useState('');
  const owesPartner = settlement.totals.amountDue < 0;
  const payee = settlement.payee;
  const canPayPartner = Boolean(payee?.upiId || payee?.bankAccount?.number);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['settlements'] });
    queryClient.invalidateQueries({ queryKey: ['settlement-dues'] });
    queryClient.invalidateQueries({ queryKey: ['settlement', settlement._id] });
  };
  const { data: detail } = useQuery({
    queryKey: ['settlement', settlement._id],
    queryFn: () => settlementAPI.get(settlement._id),
    enabled: open
  });
  const pay = useMutation({
    mutationFn: () => settlementAPI.pay(settlement._id, { upiRef }),
    onSuccess: () => { toast.success('Marked paid'); refresh(); },
    onError: (error) => toast.error(errorMessage(error, 'Could not mark paid'))
  });
  const cancel = useMutation({
    mutationFn: () => settlementAPI.cancel(settlement._id, 'Cancelled by admin'),
    onSuccess: () => { toast.success('Settlement cancelled; orders released'); refresh(); },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel'))
  });

  return (
    <>
      <tr className="align-top">
        <td className="px-3 py-2 font-medium">{settlement.merchantName}</td>
        <td className="px-3 py-2 whitespace-nowrap">{formatIstDate(settlement.fromDate)} – {formatIstDate(settlement.toDate)}</td>
        <td className="px-3 py-2 text-right">{settlement.totals.orders}</td>
        <td className="px-3 py-2 text-right">{rupees(settlement.totals.codCollected)}</td>
        <td className="px-3 py-2 text-right">{rupees(settlement.totals.commission)}</td>
        <td className="px-3 py-2 text-right font-semibold">{dueLabel(settlement.totals.amountDue, 'admin')}</td>
        <td className="px-3 py-2"><StatusPill status={settlement.status} settlement /></td>
        <td className="px-3 py-2 text-xs">
          {settlement.status === 'paid' && `${formatIstDate(settlement.paidAt)} · ${settlement.upiRef || '—'}`}
          {settlement.status === 'pending' && owesPartner && (
            <div className="mb-2">
              {payee?.upiId ? (
                <a
                  className="inline-block bg-indigo-600 text-white px-3 py-1.5 rounded-md"
                  href={upiPayLink({
                    upiId: payee.upiId,
                    payeeName: payee.payoutUpiName || settlement.merchantName,
                    amount: -settlement.totals.amountDue,
                    note: `Chardeevari settlement ${settlement.fromDate} to ${settlement.toDate}`
                  })}
                >
                  Pay partner {rupees(-settlement.totals.amountDue)} to {payee.upiId}
                </a>
              ) : payee?.bankAccount?.number ? (
                <span>Pay to A/c {payee.bankAccount.number} · {payee.bankAccount.ifsc} ({payee.bankAccount.holderName})</span>
              ) : (
                <span className="text-red-700">Partner has no UPI / bank details — add them under “Payment details” first.</span>
              )}
            </div>
          )}
          {settlement.status === 'pending' && (
            <div className="flex flex-wrap gap-2">
              <input className={input} placeholder="UPI ref / UTR" value={upiRef} onChange={(e) => setUpiRef(e.target.value)} />
              <button
                className="bg-green-600 text-white px-3 py-1.5 rounded-md disabled:opacity-50"
                disabled={pay.isPending || (settlement.totals.amountDue !== 0 && !upiRef.trim()) || (owesPartner && !canPayPartner)}
                onClick={() => pay.mutate()}
              >
                {owesPartner ? 'Record payment to partner' : 'Mark received'}
              </button>
              <button
                className="border border-red-300 text-red-700 px-3 py-1.5 rounded-md disabled:opacity-50"
                disabled={cancel.isPending}
                onClick={() => window.confirm('Cancel this settlement? Its orders become unsettled again.') && cancel.mutate()}
              >
                Cancel
              </button>
            </div>
          )}
          {settlement.notes && <div className="text-gray-500 mt-1">{settlement.notes}</div>}
        </td>
        <td className="px-3 py-2">
          <button className="text-blue-600 text-xs" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Orders'}</button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={9} className="px-3 pb-3">
            {detail ? <StatementTable lines={detail.settlement.lines} totals={detail.settlement.totals} showStatus={false} /> : 'Loading…'}
          </td>
        </tr>
      )}
    </>
  );
};

const Settlements = () => {
  const queryClient = useQueryClient();
  const [creatingFor, setCreatingFor] = useState(null);
  const [editingDetailsFor, setEditingDetailsFor] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');

  const { data: dues, isLoading: duesLoading } = useQuery({
    queryKey: ['settlement-dues'],
    queryFn: () => settlementAPI.getDues()
  });
  const { data: settlements = [] } = useQuery({
    queryKey: ['settlements', statusFilter],
    queryFn: () => settlementAPI.list(statusFilter ? { status: statusFilter } : {})
  });

  const saveDetails = useMutation({
    mutationFn: ({ merchantId, details }) => settlementAPI.saveMerchantPaymentDetails(merchantId, details),
    onSuccess: () => {
      toast.success('Payment details saved');
      queryClient.invalidateQueries({ queryKey: ['settlement-dues'] });
      queryClient.invalidateQueries({ queryKey: ['settlements'] });
      setEditingDetailsFor(null);
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not save payment details'))
  });

  const merchants = dues?.merchants || [];
  const totalDue = merchants.reduce((s, m) => s + m.due.amountDue, 0);

  return (
    <div className="p-6 space-y-8">
      <div>
        <h1 className="text-2xl font-bold">Partner Settlements</h1>
        <p className="text-sm text-gray-600 mt-1">
          Partners collect cash on delivery. Settle their dues weekly: create a settlement for delivered orders,
          then record the UPI reference (partner → Chardeevari, or Chardeevari → partner when the amount is negative).
          Net due now: <span className="font-semibold">{dueLabel(totalDue, 'admin')}</span>
        </p>
      </div>

      <div className="bg-white rounded-lg shadow">
        <h2 className="text-lg font-semibold px-4 py-3 border-b">Dues by partner</h2>
        {duesLoading ? (
          <div className="p-6 text-center">Loading…</div>
        ) : (
          <div className="divide-y">
            {merchants.map((m) => (
              <div key={m.merchantId} className="p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="font-semibold text-gray-900">{m.merchantName} <span className="text-xs text-gray-500">{m.area}</span></p>
                    <OrderCounter counter={m.counter} />
                    <p className="text-xs text-gray-500">
                      UPI: {m.upiId ? <span className="font-mono">{m.upiId}</span> : 'not set'}
                      {m.phone && ` · ${m.phone}`}
                    </p>
                  </div>
                  <div className="grid grid-cols-3 gap-6 text-sm text-right">
                    <div>
                      <p className="text-xs text-gray-500">Due (delivered, unsettled)</p>
                      <p className="font-bold">{dueLabel(m.due.amountDue, 'admin')}</p>
                      <p className="text-xs text-gray-500">
                        {m.due.orders} orders{m.oldestUnsettled && ` · since ${formatIstDate(m.oldestUnsettled)}`}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">In settlement</p>
                      <p className="font-bold">{dueLabel(m.inSettlement.amountDue, 'admin')}</p>
                      <p className="text-xs text-gray-500">{m.inSettlement.orders} orders</p>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500">Not delivered yet</p>
                      <p className="font-bold">{m.upcoming.orders} orders</p>
                      <p className="text-xs text-gray-500">Later: {dueLabel(m.upcoming.amountDue, 'admin')}</p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      className="bg-blue-600 text-white px-3 py-1.5 rounded-md text-sm disabled:opacity-40"
                      disabled={!m.due.orders}
                      onClick={() => setCreatingFor(creatingFor === m.merchantId ? null : m.merchantId)}
                    >
                      Settle
                    </button>
                    <button
                      className="border px-3 py-1.5 rounded-md text-sm"
                      onClick={() => setEditingDetailsFor(editingDetailsFor === m.merchantId ? null : m.merchantId)}
                    >
                      Payment details
                    </button>
                  </div>
                </div>
                {creatingFor === m.merchantId && <CreateSettlement merchant={m} onDone={() => setCreatingFor(null)} />}
                {editingDetailsFor === m.merchantId && (
                  <div className="bg-gray-50 border rounded-lg p-4">
                    <PaymentDetailsForm
                      details={m}
                      saving={saveDetails.isPending}
                      onSave={(details) => saveDetails.mutate({ merchantId: m.merchantId, details })}
                    />
                  </div>
                )}
              </div>
            ))}
            {!merchants.length && <div className="p-6 text-center text-gray-500">No partners yet</div>}
          </div>
        )}
      </div>

      <div className="bg-white rounded-lg shadow">
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="text-lg font-semibold">Settlements</h2>
          <select className={input} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All</option>
            <option value="pending">Awaiting payment</option>
            <option value="paid">Paid</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
        {settlements.length === 0 ? (
          <div className="p-6 text-center text-gray-500">No settlements</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="px-3 py-2 text-left">Partner</th>
                  <th className="px-3 py-2 text-left">Period</th>
                  <th className="px-3 py-2 text-right">Orders</th>
                  <th className="px-3 py-2 text-right">Cash collected</th>
                  <th className="px-3 py-2 text-right">Commission</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">Payment</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {settlements.map((s) => <SettlementRow key={s._id} settlement={s} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

export default Settlements;
