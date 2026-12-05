/**
 * Pay parsing & formatting.
 *
 * Normalized pay shape:
 *   { type: 'hourly' | 'fixed' | 'range' | 'unknown', min: number|null, max: number|null,
 *     currency: 'USD', period: 'hour' | 'job' | 'day' | 'week' | 'month' | 'year' | null }
 */

export function emptyPay() {
  return { type: 'unknown', min: null, max: null, currency: 'USD', period: null };
}

function toNumber(raw) {
  if (raw == null) return null;
  let s = String(raw).replace(/[$,\s]/g, '').toLowerCase();
  let mult = 1;
  if (s.endsWith('k')) {
    mult = 1000;
    s = s.slice(0, -1);
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? Math.round(n * mult * 100) / 100 : null;
}

const PERIOD_PATTERNS = [
  ['hour', /(\/|per|an?|each)\s*(hr|hour)\b|\bhourly\b|\/h\b|\bph\b/i],
  ['day', /(\/|per|a)\s*day\b|\bdaily\b/i],
  ['week', /(\/|per|a)\s*(wk|week)\b|\bweekly\b/i],
  ['month', /(\/|per|a)\s*(mo|month)\b|\bmonthly\b/i],
  ['year', /(\/|per|a)\s*(yr|year|annum)\b|\bannual(ly)?\b|\bsalary\b/i],
  ['job', /\b(flat|fixed|per (job|visit|ticket|work order|site)|total|lump sum)\b/i],
];

function detectPeriod(context) {
  for (const [period, re] of PERIOD_PATTERNS) if (re.test(context)) return period;
  return null;
}

const AMOUNT = '(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d{1,2})?)';
// Groups: 1 min, 2 k on min, 3 "$" on max, 4 max, 5 k on max.
const MONEY_RE = new RegExp(`\\$\\s?${AMOUNT}\\s*(k)?\\b(?:\\s*(?:-|–|—|to)\\s*(\\$)?\\s?${AMOUNT}\\s*(k)?\\b)?`, 'gi');
const MIN_ONLY_RE = new RegExp(`\\$\\s?${AMOUNT}\\s*(k)?\\b`, 'iy');
/** How far around an amount we look for its period ("/hr", "flat", "salary"…). */
const WINDOW = 40;
/** A clause ends at the next money amount, sentence punctuation or a line break. */
const CLAUSE_BREAK = /\$|[.!?;](?=\s|$)|\n/;
/** Narrower than a clause: also splits lists like "$45/hr, $2,500 bonus" or "$45/hr plus bonus". */
const PHRASE_BREAK = /\$|[.!?;,](?=\s|$)|\n|\s(?:and|plus|\+)\s/i;
/** Amounts that are not the pay itself. */
const NOT_PAY = /\b(?:bonus(?:es)?|sign[- ]?on|signing|referral|reimburs\w*|per[- ]diem|stipend|allowance)\b/i;
/**
 * Words that attach an extra to the pay rather than name the amount: "$65/hr with performance
 * bonus", "$45/hr incl. per diem", "$28/hr (plus bonus)", "Sign-on bonus with pay of $24/hr".
 * Text past one of these does not make the amount a bonus/per diem.
 */
const EXTRA_LINK = /(?:^|[\s(])(?:(?:with|incl(?:uding|udes|uded)?|plus|and)\b|\+|w\/)/i;
/** A bonus mentioned with no amount of its own: "bonus eligible", "eligible for a quarterly bonus". */
const BONUS_FEATURE = /\bbonus(?:es)?[- ]eligib\w*|\beligible for (?:an? )?(?:[a-z-]+ )?bonus(?:es)?\b/gi;
/** A count noun right after a bare second number: "$90 to 2 techs" is not a pay range. */
const COUNT_NOUN = /^\s*(?:techs?|technicians?|people|persons?|workers?|units?|sites?|stores?|locations?|devices?|tickets?|visits?|miles?|mi)\b/i;

/**
 * Parse pay from free text. Picks the first money expression that is pay (sign-on bonuses,
 * reimbursements and per diems are skipped) and reads the period from the clause that owns it,
 * so "$120 flat. Extra time at $45/hr" is a flat $120, not $120/hr.
 *   "$45/hr"                 → hourly 45
 *   "$35 - $50 per hour"     → range 35–50 hour
 *   "Flat rate $180"         → fixed 180 job
 *   "$85k-$95k salary"       → range 85000–95000 year
 *   "$85-95K salary"         → range 85000–95000 year
 *   "$200 - 3 hour job"      → fixed 200 (the 3 is hours, not a range max)
 */
export function parsePay(text) {
  const pay = emptyPay();
  if (!text) return pay;
  const s = String(text);

  for (const m of s.matchAll(MONEY_RE)) {
    let min = toNumber(m[1] + (m[2] || ''));
    let max = m[4] ? toNumber(m[4] + (m[5] || m[2] || '')) : null;
    // "$85-95K": a k written only on the max applies to the min too — but only when that keeps
    // min <= max, so "$500-1k" stays 500–1000.
    if (m[5] && !m[2] && min != null && max != null && min * 1000 <= max) min = Math.round(min * 1000 * 100) / 100;
    let end = m.index + m[0].length;
    // A second number that is smaller than the first, or a bare count ("$90 to 2 techs",
    // "$200 - 3 hour job"), is not the top of a pay range: keep only the first amount.
    if (max != null && (max < min || (!m[3] && !m[5] && COUNT_NOUN.test(s.slice(end))))) {
      max = null;
      MIN_ONLY_RE.lastIndex = m.index;
      const only = MIN_ONLY_RE.exec(s);
      if (only) end = m.index + only[0].length;
    }

    const amountText = s.slice(m.index, end);
    const after = s.slice(end, end + WINDOW);
    const before = s.slice(Math.max(0, m.index - WINDOW), m.index);
    // Skip an amount its own phrase names as a bonus / per diem / reimbursement ("$2,500 sign-on
    // bonus", "$50/day per diem", "Per diem: $50/day") — but not pay that merely comes with one
    // ("$65/hr with performance bonus", "$28/hr (bonus eligible)").
    const ownAfter = after.split(PHRASE_BREAK)[0].replace(BONUS_FEATURE, ' ').split(EXTRA_LINK)[0];
    const ownBefore = before.split(PHRASE_BREAK).pop().replace(BONUS_FEATURE, ' ').split(EXTRA_LINK).pop();
    if (NOT_PAY.test(ownAfter) || NOT_PAY.test(ownBefore)) continue;

    // Read the period from this amount's own clause first (after it, then before it), then from the
    // surrounding text up to the neighbouring amounts — never from another amount's "/hr".
    const afterSegment = after.split('$')[0];
    const beforeSegment = before.split('$').pop();
    let period = detectPeriod(amountText + after.split(CLAUSE_BREAK)[0])
      || detectPeriod(before.split(CLAUSE_BREAK).pop() + amountText)
      || detectPeriod(amountText + afterSegment)
      || detectPeriod(beforeSegment + amountText);

    if (!period) {
      // Heuristic: large numbers without a period are usually annual; small ones per hour.
      const ref = max ?? min;
      if (ref >= 20000) period = 'year';
      else if (ref != null && ref <= 150 && /\b(rate|hourly|hr)\b/i.test(beforeSegment + amountText + afterSegment)) period = 'hour';
      else period = 'job';
    }
    return finishPay(pay, min, max, period);
  }
  return pay;
}

function finishPay(pay, min, max, period) {
  pay.min = min;
  pay.max = max && max !== min ? max : null;
  pay.period = period;
  if (pay.max != null) pay.type = 'range';
  else if (period === 'hour') pay.type = 'hourly';
  else pay.type = 'fixed';
  return pay;
}

const PERIOD_SUFFIX = { hour: '/hr', day: '/day', week: '/wk', month: '/mo', year: '/yr', job: ' flat' };

function money(n) {
  if (n == null) return '';
  if (n >= 10000) return `$${Math.round(n / 1000)}k`;
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

export function formatPay(pay) {
  if (!pay || pay.type === 'unknown' || pay.min == null) return 'Pay not listed';
  const suffix = PERIOD_SUFFIX[pay.period] || '';
  if (pay.max != null) return `${money(pay.min)}–${money(pay.max)}${suffix}`;
  return `${money(pay.min)}${suffix}`;
}

/** Rough hourly-equivalent for sorting/filtering (null when not derivable). */
export function hourlyEquivalent(pay, estHours = null) {
  if (!pay || pay.min == null) return null;
  const mid = pay.max != null ? (pay.min + pay.max) / 2 : pay.min;
  switch (pay.period) {
    case 'hour':
      return mid;
    case 'day':
      return mid / 8;
    case 'week':
      return mid / 40;
    case 'month':
      return mid / 173;
    case 'year':
      return mid / 2080;
    case 'job':
      return estHours ? mid / estHours : null;
    default:
      return null;
  }
}
