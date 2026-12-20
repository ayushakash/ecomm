import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { productAPI, settingsAPI } from '../../services/api';

// Pilot defaults: ₹5 per cement bag, 1% of steel value
const PILOT_RULES = [
  { category: 'Cement', type: 'perUnit', value: 5 },
  { category: 'Steel', type: 'percent', value: 1 }
];

const INVOICE_FIELDS = [
  { key: 'legalName', label: 'Legal name' },
  { key: 'address', label: 'Address' },
  { key: 'gstin', label: 'GSTIN (blank = Bill of Supply, no GST lines)' },
  { key: 'stateName', label: 'State' },
  { key: 'stateCode', label: 'State code' },
  { key: 'phone', label: 'Phone' }
];

const input = 'mt-1 w-full border border-gray-300 rounded-md px-3 py-2 text-sm';

const errorMessage = (error) => {
  const data = error?.response?.data;
  return data?.errors?.map((e) => e.msg).join(', ') || data?.message || 'Could not save settings';
};

/** Admin: how the platform charges partners, free pilot orders, seller details on bills, settlement UPI. */
const CommissionSettings = () => {
  const queryClient = useQueryClient();
  const { data: settings, isLoading } = useQuery({ queryKey: ['app-settings'], queryFn: settingsAPI.getSettings });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: productAPI.getCategories });
  const [form, setForm] = useState(null);

  useEffect(() => {
    if (!settings) return;
    setForm({
      commissionModel: settings.commissionModel || 'markup',
      commissionRules: (settings.commissionRules || []).map(({ category, type, value }) => ({ category, type, value })),
      freeOrdersPerMerchant: settings.freeOrdersPerMerchant ?? 20,
      invoiceInfo: { ...Object.fromEntries(INVOICE_FIELDS.map((f) => [f.key, ''])), ...settings.invoiceInfo },
      settlementUpi: { upiId: '', payeeName: '', ...settings.settlementUpi }
    });
  }, [settings]);

  const save = useMutation({
    mutationFn: () => settingsAPI.updateSettings({
      ...form,
      commissionRules: form.commissionRules
        .filter((r) => r.category.trim())
        .map((r) => ({ category: r.category.trim(), type: r.type, value: Number(r.value) })),
      freeOrdersPerMerchant: Number(form.freeOrdersPerMerchant)
    }),
    onSuccess: () => {
      toast.success('Commission & billing settings saved');
      queryClient.invalidateQueries({ queryKey: ['app-settings'] });
    },
    onError: (error) => toast.error(errorMessage(error))
  });

  if (isLoading || !form) return <div className="p-6">Loading…</div>;

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setNested = (group, key) => (e) => setForm((f) => ({ ...f, [group]: { ...f[group], [key]: e.target.value } }));
  const setRule = (index, key) => (e) => set('commissionRules',
    form.commissionRules.map((r, i) => (i === index ? { ...r, [key]: e.target.value } : r)));
  const ruleError = form.commissionRules.some((r) => r.category.trim()
    && (!(Number(r.value) >= 0) || r.value === '' || (r.type === 'percent' && Number(r.value) > 100)));

  return (
    <form
      className="p-6 space-y-8 max-w-4xl"
      onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
    >
      <div>
        <h1 className="text-2xl font-bold">Commission & Billing Settings</h1>
        <p className="text-sm text-gray-600 mt-1">Applies to orders assigned after saving. Existing payouts keep the rules they were calculated with.</p>
      </div>

      <section className="bg-white rounded-lg shadow p-6 space-y-4">
        <h2 className="text-lg font-semibold">Commission model</h2>
        <label className="flex items-start gap-3">
          <input type="radio" name="model" className="mt-1" checked={form.commissionModel === 'markup'}
            onChange={() => set('commissionModel', 'markup')} />
          <span><span className="font-medium">Markup</span> — the platform keeps selling price − partner cost.</span>
        </label>
        <label className="flex items-start gap-3">
          <input type="radio" name="model" className="mt-1" checked={form.commissionModel === 'pilot'}
            onChange={() => set('commissionModel', 'pilot')} />
          <span>
            <span className="font-medium">Pilot</span> — the partner keeps the sale and pays the platform the commission below,
            after its first free orders.
          </span>
        </label>

        <div className={form.commissionModel === 'pilot' ? '' : 'opacity-50'}>
          <label className="block text-sm font-medium text-gray-700 max-w-xs">
            Free orders per partner (no commission)
            <input type="number" min="0" step="1" className={input} value={form.freeOrdersPerMerchant}
              onChange={(e) => set('freeOrdersPerMerchant', e.target.value)} />
          </label>

          <div className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-medium">Commission rules (by product category)</h3>
              {form.commissionRules.length === 0 && (
                <button type="button" className="text-sm text-blue-600" onClick={() => set('commissionRules', PILOT_RULES)}>
                  Use pilot defaults (cement ₹5/bag, steel 1%)
                </button>
              )}
            </div>
            <datalist id="category-names">
              {categories.map((c) => <option key={c._id} value={c.name} />)}
            </datalist>
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-500 uppercase">
                  <th className="text-left py-1">Category</th>
                  <th className="text-left py-1">Type</th>
                  <th className="text-left py-1">Value</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {form.commissionRules.map((rule, i) => (
                  <tr key={i}>
                    <td className="pr-2 py-1">
                      <input list="category-names" className={input} value={rule.category} onChange={setRule(i, 'category')} />
                    </td>
                    <td className="pr-2 py-1">
                      <select className={input} value={rule.type} onChange={setRule(i, 'type')}>
                        <option value="perUnit">₹ per unit sold</option>
                        <option value="percent">% of line value (excl. GST)</option>
                      </select>
                    </td>
                    <td className="pr-2 py-1">
                      <input type="number" min="0" max={rule.type === 'percent' ? 100 : undefined} step="0.01" className={input}
                        value={rule.value} onChange={setRule(i, 'value')} />
                    </td>
                    <td className="py-1">
                      <button type="button" className="text-red-600 text-sm"
                        onClick={() => set('commissionRules', form.commissionRules.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" className="mt-2 text-sm text-blue-600"
              onClick={() => set('commissionRules', [...form.commissionRules, { category: '', type: 'perUnit', value: 0 }])}>
              + Add rule
            </button>
            <p className="text-xs text-gray-500 mt-2">Categories without a rule carry no commission under the pilot model.</p>
            {ruleError && <p className="text-sm text-red-600 mt-1">Values must be 0 or more; percentages at most 100.</p>}
          </div>
        </div>
      </section>

      <section className="bg-white rounded-lg shadow p-6">
        <h2 className="text-lg font-semibold mb-1">Settlement UPI</h2>
        <p className="text-sm text-gray-600 mb-4">Partners pay their weekly dues to this UPI ID.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="text-sm font-medium text-gray-700">UPI ID
            <input className={input} value={form.settlementUpi.upiId} onChange={setNested('settlementUpi', 'upiId')} placeholder="chardeevari@okhdfc" />
          </label>
          <label className="text-sm font-medium text-gray-700">Payee name
            <input className={input} value={form.settlementUpi.payeeName} onChange={setNested('settlementUpi', 'payeeName')} />
          </label>
        </div>
      </section>

      <section className="bg-white rounded-lg shadow p-6">
        <h2 className="text-lg font-semibold mb-1">Seller details on bills</h2>
        <p className="text-sm text-gray-600 mb-4">Printed on customer bills and tax invoices.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {INVOICE_FIELDS.map((f) => (
            <label key={f.key} className="text-sm font-medium text-gray-700">{f.label}
              <input className={input} value={form.invoiceInfo[f.key] || ''} onChange={setNested('invoiceInfo', f.key)} />
            </label>
          ))}
        </div>
      </section>

      <button type="submit" disabled={save.isPending || ruleError}
        className="bg-blue-600 text-white px-6 py-2 rounded-md hover:bg-blue-700 disabled:opacity-50">
        {save.isPending ? 'Saving…' : 'Save settings'}
      </button>
    </form>
  );
};

export default CommissionSettings;
