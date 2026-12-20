/**
 * Order display helpers shared by OrdersScreen and OrderDetailScreen.
 * Ports the inline logic of client/src/pages/orders/OrderHistory.js, OrderDetail.js
 * and the web bill (client/src/utils/invoice.js).
 */
import type { BadgeTone, IconName } from '../../../components/ui';
import i18n from '../../../i18n';
import { buildInvoice } from '../../../utils/invoice';
import type {
  Order,
  OrderDeliveryAddress,
  OrderItem,
  OrderLifecycleEvent,
  OrderStatus,
  PaymentStatus,
} from '../../../types/models';

/** ₹ with en-IN grouping and paise, as the web order pages render amounts: 1250 → "₹1,250.00". */
export const formatAmount = (value: number | null | undefined): string =>
  `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "14 Oct 2026" */
export const formatOrderDate = (iso?: string | null): string =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/** "14 Oct, 10:30 am" */
export const formatDateTime = (iso?: string | null): string =>
  iso
    ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    : '';

/** Web canCancelOrder (and PUT /orders/:id/cancel): anything not delivered or already cancelled. */
export const canCancelOrder = (status: OrderStatus): boolean => status !== 'delivered' && status !== 'cancelled';

/** Status filter chips. Values are backend item statuses (GET /orders?status filters items.itemStatus). */
export const ORDER_FILTERS: { key: string; value?: OrderStatus }[] = [
  { key: 'all' },
  { key: 'pending', value: 'pending' },
  { key: 'assigned', value: 'assigned' },
  { key: 'processing', value: 'processing' },
  { key: 'shipped', value: 'shipped' },
  { key: 'delivered', value: 'delivered' },
  { key: 'cancelled', value: 'cancelled' },
];

/** Customer-facing order/item status label (translated at call time). */
export const orderStatusLabel = (status: string): string =>
  i18n.t(`orders:status.${status}`, { defaultValue: status });

export const getDeliveryAddress = (order: Order): OrderDeliveryAddress | null =>
  order.deliveryAddressId && typeof order.deliveryAddressId === 'object' ? order.deliveryAddressId : null;

/** Populated product ref on an order item ({ _id, name, images }) or just the id. */
export const getItemProduct = (item: OrderItem): { id: string | null; image: string | null } => {
  const ref = item.productId;
  if (ref && typeof ref === 'object') return { id: ref._id ?? null, image: ref.images?.[0] ?? null };
  return { id: typeof ref === 'string' ? ref : null, image: null };
};

/** Stored line total (server-rounded), falling back to qty × unit price for very old orders. */
export const getItemLineTotal = (item: OrderItem): number => item.totalPrice ?? (item.unitPrice || 0) * (item.quantity || 0);

export const paymentMethodLabel = (method: Order['paymentMethod'] | undefined): string =>
  i18n.t(method === 'cod' || !method ? 'orders:payment.cod' : method === 'online' ? 'orders:payment.online' : 'orders:payment.bank');

/** Web OrderDetail payment-status pill. */
/** Label key: orders:paymentStatus.<status>. Unpaid COD is the normal state — never show "Pending" to customers. */
export const PAYMENT_STATUS_BADGE: Record<PaymentStatus, { tone: BadgeTone }> = {
  paid: { tone: 'success' },
  refunded: { tone: 'info' },
  failed: { tone: 'danger' },
  pending: { tone: 'info' },
};

export type DeliveryEta = { label: string; tone: 'success' | 'info' | 'primary'; caption?: string };

const minutesUntil = (iso: string) => Math.round((new Date(iso).getTime() - Date.now()) / 60000);

/** Web OrderHistory card chip: only while processing/shipped; ≤2 h "Arriving", ≤24 h "Expected", past "Delayed". */
export const getListEta = (order: Order): DeliveryEta | null => {
  if (!order.expectedDeliveryDate || (order.orderStatus !== 'processing' && order.orderStatus !== 'shipped')) return null;
  const mins = minutesUntil(order.expectedDeliveryDate);
  if (mins > 0 && mins <= 120) return { label: i18n.t('orders:eta.arrivingMins', { count: mins }), tone: 'success' };
  if (mins > 0 && mins <= 1440) {
    const hours = Math.floor(mins / 60);
    const rest = mins % 60;
    return {
      label: i18n.t('orders:eta.expected', {
        time: hours > 0 ? i18n.t('orders:eta.hoursMins', { hours, mins: rest }) : i18n.t('orders:eta.mins', { count: rest }),
      }),
      tone: 'info',
    };
  }
  if (mins < 0) return { label: i18n.t('orders:eta.delayed'), tone: 'primary' };
  return null;
};

/** Web OrderDetail banner: any open order; ≤2 h "Arriving in N minutes", later → the expected date/time. */
export const getDetailEta = (order: Order): DeliveryEta | null => {
  if (!order.expectedDeliveryDate || !canCancelOrder(order.orderStatus)) return null;
  const mins = minutesUntil(order.expectedDeliveryDate);
  if (mins > 0 && mins <= 120) return { label: i18n.t('orders:eta.arrivingMinutes', { count: mins }), tone: 'success', caption: i18n.t('orders:eta.expectedDelivery') };
  if (mins > 0) return { label: formatDateTime(order.expectedDeliveryDate), tone: 'info', caption: i18n.t('orders:eta.expectedDelivery') };
  return null;
};

/** Customer progress steps; index = how far the order has moved. */
/** `status` is the orders:status.<key> label key. */
export const ORDER_STEPS: { status: OrderStatus; statuses: OrderStatus[]; icon: IconName }[] = [
  { status: 'pending', statuses: ['pending'], icon: 'receipt-outline' },
  { status: 'assigned', statuses: ['approved', 'assigned'], icon: 'checkmark-done-outline' },
  { status: 'processing', statuses: ['processing'], icon: 'cube-outline' },
  { status: 'shipped', statuses: ['shipped'], icon: 'bicycle-outline' },
  { status: 'delivered', statuses: ['delivered'], icon: 'home-outline' },
];

export const getStepIndex = (status: OrderStatus): number =>
  ORDER_STEPS.findIndex((step) => step.statuses.includes(status));

/** Timestamp of the step from statusHistory (latest entry matching the step's statuses). */
export const getStepTime = (order: Order, stepIndex: number): string | undefined => {
  const statuses: string[] = ORDER_STEPS[stepIndex].statuses;
  const hit = [...(order.statusHistory ?? [])].reverse().find((h) => statuses.includes(h.status));
  if (hit?.timestamp) return hit.timestamp;
  return stepIndex === 0 ? order.createdAt : undefined;
};

export interface BillLine {
  label: string;
  value: number;
  emphasis?: boolean;
  /** Show "FREE" for 0. */
  free?: boolean;
  /** Deduction: rendered as "−₹X" in green. */
  discount?: boolean;
}

/**
 * Price breakdown with the same figures as the bill (utils/invoice.buildInvoice from the stored order):
 * taxable value and rate-wise GST only when the order carries GST, then delivery, platform fee and promo.
 */
export const getBillBreakdown = (order: Order): { lines: BillLine[]; total: number } => {
  const bill = buildInvoice(order);
  if (bill.cancelled) return { lines: [{ label: i18n.t('orders:bill.cancelled'), value: 0 }], total: 0 };
  const lines: BillLine[] = [];
  if (bill.goodsGst > 0) {
    lines.push({ label: i18n.t('orders:bill.taxable'), value: bill.goodsTaxable });
    for (const r of bill.taxSummary) lines.push({ label: i18n.t('orders:bill.gstRate', { rate: r.rate }), value: r.gst });
    lines.push({ label: i18n.t('orders:bill.subtotalInclGst'), value: bill.goodsTotal, emphasis: true });
  } else {
    lines.push({ label: i18n.t('orders:bill.itemTotal'), value: bill.goodsTotal });
  }
  lines.push({ label: i18n.t('orders:bill.delivery'), value: bill.delivery, free: true });
  if (bill.platformFeeTotal > 0) lines.push({ label: i18n.t('orders:bill.platformFee'), value: bill.platformFeeTotal });
  if (bill.discount > 0) lines.push({ label: i18n.t('orders:bill.appFirstOrder'), value: bill.discount, discount: true });
  return { lines, total: bill.grandTotal };
};

/** Title key: orders:lifecycle.<eventType>. */
const LIFECYCLE_META: Record<string, { icon: IconName; tone: BadgeTone }> = {
  order_created: { icon: 'receipt-outline', tone: 'info' },
  order_assigned: { icon: 'person-outline', tone: 'info' },
  order_accepted: { icon: 'checkmark-circle-outline', tone: 'success' },
  order_rejected: { icon: 'close-circle-outline', tone: 'danger' },
  order_shipped: { icon: 'bicycle-outline', tone: 'warning' },
  order_delivered: { icon: 'home-outline', tone: 'success' },
  order_cancelled: { icon: 'ban-outline', tone: 'danger' },
  payment_confirmed: { icon: 'card-outline', tone: 'success' },
  payment_failed: { icon: 'alert-circle-outline', tone: 'danger' },
  stock_updated: { icon: 'stats-chart-outline', tone: 'neutral' },
  refund_initiated: { icon: 'cash-outline', tone: 'warning' },
  refund_completed: { icon: 'sparkles-outline', tone: 'success' },
};

/** Unknown event types fall back to web formatEventType: "order_status_updated" → "Order Status Updated". */
export const getLifecycleMeta = (event: OrderLifecycleEvent): { icon: IconName; tone: BadgeTone; title: string } => {
  const known = LIFECYCLE_META[event.eventType];
  if (known) return { ...known, title: i18n.t(`orders:lifecycle.${event.eventType}`) };
  return {
    icon: 'document-text-outline' as IconName,
    tone: 'neutral' as BadgeTone,
    title: event.eventType
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' '),
  };
};
