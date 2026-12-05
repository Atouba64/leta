/**
 * Deterministic formatting helpers (no Intl, so output is identical on Hermes, iOS and Jest).
 * Dates accept a Firestore Timestamp, ISO string, millis, `{ seconds }` or a Date.
 */

export type DateInput = Date | string | number | { toDate(): Date } | { seconds: number; nanoseconds?: number } | null | undefined;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function toDate(v: DateInput | unknown): Date | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'object') {
    const o = v as { toDate?: unknown; seconds?: unknown; nanoseconds?: unknown };
    if (typeof o.toDate === 'function') {
      const d = (o.toDate as () => Date)();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof o.seconds === 'number') {
      const ns = typeof o.nanoseconds === 'number' ? o.nanoseconds : 0;
      return new Date(o.seconds * 1000 + Math.floor(ns / 1e6));
    }
    return null;
  }
  if (typeof v === 'number' || typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

const UNITS: [string, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "just now", "5 minutes ago", "in 3 hours", "yesterday", "tomorrow", "2 weeks ago". */
export function relativeTime(v: DateInput | unknown, now: number = Date.now()): string {
  const d = toDate(v);
  if (!d) return '';
  const diff = (d.getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  for (const [unit, secs] of UNITS) {
    if (abs >= secs || unit === 'minute') {
      const n = Math.max(1, Math.round(abs / secs));
      if (unit === 'day' && n === 1) return diff < 0 ? 'yesterday' : 'tomorrow';
      const label = `${n} ${unit}${n === 1 ? '' : 's'}`;
      return diff < 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return '';
}

/** Compact age for cards: "5m ago", "3h ago", "2d ago", then "Dec 4". */
export function shortAge(v: DateInput | unknown, now: number = Date.now()): string {
  const d = toDate(v);
  if (!d) return '';
  const mins = Math.max(0, Math.round((now - d.getTime()) / 60000));
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${days}d ago`;
  return formatDate(d, { now });
}

/**
 * "Dec 12" or "Dec 12, 2026". `withYear` true always shows the year, false never; by default the year is
 * shown when it differs from the current year.
 */
export function formatDate(v: DateInput | unknown, opts: { withYear?: boolean; now?: number } = {}): string {
  const d = toDate(v);
  if (!d) return '';
  const thisYear = new Date(opts.now ?? Date.now()).getFullYear();
  const showYear = opts.withYear ?? d.getFullYear() !== thisYear;
  const base = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return showYear ? `${base}, ${d.getFullYear()}` : base;
}

/** "Dec 12, 3:05 PM" (local time). */
export function formatDateTime(v: DateInput | unknown, opts: { now?: number } = {}): string {
  const d = toDate(v);
  if (!d) return '';
  const h = d.getHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatDate(d, { now: opts.now })}, ${h12}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
}

function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * US dollars. cents true: always 2 decimals; false: whole dollars; default: decimals only when needed.
 * "$1,234", "$1,234.50", "-$12". Null or non-numeric gives "—".
 */
export function formatMoney(n: number | string | null | undefined, opts: { cents?: boolean } = {}): string {
  const num = typeof n === 'string' ? Number(n) : n;
  if (num == null || !Number.isFinite(num)) return '—';
  const neg = num < 0;
  const abs = Math.abs(num);
  const roundedCents = Math.round(abs * 100);
  const showCents = opts.cents === true || (opts.cents === undefined && roundedCents % 100 !== 0);
  let body: string;
  if (showCents) {
    const whole = Math.floor(roundedCents / 100);
    const frac = String(roundedCents % 100).padStart(2, '0');
    body = `${groupThousands(String(whole))}.${frac}`;
  } else {
    body = groupThousands(String(Math.round(abs)));
  }
  return `${neg ? '-' : ''}$${body}`;
}

/** "$35.10/hr", "$35/hr". */
export function formatHourly(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${formatMoney(n)}/hr`;
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/* ------------------------------------------------------------------ date-only (YYYY-MM-DD) helpers */

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function dateToYmd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Today in local time, 'YYYY-MM-DD'. */
export function todayYmd(now: number = Date.now()): string {
  return dateToYmd(new Date(now));
}

/** Local noon of that day (never shifts by timezone/DST). Invalid input gives null. */
export function ymdToDate(ymd: string | null | undefined): Date | null {
  const m = typeof ymd === 'string' ? YMD.exec(ymd) : null;
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  if (d.getMonth() !== Number(m[2]) - 1) return null; // e.g. 2026-02-31
  return d;
}

export function addDaysYmd(ymd: string, n: number): string {
  const d = ymdToDate(ymd);
  if (!d) return ymd;
  d.setDate(d.getDate() + n);
  return dateToYmd(d);
}

/** Whole days from today to `ymd` (0 = today, negative = past). NaN for invalid input. */
export function daysUntilYmd(ymd: string | null | undefined, now: number = Date.now()): number {
  const target = ymdToDate(ymd);
  const today = ymdToDate(todayYmd(now));
  if (!target || !today) return Number.NaN;
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}
