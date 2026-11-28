// Paid-ad visitors (Google Search / Meta ads) land on a rate page and should be
// able to call or WhatsApp at once — no language or app-download popups for the
// rest of that browser session.
const AD_VISIT_KEY = 'chardeevari.adVisit'; // sessionStorage
const PAID_MEDIUMS = ['cpc', 'paid_social'];

/**
 * Called once at boot (index.js, never during prerender): flags the session as
 * an ad visit when the landing URL has gclid, fbclid or utm_medium=cpc|paid_social.
 * Only writes storage — nothing rendered depends on it before hydration.
 */
export const markAdVisit = () => {
  try {
    const params = new URLSearchParams(window.location.search);
    const medium = (params.get('utm_medium') || '').toLowerCase();
    if (params.has('gclid') || params.has('fbclid') || PAID_MEDIUMS.includes(medium)) {
      sessionStorage.setItem(AD_VISIT_KEY, '1');
    }
  } catch {
    // Storage blocked: popups behave as for any other visitor.
  }
};

/** True for the whole session after an ad landing. Read only in effects (post-hydration). */
export const isAdVisit = () => {
  try {
    return sessionStorage.getItem(AD_VISIT_KEY) === '1';
  } catch {
    return false;
  }
};
