import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "react-hot-toast";
import DataTable from "../../components/commonComponents/dataTable";
import { productAPI, areaAPI } from "../../services/api";
import ConfirmDeleteButton from "../../components/products/ConfirmDeleteButton";
import ExcelImportExport from "../../components/products/ExcelImportExport";
import axios from "axios";
import { compressToWebP } from "../../utils/imageUtils";

// Blank add-product form. Stock is not a catalogue field: partners hold it (Merchant → Products).
const emptyProductForm = () => ({
  category: "",
  name: "",
  description: "",
  unit: "",
  specification: "",
  images: [],
  sku: "",
  price: "",
  mrp: "",
  hsnCode: "",
  enabled: true,
  gstRate: 18,
  gstType: "exclusive",
  bulkMode: "flat", // flat | percent | perSize
  bulkTiers: [], // rows: {minQty, discountPerUnit, discountPercent, variantPrices: {label: price}}
  variants: [], // [{label, price}]
  areaPricing: [], // rows: {areaId, price, variantPrices: {label: price}}
});

/**
 * Price checks before saving (the API enforces the same): an enabled product without sizes needs a price > 0,
 * every size a label and a price > 0, MRP (if set) not below the price, HSN 4/6/8 digits.
 * @returns {{ error?: string, payload?: object }} payload has numeric price/mrp
 */
function checkProductPricing(formData) {
  const price = formData.price === "" ? 0 : Number(formData.price);
  const mrp = formData.mrp === "" ? 0 : Number(formData.mrp);
  const sizes = formData.variants;
  if (!Number.isFinite(price) || price < 0) return { error: "Price must be a number of 0 or more" };
  if (!Number.isFinite(mrp) || mrp < 0) return { error: "MRP must be a number of 0 or more" };
  if (!sizes.length && formData.enabled && !(price > 0)) return { error: "Enter a price above ₹0 (or untick Enabled)" };
  const labels = new Set();
  for (const v of sizes) {
    const label = String(v.label || "").trim();
    if (!label) return { error: "Every size needs a label" };
    if (labels.has(label.toLowerCase())) return { error: `Size "${label}" is listed twice` };
    labels.add(label.toLowerCase());
    if (!(Number(v.price) > 0)) return { error: `Price for ${label} must be above ₹0` };
  }
  if (!sizes.length && mrp > 0 && mrp < price) return { error: `MRP ₹${mrp} is below the price ₹${price}` };
  if (formData.hsnCode && !/^(\d{4}|\d{6}|\d{8})$/.test(formData.hsnCode.trim())) {
    return { error: "HSN code must be 4, 6 or 8 digits (e.g. 2523 cement, 7214 TMT, 2505 sand)" };
  }
  // Products with sizes are priced per size only: saving clears any stale root price/MRP
  return { payload: { price: sizes.length ? 0 : price, mrp: sizes.length ? 0 : mrp, hsnCode: formData.hsnCode.trim() } };
}

const BULK_MODES = [
  { value: 'flat', label: '₹ off (all sizes)' },
  { value: 'percent', label: '% off (all sizes)' },
  { value: 'perSize', label: 'Price per size' },
];

const emptyBulkTier = () => ({ minQty: '', discountPerUnit: '', discountPercent: '', variantPrices: {} });

// API tier → editable row (keeps every mode's value so switching modes loses nothing)
const bulkTierToRow = (t) => ({
  minQty: t.minQty,
  discountPerUnit: t.discountPerUnit ?? '',
  discountPercent: t.discountPercent ?? '',
  variantPrices: Object.fromEntries((t.variantPrices || []).map((vp) => [vp.label, vp.price])),
});

const isBlank = (v) => String(v ?? '').trim() === '';

// Final unit price for normal price P under a tier (mirrors the server's applyBulkTier)
const bulkTierPrice = (mode, tier, label, normalPrice) => {
  const p = Number(normalPrice) || 0;
  let bulk = p;
  if (mode === 'percent') {
    if (!isBlank(tier.discountPercent)) bulk = Math.round(p * (1 - Number(tier.discountPercent) / 100) * 100) / 100;
  } else if (mode === 'perSize') {
    const cell = tier.variantPrices?.[label];
    if (!isBlank(cell)) bulk = Number(cell);
  } else if (!isBlank(tier.discountPerUnit)) {
    bulk = Math.round((p - Number(tier.discountPerUnit)) * 100) / 100;
  }
  return Number.isFinite(bulk) ? Math.min(p, Math.max(0, bulk)) : p;
};

// Bulk tiers → clean, numeric, sorted list for the API (only the active mode's value); returns { error } when invalid
const normalizeBulkTiers = (rows = [], mode = 'flat', variants = []) => {
  const labels = variants.map((v) => v.label).filter(Boolean);
  if (mode === 'perSize' && labels.length === 0) {
    return { error: 'Bulk price: "Price per size" needs sizes — add sizes or pick ₹ off / % off' };
  }
  const tiers = [];
  for (const row of rows) {
    const sizeCells = labels.filter((l) => !isBlank(row.variantPrices?.[l]));
    const valueBlank = mode === 'perSize' ? sizeCells.length === 0
      : isBlank(mode === 'percent' ? row.discountPercent : row.discountPerUnit);
    if (isBlank(row.minQty) && valueBlank) continue; // blank row / column
    const minQty = Number(row.minQty);
    if (!Number.isInteger(minQty) || minQty < 2) return { error: 'Bulk price: min qty must be a whole number of at least 2' };
    if (tiers.some(t => t.minQty === minQty)) return { error: `Bulk price: min qty ${minQty} is used twice` };
    if (mode === 'percent') {
      const discountPercent = Number(row.discountPercent);
      if (isBlank(row.discountPercent) || !Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 90) {
        return { error: `Bulk price ${minQty}+: % off must be between 0 and 90` };
      }
      tiers.push({ minQty, discountPercent });
    } else if (mode === 'perSize') {
      const variantPrices = [];
      for (const label of sizeCells) {
        const price = Number(row.variantPrices[label]);
        if (!Number.isFinite(price) || price <= 0) return { error: `Bulk price ${minQty}+: ${label} price must be above ₹0` };
        variantPrices.push({ label, price });
      }
      tiers.push({ minQty, variantPrices });
    } else {
      const discountPerUnit = Number(row.discountPerUnit);
      if (isBlank(row.discountPerUnit) || !Number.isFinite(discountPerUnit) || discountPerUnit < 0) {
        return { error: `Bulk price ${minQty}+: ₹ off per unit must be 0 or more` };
      }
      tiers.push({ minQty, discountPerUnit });
    }
  }
  return { tiers: tiers.sort((a, b) => a.minQty - b.minQty) };
};

const tierInputClass = "border border-gray-300 rounded-md px-2 py-1.5 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500";
const decimalOnly = (value) => value.replace(/[^0-9.]/g, '');

const BULK_MODE_HINTS = {
  flat: 'Same ₹ off every unit, every size, once the quantity reaches the min qty.',
  percent: 'Same % off every unit, every size, once the quantity reaches the min qty.',
  perSize: 'Set the bulk price of each size per quantity column. Leave a cell empty for no discount on that size.',
};

// "Bulk Price (auto-applied)" editor: mode pills, tier rows (flat/percent) or size × qty grid (perSize), live preview
const BulkPriceEditor = ({ formData, setFormData }) => {
  const mode = formData.bulkMode || 'flat';
  const tiers = formData.bulkTiers || [];
  const hasSizes = formData.variants.length > 0;
  const unitLabel = formData.unit ? `/${formData.unit}` : '';
  // Preview / grid rows: each named size, or the product itself when it has no sizes
  const priceRows = hasSizes
    ? formData.variants.filter((v) => v.label).map((v) => ({ label: v.label, price: Number(v.price) || 0 }))
    : [{ label: null, price: Number(formData.price) || 0 }];

  const setMode = (bulkMode) => setFormData((f) => ({ ...f, bulkMode }));
  const addTier = () => setFormData((f) => ({ ...f, bulkTiers: [...(f.bulkTiers || []), emptyBulkTier()] }));
  const removeTier = (idx) => setFormData((f) => ({ ...f, bulkTiers: f.bulkTiers.filter((_, i) => i !== idx) }));
  const updateTier = (idx, patch) =>
    setFormData((f) => ({ ...f, bulkTiers: f.bulkTiers.map((t, i) => (i === idx ? { ...t, ...patch } : t)) }));

  const minQtyInput = (tier, idx, className) => (
    <input
      type="text"
      inputMode="numeric"
      placeholder="e.g. 50"
      aria-label="Min qty"
      value={isBlank(tier.minQty) ? '' : String(tier.minQty)}
      onChange={(e) => {
        const raw = e.target.value.replace(/[^0-9]/g, '');
        updateTier(idx, { minQty: raw === '' ? '' : parseInt(raw, 10) });
      }}
      className={`${tierInputClass} ${className}`}
    />
  );
  const removeButton = (idx, className = '') => (
    <button
      type="button"
      onClick={() => removeTier(idx)}
      title="Remove tier"
      className={`flex items-center justify-center text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg p-1.5 transition-colors ${className}`}
    >
      ✕
    </button>
  );

  return (
    <div className="border border-gray-200 rounded-lg p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <label className="block text-sm font-semibold text-gray-800">Bulk Price (auto-applied)</label>
          <p className="text-xs text-gray-500 mt-0.5">{BULK_MODE_HINTS[mode]} Highest matching tier wins.</p>
        </div>
        <button
          type="button"
          onClick={addTier}
          disabled={mode === 'perSize' && !hasSizes}
          className="shrink-0 flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white text-xs font-semibold rounded-lg hover:bg-blue-700 disabled:opacity-50"
        >
          {mode === 'perSize' ? '+ Add qty column' : '+ Add Tier'}
        </button>
      </div>

      <div role="radiogroup" aria-label="Bulk price type" className="flex flex-wrap gap-2 mb-3">
        {BULK_MODES.map(({ value, label }) => {
          const disabled = value === 'perSize' && !hasSizes;
          const active = mode === value;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              title={disabled ? 'Add sizes below to set a price per size' : undefined}
              onClick={() => setMode(value)}
              className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${
                active ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:border-blue-400'
              } disabled:opacity-40 disabled:cursor-not-allowed`}
            >
              {label}
            </button>
          );
        })}
      </div>

      {mode === 'perSize' && !hasSizes && (
        <p className="text-xs text-red-600 mb-2">This product has no sizes — add sizes below or pick ₹ off / % off.</p>
      )}

      {tiers.length === 0 ? (
        <p className="text-xs text-gray-400 italic text-center py-2">No bulk tiers — same price for any quantity.</p>
      ) : mode === 'perSize' ? (
        hasSizes && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-xs font-medium text-gray-500">
                  <th className="text-left font-medium px-1 py-1">Size</th>
                  <th className="text-left font-medium px-1 py-1">Normal price</th>
                  {tiers.map((tier, idx) => (
                    <th key={idx} className="px-1 py-1 font-medium">
                      <div className="flex items-center gap-1">
                        {minQtyInput(tier, idx, 'w-20')}
                        <span className="text-gray-500">+</span>
                        {removeButton(idx)}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {priceRows.map(({ label, price }) => (
                  <tr key={label} className="border-t border-gray-100">
                    <td className="px-1 py-1 font-medium text-gray-800">{label}</td>
                    <td className="px-1 py-1 text-gray-600">₹{price}{unitLabel}</td>
                    {tiers.map((tier, idx) => {
                      const cell = tier.variantPrices?.[label] ?? '';
                      const noSaving = !isBlank(cell) && !(Number(cell) < price);
                      return (
                        <td key={idx} className="px-1 py-1">
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="—"
                            aria-label={`${label} price at ${tier.minQty || '?'}+`}
                            value={String(cell)}
                            onChange={(e) =>
                              updateTier(idx, { variantPrices: { ...(tier.variantPrices || {}), [label]: decimalOnly(e.target.value) } })
                            }
                            title={noSaving ? 'Not below the normal price — no discount for this size' : undefined}
                            className={`${tierInputClass} w-24 ${noSaving ? 'border-amber-400 bg-amber-50' : ''}`}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-gray-400 mt-1">Enter prices the same way as the size prices (same GST basis). Empty cell = no discount for that size.</p>
          </div>
        )
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-12 gap-2 text-xs font-medium text-gray-500 px-1">
            <span className="col-span-5">Min qty</span>
            <span className="col-span-5">{mode === 'percent' ? '% off / unit' : '₹ off / unit'}</span>
            <span className="col-span-2"></span>
          </div>
          {tiers.map((tier, idx) => {
            const field = mode === 'percent' ? 'discountPercent' : 'discountPerUnit';
            return (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                {minQtyInput(tier, idx, 'col-span-5')}
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder={mode === 'percent' ? 'e.g. 5' : 'e.g. 10'}
                  aria-label={mode === 'percent' ? '% off per unit' : '₹ off per unit'}
                  value={String(tier[field] ?? '')}
                  onChange={(e) => updateTier(idx, { [field]: decimalOnly(e.target.value) })}
                  className={`${tierInputClass} col-span-5`}
                />
                {removeButton(idx, 'col-span-2')}
              </div>
            );
          })}

          {/* Live preview: final price per size at each tier */}
          <div className="overflow-x-auto pt-1">
            <table className="min-w-full text-xs">
              <thead>
                <tr className="text-gray-500">
                  <th className="text-left font-medium px-1 py-1">{hasSizes ? 'Size' : 'Product'}</th>
                  <th className="text-left font-medium px-1 py-1">Normal</th>
                  {tiers.map((tier, idx) => (
                    <th key={idx} className="text-left font-medium px-1 py-1">{isBlank(tier.minQty) ? '—' : `${tier.minQty}+`}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {priceRows.map(({ label, price }) => (
                  <tr key={label ?? 'product'} className="border-t border-gray-100 text-gray-700">
                    <td className="px-1 py-1 font-medium">{label ?? (formData.name || 'Price')}</td>
                    <td className="px-1 py-1">₹{price}{unitLabel}</td>
                    {tiers.map((tier, idx) => (
                      <td key={idx} className="px-1 py-1 text-green-700 font-semibold">
                        ₹{bulkTierPrice(mode, tier, label, price)}{unitLabel}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-gray-400">
            Preview uses the prices entered here; the {mode === 'percent' ? '% off' : '₹ off'} comes off the price customers see (incl. city price).
          </p>
        </div>
      )}

      <p className="text-xs text-gray-600 mt-2">Quantity counts all sizes together.</p>
    </div>
  );
};

// API area price → editable row ({ areaId, price, variantPrices: {label: price}, isAvailable })
const areaPriceToRow = (ap) => ({
  areaId: String(ap.areaId?._id || ap.areaId),
  price: ap.price ?? '',
  variantPrices: Object.fromEntries((ap.variantPrices || []).map((vp) => [vp.label, vp.price])),
  isAvailable: ap.isAvailable !== false,
});

// Area price rows → API list; products with sizes send size prices, others one price. Returns { error } when invalid
const normalizeAreaPricing = (rows = [], variants = [], areaName = (id) => id) => {
  const labels = variants.map((v) => v.label).filter(Boolean);
  const areaPricing = [];
  for (const row of rows) {
    const name = areaName(row.areaId);
    // Not sold in this area: prices are optional (kept if entered)
    const isAvailable = row.isAvailable !== false;
    if (labels.length) {
      const variantPrices = [];
      for (const label of labels.filter((l) => !isBlank(row.variantPrices?.[l]))) {
        const price = Number(row.variantPrices[label]);
        if (!Number.isFinite(price) || price <= 0) return { error: `Price for ${name}: ${label} price must be above ₹0` };
        variantPrices.push({ label, price });
      }
      if (isAvailable && !variantPrices.length) return { error: `Price for ${name}: enter at least one size price or remove the area` };
      areaPricing.push({ areaId: row.areaId, variantPrices, isAvailable });
    } else if (!isAvailable && isBlank(row.price)) {
      areaPricing.push({ areaId: row.areaId, isAvailable });
    } else {
      const price = Number(row.price);
      if (isBlank(row.price) || !Number.isFinite(price) || price <= 0) return { error: `Price for ${name}: enter a price above ₹0` };
      areaPricing.push({ areaId: row.areaId, price, isAvailable });
    }
  }
  return { areaPricing };
};

const ZONE_ORDER = ['Central', 'North', 'East', 'South/West', 'Outskirts'];

// "Price by area" editor: All Ranchi default (the prices above) + per-area overrides
const AreaPriceEditor = ({ formData, setFormData }) => {
  const { data: areaData } = useQuery({ queryKey: ["areas"], queryFn: () => areaAPI.list() });
  const areas = areaData?.areas || [];
  const [picking, setPicking] = useState('');
  const rows = formData.areaPricing || [];
  const sizes = formData.variants.filter((v) => v.label);
  const unitLabel = formData.unit ? `/${formData.unit}` : '';
  const byId = Object.fromEntries(areas.map((a) => [String(a._id), a]));
  const used = new Set(rows.map((r) => r.areaId));
  const zones = ZONE_ORDER.map((zone) => ({ zone, areas: areas.filter((a) => a.zone === zone && !used.has(String(a._id))) }))
    .filter((z) => z.areas.length);

  const addArea = (areaId) => {
    if (!areaId) return;
    setFormData((f) => ({ ...f, areaPricing: [...(f.areaPricing || []), { areaId, price: '', variantPrices: {}, isAvailable: true }] }));
    setPicking('');
  };
  const removeArea = (areaId) => setFormData((f) => ({ ...f, areaPricing: f.areaPricing.filter((r) => r.areaId !== areaId) }));
  const updateArea = (areaId, patch) =>
    setFormData((f) => ({ ...f, areaPricing: f.areaPricing.map((r) => (r.areaId === areaId ? { ...r, ...patch } : r)) }));

  const defaultText = sizes.length
    ? sizes.map((v) => `${v.label} ₹${Number(v.price) || 0}`).join(' · ')
    : `₹${Number(formData.price) || 0}${unitLabel}`;

  return (
    <div className="border border-gray-200 rounded-lg p-4">
      <label className="block text-sm font-semibold text-gray-800">Price by area</label>
      <p className="text-xs text-gray-500 mt-0.5 mb-3">
        Areas without their own price use the default. Bulk price applies on top of the area price.
        Untick "Available here" to hide this product from customers in that area.
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 px-3 py-2 text-sm">
        <span className="font-medium text-gray-800">All Ranchi (default)</span>
        <span className="text-gray-600">= the main {sizes.length ? 'size prices' : 'price'} above: {defaultText}</span>
      </div>

      {rows.map((row) => {
        const area = byId[row.areaId];
        return (
          <div key={row.areaId} className="mt-2 rounded-md border border-gray-200 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm">
                <span className="font-medium text-gray-900">{area?.name || 'Unknown area'}</span>
                {area && <span className="ml-2 text-xs text-gray-500">{area.zone}</span>}
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-gray-700 whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={row.isAvailable !== false}
                    onChange={(e) => updateArea(row.areaId, { isAvailable: e.target.checked })}
                    aria-label={`Available in ${area?.name || 'area'}`}
                  />
                  Available here
                </label>
                {!sizes.length && (
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder={String(Number(formData.price) || 0)}
                    aria-label={`Price in ${area?.name || 'area'}`}
                    value={isBlank(row.price) ? '' : String(row.price)}
                    onChange={(e) => updateArea(row.areaId, { price: decimalOnly(e.target.value) })}
                    disabled={row.isAvailable === false}
                    className={`${tierInputClass} w-28 disabled:bg-gray-100`}
                  />
                )}
                <button
                  type="button"
                  onClick={() => removeArea(row.areaId)}
                  title="Remove area price"
                  className="text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg p-1.5 transition-colors"
                >
                  ✕
                </button>
              </div>
            </div>
            {row.isAvailable === false && (
              <p className="mt-1 text-xs text-amber-700">Hidden from customers in {area?.name || 'this area'}.</p>
            )}
            {sizes.length > 0 && row.isAvailable !== false && (
              <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2">
                {sizes.map((v) => (
                  <label key={v.label} className="text-xs text-gray-600">
                    {v.label}
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder={`${Number(v.price) || 0} (default)`}
                      value={isBlank(row.variantPrices?.[v.label]) ? '' : String(row.variantPrices[v.label])}
                      onChange={(e) => updateArea(row.areaId, {
                        variantPrices: { ...row.variantPrices, [v.label]: decimalOnly(e.target.value) },
                      })}
                      className={`${tierInputClass} mt-0.5 w-full`}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {zones.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={picking}
            onChange={(e) => setPicking(e.target.value)}
            aria-label="Area"
            className={`${tierInputClass} min-w-[12rem]`}
          >
            <option value="">Choose area…</option>
            {zones.map(({ zone, areas: list }) => (
              <optgroup key={zone} label={zone}>
                {list.map((a) => <option key={a._id} value={String(a._id)}>{a.name} ({zone})</option>)}
              </optgroup>
            ))}
          </select>
          <button
            type="button"
            onClick={() => addArea(picking)}
            disabled={!picking}
            className="px-3 py-1.5 text-sm font-medium text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-50 disabled:opacity-50"
          >
            + Add area price
          </button>
        </div>
      ) : areas.length === 0 ? (
        <p className="mt-3 text-xs text-gray-400">No areas yet — add them under Areas & Zones.</p>
      ) : null}
      {sizes.length > 0 && rows.length > 0 && (
        <p className="mt-2 text-xs text-gray-400">Leave a size empty to keep its default price in that area.</p>
      )}
    </div>
  );
};

const Products = () => {
  const queryClient = useQueryClient();

  // The whole catalogue (the table searches and pages it); the API caps admin lists at 1000
  const { data: productList, isLoading, error } = useQuery({
    queryKey: ["products", "admin-all"],
    queryFn: () => productAPI.getProducts({ limit: 1000 }),
  });

  // Fetch categories
  const { data: categories = [] } = useQuery({
    queryKey: ["categories"],
    queryFn: () => productAPI.getCategories(),
  });

  // Areas for "Price by area"
  const { data: areaData } = useQuery({ queryKey: ["areas"], queryFn: () => areaAPI.list() });
  const areas = areaData?.areas || [];
  const areaName = (id) => areas.find((a) => String(a._id) === id)?.name || "area";

  // State
  const [globalFilter, setGlobalFilter] = useState("");
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [editModal, setEditModal] = useState({ open: false, product: null });
  const [formData, setFormData] = useState(emptyProductForm);
  const [newCategory, setNewCategory] = useState("");
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [uploadingImages, setUploadingImages] = useState(false);

  // Mutations
  const addCategoryMutation = useMutation({
    mutationFn: (newCat) => productAPI.addCategories(newCat),
    onSuccess: () => {
      queryClient.invalidateQueries(["categories"]);
      toast.success("Category added!");
    },
  });

  const createProductMutation = useMutation({
    mutationFn: (data) => productAPI.createProduct(data),
    onSuccess: () => {
      queryClient.invalidateQueries(["products"]);
      toast.success("Product added!");
      // Reset form and close modal
      setFormData(emptyProductForm());
      setSelectedFiles([]);
      setIsAddModalOpen(false);
    },
    onError: (err) => toast.error(err?.response?.data?.message || "Error adding product"),
  });

  const updateProductMutation = useMutation({
    mutationFn: ({ id, ...data }) => productAPI.updateProduct(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries(["products"]);
      toast.success("Product updated!");
      setSelectedFiles([]);
      setEditModal({ open: false, product: null });
    },
    onError: (err) => toast.error(err?.response?.data?.message || "Error updating product"),
  });

  const deleteProductMutation = useMutation({
    mutationFn: (id) => productAPI.deleteProduct(id),
    onSuccess: () => {
      queryClient.invalidateQueries(["products"]);
      toast.success("Product deleted!");
    },
    onError: (err) => toast.error(err?.response?.data?.message || "Error deleting product"),
  });

  // Handle input change
  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  // Handle file selection — compress + convert to WebP before storing
  const handleFileSelect = async (e) => {
    const newFiles = Array.from(e.target.files);

    const combinedCount = selectedFiles.length + newFiles.length;
    if (combinedCount > 10) {
      toast.error(`Maximum 10 images allowed. You selected ${combinedCount} images.`);
      return;
    }

    const compressToast = toast.loading(`Compressing ${newFiles.length} image(s)...`);
    try {
      const compressed = await Promise.all(newFiles.map(f => compressToWebP(f)));
      toast.dismiss(compressToast);

      const savings = newFiles.reduce((sum, f) => sum + f.size, 0);
      const after = compressed.reduce((sum, f) => sum + f.size, 0);
      const pct = Math.round((1 - after / savings) * 100);
      toast.success(`Compressed ${newFiles.length} image(s) — saved ${pct}%`);

      const combinedFiles = [...selectedFiles, ...compressed];
      setSelectedFiles(combinedFiles);
      e.target.value = '';
    } catch (err) {
      toast.dismiss(compressToast);
      toast.error('Failed to process images. Please try again.');
      console.error('Image compression error:', err);
    }
  };

  // Remove selected file
  const removeSelectedFile = (index) => {
    const updatedFiles = selectedFiles.filter((_, i) => i !== index);
    setSelectedFiles(updatedFiles);
    toast.success('Image removed from selection');
  };

  // Upload images to MinIO
  const uploadImages = async (files) => {
    if (!files || files.length === 0) return [];

    setUploadingImages(true);
    const formDataImages = new FormData();
    files.forEach(file => {
      formDataImages.append('images', file);
    });

    try {
      const token = localStorage.getItem('accessToken');
      const response = await axios.post('/api/upload/product-images', formDataImages, {
        headers: {
          'Content-Type': 'multipart/form-data',
          'Authorization': `Bearer ${token}`
        }
      });

      setUploadingImages(false);
      console.log('📤 Upload response:', response.data);
      const urls = response.data.urls;
      console.log('🔗 Image URLs received:', urls);
      console.log('🔢 Number of URLs:', urls.length);

      return urls;
    } catch (error) {
      setUploadingImages(false);
      toast.error(error.response?.data?.message || 'Failed to upload images');
      throw error;
    }
  };

  // Submit product
  const handleSubmit = async (e) => {
    e.preventDefault();

    const { payload: prices, error: priceError } = checkProductPricing(formData);
    if (priceError) return toast.error(priceError);
    const { tiers: bulkTiers, error: tierError } = normalizeBulkTiers(formData.bulkTiers, formData.bulkMode, formData.variants);
    if (tierError) return toast.error(tierError);
    const { areaPricing, error: areaError } = normalizeAreaPricing(formData.areaPricing, formData.variants, areaName);
    if (areaError) return toast.error(areaError);

    let imageUrls = formData.images || [];

    // Upload new images if selected
    if (selectedFiles.length > 0) {
      try {
        imageUrls = await uploadImages(selectedFiles);
        console.log('📸 Uploaded images:', imageUrls);
      } catch (error) {
        return; // Stop if upload fails
      }
    }

    createProductMutation.mutate({
      ...formData,
      ...prices,
      bulkTiers,
      areaPricing,
      images: imageUrls
    });
  };

  // Submit category
  const handleCategorySubmit = (e) => {
    e.preventDefault();
    if (newCategory.trim()) {
      addCategoryMutation.mutate({ name: newCategory });
      setNewCategory("");
      setIsCategoryModalOpen(false);
    }
  };

  // Submit edit
  const handleEditSubmit = async (e) => {
    e.preventDefault();

    const { payload: prices, error: priceError } = checkProductPricing(formData);
    if (priceError) return toast.error(priceError);
    const priceDrop = editModal.product?.price > 0 && prices.price > 0 && prices.price < editModal.product.price * 0.7;
    if (priceDrop && !window.confirm(`Price drops from ₹${editModal.product.price} to ₹${prices.price} (more than 30% lower). Partners whose cost is above the new price sell at a loss. Save anyway?`)) return;
    const { tiers: bulkTiers, error: tierError } = normalizeBulkTiers(formData.bulkTiers, formData.bulkMode, formData.variants);
    if (tierError) return toast.error(tierError);
    const { areaPricing, error: areaError } = normalizeAreaPricing(formData.areaPricing, formData.variants, areaName);
    if (areaError) return toast.error(areaError);

    let imageUrls = formData.images || [];

    // Upload new images if selected
    if (selectedFiles.length > 0) {
      try {
        const newUrls = await uploadImages(selectedFiles);
        imageUrls = [...(Array.isArray(imageUrls) ? imageUrls : [imageUrls].filter(Boolean)), ...newUrls];
      } catch (error) {
        return; // Stop if upload fails
      }
    }

    updateProductMutation.mutate({
      id: editModal.product._id,
      ...formData,
      ...prices,
      bulkTiers,
      areaPricing,
      images: imageUrls
    });

    setSelectedFiles([]);
  };

  // Prepare edit modal
  const openEditModal = (product) => {
    setFormData({
      category: product.category?._id || product.category || "",
      name: product.name || "",
      description: product.description || "",
      unit: product.unit || "",
      specification: product.specification || "",
      images: product.images || [],
      sku: product.sku || "",
      price: product.price || "",
      mrp: product.mrp || "",
      hsnCode: product.hsnCode || "",
      enabled: product.enabled || false,
      gstRate: product.gstRate ?? 18,
      gstType: product.gstType || "exclusive",
      bulkMode: product.bulkMode || "flat",
      bulkTiers: (product.bulkTiers || []).map(bulkTierToRow),
      variants: product.variants || [],
      areaPricing: (product.areaPricing || []).map(areaPriceToRow),
    });
    setSelectedFiles([]);
    setEditModal({ open: true, product });
  };

  // Table columns
  const columns = [
    {
      accessorKey: "name",
      header: "Product",
      cell: (info) => {
        const row = info.row.original;
        return (
          <div className="flex items-center">
            <img
              className="h-10 w-10 rounded-lg object-cover"
              src={row.images?.[0] || "/placeholder-product.jpg"}
              alt={row.name}
            />
            <div className="ml-3">
              <div className="text-sm font-medium text-gray-900">{row.name}</div>
              <div className="text-xs text-gray-500">SKU: {row.sku}</div>
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "category",
      header: "Category",
      cell: (info) => {
        const val = info.getValue();
        return typeof val === "object" ? val?.name : val || "N/A";
      },
    },
    {
      accessorKey: "price",
      header: "Base Price",
      cell: (info) => {
        const row = info.row.original;
        const hasVariants = row.variants && row.variants.length > 0;
        const gstLabel = row.gstType === 'no-gst' ? 'No GST' : row.gstType === 'inclusive' ? `${row.gstRate}% GST (final price)` : `${row.gstRate}% GST (base price)`;
        if (hasVariants) {
          return (
            <div className="space-y-0.5">
              {row.variants.map(v => (
                <div key={v.label} className="text-xs text-gray-700">
                  <span className="font-medium">{v.label}</span> — ₹{v.price}
                </div>
              ))}
              <div className="text-xs text-gray-400">{gstLabel}</div>
            </div>
          );
        }
        return (
          <div>
            <div className="text-sm font-medium text-gray-900">₹{info.getValue()}</div>
            <div className="text-xs text-gray-500">{gstLabel}</div>
          </div>
        );
      }
    },
    { accessorKey: "totalStock", header: "Stock" },
    {
      accessorKey: "enabled",
      header: "Status",
      cell: (info) => (
        <span
          className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
            info.getValue() ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"
          }`}
        >
          {info.getValue() ? "Enabled" : "Disabled"}
        </span>
      ),
    },
    {
      header: "Actions",
      cell: ({ row }) => (
        <div className="flex space-x-2">
          <button
            className="text-blue-600 hover:underline"
            onClick={() => openEditModal(row.original)}
          >
            Edit
          </button>
           <ConfirmDeleteButton
          title="Delete Product?"
          message="This action cannot be undone."
          onConfirm={() => deleteProductMutation.mutate(row.original._id)}
          loading={deleteProductMutation.isLoading}
        />
        </div>
      ),
    },
  ];

  if (isLoading) {
    return <div className="text-center py-10">Loading...</div>;
  }

  if (error) {
    return <div className="text-red-600 text-center py-10">Error loading products</div>;
  }

  return (
    <div className="min-h-screen bg-gray-50 py-8">
      <div className="max-w-7xl mx-auto px-4 md:px-8 space-y-6">
        <div className="flex flex-wrap justify-between items-center gap-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Products Management</h1>
            <p className="text-gray-600">Manage all products in the system</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          <ExcelImportExport
            kind="catalog"
            onImported={() => {
              queryClient.invalidateQueries({ queryKey: ["products"] });
              queryClient.invalidateQueries({ queryKey: ["categories"] });
            }}
          />
        <button
  onClick={() => {
    setFormData(emptyProductForm());
    setSelectedFiles([]);
    setIsAddModalOpen(true);
  }}
  className="px-4 py-2 bg-blue-600 text-white rounded-lg shadow hover:bg-blue-700"
>
  + Add Product
</button>
          </div>
      </div>

      <DataTable
        title="All Products"
        columns={columns}
        data={productList?.products || []}
        globalFilter={globalFilter}
        setGlobalFilter={setGlobalFilter}
        renderCard={(product) => (
          <div key={product._id} className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden hover:shadow-md transition-shadow duration-200">
            {/* Header with Image */}
            <div className="relative">
              <img
                className="w-full h-48 object-cover"
                src={product.images?.[0] || "https://picsum.photos/200/300"}
                alt={product.name}
              />
              <div className="absolute top-2 right-2">
                <span
                  className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                    product.enabled
                      ? 'bg-green-100 text-green-800'
                      : 'bg-red-100 text-red-800'
                  }`}
                >
                  {product.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
            </div>

            {/* Content */}
            <div className="p-4 space-y-3">
              {/* Product Name & SKU */}
              <div>
                <h3 className="font-semibold text-gray-900 text-lg">{product.name}</h3>
                <p className="text-sm text-gray-500">SKU: {product.sku}</p>
              </div>

              {/* Category */}
              <div className="flex items-center space-x-2">
                <span className="text-sm text-gray-600">
                  {typeof product.category === "object" ? product.category?.name : product.category || "N/A"}
                </span>
              </div>

              {/* Price */}
              <div className="flex items-center space-x-2">
                <div>
                  <span className="font-semibold text-gray-900">₹{product.price}</span>
                  <span className="text-sm text-gray-500 ml-1">per {product.unit}</span>
                  <div className="text-xs text-gray-500">
                    {product.gstType === 'no-gst' ? 'No GST' : product.gstType === 'inclusive' ? `${product.gstRate}% GST (final price)` : `${product.gstRate}% GST (base price)`}
                  </div>
                </div>
              </div>

              {/* Stock */}
              <div className="flex items-center space-x-2">
                <div>
                  <span className={`font-medium ${
                    product.totalStock > 10 ? 'text-green-600' :
                    product.totalStock > 0 ? 'text-yellow-600' : 'text-red-600'
                  }`}>
                    {product.totalStock} units
                  </span>
                  <span className="text-sm text-gray-500 ml-1">in stock</span>
                </div>
              </div>

              {/* Description */}
              {product.description && (
                <p className="text-sm text-gray-600 line-clamp-2">
                  {product.description}
                </p>
              )}
            </div>

            {/* Actions */}
            <div className="px-4 py-3 bg-gray-50 border-t border-gray-100">
              <div className="flex space-x-2">
                <button
                  onClick={() => openEditModal(product)}
                  className="flex-1 inline-flex items-center justify-center px-3 py-2 border border-blue-300 text-sm font-medium rounded-lg text-blue-700 bg-blue-50 hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors"
                >
                  Edit
                </button>
                <div className="flex-1">
                  <ConfirmDeleteButton
                    title="Delete Product?"
                    message="This action cannot be undone."
                    onConfirm={() => deleteProductMutation.mutate(product._id)}
                    loading={deleteProductMutation.isLoading}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      />

      {/* Add Product Modal */}
      {isAddModalOpen && (
        <ProductModal
          formData={formData}
          setFormData={setFormData}
          categories={categories}
          onSubmit={handleSubmit}
          onClose={() => {
            setIsAddModalOpen(false);
            setSelectedFiles([]);
          }}
          onAddCategory={() => {
            setIsAddModalOpen(false);
            setIsCategoryModalOpen(true);
          }}
          selectedFiles={selectedFiles}
          handleFileSelect={handleFileSelect}
          removeSelectedFile={removeSelectedFile}
          uploadingImages={uploadingImages}
        />
      )}

      {/* Edit Product Modal */}
      {editModal.open && (
        <ProductModal
          formData={formData}
          setFormData={setFormData}
          categories={categories}
          onSubmit={handleEditSubmit}
          onClose={() => {
            setEditModal({ open: false, product: null });
            setSelectedFiles([]);
          }}
          selectedFiles={selectedFiles}
          handleFileSelect={handleFileSelect}
          removeSelectedFile={removeSelectedFile}
          uploadingImages={uploadingImages}
        />
      )}

      {/* Add Category Modal */}
      {isCategoryModalOpen && (
        <div className="fixed inset-0 flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-white rounded-xl shadow-lg w-full max-w-sm p-6">
            <h2 className="text-xl font-semibold mb-4">Add New Category</h2>
            <form onSubmit={handleCategorySubmit} className="space-y-4">
              <input
                type="text"
                placeholder="Category name"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full border border-gray-300 rounded-md p-2"
                required
              />
              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setIsCategoryModalOpen(false)}
                  className="px-4 py-2 border rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </div>
  );
};

// Product Modal Component
const ProductModal = ({ formData, setFormData, categories, onSubmit, onClose, onAddCategory, selectedFiles, handleFileSelect, removeSelectedFile, uploadingImages }) => {
  const removeImage = (index) => {
    const updatedImages = formData.images.filter((_, i) => i !== index);
    setFormData({ ...formData, images: updatedImages });
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-black bg-opacity-50 z-50 overflow-y-auto">
      <div className="bg-white rounded-xl shadow-lg w-full max-w-2xl p-6 m-4 max-h-[90vh] overflow-y-auto">
        <h2 className="text-xl font-semibold mb-4">Product Details</h2>
        <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700">Category</label>
          <select
            name="category"
            value={formData.category}
            onChange={(e) => {
              if (e.target.value === "add") {
                onAddCategory && onAddCategory();
              } else {
                setFormData({ ...formData, category: e.target.value });
              }
            }}
            className="mt-1 block w-full border border-gray-300 rounded-md p-2"
            required
          >
            <option value="">-- Select Category --</option>
            <option value="add">➕ Add New Category</option>
            {categories.map((cat) => (
              <option key={cat._id} value={cat._id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700">Product Name</label>
          <input
            type="text"
            name="name"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className="mt-1 block w-full border border-gray-300 rounded-md p-2"
            required
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700">Description <span className="text-red-500">*</span></label>
          <textarea
            name="description"
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            className="mt-1 block w-full border border-gray-300 rounded-md p-2"
            rows="3"
            required
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
  <label className="block text-sm font-medium text-gray-700">Unit</label>
  <select
    name="unit"
    value={formData.unit}
    onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
    className="mt-1 block w-full border border-gray-300 rounded-md p-2"
     required
  >
    <option value="">-- Select Unit --</option>
    <option value="kg">kg</option>
    <option value="ton">ton</option>
    <option value="bag">bag</option>
    <option value="piece">piece</option>
    <option value="cubic-meter">cubic-meter</option>
    <option value="sq-ft">sq-ft</option>
  </select>
</div>
          <div>
            <label className="block text-sm font-medium text-gray-700">Specification</label>
            <input
              type="text"
              name="specification"
              value={formData.specification}
              onChange={(e) => setFormData({ ...formData, specification: e.target.value })}
              className="mt-1 block w-full border border-gray-300 rounded-md p-2"
            />
          </div>
        </div>
        {/* Product Images Upload */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">Product Images</label>

          {/* Existing Images */}
          {formData.images && formData.images.length > 0 && (
            <div className="mb-3">
              <p className="text-xs text-gray-600 mb-2">Current Images:</p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {formData.images.map((img, index) => (
                  <div key={index} className="relative group">
                    <img
                      src={img}
                      alt={`Product ${index + 1}`}
                      className="w-full h-24 object-cover rounded border"
                    />
                    <button
                      type="button"
                      onClick={() => removeImage(index)}
                      className="absolute top-1 right-1 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* File Upload */}
          <div className="border-2 border-dashed border-gray-300 rounded-lg p-4 text-center">
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileSelect}
              className="hidden"
              id="product-images"
              disabled={uploadingImages}
            />
            <label
              htmlFor="product-images"
              className={`cursor-pointer ${uploadingImages ? 'opacity-50' : ''}`}
            >
              <div className="text-gray-600">
                <svg className="mx-auto h-12 w-12 text-gray-400" stroke="currentColor" fill="none" viewBox="0 0 48 48">
                  <path d="M28 8H12a4 4 0 00-4 4v20m32-12v8m0 0v8a4 4 0 01-4 4H12a4 4 0 01-4-4v-4m32-4l-3.172-3.172a4 4 0 00-5.656 0L28 28M8 32l9.172-9.172a4 4 0 015.656 0L28 28m0 0l4 4m4-24h8m-4-4v8m-12 4h.02" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <p className="mt-1 text-sm font-medium">
                  {uploadingImages ? 'Uploading...' : 'Click to add more images'}
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  Select multiple files or add one at a time
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  PNG, JPG up to 5MB each (Max 10 total)
                </p>
              </div>
            </label>

            {/* Selected Files Preview */}
            {selectedFiles.length > 0 && (
              <div className="mt-3">
                <p className="text-xs text-gray-600 mb-2">
                  Selected: {selectedFiles.length} file(s) - Click × to remove
                </p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {selectedFiles.map((file, index) => (
                    <div key={index} className="relative group">
                      <img
                        src={URL.createObjectURL(file)}
                        alt={`Preview ${index + 1}`}
                        className="w-full h-20 object-cover rounded border"
                      />
                      <button
                        type="button"
                        onClick={() => removeSelectedFile(index)}
                        className="absolute top-1 right-1 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-600"
                        title="Remove this image"
                      >
                        ×
                      </button>
                      <div className="absolute bottom-0 left-0 right-0 bg-black bg-opacity-50 text-white text-xs px-1 truncate">
                        {file.name}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700">SKU</label>
            <input
              type="text"
              name="sku"
              value={formData.sku}
              onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
              className="mt-1 block w-full border border-gray-300 rounded-md p-2"
            />
          </div>
          {formData.variants.length > 0 ? (
            <div className="col-span-2 flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-md px-3 py-2 text-sm text-blue-700">
              <span>💡</span>
              <span>Prices are set per size below. Stock is set by each partner.</span>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-700">Price (₹)</label>
                <input
                  type="number"
                  name="price"
                  min="0.01"
                  step="0.01"
                  value={formData.price}
                  onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                  className="mt-1 block w-full border border-gray-300 rounded-md p-2"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700">MRP (₹, optional)</label>
                <input
                  type="number"
                  name="mrp"
                  min="0"
                  step="0.01"
                  value={formData.mrp}
                  onChange={(e) => setFormData({ ...formData, mrp: e.target.value })}
                  className="mt-1 block w-full border border-gray-300 rounded-md p-2"
                />
              </div>
            </>
          )}
        </div>
        {/* ── Bulk Price Tiers ── */}
        <BulkPriceEditor formData={formData} setFormData={setFormData} />
        {/* ── Price by Area ── */}
        <AreaPriceEditor formData={formData} setFormData={setFormData} />
        {/* ── Variants Section ── */}
        <div className="border border-gray-200 rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <label className="block text-sm font-semibold text-gray-800">
                Size / Variants
              </label>
              <p className="text-xs text-gray-500 mt-0.5">
                Add sizes with individual prices (e.g. TMT 8mm, 10mm). Leave empty if product has no variants.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setFormData({
                  ...formData,
                  variants: [...formData.variants, { label: "", price: "" }],
                })
              }
              className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white text-xs font-semibold rounded-lg hover:bg-blue-700"
            >
              + Add Size
            </button>
          </div>

          {formData.variants.length === 0 ? (
            <p className="text-xs text-gray-400 italic text-center py-2">No variants — product has a single price above.</p>
          ) : (
            <div className="space-y-2">
              {/* Header */}
              <div className="grid grid-cols-12 gap-2 text-xs font-medium text-gray-500 px-1">
                <span className="col-span-5">Label (size/grade)</span>
                <span className="col-span-5">Price (₹)</span>
                <span className="col-span-2"></span>
              </div>
              {formData.variants.map((variant, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    placeholder="e.g. 8mm"
                    value={variant.label}
                    onChange={(e) => {
                      const updated = [...formData.variants];
                      updated[idx] = { ...updated[idx], label: e.target.value };
                      setFormData({ ...formData, variants: updated });
                    }}
                    className="col-span-5 border border-gray-300 rounded-md px-2 py-1.5 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <input
                    type="number"
                    placeholder="0"
                    min="0.01"
                    step="0.01"
                    value={variant.price}
                    onChange={(e) => {
                      const updated = [...formData.variants];
                      updated[idx] = { ...updated[idx], price: e.target.value === "" ? "" : parseFloat(e.target.value) };
                      setFormData({ ...formData, variants: updated });
                    }}
                    className="col-span-5 border border-gray-300 rounded-md px-2 py-1.5 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const updated = formData.variants.filter((_, i) => i !== idx);
                      setFormData({ ...formData, variants: updated });
                    }}
                    className="col-span-2 flex items-center justify-center text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg p-1.5 transition-colors"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">GST Configuration</label>

          {/* GST Type */}
          <div className="mb-3">
            <label className="block text-sm text-gray-600 mb-1">How did you enter the price?</label>
            <select
              name="gstType"
              value={formData.gstType}
              onChange={(e) => setFormData({ ...formData, gstType: e.target.value })}
              className="block w-full border border-gray-300 rounded-md p-2"
            >
              <option value="exclusive">Base price — GST not included (system will add GST on top)</option>
              <option value="inclusive">Final price — GST already included in the amount</option>
              <option value="no-gst">No GST — customer pays exactly what you entered</option>
            </select>
            <p className="text-xs text-gray-500 mt-1">
              {formData.gstType === 'exclusive' && '💡 e.g. You entered ₹55. Customer will pay ₹55 + GST.'}
              {formData.gstType === 'inclusive' && '💡 e.g. You entered ₹65 (GST already baked in). Customer pays ₹65.'}
              {formData.gstType === 'no-gst' && '💡 e.g. You entered ₹65. Customer pays exactly ₹65. No GST charged.'}
            </p>
          </div>

          {/* GST Rate - only show if not no-gst */}
          {formData.gstType !== 'no-gst' && (
            <div>
              <label className="block text-sm text-gray-600 mb-1">GST Rate (%)</label>
              <select
                name="gstRate"
                value={formData.gstRate}
                onChange={(e) => setFormData({ ...formData, gstRate: parseInt(e.target.value) })}
                className="block w-full border border-gray-300 rounded-md p-2"
              >
                <option value={0}>0% (Exempted)</option>
                <option value={5}>5% (Sand, stone chips / gitti, bricks)</option>
                <option value={12}>12%</option>
                <option value={18}>18% (Cement, TMT steel, most goods)</option>
                <option value={28}>28%</option>
              </select>
            </div>
          )}
          <div className="mt-3">
            <label className="block text-sm text-gray-600 mb-1">HSN code (printed on GST invoices)</label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={8}
              placeholder="e.g. 2523 cement, 7214 TMT, 2505 sand, 2517 gitti"
              value={formData.hsnCode}
              onChange={(e) => setFormData({ ...formData, hsnCode: e.target.value.replace(/\D/g, '') })}
              className="block w-full border border-gray-300 rounded-md p-2"
            />
          </div>
        </div>
        <div>
          <label className="inline-flex items-center mt-2">
            <input
              type="checkbox"
              checked={formData.enabled}
              onChange={(e) => setFormData({ ...formData, enabled: e.target.checked })}
              className="form-checkbox"
            />
            <span className="ml-2 text-gray-700">Enabled</span>
          </label>
        </div>
        <div className="flex justify-end space-x-3 mt-4">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-50"
            disabled={uploadingImages}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={uploadingImages}
          >
            {uploadingImages ? 'Uploading...' : 'Save Product'}
          </button>
        </div>
      </form>
    </div>
    </div>
  );
};

export default Products;
