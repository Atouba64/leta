import { decideLogJob, mergeLaunchpad, planGuestMigration, quotaFor, sortItems } from '../stores';

describe('quotaFor', () => {
  it('finite and unlimited', () => {
    expect(quotaFor(10, 3)).toEqual({ limit: 10, used: 3, remaining: 7, unlimited: false });
    expect(quotaFor(10, 12).remaining).toBe(0);
    expect(quotaFor(Infinity, 50)).toEqual({ limit: Infinity, used: 50, remaining: Infinity, unlimited: true });
  });
});

describe('decideLogJob (tracker quota)', () => {
  const items = [
    { id: 't1', jobId: 'j1' },
    { id: 't2', jobId: null },
  ];
  it('updates the item with the same jobId even when the quota is full', () => {
    expect(decideLogJob(items, { jobId: 'j1' }, quotaFor(2, 2))).toEqual({ action: 'update', id: 't1' });
  });
  it('adds when there is room', () => {
    expect(decideLogJob(items, { jobId: 'j9' }, quotaFor(10, 2))).toEqual({ action: 'add' });
    expect(decideLogJob(items, { jobId: null }, quotaFor(10, 2))).toEqual({ action: 'add' });
  });
  it('refuses new items at the limit (no silent failure)', () => {
    expect(decideLogJob(items, { jobId: 'j9' }, quotaFor(2, 2))).toEqual({ action: 'quota' });
    expect(decideLogJob(items, {}, quotaFor(2, 2))).toEqual({ action: 'quota' });
  });
  it('unlimited never refuses', () => {
    expect(decideLogJob(items, { jobId: 'j9' }, quotaFor(Infinity, 500))).toEqual({ action: 'add' });
  });
});

describe('mergeLaunchpad', () => {
  it('unions steps, keeps the higher-ranked status, local notes win', () => {
    const merged = mergeLaunchpad(
      { sourceId: 'wm', stepsDone: [0, 2], status: 'in_progress', notes: 'local' },
      { sourceId: 'wm', stepsDone: [1, 2], status: 'approved', notes: 'remote' }
    );
    expect(merged).toEqual(expect.objectContaining({ stepsDone: [0, 1, 2], status: 'approved', notes: 'local' }));
  });
  it('blocked ranks equal to in_progress (local wins the tie)', () => {
    expect(mergeLaunchpad({ status: 'blocked' }, { status: 'in_progress' }).status).toBe('blocked');
    expect(mergeLaunchpad({ status: 'not_started' }, { status: 'blocked' }).status).toBe('blocked');
  });
  it('keeps remote notes when local has none', () => {
    expect(mergeLaunchpad({ notes: '' }, { notes: 'remote' }).notes).toBe('remote');
  });
  it('no remote → local unchanged', () => {
    const local = { stepsDone: [1], status: 'in_progress' };
    expect(mergeLaunchpad(local, undefined)).toBe(local);
  });
});

describe('planGuestMigration', () => {
  const tracker = Object.fromEntries(
    Array.from({ length: 5 }, (_, i) => [`t${i}`, { title: `T${i}`, updatedAt: `2026-12-0${i + 1}T00:00:00.000Z` }])
  );

  it('moves tracker items only up to the remaining quota (newest first) and keeps the rest', () => {
    const plan = planGuestMigration({
      local: { savedJobs: { j1: { jobId: 'j1' } }, tracker, launchpad: {} },
      remoteLaunchpad: {},
      remoteTrackerCount: 8,
      trackerLimit: 10,
    });
    expect(plan.tracker.map(([id]) => id)).toEqual(['t4', 't3']);
    expect(Object.keys(plan.trackerKept).sort()).toEqual(['t0', 't1', 't2']);
    expect(plan.leftBehind).toBe(3);
    expect(plan.moved).toBe(1 + 2);
  });

  it('moves everything on unlimited plans', () => {
    const plan = planGuestMigration({
      local: { savedJobs: {}, tracker, launchpad: {} },
      remoteLaunchpad: {},
      remoteTrackerCount: 100,
      trackerLimit: Infinity,
    });
    expect(plan.tracker).toHaveLength(5);
    expect(plan.leftBehind).toBe(0);
  });

  it('a full account keeps all guest tracker items on the device', () => {
    const plan = planGuestMigration({
      local: { savedJobs: {}, tracker, launchpad: {} },
      remoteLaunchpad: {},
      remoteTrackerCount: 12,
      trackerLimit: 10,
    });
    expect(plan.tracker).toHaveLength(0);
    expect(plan.leftBehind).toBe(5);
  });

  it('merges launchpad with remote progress', () => {
    const plan = planGuestMigration({
      local: { savedJobs: {}, tracker: {}, launchpad: { wm: { stepsDone: [0], status: 'in_progress', notes: 'mine' } } },
      remoteLaunchpad: { wm: { stepsDone: [3], status: 'approved', notes: 'old' } },
      remoteTrackerCount: 0,
      trackerLimit: 10,
    });
    expect(plan.launchpad).toEqual([
      ['wm', expect.objectContaining({ sourceId: 'wm', stepsDone: [0, 3], status: 'approved', notes: 'mine' })],
    ]);
  });
});

describe('sortItems', () => {
  it('newest first by the store sort key', () => {
    const items = [
      { id: 'a', savedAt: '2026-12-01T00:00:00Z' },
      { id: 'b', savedAt: '2026-12-03T00:00:00Z' },
      { id: 'c' },
    ];
    expect(sortItems('savedJobs', items).map((i) => i.id)).toEqual(['b', 'a', 'c']);
  });
});
