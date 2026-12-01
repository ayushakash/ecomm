import React from 'react';
import { useTranslation } from 'react-i18next';
import { BUSINESS_PHONE_TEL, whatsappLink } from '../config/contact';

const MESSAGE_KEYS = ['cement', 'steel', 'sand', 'bricks', 'gitti', 'concreto', 'ultratech', 'rungta', 'duraguard', 'dalmia'];

/**
 * Mobile-only WhatsApp / Call bar pinned just above the bottom tab nav (h-16) on
 * the landing and rate pages. Static markup (prerender-safe); the page must add
 * bottom padding (pb-20 md:pb-0) so its last content isn't hidden behind it.
 * Clicks on the wa.me / tel: links are tracked by analytics.trackContactClicks.
 *
 * @param {string} [material] landing/brand config key ("cement", "concreto", …); other
 *   values / none use the generic "building material" WhatsApp message.
 */
const StickyContactBar = ({ material }) => {
  const { t } = useTranslation('common');
  const messageKey = MESSAGE_KEYS.includes(material) ? material : 'generic';

  return (
    <div className="fixed inset-x-0 bottom-16 z-40 md:hidden border-t border-gray-200 bg-white/95 backdrop-blur px-3 py-2">
      <div className="grid grid-cols-2 gap-2">
        <a
          href={whatsappLink(t(`contactBar.messages.${messageKey}`))}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-1.5 h-12 rounded-xl bg-green-600 active:bg-green-700 text-white text-sm font-bold shadow-sm"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5 flex-shrink-0" fill="currentColor" aria-hidden="true">
            <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.87 9.87 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2zm5.8 14.03c-.24.68-1.41 1.3-1.95 1.35-.5.05-.97.23-3.26-.68-2.76-1.09-4.5-3.91-4.64-4.09-.13-.18-1.1-1.47-1.1-2.8 0-1.33.7-1.99.95-2.26.25-.27.54-.34.72-.34l.52.01c.17.01.39-.06.61.47.24.55.79 1.9.86 2.04.07.14.11.3.02.48-.09.18-.14.3-.27.46-.14.16-.29.36-.41.48-.14.14-.28.28-.12.56.16.27.71 1.17 1.52 1.89 1.05.93 1.93 1.22 2.2 1.36.27.14.43.11.59-.07.16-.18.68-.79.86-1.06.18-.27.36-.23.61-.14.25.09 1.59.75 1.86.89.27.14.45.2.52.32.07.11.07.66-.17 1.33z" />
          </svg>
          <span className="truncate">{t('contactBar.whatsapp')}</span>
        </a>
        <a
          href={`tel:${BUSINESS_PHONE_TEL}`}
          className="flex items-center justify-center gap-1.5 h-12 rounded-xl bg-ink-700 active:bg-ink-800 text-white text-sm font-bold shadow-sm"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5 flex-shrink-0" fill="currentColor" aria-hidden="true">
            <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
          </svg>
          <span className="truncate">{t('contactBar.call')}</span>
        </a>
      </div>
    </div>
  );
};

export default StickyContactBar;
