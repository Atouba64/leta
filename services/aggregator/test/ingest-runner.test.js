import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BudgetExhaustedError } from '../src/connectors/common.js';
import { loadConfig } from '../src/config.js';
import { FirestoreClient } from '../src/firestore/client.js';
import { createConnectorHttp, isDue, runIngest } from '../src/ingest/runner.js';
import { silentLogger } from '../src/log.js';
import { createFakeFirestore } from './helpers/fake-firestore.js';

const src = (id, type, extra = {}) => ({
  id,
  name: `Source ${id}`,
  category: 'ats_public_board',
  access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' },
  connector: { type, minIntervalMinutes: 120, ...extra },
});

const item = (n, patch = {}) => ({
  externalId: `j${n}`,
  externalUrl: `https://jobs.example.com/j${n}`,
  title: `Field Technician ${n}`,
  description: `Install network gear in Richmond, VA. $${30 + n}/hr.`,
  ...patch,
});

/** Controllable fake connector. */
function fakeConnector({ snapshot = true, staleAfterDays = null } = {}) {
  const c = {
    snapshot,
    staleAfterDays,
    defaultDailyRequestBudget: null,
    items: [],
    complete: true,
    throws: null,
    missing: null,
    calls: 0,
    missingConfig: () => c.missing,
    async fetch(ctx) {
      c.calls += 1;
      if (c.throws) throw c.throws;
      return { items: c.items, complete: c.complete, warnings: [] };
    },
  };
  return c;
}

function harness({ env = {}, sources, connectors, start = '2026-12-04T12:00:00Z' }) {
  const fake = createFakeFirestore();
  const fs = new FirestoreClient({ projectId: 'test-project', emulatorHost: 'fake:1', fetchImpl: fake.fetch, retries: 0 });
  const config = loadConfig({ INGEST_MAX_WRITES_PER_RUN: '300', ...env });
  let clock = Date.parse(start);
  const run = (opts = {}) => runIngest({
    fs,
    sources,
    config,
    env,
    log: silentLogger,
    now: () => new Date(clock),
    connectorLookup: (type) => connectors[type] || null,
    sleepImpl: async () => {},
    ...opts,
  });
  return { fake, fs, run, advance: (ms) => { clock += ms; }, setNow: (iso) => { clock = Date.parse(iso); } };
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

describe('isDue', () => {
  test('respects minIntervalMinutes with a small slack', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    assert.equal(isDue(null, 120, now), true);
    assert.equal(isDue('2026-12-04T11:00:00Z', 120, now), false);
    assert.equal(isDue('2026-12-04T10:02:00Z', 120, now), true, 'within slack');
    assert.equal(isDue('2026-12-04T10:00:00Z', 120, now), true);
  });
});

describe('runIngest', () => {
  test('first run creates jobs, state, health and a run summary; title filter applies', async () => {
    const gh = fakeConnector();
    gh.items = [item(1), item(2), item(3, { title: 'Senior Accountant' })];
    const h = harness({ sources: [src('gh', 'gh', { titleFilter: 'technician' })], connectors: { gh } });
    const r = await h.run();
    assert.equal(r.exitCode, 0);
    assert.equal(r.status, 'ok');
    const s = r.summary.sources.gh;
    assert.deepEqual([s.fetched, s.filtered, s.valid, s.created, s.updated, s.closed], [3, 1, 2, 2, 0, 0]);
    assert.deepEqual(h.fake.paths('jobs/'), ['jobs/gh__j1', 'jobs/gh__j2']);

    const job = h.fake.get('jobs/gh__j1');
    assert.equal(job.status, 'open');
    assert.equal(job.firstSeenAt, '2026-12-04T12:00:00.000Z');
    assert.equal(job.ingest.connector, 'gh');
    assert.equal(job.ingest.runId, r.runId);
    assert.equal(job.ingest.fetchedAt, '2026-12-04T12:00:00.000Z');

    const state = h.fake.get('ingest_state/gh');
    assert.deepEqual(Object.keys(state.jobs).sort(), ['gh__j1', 'gh__j2']);
    assert.equal(state.jobs.gh__j1.h, job.contentHash);
    assert.equal(state.jobs.gh__j1.s, '2026-12-04');
    assert.equal(state.lastRunAt, '2026-12-04T12:00:00.000Z');

    const health = h.fake.get('sources_health/gh');
    assert.equal(health.lastStatus, 'ok');
    assert.equal(health.consecutiveFailures, 0);
    assert.equal(health.counts.created, 2);
    assert.ok(h.fake.get(`ingest_runs/${r.runId}`));
    assert.equal(r.createdJobs.length, 2);
  });

  test('respects minIntervalMinutes; unchanged jobs cost no job writes', async () => {
    const gh = fakeConnector();
    gh.items = [item(1)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    await h.run();
    const commitsAfterFirst = h.fake.commitCount();

    h.advance(HOUR);
    const r2 = await h.run();
    assert.equal(r2.summary.sources.gh.status, 'not_due');
    assert.equal(r2.status, 'idle');
    assert.equal(h.fake.commitCount(), commitsAfterFirst, 'not-due run writes nothing');
    assert.equal(gh.calls, 1);

    h.advance(2 * HOUR);
    const before = h.fs.stats.writes;
    const r3 = await h.run();
    assert.equal(r3.summary.sources.gh.unchanged, 1);
    assert.equal(r3.summary.sources.gh.created + r3.summary.sources.gh.updated, 0);
    assert.equal(h.fs.stats.writes - before, 3, 'state + health + run summary only');
  });

  test('changed jobs are merged: firstSeenAt and staff-owned fields survive', async () => {
    const gh = fakeConnector();
    gh.items = [item(1)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    await h.run();
    // Staff features the job in the console.
    await h.fs.commit([h.fs.setWrite('jobs/gh__j1', { featured: true, visibility: 'private' }, { merge: true })]);

    gh.items = [item(1, { title: 'Field Technician 1 (Updated)' })];
    h.advance(3 * HOUR);
    const r = await h.run();
    assert.equal(r.summary.sources.gh.updated, 1);
    const job = h.fake.get('jobs/gh__j1');
    assert.equal(job.title, 'Field Technician 1 (Updated)');
    assert.equal(job.firstSeenAt, '2026-12-04T12:00:00.000Z');
    assert.equal(job.featured, true);
    assert.equal(job.visibility, 'private');
    assert.equal(r.createdJobs.length, 0, 'updates do not trigger alerts');
  });

  test('snapshot source: missing jobs close; reappearing jobs reopen and keep firstSeenAt', async () => {
    const gh = fakeConnector();
    gh.items = [item(1), item(2)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    await h.run();

    gh.items = [item(1)];
    h.advance(3 * HOUR);
    const r = await h.run();
    assert.equal(r.summary.sources.gh.closed, 1);
    const closed = h.fake.get('jobs/gh__j2');
    assert.equal(closed.status, 'closed');
    assert.equal(closed.closedAt, '2026-12-04T15:00:00.000Z');
    assert.equal(closed.title, 'Field Technician 2', 'close only touches status fields');
    const state = h.fake.get('ingest_state/gh');
    assert.equal(state.jobs.gh__j2, undefined);
    assert.equal(state.closed.gh__j2, '2026-12-04');

    gh.items = [item(1), item(2)];
    h.advance(3 * HOUR);
    const r2 = await h.run();
    assert.equal(r2.summary.sources.gh.updated, 1);
    assert.equal(r2.summary.sources.gh.created, 0);
    const reopened = h.fake.get('jobs/gh__j2');
    assert.equal(reopened.status, 'open');
    assert.equal(reopened.closedAt, null);
    assert.equal(reopened.firstSeenAt, '2026-12-04T12:00:00.000Z');
  });

  test('incomplete fetch and empty results never mass-close', async () => {
    const gh = fakeConnector();
    gh.items = [1, 2, 3, 4, 5].map((n) => item(n));
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    await h.run();

    gh.items = [item(1)];
    gh.complete = false;
    h.advance(3 * HOUR);
    const r = await h.run();
    assert.equal(r.summary.sources.gh.closed, 0);
    assert.equal(r.summary.sources.gh.status, 'partial');
    assert.match(r.summary.sources.gh.warnings.join(), /incomplete fetch/);

    gh.items = [];
    gh.complete = true;
    h.advance(3 * HOUR);
    const r2 = await h.run();
    assert.equal(r2.summary.sources.gh.closed, 0);
    assert.match(r2.summary.sources.gh.warnings.join(), /mass-close guard/);
    assert.equal(h.fake.get('jobs/gh__j5').status, 'open');
  });

  test('windowed source: closes on expiry or after staleAfterDays unseen', async () => {
    const feed = fakeConnector({ snapshot: false, staleAfterDays: 30 });
    feed.items = [item(1), item(2), item(3, { expiresAt: '2026-12-10T00:00:00Z' })];
    const h = harness({ sources: [src('feed', 'feed')], connectors: { feed } });
    await h.run();

    // Dropped out of the window but recently seen → stays open.
    feed.items = [];
    h.advance(5 * DAY);
    const r = await h.run();
    assert.equal(r.summary.sources.feed.closed, 0);

    // j1 seen again; j2 not seen for 31+ days; j3 expired.
    feed.items = [item(1)];
    h.setNow('2027-01-06T12:00:00Z');
    const r2 = await h.run();
    assert.equal(r2.summary.sources.feed.closed, 2);
    assert.equal(h.fake.get('jobs/feed__j1').status, 'open');
    assert.equal(h.fake.get('jobs/feed__j2').status, 'closed');
    assert.equal(h.fake.get('jobs/feed__j3').status, 'closed');
  });

  test('expired and invalid items are never written', async () => {
    const gh = fakeConnector();
    gh.items = [item(1, { expiresAt: '2026-01-01T00:00:00Z' }), item(2, { externalUrl: 'javascript:alert(1)' }), item(3, { title: 'Hi' }), item(4), item(4)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    const s = (await h.run()).summary.sources.gh;
    assert.deepEqual([s.expired, s.invalid, s.duplicates, s.created], [1, 2, 1, 1]);
    assert.deepEqual(h.fake.paths('jobs/'), ['jobs/gh__j4']);
  });

  test('one failing connector does not fail the others; consecutive failures are counted', async () => {
    const ok = fakeConnector();
    ok.items = [item(1)];
    const bad = fakeConnector();
    bad.throws = new Error('upstream exploded');
    const h = harness({ sources: [src('ok', 'ok'), src('bad', 'bad')], connectors: { ok, bad } });
    const r = await h.run();
    assert.equal(r.status, 'partial');
    assert.equal(r.exitCode, 0);
    assert.equal(r.summary.sources.ok.created, 1);
    assert.equal(r.summary.sources.bad.status, 'failed');
    const health = h.fake.get('sources_health/bad');
    assert.equal(health.lastError, 'upstream exploded');
    assert.equal(health.consecutiveFailures, 1);
    assert.equal(health.lastSuccessAt, undefined);

    h.advance(3 * HOUR);
    await h.run();
    assert.equal(h.fake.get('sources_health/bad').consecutiveFailures, 2);
    bad.throws = null;
    bad.items = [item(9)];
    h.advance(3 * HOUR);
    await h.run();
    const healed = h.fake.get('sources_health/bad');
    assert.equal(healed.consecutiveFailures, 0);
    assert.equal(healed.lastError, null);
    assert.ok(healed.lastSuccessAt);
  });

  test('exit code is 1 only when every attempted source fails; skips are not failures', async () => {
    const bad = fakeConnector();
    bad.throws = new Error('nope');
    const skip = fakeConnector();
    skip.missing = 'missing SOME_KEY';
    const h = harness({ sources: [src('bad', 'bad'), src('skip', 'skip')], connectors: { bad, skip } });
    const r = await h.run();
    assert.equal(r.exitCode, 1);
    assert.equal(r.summary.sources.skip.status, 'skipped');
    assert.equal(h.fake.get('sources_health/skip').skipReason, 'missing SOME_KEY');
    assert.equal(skip.calls, 0);

    const h2 = harness({ sources: [src('skip', 'skip')], connectors: { skip } });
    assert.equal((await h2.run()).exitCode, 0);
  });

  test('per-run write cap defers work to the next run without losing it', async () => {
    const gh = fakeConnector();
    gh.items = Array.from({ length: 30 }, (_, i) => item(i + 1));
    const h = harness({ env: { INGEST_MAX_WRITES_PER_RUN: '15' }, sources: [src('gh', 'gh')], connectors: { gh } });
    const r = await h.run();
    const s = r.summary.sources.gh;
    assert.equal(s.created, 12, '15 − 1 run summary − 2 state/health');
    assert.equal(s.deferred, 18);
    assert.ok(r.summary.writeBudget.used <= 15);
    assert.equal(Object.keys(h.fake.get('ingest_state/gh').jobs).length, 12);

    for (let i = 0; i < 2; i += 1) {
      h.advance(3 * HOUR);
      await h.run();
    }
    assert.equal(h.fake.paths('jobs/').length, 30);
    assert.equal(Object.keys(h.fake.get('ingest_state/gh').jobs).length, 30);
  });

  test('failed job commits are not recorded in state (retried next run)', async () => {
    const gh = fakeConnector();
    gh.items = [item(1)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    h.fake.failNextCommits(1);
    const r = await h.run();
    assert.equal(r.summary.sources.gh.status, 'partial');
    assert.equal(r.summary.sources.gh.created, 0);
    assert.deepEqual(h.fake.get('ingest_state/gh').jobs, {});
    h.advance(3 * HOUR);
    const r2 = await h.run();
    assert.equal(r2.summary.sources.gh.created, 1);
  });

  test('dry run writes nothing (and works without Firestore)', async () => {
    const gh = fakeConnector();
    gh.items = [item(1), item(2)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    const r = await h.run({ dryRun: true });
    assert.equal(r.summary.sources.gh.created, 2);
    assert.equal(h.fake.commitCount(), 0);
    const r2 = await h.run({ dryRun: true, fs: null });
    assert.equal(r2.summary.sources.gh.created, 2);
    assert.equal(r2.summary.firestore, null);
  });

  test('bootstrap: existing job docs without state keep firstSeenAt', async () => {
    const gh = fakeConnector();
    gh.items = [item(1), item(2)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    h.fake.set('jobs/gh__j1', { title: 'old', firstSeenAt: '2026-01-01T00:00:00.000Z', status: 'open' });
    const r = await h.run();
    assert.deepEqual([r.summary.sources.gh.created, r.summary.sources.gh.updated], [1, 1]);
    assert.equal(h.fake.get('jobs/gh__j1').firstSeenAt, '2026-01-01T00:00:00.000Z');
    assert.equal(r.createdJobs.map((j) => j.id).join(), 'gh__j2');
  });

  test('--source filter, --force, INGEST_SOURCES allow-list and remote disable', async () => {
    const a = fakeConnector();
    a.items = [item(1)];
    const b = fakeConnector();
    b.items = [item(2)];
    const h = harness({ env: { INGEST_SOURCES: 'a,b' }, sources: [src('a', 'a'), src('b', 'b'), src('c', 'c')], connectors: { a, b } });
    await h.run({ only: ['a'] });
    assert.deepEqual([a.calls, b.calls], [1, 0]);
    await h.run({ only: ['a'], force: true });
    assert.equal(a.calls, 2);
    h.fake.set('config/aggregator', { sources: { b: { enabled: false } } });
    const r = await h.run({ force: true });
    assert.equal(r.summary.sources.b.status, 'disabled');
    assert.equal(r.summary.sources.c, undefined);
  });

  test('daily request budget is tracked in state and enforced', async () => {
    let fetches = 0;
    const budgeted = {
      snapshot: false,
      staleAfterDays: 30,
      defaultDailyRequestBudget: 3,
      missingConfig: () => null,
      async fetch(ctx) {
        const items = [];
        try {
          for (let i = 0; i < 2; i += 1) {
            await ctx.http.json(`https://api.example.com/${i}`);
            fetches += 1;
            items.push(item(fetches));
          }
        } catch (err) {
          if (!(err instanceof BudgetExhaustedError)) throw err;
          return { items, complete: false, warnings: ['budget'] };
        }
        return { items, complete: true, warnings: [] };
      },
    };
    const fakeFetch = async () => new Response('{}', { status: 200 });
    const h = harness({ sources: [src('bud', 'bud', { minIntervalMinutes: 1 })], connectors: { bud: budgeted } });
    const httpFactory = (opts) => createConnectorHttp({ ...opts, fetchImpl: fakeFetch });
    await h.run({ httpFactory });
    assert.equal(h.fake.get('ingest_state/bud').budget.used, 2);
    h.advance(HOUR);
    const r = await h.run({ httpFactory });
    assert.equal(r.summary.sources.bud.requests, 1, 'only 1 request left today');
    assert.equal(h.fake.get('ingest_state/bud').budget.used, 3);
    h.advance(DAY);
    const r2 = await h.run({ httpFactory });
    assert.equal(r2.summary.sources.bud.requests, 2, 'budget resets the next UTC day');
  });

  test('per-run snapshot override, connector cursor persistence and 304 (notModified)', async () => {
    let next = null;
    const mixed = {
      snapshot: false,
      staleAfterDays: 45,
      defaultDailyRequestBudget: null,
      missingConfig: () => null,
      seenCursor: [],
      async fetch(ctx) {
        mixed.seenCursor.push(ctx.cursor);
        return next;
      },
    };
    const h = harness({ sources: [src('mix', 'mix', { minIntervalMinutes: 1 })], connectors: { mix: mixed } });
    next = { items: [item(1), item(2)], complete: true, snapshot: true, cursor: { csv: { etag: '"a"' } } };
    await h.run();
    assert.deepEqual(h.fake.get('ingest_state/mix').cursor, { csv: { etag: '"a"' } });

    next = { items: [], notModified: true, complete: true, cursor: { csv: { etag: '"a"', day: 'x' } } };
    h.advance(HOUR);
    const r2 = await h.run();
    assert.deepEqual(mixed.seenCursor[1], { csv: { etag: '"a"' } }, 'previous cursor handed to the connector');
    assert.deepEqual([r2.summary.sources.mix.closed, r2.summary.sources.mix.unchanged], [0, 2], '304 never closes');
    assert.equal(r2.summary.sources.mix.notModified, true);

    next = { items: [item(1)], complete: true, snapshot: true };
    h.advance(HOUR);
    assert.equal((await h.run()).summary.sources.mix.closed, 1, 'snapshot run closes missing');

    next = { items: [], complete: true }; // window run (connector default snapshot: false)
    h.advance(HOUR);
    assert.equal((await h.run()).summary.sources.mix.closed, 0, 'window run does not close');
  });

  test('onCreatedJobs receives only newly created jobs; its failure does not fail the run', async () => {
    const gh = fakeConnector();
    gh.items = [item(1)];
    const h = harness({ sources: [src('gh', 'gh')], connectors: { gh } });
    let seen = null;
    const r = await h.run({ onCreatedJobs: async (jobs, { runId }) => { seen = { ids: jobs.map((j) => j.id), runId }; return { notifications: 0 }; } });
    assert.deepEqual(seen.ids, ['gh__j1']);
    assert.equal(seen.runId, r.runId);
    gh.items = [item(1), item(2)];
    h.advance(3 * HOUR);
    const r2 = await h.run({ onCreatedJobs: async () => { throw new Error('alerts down'); } });
    assert.equal(r2.exitCode, 0);
    assert.equal(r2.summary.alerts.error, 'alerts down');
  });
});
