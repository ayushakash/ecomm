import { useMemo } from 'react';
import { BULK_WHATSAPP_FALLBACK } from '../config';
import type { CartItem } from '../types/models';
import { buildCartOrderLink, callPhone, normalizeIndianNumber, openExternal } from '../utils/whatsapp';
import { usePublicSettings } from './queries';
import i18n from '../i18n';

export interface BulkWhatsApp {
  /** WhatsApp number in wa.me format ('' when not configured). */
  number: string;
  /** Call-to-order number (falls back to the WhatsApp number). */
  callNumber: string;
  getCartWhatsAppLink(cartItems: CartItem[], totalAmount: number): string | null;
  openCartWhatsApp(cartItems: CartItem[], totalAmount: number): Promise<void>;
  /** Dial callNumber. No-op toast when unset. */
  callToOrder(): Promise<void>;
}

/** Port of client/src/hooks/useBulkWhatsApp.js. DB settings win; app.config extra.bulkWhatsapp is the fallback. */
export function useBulkWhatsApp(): BulkWhatsApp {
  const { data } = usePublicSettings();
  return useMemo(() => {
    const raw = data?.bulkOrderPhone || BULK_WHATSAPP_FALLBACK;
    const number = normalizeIndianNumber(raw);
    const callNumber = normalizeIndianNumber(data?.callOrderPhone || raw);
    return {
      number,
      callNumber,
      getCartWhatsAppLink: (cartItems, totalAmount) => buildCartOrderLink(number, cartItems, totalAmount),
      openCartWhatsApp: (cartItems, totalAmount) =>
        openExternal(buildCartOrderLink(number, cartItems, totalAmount), i18n.t('common:external.whatsappUnavailable')),
      callToOrder: () => (callNumber ? callPhone(callNumber) : openExternal(null, i18n.t('common:external.callUnavailable'))),
    };
  }, [data?.bulkOrderPhone, data?.callOrderPhone]);
}
