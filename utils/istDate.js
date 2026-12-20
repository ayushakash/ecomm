/**
 * India Standard Time (Asia/Kolkata, UTC+05:30, no DST) day/week/month boundaries.
 * The business runs on IST, so every finance filter, grouping and default range uses these,
 * independent of the server's own time zone.
 */

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Wall-clock parts of `date` in IST. */
function istParts(date = new Date()) {
  const shifted = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(), // 0-based
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay() // 0 = Sunday
  };
}

/** Instant of 00:00 IST on the given IST calendar date (month 0-based; overflow normalises like Date.UTC). */
function istMidnight(year, month, day) {
  return new Date(Date.UTC(year, month, day) - IST_OFFSET_MS);
}

/** 'YYYY-MM-DD' of the IST calendar day containing `date`. */
function istYmd(date = new Date()) {
  const { year, month, day } = istParts(date);
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 'YYYY-MM' of the IST calendar month containing `date`. */
function istYm(date = new Date()) {
  return istYmd(date).slice(0, 7);
}

/** Parse a strict, real calendar 'YYYY-MM-DD' → 00:00 IST of that day. Returns null when invalid. */
function parseIstDay(ymd) {
  const m = YMD_RE.exec(String(ymd || ''));
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const start = istMidnight(year, month, day);
  const p = istParts(start);
  if (p.year !== year || p.month !== month || p.day !== day) return null;
  return start;
}

/** Start of the IST day containing `date`. */
function istDayStart(date = new Date()) {
  const { year, month, day } = istParts(date);
  return istMidnight(year, month, day);
}

/** Start of the IST day `n` days after the IST day containing `date`. */
function istAddDays(date, n) {
  const { year, month, day } = istParts(date);
  return istMidnight(year, month, day + n);
}

/** Start of the IST month containing `date`, shifted by `offset` months. */
function istMonthStart(date = new Date(), offset = 0) {
  const { year, month } = istParts(date);
  return istMidnight(year, month + offset, 1);
}

/** Start (Monday 00:00 IST) of the IST week containing `date`. */
function istWeekStart(date = new Date()) {
  const { year, month, day, weekday } = istParts(date);
  return istMidnight(year, month, day - ((weekday + 6) % 7));
}

/**
 * Inclusive IST date range ('YYYY-MM-DD' strings) → { start, end } with `end` exclusive
 * (00:00 IST of the day after `to`). Throws a 400-style error for malformed or reversed input.
 */
function istRange(from, to) {
  const start = parseIstDay(from);
  const toStart = parseIstDay(to);
  if (!start || !toStart) {
    const err = new Error('Dates must be valid YYYY-MM-DD');
    err.status = 400;
    throw err;
  }
  if (toStart < start) {
    const err = new Error('End date is before start date');
    err.status = 400;
    throw err;
  }
  return { start, end: istAddDays(toStart, 1) };
}

module.exports = {
  istYmd,
  istYm,
  parseIstDay,
  istDayStart,
  istAddDays,
  istMonthStart,
  istWeekStart,
  istRange
};
