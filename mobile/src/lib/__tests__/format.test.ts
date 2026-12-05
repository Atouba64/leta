import {
  addDaysYmd,
  daysUntilYmd,
  formatDate,
  formatDateTime,
  formatHourly,
  formatMoney,
  pluralize,
  relativeTime,
  shortAge,
  toDate,
  todayYmd,
  ymdToDate,
} from '../format';

const NOW = new Date(2026, 11, 5, 12, 0, 0).getTime(); // Dec 5 2026, local noon

describe('toDate', () => {
  it('accepts Timestamp-like, {seconds}, ISO, millis and Date', () => {
    const d = new Date('2026-12-01T10:00:00.000Z');
    expect(toDate({ toDate: () => d })?.toISOString()).toBe(d.toISOString());
    expect(toDate({ seconds: d.getTime() / 1000, nanoseconds: 0 })?.toISOString()).toBe(d.toISOString());
    expect(toDate(d.toISOString())?.getTime()).toBe(d.getTime());
    expect(toDate(d.getTime())?.getTime()).toBe(d.getTime());
    expect(toDate(d)).toBe(d);
    expect(toDate('nope')).toBeNull();
    expect(toDate(null)).toBeNull();
  });
});

describe('relative and short ages', () => {
  it('relativeTime', () => {
    expect(relativeTime(NOW - 10_000, NOW)).toBe('just now');
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe('5 minutes ago');
    expect(relativeTime(NOW + 3 * 3_600_000, NOW)).toBe('in 3 hours');
    expect(relativeTime(NOW - 24 * 3_600_000, NOW)).toBe('yesterday');
    expect(relativeTime(NOW + 24 * 3_600_000, NOW)).toBe('tomorrow');
    expect(relativeTime(NOW - 14 * 86_400_000, NOW)).toBe('2 weeks ago');
    expect(relativeTime(null, NOW)).toBe('');
  });
  it('shortAge', () => {
    expect(shortAge(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(shortAge(NOW - 3 * 3_600_000, NOW)).toBe('3h ago');
    expect(shortAge(NOW - 2 * 86_400_000, NOW)).toBe('2d ago');
    expect(shortAge(new Date(2026, 10, 1, 12), NOW)).toBe('Nov 1');
  });
});

describe('dates', () => {
  it('formatDate shows the year only when it differs', () => {
    expect(formatDate(new Date(2026, 11, 12), { now: NOW })).toBe('Dec 12');
    expect(formatDate(new Date(2025, 0, 3), { now: NOW })).toBe('Jan 3, 2025');
    expect(formatDate(new Date(2026, 11, 12), { now: NOW, withYear: true })).toBe('Dec 12, 2026');
  });
  it('formatDateTime', () => {
    expect(formatDateTime(new Date(2026, 11, 12, 15, 5), { now: NOW })).toBe('Dec 12, 3:05 PM');
    expect(formatDateTime(new Date(2026, 11, 12, 0, 0), { now: NOW })).toBe('Dec 12, 12:00 AM');
  });
  it('YYYY-MM-DD helpers', () => {
    expect(todayYmd(NOW)).toBe('2026-12-05');
    expect(ymdToDate('2026-02-31')).toBeNull();
    expect(ymdToDate('2026-12-31')?.getHours()).toBe(12);
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysUntilYmd('2026-12-08', NOW)).toBe(3);
    expect(daysUntilYmd('2026-12-01', NOW)).toBe(-4);
    expect(Number.isNaN(daysUntilYmd('bad', NOW))).toBe(true);
  });
});

describe('money', () => {
  it('formatMoney', () => {
    expect(formatMoney(1234)).toBe('$1,234');
    expect(formatMoney(1234.5)).toBe('$1,234.50');
    expect(formatMoney(1234, { cents: true })).toBe('$1,234.00');
    expect(formatMoney(12.345, { cents: false })).toBe('$12');
    expect(formatMoney(-12)).toBe('-$12');
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney('nope')).toBe('—');
  });
  it('formatHourly and pluralize', () => {
    expect(formatHourly(35.1)).toBe('$35.10/hr');
    expect(formatHourly(35)).toBe('$35/hr');
    expect(formatHourly(null)).toBe('—');
    expect(pluralize(1, 'job')).toBe('1 job');
    expect(pluralize(2, 'job')).toBe('2 jobs');
    expect(pluralize(2, 'person', 'people')).toBe('2 people');
  });
});
