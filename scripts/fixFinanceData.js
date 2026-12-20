/**
 * Finance data clean-up (idempotent). Dry run by default; pass --apply to write.
 *
 *   node scripts/fixFinanceData.js            # report only
 *   node scripts/fixFinanceData.js --apply    # write the fixes
 *
 * Fixes (with --apply):
 *  1. GST rate + HSN by product category/name, per GST 2.0 rates in force since 22 Sep 2025:
 *     cement 18% (HSN 2523), TMT/steel bars 18% (7214), sand 5% (2505), stone chips / gitti / aggregate 5% (2517),
 *     cement bricks / concrete blocks / cover blocks 18% (6810), clay (red) bricks 12% (6901).
 *     Other bricks (fly ash etc.) are reported for a manual decision. HSN is only filled when blank.
 *  2. Negative partner stock (MerchantProduct.stock and size stock) → 0.
 * Reported only (never changed):
 *  3. Partner listings and order lines pointing at deleted products.
 *  4. Approved partners with no area (counted as citywide Ranchi partners) whose city is not Ranchi.
 *  5. Enabled products without sizes priced ₹0 or less, and MRP below the price.
 *  6. Products no rule matched (set their GST rate/HSN by hand).
 *  7. Units/weights to review: weight 0 (weight-based delivery can't work), loose material sold per "load"/"tempo"
 *     while the unit is cubic-meter, and packs ("100 piece") sold with unit "piece".
 *  8. Delivered orders whose payment is still not marked received (cash collected but not recorded).
 */
const mongoose = require('mongoose');
require('dotenv').config();
const Product = require('../models/Product');
const Category = require('../models/Category');
const MerchantProduct = require('../models/MerchantProduct');
const Merchant = require('../models/Merchant');
const Order = require('../models/Order');

const APPLY = process.argv.includes('--apply');
const who = (doc, id) => doc?.businessName || doc?.name || `deleted record ${id}`;

// First match wins; checked against "<product name> <category>" (product name first so a stone-chips product filed
// under "Sand" still gets the aggregate rule). Concrete/cement bricks and blocks before cement and before clay bricks.
const GST_RULES = [
  { name: 'cement bricks / concrete blocks', re: /\bcement\s+bricks?\b|\bconcrete\s+(bricks?|blocks?)\b|\bcover\s*blocks?\b|\bpaver/i, gstRate: 18, hsnCode: '6810' },
  { name: 'clay bricks', re: /\b(red|clay|lal)\b[^,]*\bbricks?\b|\bbricks?\b[^,]*\b(red|clay)\b|लाल ईंट/i, gstRate: 12, hsnCode: '6901' },
  { name: 'stone aggregate', re: /\bgitti\b|\b(stone\s*)?chips?\b|\baggregate\b|गिट्टी/i, gstRate: 5, hsnCode: '2517' },
  { name: 'sand', re: /\bsand\b|\bbalu\b|बालू/i, gstRate: 5, hsnCode: '2505' },
  { name: 'cement', re: /\bcement\b|सीमेंट/i, gstRate: 18, hsnCode: '2523' },
  { name: 'steel bars', re: /\btmt\b|\bsteel\b|\bsariya\b|\bsaria\b|\brods?\b|\bstirrups?\b|सरिया/i, gstRate: 18, hsnCode: '7214' },
];

const matchRule = (text) => GST_RULES.find((r) => r.re.test(text));

async function fixGstRates(report) {
  const categories = new Map((await Category.find().select('name').lean()).map((c) => [String(c._id), c.name]));
  const products = await Product.find().select('name category gstRate gstType hsnCode').lean();
  for (const p of products) {
    const categoryName = categories.get(String(p.category)) || '';
    const text = `${p.name} ${categoryName}`;
    // Bricks with no clear type (e.g. fly ash) need a human decision: never guess their rate
    const rule = /\bbricks?\b|ईंट/i.test(text) && !GST_RULES.slice(0, 2).some((r) => r.re.test(text)) ? null : matchRule(text);
    if (!rule) {
      report.unmatched.push(`${p.name} [${categoryName || 'no category'}] gst=${p.gstRate} hsn=${p.hsnCode || '-'}`);
      continue;
    }
    const set = {};
    if (p.gstRate !== rule.gstRate) set.gstRate = rule.gstRate;
    if (!p.hsnCode) set.hsnCode = rule.hsnCode;
    if (!Object.keys(set).length) continue;
    report.gst.push(`${p.name} [${rule.name}]: ${Object.entries(set).map(([k, v]) => `${k} ${p[k] ?? '-'} → ${v}`).join(', ')}`);
    if (APPLY) await Product.updateOne({ _id: p._id }, { $set: set });
  }
}

async function fixNegativeStock(report) {
  const rows = await MerchantProduct.find({ $or: [{ stock: { $lt: 0 } }, { 'variantPricing.stock': { $lt: 0 } }] })
    .populate('productId', 'name').populate('merchantId', 'businessName').lean();
  for (const mp of rows) {
    const sizes = (mp.variantPricing || []).filter((v) => v.stock < 0).map((v) => `${v.label} ${v.stock}`);
    report.stock.push(`${who(mp.merchantId, mp._id)} / ${mp.productId?.name || `deleted product (listing ${mp._id})`}: `
      + [mp.stock < 0 ? `stock ${mp.stock}` : '', ...sizes].filter(Boolean).join(', ') + ' → 0');
  }
  if (APPLY && rows.length) {
    await MerchantProduct.updateMany({ stock: { $lt: 0 } }, { $set: { stock: 0 } });
    await MerchantProduct.updateMany(
      { 'variantPricing.stock': { $lt: 0 } },
      { $set: { 'variantPricing.$[neg].stock': 0 } },
      { arrayFilters: [{ 'neg.stock': { $lt: 0 } }] }
    );
  }
}

async function reportOrphans(report) {
  const productIds = new Set((await Product.find().select('_id').lean()).map((p) => String(p._id)));
  const listings = await MerchantProduct.find().select('merchantId productId').populate('merchantId', 'businessName').lean();
  for (const mp of listings) {
    if (!productIds.has(String(mp.productId))) {
      report.orphanListings.push(`MerchantProduct ${mp._id} (${who(mp.merchantId, mp._id)}) → missing product ${mp.productId}`);
    }
  }
  const orders = await Order.find().select('orderNumber items.productId items.productName').lean();
  for (const o of orders) {
    const missing = (o.items || []).filter((i) => !productIds.has(String(i.productId)));
    if (missing.length) report.orphanOrders.push(`${o.orderNumber}: ${missing.map((i) => i.productName).join(', ')}`);
  }
}

async function reportOutOfCityPartners(report) {
  const partners = await Merchant.find({ activeStatus: 'approved', $or: [{ areaId: null }, { areaId: { $exists: false } }] })
    .select('businessName name city phone').lean();
  for (const m of partners) {
    if (!/ranchi|रांची/i.test(m.city || '')) {
      report.outOfCity.push(`${m.businessName || m.name} (${m.city || 'no city'}, ${m.phone || '-'}) — approved with no area; no longer counted as citywide Ranchi, set an area or reject`);
    }
  }
}

async function reportBadPrices(report) {
  const products = await Product.find().select('name price mrp enabled variants unit weight').lean();
  for (const p of products) {
    const sized = (p.variants || []).length > 0;
    if (!sized && p.enabled && !(p.price > 0)) report.prices.push(`${p.name}: enabled at ₹${p.price}`);
    if (sized && p.price > 0) report.prices.push(`${p.name}: has sizes but still carries a root price ₹${p.price} (unused; open and save it in Admin → Products to clear it)`);
    if (!sized && p.mrp > 0 && p.mrp < p.price) report.prices.push(`${p.name}: MRP ₹${p.mrp} below price ₹${p.price}`);
    for (const v of p.variants || []) {
      if (!(v.price > 0)) report.prices.push(`${p.name} / ${v.label}: size price ₹${v.price}`);
    }
    if (!(p.weight > 0)) report.units.push(`${p.name}: weight 0 kg (set it for weight-based delivery)`);
    const sizes = (p.variants || []).map((v) => v.label).join(' ');
    if (/\b(tempo|load|trolley|truck|hywa)\b/i.test(`${p.name} ${sizes}`) && p.unit !== 'piece') {
      report.units.push(`${p.name}: sold per load but unit is "${p.unit}"`);
    }
    if (/\b\d+\s*(pcs?|pieces?)\b/i.test(p.name) && p.unit === 'piece') {
      report.units.push(`${p.name}: a pack sold with unit "piece" — price is per pack`);
    }
  }
}

async function reportDeliveredUnpaid(report) {
  const orders = await Order.find({ orderStatus: 'delivered', paymentStatus: { $ne: 'paid' } })
    .select('orderNumber totalAmount paymentStatus paymentMethod actualDeliveryDate updatedAt').sort({ updatedAt: 1 }).lean();
  for (const o of orders) {
    const when = new Date(o.actualDeliveryDate || o.updatedAt).toISOString().slice(0, 10);
    report.unpaid.push(`${o.orderNumber}: ₹${o.totalAmount} ${String(o.paymentMethod || 'cod').toUpperCase()}, payment "${o.paymentStatus}", delivered ${when}`);
  }
}

function print(title, lines) {
  console.log(`\n${title} (${lines.length})`);
  lines.forEach((l) => console.log(`  - ${l}`));
}

async function main() {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/construction-ecommerce');
  console.log(APPLY ? 'APPLY mode: writing fixes' : 'DRY RUN: nothing is written (pass --apply to fix)');
  const report = { gst: [], unmatched: [], stock: [], orphanListings: [], orphanOrders: [], outOfCity: [], prices: [], units: [], unpaid: [] };

  await fixGstRates(report);
  await fixNegativeStock(report);
  await reportOrphans(report);
  await reportOutOfCityPartners(report);
  await reportBadPrices(report);
  await reportDeliveredUnpaid(report);

  const verb = APPLY ? 'fixed' : 'to fix';
  print(`GST rate / HSN ${verb}`, report.gst);
  print('Products with no GST rule (set rate/HSN by hand)', report.unmatched);
  print(`Negative stock ${verb}`, report.stock);
  print('Partner listings of deleted products (report only)', report.orphanListings);
  print('Orders with lines of deleted products (report only)', report.orphanOrders);
  print('Partners outside Ranchi with no area (report only — set their area or reject them)', report.outOfCity);
  print('Price problems (report only — fix in Admin → Products)', report.prices);
  print('Units / weights to review (report only)', report.units);
  print('Delivered but payment not marked received (report only — confirm the cash and mark paid)', report.unpaid);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect();
  process.exit(1);
});
