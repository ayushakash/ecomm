// Finance screens: IST calendar dates ('YYYY-MM-DD') and paise-exact rupee display.
// The business runs on India time, so defaults never depend on the browser's time zone.

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** 'YYYY-MM-DD' of the IST day containing `date`. */
export const istYmd = (date = new Date()) =>
  new Date(new Date(date).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Calendar arithmetic on 'YYYY-MM-DD'. */
export const addDaysYmd = (ymd, days) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** 1st of the current IST month, shifted by `offset` months. */
export const istMonthStartYmd = (offset = 0) => {
  const [year, month] = istYmd().split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10);
};

/** Monday of the IST week containing `ymd`. */
export const istWeekStartYmd = (ymd = istYmd()) => {
  const weekday = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  return addDaysYmd(ymd, -((weekday + 6) % 7));
};

/** ₹ with paise, Indian grouping, minus sign in front: 1234.5 → "₹1,234.50", −47.36 → "−₹47.36". */
export const rupees = (amount) => {
  const value = Number(amount) || 0;
  const formatted = `₹${Math.abs(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return value < 0 ? `−${formatted}` : formatted;
};

/** Date (or 'YYYY-MM-DD' IST day) → "20 Dec 2026" in IST. */
export const formatIstDate = (value, options = {}) => {
  if (!value) return '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+05:30`) : new Date(value);
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata', ...options });
};

/** UPI deep link (opens GPay/PhonePe/Paytm with payee and amount filled). */
export const upiPayLink = ({ upiId, payeeName, amount, note }) =>
  `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(payeeName || '')}`
  + `&am=${(Number(amount) || 0).toFixed(2)}&cu=INR&tn=${encodeURIComponent(note || '')}`;
