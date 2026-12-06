import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildRegionalDeepLinkRadar,
  classifyOpportunity,
  localClockParts,
  main as bootstrapMain,
  parseDotEnv,
  parseStateList,
  renderMarkdownReport,
  shouldRunInWindow,
} from '../../../scripts/ops/bootstrap-1099.mjs';
import {
  buildLaunchdPlist,
  CRON_BEGIN,
  CRON_END,
  mergeCrontab,
  parseClockTime,
} from '../../../scripts/ops/install-twice-daily-schedule.mjs';

describe('bootstrap-1099 timezone & scheduling helpers', () => {
  test('resolves local hour regardless of host timezone', () => {
    // 2026-12-05T10:30:00Z == 05:30 EST (America/New_York) == 02:30 PST (America/Los_Angeles)
    const morningUtc = new Date('2026-12-05T10:30:00Z');
    const ny = localClockParts(morningUtc, 'America/New_York');
    const la = localClockParts(morningUtc, 'America/Los_Angeles');
    assert.equal(ny.hour, 5);
    assert.equal(ny.minute, 30);
    assert.equal(ny.slot, 'morning');
    assert.equal(la.hour, 2);
    assert.equal(shouldRunInWindow(ny.hour, [5, 16]), true);
    assert.equal(shouldRunInWindow(la.hour, [5, 16]), false);

    // 2026-12-05T21:05:00Z == 16:05 EST (4 PM evening window)
    const eveningUtc = new Date('2026-12-05T21:05:00Z');
    const nyEve = localClockParts(eveningUtc, 'America/New_York');
    assert.equal(nyEve.hour, 16);
    assert.equal(nyEve.slot, 'evening');
    assert.equal(shouldRunInWindow(nyEve.hour, [5, 16]), true);
  });

  test('--scheduled exits 0 cleanly when outside morning/evening local window', async () => {
    const out = [];
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk) => {
      out.push(String(chunk));
      return true;
    };
    try {
      const code = await bootstrapMain(
        ['--scheduled', '--tz', 'UTC', '--hours', '5,16'],
        {},
        { now: new Date('2026-12-05T13:10:00Z') }
      );
      assert.equal(code, 0);
      const parsed = JSON.parse(out.join(''));
      assert.equal(parsed.status, 'skipped_outside_window');
      assert.equal(parsed.clock.hour, 13);
    } finally {
      process.stdout.write = origWrite;
    }
  });
});

describe('bootstrap-1099 regional classification & Deep-Link Radar', () => {
  test('parses GA, SC, NC, VA, MD, DC states and scores 1099 + subcontract fit', () => {
    const states = parseStateList('georgia, sc, North Carolina, VA, MD, dc');
    assert.deepEqual(states, ['GA', 'SC', 'NC', 'VA', 'MD', 'DC']);

    const lead1099 = classifyOpportunity({
      title: '1099 Smart Hands & Low Voltage Cat6 Technician',
      summary: 'Per-site dispatch in Charlotte.',
      kind: 'contract',
      location: { zip: '28202' },
      skills: ['cabling', 'servers'],
      pay: { min: 45, max: 60, period: 'hour' },
    });
    assert.equal(lead1099.state, 'NC');
    assert.equal(lead1099.inTargetState, true);
    assert.equal(lead1099.lane, 'direct_1099');
    assert.ok(lead1099.score >= 80);

    const outOfRegion = classifyOpportunity({
      title: 'Onsite Deskside Help',
      location: { state: 'WA' },
      kind: 'job',
    });
    assert.equal(outOfRegion.inTargetRegion, false);
  });

  test('generates Deep-Link Radar covering GA, SC, NC, VA, MD, DC + SCBO/eVP/GPR/eVA/eMMA/OCP', () => {
    const radar = buildRegionalDeepLinkRadar(['GA', 'SC', 'NC', 'VA', 'MD', 'DC']);
    assert.equal(radar.states.length, 6);
    const portalIds = radar.states.flatMap((s) => s.portals.map((p) => p.id));
    for (const id of [
      'georgia-gpr-gawork',
      'south-carolina-scbo',
      'north-carolina-evp',
      'virginia-eva',
      'maryland-emma',
      'dc-ocp',
      'montgomery-county-md-solicitations',
    ]) {
      assert.ok(portalIds.includes(id), `expected portal ${id}`);
    }
    const md = renderMarkdownReport({
      meta: {
        runId: 'run-1',
        status: 'ok',
        slot: 'morning',
        clock: { dateStr: '2026-12-05', clock: '05:30', timeZone: 'America/New_York' },
        targetStates: ['GA', 'SC', 'NC', 'VA', 'MD', 'DC'],
        effectiveDryRun: true,
        autoPreviewFallback: false,
        totals: { fetched: 12, valid: 10, created: 0, updated: 0, closed: 0 },
      },
      regional: {
        targetTotal: 5,
        totalDiscovered: 10,
        byState: { GA: { total: 2, direct1099: 2, govBids: 0 }, SC: { total: 1, direct1099: 1, govBids: 0 }, NC: { total: 1, direct1099: 1, govBids: 0 }, VA: { total: 0, direct1099: 0, govBids: 0 }, MD: { total: 0, direct1099: 0, govBids: 0 }, DC: { total: 1, direct1099: 0, govBids: 1 } },
        remoteNational: { total: 3, direct1099: 3, govBids: 0 },
        otherStates: { total: 2, direct1099: 0, govBids: 0 },
      },
      alerts: { skipped: 'dry_run' },
      digest: null,
      staffBriefing: { sent: false, reason: 'dry-run' },
      sources: {},
      topLeads: [],
      radar,
    });
    assert.match(md, /Leta 1099 Pipeline Report/);
    assert.match(md, /South Carolina Business Opportunities/);
    assert.match(md, /North Carolina electronic Vendor Portal/);
  });

  test('parseDotEnv strips quotes and comments safely', () => {
    const parsed = parseDotEnv('# comment\nSAM_API_KEY="abc123"\nexport ADZUNA_COUNTRY=us\nBAD LINE');
    assert.deepEqual(parsed, { SAM_API_KEY: 'abc123', ADZUNA_COUNTRY: 'us' });
  });
});

describe('twice-daily scheduler helper', () => {
  test('parses HH:MM and generates launchd plist + idempotent crontab blocks', () => {
    const m = parseClockTime('05:30');
    const e = parseClockTime('16:00');
    assert.deepEqual([m, e], [{ hour: 5, minute: 30 }, { hour: 16, minute: 0 }]);
    assert.throws(() => parseClockTime('25:00'), /out of range/);

    const plist = buildLaunchdPlist({ rootDir: '/tmp/leta-repo', morning: m, evening: e });
    assert.match(plist, /<integer>5<\/integer>/);
    assert.match(plist, /<integer>30<\/integer>/);
    assert.match(plist, /<integer>16<\/integer>/);
    assert.match(plist, /run-1099\.sh/);

    const first = mergeCrontab('0 1 * * * echo existing\n', { rootDir: '/tmp/leta-repo', morning: m, evening: e });
    assert.match(first, new RegExp(CRON_BEGIN));
    assert.match(first, /30 5 \* \* \*/);
    assert.match(first, /0 16 \* \* \*/);
    // Re-applying stays idempotent
    const second = mergeCrontab(first, { rootDir: '/tmp/leta-repo', morning: m, evening: e });
    assert.equal(second, first);
    // Removing preserves unrelated cron entries
    const cleaned = mergeCrontab(second, { rootDir: '/tmp/leta-repo', remove: true });
    assert.equal(cleaned, '0 1 * * * echo existing\n');
    assert.doesNotMatch(cleaned, new RegExp(CRON_END));
  });
});
