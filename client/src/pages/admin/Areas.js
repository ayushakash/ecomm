import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { PencilSquareIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { areaAPI } from '../../services/api';

const ZONES = ['Central', 'North', 'East', 'South/West', 'Outskirts'];

const emptyForm = { name: '', zone: 'Central', lat: '', lng: '', radiusKm: '3', pincodes: '', displayOrder: '0', isActive: true };

const toForm = (area) => ({
  name: area.name,
  zone: area.zone,
  lat: area.center?.lat ?? '',
  lng: area.center?.lng ?? '',
  radiusKm: String(area.radiusKm ?? 3),
  pincodes: (area.pincodes || []).join(', '),
  displayOrder: String(area.displayOrder ?? 0),
  isActive: area.isActive !== false,
});

const toPayload = (form) => ({
  name: form.name.trim(),
  zone: form.zone,
  center: form.lat !== '' && form.lng !== '' ? { lat: Number(form.lat), lng: Number(form.lng) } : { lat: null, lng: null },
  radiusKm: Number(form.radiusKm) || 0,
  pincodes: form.pincodes.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean),
  displayOrder: parseInt(form.displayOrder, 10) || 0,
  isActive: form.isActive,
});

const errorMessage = (error, fallback) =>
  error?.response?.data?.message || error?.response?.data?.errors?.[0]?.msg || fallback;

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-primary-500 focus:border-transparent';

const AreaForm = ({ initial, saving, onSave, onCancel }) => {
  const [form, setForm] = useState(initial);
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); onSave(toPayload(form)); }}
      className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 bg-gray-50 border-t border-gray-200"
    >
      <label className="col-span-2 text-xs font-medium text-gray-600">Name
        <input required value={form.name} onChange={set('name')} className={inputClass} />
      </label>
      <label className="text-xs font-medium text-gray-600">Zone
        <select value={form.zone} onChange={set('zone')} className={inputClass}>
          {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-gray-600">Order in zone
        <input type="number" value={form.displayOrder} onChange={set('displayOrder')} className={inputClass} />
      </label>
      <label className="text-xs font-medium text-gray-600">Center latitude
        <input type="number" step="any" value={form.lat} onChange={set('lat')} placeholder="23.38" className={inputClass} />
      </label>
      <label className="text-xs font-medium text-gray-600">Center longitude
        <input type="number" step="any" value={form.lng} onChange={set('lng')} placeholder="85.35" className={inputClass} />
      </label>
      <label className="text-xs font-medium text-gray-600">Radius (km)
        <input type="number" step="0.1" min="0" value={form.radiusKm} onChange={set('radiusKm')} className={inputClass} />
      </label>
      <label className="flex items-end gap-2 text-sm text-gray-700 pb-2">
        <input type="checkbox" checked={form.isActive} onChange={set('isActive')} className="h-4 w-4 rounded border-gray-300" />
        Active
      </label>
      <label className="col-span-2 sm:col-span-4 text-xs font-medium text-gray-600">Pincodes (comma separated)
        <input value={form.pincodes} onChange={set('pincodes')} placeholder="834001, 834009" className={inputClass} />
      </label>
      <div className="col-span-2 sm:col-span-4 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-100">Cancel</button>
        <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 disabled:opacity-60 rounded-lg">
          {saving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </form>
  );
};

const Areas = () => {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(null); // area _id | 'new' | null

  const { data, isLoading } = useQuery({ queryKey: ['admin-areas'], queryFn: areaAPI.listAll });

  const grouped = useMemo(() => {
    const areas = data?.areas || [];
    return ZONES.map((zone) => ({ zone, areas: areas.filter((a) => a.zone === zone) }));
  }, [data]);

  const onDone = (message) => {
    queryClient.invalidateQueries({ queryKey: ['admin-areas'] });
    queryClient.invalidateQueries({ queryKey: ['areas'] });
    setEditing(null);
    toast.success(message);
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }) => (id ? areaAPI.update(id, payload) : areaAPI.create(payload)),
    onSuccess: (_res, { id }) => onDone(id ? 'Area updated' : 'Area added'),
    onError: (error) => toast.error(errorMessage(error, 'Failed to save area')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => areaAPI.remove(id),
    onSuccess: () => onDone('Area deleted'),
    onError: (error) => toast.error(errorMessage(error, 'Failed to delete area')),
  });

  const handleDelete = (area) => {
    if (window.confirm(`Delete ${area.name}? Areas in use can only be marked inactive.`)) deleteMutation.mutate(area._id);
  };

  const total = data?.areas?.length || 0;

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Areas</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            {total} Ranchi areas by zone. Customers are matched to the nearest area center within 1.5× its radius, else by pincode.
          </p>
        </div>
        <button
          onClick={() => setEditing('new')}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-lg"
        >
          <PlusIcon className="h-4 w-4" />
          Add area
        </button>
      </div>

      {editing === 'new' && (
        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <AreaForm
            initial={emptyForm}
            saving={saveMutation.isPending}
            onSave={(payload) => saveMutation.mutate({ id: null, payload })}
            onCancel={() => setEditing(null)}
          />
        </div>
      )}

      {isLoading ? (
        <div className="py-16 text-center text-gray-400 text-sm">Loading...</div>
      ) : total === 0 ? (
        <div className="py-16 text-center text-gray-400 text-sm">
          No areas yet. Run <code className="px-1 bg-gray-100 rounded">node scripts/seedAreas.js</code> or add one.
        </div>
      ) : (
        grouped.filter((g) => g.areas.length).map(({ zone, areas }) => (
          <div key={zone} className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">{zone}</h2>
              <span className="text-xs text-gray-500">{areas.length} areas</span>
            </div>
            <ul className="divide-y divide-gray-100">
              {areas.map((area) => (
                <li key={area._id}>
                  <div className="flex items-center gap-3 px-4 py-3 text-sm">
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-gray-900">
                        {area.name}
                        {area.isActive === false && (
                          <span className="ml-2 inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-600">Inactive</span>
                        )}
                      </p>
                      <p className="text-xs text-gray-500">
                        {area.center?.lat != null ? `${area.center.lat}, ${area.center.lng}` : 'No center'}
                        {' · '}{area.radiusKm} km
                        {area.pincodes?.length ? ` · ${area.pincodes.join(', ')}` : ''}
                      </p>
                    </div>
                    <button
                      onClick={() => setEditing(editing === area._id ? null : area._id)}
                      className="p-1.5 text-gray-400 hover:text-primary-600 hover:bg-primary-50 rounded"
                      title="Edit area"
                    >
                      <PencilSquareIcon className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleDelete(area)}
                      className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded"
                      title="Delete area"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                  {editing === area._id && (
                    <AreaForm
                      initial={toForm(area)}
                      saving={saveMutation.isPending}
                      onSave={(payload) => saveMutation.mutate({ id: area._id, payload })}
                      onCancel={() => setEditing(null)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
};

export default Areas;
