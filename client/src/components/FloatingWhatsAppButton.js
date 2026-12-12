import React from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useBulkWhatsApp } from '../hooks/useBulkWhatsApp';
import { BUSINESS_PHONE_WA } from '../config/contact';
import { LANDING_CONFIGS, BRAND_CONFIGS } from '../pages/landing/landingConfig';

const LANDING_KEY_BY_PATH = Object.fromEntries(
  [...Object.values(LANDING_CONFIGS), ...Object.values(BRAND_CONFIGS)].map((c) => [`/${c.slug}`, c.key])
);
// Cart has its own full-cart WhatsApp order button; checkout's place-order must stay clear.
const HIDDEN_PATHS = ['/cart', '/checkout'];

/**
 * Mobile-only round WhatsApp button, fixed bottom-right just above the bottom tab nav (h-16).
 * On rate/brand landing pages it pre-fills that material's rate question.
 * Clicks on wa.me links are tracked by analytics.trackContactClicks.
 */
const FloatingWhatsAppButton = () => {
  const { pathname } = useLocation();
  const { t } = useTranslation('common');
  const { number } = useBulkWhatsApp();

  if (HIDDEN_PATHS.includes(pathname)) return null;

  const landingKey = LANDING_KEY_BY_PATH[pathname];
  const message = landingKey
    ? t(`contactBar.messages.${landingKey}`, { defaultValue: t('contactBar.messages.generic') })
    : t('floatingWhatsApp.message');

  return (
    <a
      href={`https://wa.me/${number || BUSINESS_PHONE_WA}?text=${encodeURIComponent(message)}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('floatingWhatsApp.label')}
      title={t('floatingWhatsApp.label')}
      data-testid="wa-fab"
      className="fixed right-4 bottom-20 z-40 md:hidden flex h-12 w-12 items-center justify-center rounded-full bg-green-500 text-white shadow-lg shadow-green-900/25 active:bg-green-600"
    >
      <svg viewBox="0 0 24 24" className="h-7 w-7" fill="currentColor" aria-hidden="true">
        <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.87 9.87 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm5.8 14.03c-.24.68-1.41 1.3-1.95 1.35-.5.05-.97.23-3.26-.68-2.76-1.09-4.5-3.91-4.64-4.09-.13-.18-1.1-1.47-1.1-2.8 0-1.33.7-1.99.95-2.26.25-.27.54-.34.72-.34l.52.01c.17.01.39-.06.61.47.24.55.79 1.9.86 2.04.07.14.11.3.02.48-.09.18-.14.3-.27.46-.14.16-.29.36-.41.48-.14.14-.28.28-.12.56.16.27.71 1.17 1.52 1.89 1.05.93 1.93 1.22 2.2 1.36.27.14.43.11.59-.07.16-.18.68-.79.86-1.06.18-.27.36-.23.61-.14.25.09 1.59.75 1.86.89.27.14.45.2.52.32.07.11.07.66-.17 1.33z" />
      </svg>
    </a>
  );
};

export default FloatingWhatsAppButton;
