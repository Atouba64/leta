import { Timestamp } from '@/lib/firebase';

import {
  applicationFromSnap,
  jobFromSnap,
  normalizeDates,
  notificationFromSnap,
  storeItemFromSnap,
  toIso,
  type SnapLike,
} from '../converters';

const snap = (id: string, data: Record<string, unknown> | undefined): SnapLike => ({ id, data: () => data });
const ISO = '2026-12-01T10:00:00.000Z';
const ts = Timestamp.fromDate(new Date(ISO));

describe('toIso / normalizeDates', () => {
  it('converts Timestamp, Date, millis, {seconds,nanoseconds}; keeps strings', () => {
    expect(toIso(ts)).toBe(ISO);
    expect(toIso(new Date(ISO))).toBe(ISO);
    expect(toIso(new Date(ISO).getTime())).toBe(ISO);
    expect(toIso({ seconds: new Date(ISO).getTime() / 1000, nanoseconds: 0 })).toBe(ISO);
    expect(toIso('2026-12-24')).toBe('2026-12-24');
    expect(toIso(null)).toBeNull();
  });
  it('is deep', () => {
    expect(normalizeDates({ a: ts, b: [ts, { c: ts }], d: 'x', e: 1 })).toEqual({ a: ISO, b: [ISO, { c: ISO }], d: 'x', e: 1 });
  });
});

describe('jobFromSnap', () => {
  it('fills defaults for sparse docs', () => {
    const j = jobFromSnap(snap('j1', { title: 'Install', status: 'open', visibility: 'public', postedAt: ts }));
    expect(j.id).toBe('j1');
    expect(j.postedAt).toBe(ISO);
    expect(j.location).toEqual(expect.objectContaining({ city: null, state: null, remote: false }));
    expect(j.skills).toEqual([]);
    expect(j.applySteps).toEqual([]);
  });
  it('survives a missing doc body', () => {
    expect(jobFromSnap(snap('j2', undefined)).id).toBe('j2');
  });
});

describe('applicationFromSnap', () => {
  it('normalises status and history dates', () => {
    const a = applicationFromSnap(
      snap('a1', { jobId: 'j1', status: 'weird', history: [{ status: 'submitted', by: 'u', at: ts }], createdAt: ts })
    );
    expect(a.status).toBe('submitted');
    expect(a.history[0].at).toBe(ISO);
    expect(a.createdAt).toBe(ISO);
    expect(a.techName).toBe('Technician');
  });
});

describe('notificationFromSnap (mixed createdAt types)', () => {
  it.each([
    ['Timestamp', ts],
    ['ISO string', ISO],
    ['millis', new Date(ISO).getTime()],
    ['{seconds}', { seconds: new Date(ISO).getTime() / 1000, nanoseconds: 0 }],
  ])('createdAt as %s', (_label, createdAt) => {
    const n = notificationFromSnap(snap('n1', { title: 'Hi', body: 'B', read: false, createdAt }));
    expect(n.createdAt).toBeInstanceOf(Date);
    expect(n.createdAt?.toISOString()).toBe(ISO);
    expect(n.read).toBe(false);
    expect(n.type).toBe('general');
  });
  it('missing createdAt → null', () => {
    expect(notificationFromSnap(snap('n2', { title: 'x' })).createdAt).toBeNull();
  });
});

describe('storeItemFromSnap', () => {
  it('spreads data with ISO dates and the doc id', () => {
    expect(storeItemFromSnap(snap('s1', { jobId: 'j1', savedAt: ts, id: 'ignored' }))).toEqual({ id: 's1', jobId: 'j1', savedAt: ISO });
  });
});
