// SEO landing pages for high-intent Ranchi material searches ("cement rate
// ranchi", "sariya rate", "balu rate", "eent", "gitti") and the stocked brands
// people search by name ("concreto cement price", "rungta tmt price"). Each
// entry drives <MaterialLanding>. `category` is matched (case-insensitive)
// against the live category list to pull real products; null = every category.
// Keep slugs in sync with the routes in App.js, reactSnap.include and
// PRICE_PAGES (client/package.json, client/scripts/prerender.js),
// STATIC_PATHS in routes/sitemap.js and $is_spa_route in client/nginx.conf.
// Meta (title/description/keywords) lives here; every visible string (H1, intro,
// guide, FAQ — also emitted as FAQPage schema) comes from the `landing` i18n
// namespace under pages.<key>.
//
// seoTitle: base title, or (from) => title with the live lowest rate ("₹330/bag",
// undefined before products load); SEO.js appends " | Chardeevari" — keep it
// ≤ 47 chars so the full <title> stays ≤ 60. A price in the title lifts CTR.
// seoDescription(from, rows) receives the live lowest rate of the page's price
// rows ("₹330/bag") and the rows themselves once products load (they do at
// prerender), or undefined / [] before that.
// priceRows (optional) narrows the rows the meta "from" price is taken from,
// e.g. sariya bars without the much cheaper stirrup rings.
//
// Brand pages (BRAND_CONFIGS) add `brand` (matched against the product name)
// and `parent` (the pillar LANDING_CONFIGS key they sit under).
//
// guideSlug: the matching /blog/<slug> buying guide (anchor text: landing
// i18n pages.<key>.guideLink), linked from the landing and product pages.

import { formatINR, cheapestRow, rowPrice } from '../../utils/rates';

const AREA = 'Kadru, Harmu, Ashok Nagar, Doranda';
const DELIVERY = `60-min delivery in ${AREA}. Free delivery on ₹1,000+. Cash on delivery.`;

/** Title with the live rate when known, else the plain fallback. */
const priced = (withPrice, fallback) => (from) => (from ? withPrice(from) : fallback);

/** "8mm ₹330, 10mm ₹480" from rate rows (sizes in catalogue order). */
const sizePrices = (rows) => rows.map((r) => `${r.size} ${formatINR(r.price)}`).join(', ');

/** "cement from ₹330/bag" for the cheapest row of a category (stirrup rings aren't sariya), or null. */
export const fromPrice = (rows, category, label) => {
  const row = cheapestRow(
    rows.filter((r) => r.category.toLowerCase() === category && !/stirrup/i.test(r.name))
  );
  return row ? `${label} from ${rowPrice(row)}` : null;
};

export const LANDING_CONFIGS = {
  cement: {
    key: 'cement',
    slug: 'cement-price-ranchi',
    category: 'Cement',
    breadcrumb: 'Cement Rate in Ranchi',
    guideSlug: 'cement-calculation-1000-sqft-ranchi',
    seoTitle: priced((f) => `Cement Rate Ranchi Today ${f} – UltraTech`, 'Cement Rate in Ranchi Today – Concreto, Dalmia'),
    seoDescription: (from) =>
      `Cement price in Ranchi today${from ? ` from ${from}` : ''}: UltraTech, Concreto, Dalmia, Duraguard. ${DELIVERY}`,
    keywords:
      'cement rate in Ranchi, cement price in Ranchi, cement price today Ranchi, UltraTech cement price Ranchi, Concreto cement price Ranchi, Dalmia cement price Ranchi, Duraguard cement price Ranchi, cement shop Kadru',
  },

  steel: {
    key: 'steel',
    slug: 'tmt-steel-price-ranchi',
    category: 'Steel',
    breadcrumb: 'Sariya Rate in Ranchi',
    guideSlug: 'best-tmt-bars-ranchi-2026',
    seoTitle: priced((f) => `Sariya Rate Ranchi Today ${f} – Rungta`, 'Sariya Rate in Ranchi Today – Rungta TMT Price'),
    // The meta "from" price is a bar price, not a stirrup ring's.
    priceRows: (rows) => rows.filter((r) => !/stirrup/i.test(r.name)),
    seoDescription: (from) =>
      `Sariya (TMT bar) rate in Ranchi today: Rungta, Kamdhenu 8–16 mm${from ? ` from ${from}` : ''}. ${DELIVERY}`,
    keywords:
      'sariya rate in Ranchi, sariya price today Ranchi, TMT bar price Ranchi, Rungta TMT price Ranchi, Kamdhenu TMT Ranchi, 8mm 10mm 12mm 16mm sariya price',
  },

  sand: {
    key: 'sand',
    slug: 'sand-supplier-ranchi',
    category: 'Sand',
    breadcrumb: 'Balu Rate in Ranchi',
    guideSlug: 'msand-vs-river-sand-jharkhand',
    seoTitle: 'Balu Rate in Ranchi Today – River Sand Price',
    seoDescription: (from) =>
      `Balu (river sand) rate in Ranchi today${from ? `: ${from}` : ''}. Sand supplier near ${AREA}; 60-min delivery, free delivery on ₹1,000+, cash on delivery.`,
    keywords:
      'balu rate in Ranchi, balu price Ranchi, sand price in Ranchi, river sand price Ranchi, sand supplier Ranchi, balu tempo rate',
  },

  bricks: {
    key: 'bricks',
    slug: 'bricks-supplier-ranchi',
    category: 'Bricks',
    breadcrumb: 'Fly Ash Bricks Price in Ranchi',
    seoTitle: priced((f) => `Fly Ash Bricks Price in Ranchi: ${f}`, 'Fly Ash Bricks Price in Ranchi – Bricks Rate'),
    seoDescription: (from) =>
      `Fly ash bricks rate in Ranchi today${from ? `: ${from}` : ''}. Grey cement bricks (cement wali eent). ${DELIVERY}`,
    keywords:
      'fly ash bricks, fly ash bricks price in Ranchi, bricks rate in Ranchi, brick price in Ranchi, cement bricks price, cement wali eent, eent rate Ranchi',
  },

  gitti: {
    key: 'gitti',
    slug: 'gitti-rate-ranchi',
    category: 'aggregate',
    breadcrumb: 'Gitti Rate in Ranchi',
    seoTitle: 'Gitti Rate in Ranchi Today – Stone Chips Price',
    seoDescription: (from) =>
      `Gitti (stone chips) rate in Ranchi today, ½″ and ¾″${from ? `, from ${from}` : ''}. ${DELIVERY}`,
    keywords:
      'gitti rate in Ranchi, stone chips price Ranchi, 20mm gitti price, 3/4 inch gitti rate, gitti auto load rate',
  },

  all: {
    key: 'all',
    slug: 'construction-materials-ranchi',
    category: null,
    breadcrumb: 'Construction Material Supplier in Ranchi',
    seoTitle: 'Construction Material Supplier in Ranchi',
    seoDescription: (from, rows = []) => {
      const prices = [fromPrice(rows, 'cement', 'cement'), fromPrice(rows, 'steel', 'sariya')].filter(Boolean);
      return `Construction material supplier in Ranchi: ${prices.length ? `${prices.join(', ')}; ` : 'cement, sariya, '}balu, eent, gitti. 60-min delivery, cash on delivery.`;
    },
    keywords:
      'construction material supplier in Ranchi, building material Ranchi, building material shop Ranchi, cement sariya balu Ranchi, building material near me Kadru',
  },
};

export const BRAND_CONFIGS = {
  concreto: {
    key: 'concreto',
    slug: 'ranchi/concreto-cement-price',
    category: 'Cement',
    brand: /concreto/i,
    parent: 'cement',
    breadcrumb: 'Concreto Cement Price',
    guideSlug: 'cement-calculation-1000-sqft-ranchi',
    seoTitle: priced((f) => `Concreto Cement Price Ranchi Today: ${f}`, 'Concreto Cement Price in Ranchi Today'),
    seoDescription: (from) =>
      `Concreto cement price in Ranchi today${from ? `: ${from} (50 kg)` : ''}. Genuine Nuvoco Concreto bags. ${DELIVERY}`,
    keywords:
      'Concreto cement price in Ranchi, Concreto cement price, Concreto cement, Nuvoco Concreto Ranchi, Concreto cement rate today',
  },

  ultratech: {
    key: 'ultratech',
    slug: 'ranchi/ultratech-cement-price',
    category: 'Cement',
    brand: /ultra\s?tech/i,
    parent: 'cement',
    breadcrumb: 'UltraTech Cement Price',
    guideSlug: 'cement-calculation-1000-sqft-ranchi',
    seoTitle: priced((f) => `UltraTech Cement Price Ranchi Today: ${f}`, 'UltraTech Cement Price in Ranchi Today'),
    seoDescription: (from) =>
      `UltraTech cement price in Ranchi today${from ? `: ${from} (50 kg)` : ''}. ${DELIVERY}`,
    keywords:
      'UltraTech cement price, UltraTech cement price in Ranchi, UltraTech cement rate today, UltraTech cement near me, UltraTech cement shop Ranchi',
  },

  rungta: {
    key: 'rungta',
    slug: 'ranchi/rungta-sariya-price',
    category: 'Steel',
    brand: /rungta/i,
    parent: 'steel',
    breadcrumb: 'Rungta Sariya Price',
    guideSlug: 'best-tmt-bars-ranchi-2026',
    seoTitle: priced((f) => `Rungta TMT Sariya Price Ranchi: ${f}`, 'Rungta TMT Sariya Price in Ranchi Today'),
    seoDescription: (from, rows = []) =>
      rows.length
        ? `Rungta TMT sariya price in Ranchi today, per piece: ${sizePrices(rows)}. 60-min delivery, cash on delivery.`
        : `Rungta TMT sariya price in Ranchi today, 8–16 mm, per piece. ${DELIVERY}`,
    keywords:
      'Rungta TMT price, Rungta sariya price Ranchi, Rungta steel price, Rungta 12mm price today, Rungta TMT bar price in Jharkhand today',
  },

  duraguard: {
    key: 'duraguard',
    slug: 'ranchi/duraguard-cement-price',
    category: 'Cement',
    brand: /duraguard/i,
    parent: 'cement',
    breadcrumb: 'Duraguard Cement Price',
    guideSlug: 'cement-calculation-1000-sqft-ranchi',
    seoTitle: priced((f) => `Duraguard Cement Price Ranchi Today: ${f}`, 'Duraguard Cement Price in Ranchi Today'),
    seoDescription: (from) =>
      `Nuvoco Duraguard cement price in Ranchi today${from ? `: ${from} (50 kg)` : ''}. ${DELIVERY}`,
    keywords:
      'Duraguard cement price in Ranchi, Duraguard cement price, Nuvoco Duraguard Ranchi, Duraguard cement rate today',
  },

  dalmia: {
    key: 'dalmia',
    slug: 'ranchi/dalmia-cement-price',
    category: 'Cement',
    brand: /dalmia/i,
    parent: 'cement',
    breadcrumb: 'Dalmia Cement Price',
    guideSlug: 'cement-calculation-1000-sqft-ranchi',
    seoTitle: priced((f) => `Dalmia Cement Price Ranchi Today from ${f}`, 'Dalmia Cement Price in Ranchi Today'),
    seoDescription: (from) =>
      `Dalmia cement price in Ranchi today${from ? ` from ${from} (50 kg)` : ''}: Dalmia PPC, DSP, Weather365. ${DELIVERY}`,
    keywords:
      'Dalmia cement price, Dalmia cement price in Ranchi, Dalmia DSP price, Dalmia Weather365 price, Dalmia cement rate today',
  },
};

/** Brand pages under a pillar key ("cement" → Concreto, UltraTech, Duraguard, Dalmia). */
export const brandsOf = (parentKey) => Object.values(BRAND_CONFIGS).filter((c) => c.parent === parentKey);

/** Landing config for a live category name (e.g. "cement", "aggregate"), or undefined. */
export const landingForCategory = (categoryName) => {
  const name = String(categoryName || '').toLowerCase();
  return Object.values(LANDING_CONFIGS).find((c) => c.category && c.category.toLowerCase() === name);
};
