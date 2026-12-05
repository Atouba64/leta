import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { alertRoute, MAX_NOTIFICATIONS_PER_USER_PER_RUN, processAlerts, renderDigestEmail, RESEND_URL } from '../src/alerts/alerts.js';
import { authEmailLookup, defaultAuthEmailLookup } from '../src/alerts/auth-emails.js';
import { loadConfig } from '../src/config.js';
import { createJob } from '../src/core.js';
import { FirestoreClient } from '../src/firestore/client.js';
import { memoryLogger, silentLogger } from '../src/log.js';
import { createFakeFirestore } from './helpers/fake-firestore.js';

const source = { id: 'ats-greenhouse', name: 'Employer boards', category: 'ats_public_board', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' } };
const job = (n, title, extra = {}) => createJob({ externalId: `j${n}`, externalUrl: `https://x.example/j${n}`, title, description: 'Richmond, VA. $35/hr.', ...extra }, source);

const NOW = new Date('2026-12-05T15:00:00.000Z');
const FUTURE = '2099-01-01T00:00:00.000Z';
const day = (n) => new Date(Date.UTC(2026, 0, 1 + n)); // alert createdAt: older = smaller n

const ENT = {
  pro: { plan: 'pro', status: 'active', currentPeriodEnd: FUTURE },
  bidDesk: { plan: 'bid_desk', status: 'active', currentPeriodEnd: FUTURE },
  proPastDue: { plan: 'pro', status: 'past_due', currentPeriodEnd: FUTURE },
  proExpired: { plan: 'pro', status: 'active', currentPeriodEnd: '2020-01-01T00:00:00.000Z' },
  // Business primary + Pro as a secondary subscription (written by the Stripe webhook as an add-on).
  businessPlusPro: {
    plan: 'business', status: 'active', currentPeriodEnd: FUTURE,
    subscriptions: { sub_b: { plan: 'business', status: 'active' }, sub_p: { plan: 'pro', status: 'active' } },
    addOns: [{ plan: 'pro', until: FUTURE, subscriptionId: 'sub_p' }],
  },
};

function setup(env = {}) {
  const fake = createFakeFirestore();
  const fs = new FirestoreClient({ projectId: 'test-project', emulatorHost: 'fake:1', fetchImpl: fake.fetch });
  const config = loadConfig(env);
  return { fake, fs, config: { alerts: config.alerts, publicSiteUrl: config.publicSiteUrl } };
}

/** Seed active saved searches for a user: [{ id, name?, query?, channel?, createdAt?, active? }]. */
function seedAlerts(fake, uid, alerts) {
  for (const a of alerts) {
    const doc = { active: a.active ?? true, name: a.name || a.id, query: a.query || {}, channel: a.channel || 'in_app' };
    if (a.createdAt !== undefined) doc.createdAt = a.createdAt;
    fake.set(`users/${uid}/alerts/${a.id}`, doc);
  }
}

const run = (fs, config, opts = {}) => processAlerts({ fs, newJobs: opts.jobs || [job(1, 'Cabling Technician')], runId: opts.runId || 'run1', config, log: opts.log || silentLogger, now: () => NOW, ...opts });
const notifs = (fake, uid) => fake.paths(`users/${uid}/notifications/`);

/** Resend stand-in that records every request. */
function resendRecorder() {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return new Response('{"id":"email_1"}', { status: 200 });
  };
  return { sent, fetchImpl };
}

describe('saved-search alerts: notification shape', () => {
  test('job_alert notifications carry category, route, url and Firestore timestamps', async () => {
    const { fake, fs, config } = setup();
    seedAlerts(fake, 'pro1', [{ id: 'a1', name: 'Cabling in VA', query: { q: 'cabling', states: ['VA'] }, createdAt: day(1) }]);
    fake.set('entitlements/pro1', ENT.pro);
    const jobs = [job(1, 'Cabling Technician'), job(2, 'Desktop Support Tech'), job(3, 'Closed cabling job', { status: 'closed' })];
    const r = await run(fs, config, { jobs });
    assert.equal(r.notifications, 1);
    assert.equal(r.emails, 0);
    const n = fake.get('users/pro1/notifications/run1-a1');
    assert.equal(n.type, 'job_alert');
    assert.equal(n.category, 'job_alerts');
    assert.equal(n.title, 'New job for “Cabling in VA”');
    assert.equal(n.body, 'Cabling Technician');
    assert.equal(n.jobId, jobs[0].id);
    assert.equal(n.url, `/jobs.html#job=${encodeURIComponent(jobs[0].id)}`);
    assert.equal(n.route, `/jobs/${encodeURIComponent(jobs[0].id)}`);
    assert.equal(n.alertId, 'a1');
    assert.equal(n.alertName, 'Cabling in VA');
    assert.equal(n.count, 1);
    assert.deepEqual(n.jobIds, [jobs[0].id]);
    assert.match(n.jobs[0].url, /^https:\/\/leta\.repair\/jobs\.html#job=/);
    assert.equal(n.read, false);
    assert.equal(n.runId, 'run1');
    // Stored as timestampValue (not stringValue): orders together with the functions' Timestamps.
    assert.deepEqual(fake.docs.get('users/pro1/notifications/run1-a1').fields.createdAt, { timestampValue: NOW.toISOString() });
    const alertRaw = fake.docs.get('users/pro1/alerts/a1').fields;
    assert.deepEqual(alertRaw.lastNotifiedAt, { timestampValue: NOW.toISOString() });
    assert.equal(fake.get('users/pro1/alerts/a1').lastMatchCount, 1);
    assert.equal(fake.paths('mail/').length, 0, 'no Firebase Trigger Email docs');
  });

  test('several matches route to the alert results; jobId is null', async () => {
    const { fake, fs, config } = setup();
    seedAlerts(fake, 'u1', [{ id: 'alertX', query: {} }]);
    const r = await run(fs, config, { jobs: [job(1, 'Cabling Technician'), job(2, 'Desktop Support Tech')] });
    assert.equal(r.notifications, 1);
    const n = fake.get('users/u1/notifications/run1-alertX');
    assert.equal(n.count, 2);
    assert.equal(n.jobId, null);
    assert.equal(n.url, '/jobs.html');
    assert.equal(n.route, '/jobs?alert=alertX');
    assert.equal(alertRoute({ count: 1, jobId: 'a b', alertId: 'x' }), '/jobs/a%20b');
    assert.equal(alertRoute({ count: 3, jobId: null, alertId: 'x/y' }), '/jobs?alert=x%2Fy');
  });
});

describe('saved-search alerts: plan gating', () => {
  test('free users get in-app alerts for their single (oldest) saved search', async () => {
    const { fake, fs, config } = setup();
    // No createdAt counts as oldest; an inactive search never counts.
    seedAlerts(fake, 'free1', [
      { id: 'newer', createdAt: day(5) },
      { id: 'legacy' },
      { id: 'middle', createdAt: day(2) },
      { id: 'off', active: false, createdAt: day(0) },
    ]);
    fake.set('entitlements/free1', { plan: 'free', status: 'none' });
    const r = await run(fs, config);
    assert.equal(r.alertsScanned, 3);
    assert.equal(r.usersMatched, 1);
    assert.equal(r.notifications, 1);
    assert.equal(r.overQuota, 2);
    assert.deepEqual(notifs(fake, 'free1'), ['users/free1/notifications/run1-legacy']);
  });

  test("the quota counts every active search, matched or not: a free user's newer search stays silent", async () => {
    const { fake, fs, config } = setup();
    seedAlerts(fake, 'free2', [
      { id: 'old', createdAt: day(1), query: { q: 'fiber splicing' } },
      { id: 'new', createdAt: day(9), query: { q: 'cabling' } },
    ]);
    const r = await run(fs, config); // no entitlements doc at all = free
    assert.equal(r.notifications, 0);
    assert.equal(r.overQuota, 1);
    assert.deepEqual(notifs(fake, 'free2'), []);
  });

  test('Pro and Bid Desk get up to 25 searches (oldest first)', async () => {
    const { fake, fs, config } = setup();
    // 27 searches; only the 25th and 26th oldest match.
    const many = Array.from({ length: 27 }, (_, i) => ({ id: `s${String(i).padStart(2, '0')}`, createdAt: day(i), query: i === 24 || i === 25 ? { q: 'cabling' } : { q: 'nothing matches this' } }));
    seedAlerts(fake, 'pro1', many);
    seedAlerts(fake, 'bid1', many);
    fake.set('entitlements/pro1', ENT.pro);
    fake.set('entitlements/bid1', ENT.bidDesk);
    const r = await run(fs, config);
    assert.equal(r.notifications, 2);
    assert.equal(r.overQuota, 2);
    assert.deepEqual(notifs(fake, 'pro1'), ['users/pro1/notifications/run1-s24']);
    assert.deepEqual(notifs(fake, 'bid1'), ['users/bid1/notifications/run1-s24']);
  });

  test('Pro held as a secondary subscription (add-on) counts', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123' });
    seedAlerts(fake, 'biz1', [{ id: 'a', createdAt: day(1), channel: 'email' }, { id: 'b', createdAt: day(2) }]);
    fake.set('entitlements/biz1', ENT.businessPlusPro);
    const { sent, fetchImpl } = resendRecorder();
    const r = await run(fs, config, { fetchImpl, lookupAuthEmails: async (uids) => new Map(uids.map((u) => [u, `${u}@auth.example`])) });
    assert.equal(r.notifications, 2);
    assert.equal(r.overQuota, 0);
    assert.equal(r.emails, 1);
    assert.deepEqual(sent[0].body.to, ['biz1@auth.example']);
  });

  test('past_due and expired Pro fall back to free: one search, no email', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123' });
    for (const uid of ['due1', 'exp1']) seedAlerts(fake, uid, [{ id: 'a', createdAt: day(1), channel: 'email' }, { id: 'b', createdAt: day(2), channel: 'email' }]);
    fake.set('entitlements/due1', ENT.proPastDue);
    fake.set('entitlements/exp1', ENT.proExpired);
    const looked = [];
    const { sent, fetchImpl } = resendRecorder();
    const r = await run(fs, config, { fetchImpl, lookupAuthEmails: async (uids) => { looked.push(...uids); return new Map(); } });
    assert.equal(r.notifications, 2);
    assert.equal(r.overQuota, 2);
    assert.deepEqual(notifs(fake, 'due1'), ['users/due1/notifications/run1-a']);
    assert.deepEqual(notifs(fake, 'exp1'), ['users/exp1/notifications/run1-a']);
    assert.equal(r.emails, 0);
    assert.equal(sent.length, 0);
    assert.deepEqual(looked, [], 'no Auth lookup for users without an email-eligible plan');
  });
});

describe('saved-search alerts: caps', () => {
  test(`at most ${MAX_NOTIFICATIONS_PER_USER_PER_RUN} notifications per user per run, oldest searches first`, async () => {
    const { fake, fs, config } = setup();
    seedAlerts(fake, 'pro1', Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, createdAt: day(10 - i) })));
    fake.set('entitlements/pro1', ENT.pro);
    const r = await run(fs, config);
    assert.equal(MAX_NOTIFICATIONS_PER_USER_PER_RUN, 5);
    assert.equal(r.notifications, 5);
    assert.equal(r.capped, 2);
    // s6 is the oldest (day 4) … s2 (day 8); s1 and s0 are the newest and are capped.
    assert.deepEqual(notifs(fake, 'pro1'), ['s2', 's3', 's4', 's5', 's6'].map((s) => `users/pro1/notifications/run1-${s}`));
  });

  test('global cap per run, and the short-circuit when nothing is listable', async () => {
    const { fake, fs, config } = setup({ ALERTS_MAX_NOTIFICATIONS_PER_RUN: '2' });
    for (const uid of ['u1', 'u2', 'u3']) seedAlerts(fake, uid, [{ id: 'a' }]);
    const r = await run(fs, config);
    assert.equal(r.notifications, 2);
    assert.equal(r.capped, 1);

    const zero = setup({ ALERTS_MAX_NOTIFICATIONS_PER_RUN: '0' });
    seedAlerts(zero.fake, 'u1', [{ id: 'a' }]);
    const r0 = await run(zero.fs, zero.config);
    assert.equal(r0.notifications, 0);
    assert.equal(r0.capped, 1);
    const r2 = await run(zero.fs, zero.config, { jobs: [job(2, 'x job', { status: 'closed' })] });
    assert.equal(r2.skipped, 'no_listable_jobs');
  });

  test('disabled alerts do nothing', async () => {
    const { fake, fs, config } = setup({ ALERTS_ENABLED: 'false' });
    seedAlerts(fake, 'u1', [{ id: 'a' }]);
    assert.deepEqual(await run(fs, config), { skipped: 'disabled' });
    assert.deepEqual(notifs(fake, 'u1'), []);
  });
});

describe('saved-search alerts: email digests', () => {
  test('one digest per user through Resend, to the Firebase Auth email — never users.email', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123', ALERTS_EMAIL_FROM: 'Leta <alerts@leta.repair>' });
    seedAlerts(fake, 'pro1', [{ id: 'a1', name: 'Cabling in VA', channel: 'email', query: { q: 'cabling', states: ['VA'] }, createdAt: day(1) }]);
    seedAlerts(fake, 'bid1', [{ id: 'b1', name: 'Bids', channel: 'email', createdAt: day(1) }, { id: 'b2', name: 'In app only', channel: 'in_app', createdAt: day(2) }]);
    seedAlerts(fake, 'pro2', [{ id: 'c1', name: 'Remote only', channel: 'in_app', query: { remote: true } }]);
    fake.set('entitlements/pro1', ENT.pro);
    fake.set('entitlements/bid1', ENT.bidDesk);
    fake.set('entitlements/pro2', ENT.pro);
    // Owner-editable profile email must be ignored.
    fake.set('users/pro1', { email: 'victim@elsewhere.example', role: 'field_tech' });
    const looked = [];
    const lookupAuthEmails = async (uids) => {
      looked.push(...uids);
      return new Map([['pro1', 'pro1@auth.example'], ['bid1', 'bid1@auth.example'], ['pro2', 'pro2@auth.example']]);
    };
    const { sent, fetchImpl } = resendRecorder();
    const jobs = [job(1, 'Cabling Technician <b>VA</b>'), job(2, 'Remote NOC analyst', { remote: true, workMode: 'remote' })];
    const r = await run(fs, config, { jobs, runId: 'run2', fetchImpl, lookupAuthEmails });
    assert.equal(r.emails, 2, "pro2's only alert is in_app");
    assert.deepEqual(looked.sort(), ['bid1', 'pro1'], 'only users with a digest are looked up');
    const byTo = Object.fromEntries(sent.map((s) => [s.body.to[0], s]));
    assert.deepEqual(Object.keys(byTo).sort(), ['bid1@auth.example', 'pro1@auth.example']);
    const pro1 = byTo['pro1@auth.example'];
    assert.equal(pro1.url, RESEND_URL);
    assert.equal(pro1.init.headers.authorization, 'Bearer re_test_123');
    assert.equal(pro1.init.headers['idempotency-key'], 'run2-pro1');
    assert.equal(pro1.body.from, 'Leta <alerts@leta.repair>');
    assert.match(pro1.body.subject, /Cabling in VA/);
    assert.doesNotMatch(pro1.body.html, /<b>VA<\/b>/, 'job text is escaped in HTML');
    assert.doesNotMatch(JSON.stringify(sent), /victim@elsewhere/);
    // Bid Desk digest holds only the email-channel search.
    assert.match(byTo['bid1@auth.example'].body.text, /Bids/);
    assert.doesNotMatch(byTo['bid1@auth.example'].body.text, /In app only/);
  });

  test('Auth lookup failure sends no email at all (fail closed) and logs a warning', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123' });
    seedAlerts(fake, 'pro1', [{ id: 'a1', channel: 'email' }]);
    fake.set('entitlements/pro1', ENT.pro);
    fake.set('users/pro1', { email: 'pro1@example.com' });
    const log = memoryLogger();
    const { sent, fetchImpl } = resendRecorder();
    const r = await run(fs, config, { log, fetchImpl, lookupAuthEmails: async () => { throw new Error('HTTP 403 from identitytoolkit'); } });
    assert.equal(r.notifications, 1, 'in-app alerts are still written');
    assert.equal(r.emails, 0);
    assert.equal(r.email, 'auth lookup failed');
    assert.equal(sent.length, 0);
    assert.ok(log.lines.some((l) => l.level === 'warn' && /Auth email lookup failed/.test(l.message)));
  });

  test('default lookup on an emulator client without FIREBASE_AUTH_EMULATOR_HOST fails closed', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123' });
    seedAlerts(fake, 'pro1', [{ id: 'a1', channel: 'email' }]);
    fake.set('entitlements/pro1', ENT.pro);
    const saved = process.env.FIREBASE_AUTH_EMULATOR_HOST;
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    try {
      const { sent, fetchImpl } = resendRecorder();
      const r = await run(fs, config, { fetchImpl });
      assert.equal(r.email, 'auth lookup failed');
      assert.equal(sent.length, 0);
    } finally {
      if (saved !== undefined) process.env.FIREBASE_AUTH_EMULATOR_HOST = saved;
    }
  });

  test('users without an enabled Auth account with an email get no digest', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123' });
    seedAlerts(fake, 'pro1', [{ id: 'a1', channel: 'email' }]);
    fake.set('entitlements/pro1', ENT.pro);
    const { sent, fetchImpl } = resendRecorder();
    const r = await run(fs, config, { fetchImpl, lookupAuthEmails: async () => new Map() });
    assert.equal(r.emails, 0);
    assert.equal(r.noAuthEmail, 1);
    assert.equal(sent.length, 0);
  });

  test('no RESEND_API_KEY: no lookup, no email', async () => {
    const { fake, fs, config } = setup();
    seedAlerts(fake, 'pro1', [{ id: 'a1', channel: 'email' }]);
    fake.set('entitlements/pro1', ENT.pro);
    let called = false;
    const r = await run(fs, config, { lookupAuthEmails: async () => { called = true; return new Map(); } });
    assert.equal(r.notifications, 1);
    assert.equal(r.emails, 0);
    assert.match(r.email, /RESEND_API_KEY/);
    assert.equal(called, false);
  });

  test('emails beyond ALERTS_MAX_EMAILS_PER_RUN are not looked up or sent', async () => {
    const { fake, fs, config } = setup({ RESEND_API_KEY: 're_test_123', ALERTS_MAX_EMAILS_PER_RUN: '1' });
    for (const uid of ['p1', 'p2']) {
      seedAlerts(fake, uid, [{ id: 'a', channel: 'email' }]);
      fake.set(`entitlements/${uid}`, ENT.pro);
    }
    const looked = [];
    const { sent, fetchImpl } = resendRecorder();
    const r = await run(fs, config, { fetchImpl, lookupAuthEmails: async (uids) => { looked.push(...uids); return new Map(uids.map((u) => [u, `${u}@auth.example`])); } });
    assert.equal(r.emails, 1);
    assert.equal(r.emailsCapped, 1);
    assert.equal(looked.length, 1);
    assert.equal(sent.length, 1);
  });

  test('digest email renders text + html', () => {
    const { subject, text, html } = renderDigestEmail({ alerts: [{ name: 'A & B', jobs: [{ title: 'T', location: 'Richmond, VA', pay: '$35/hr', sourceName: 'S', url: 'https://leta.repair/jobs.html?job=x' }], more: 2 }], siteUrl: 'https://leta.repair', manageUrl: 'https://leta.repair/account.html#alerts' });
    assert.equal(subject, '1 new job for “A & B”');
    assert.match(text, /and 2 more/);
    assert.match(html, /A &amp; B/);
    assert.match(text, /Lynchburg, VA/);
  });
});

describe('Firebase Auth email lookup (Identity Toolkit)', () => {
  function toolkit(users) {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      return new Response(JSON.stringify({ users: users.filter((u) => body.localId.includes(u.localId)) }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    return { calls, fetchImpl };
  }

  test('production: OAuth token, batches of 100, disabled / email-less accounts dropped', async () => {
    const uids = Array.from({ length: 150 }, (_, i) => `u${i}`);
    const { calls, fetchImpl } = toolkit([
      { localId: 'u1', email: 'one@example.com' },
      { localId: 'u2', email: 'two@example.com', disabled: true },
      { localId: 'u3' },
      { localId: 'u120', email: 'late@example.com' },
    ]);
    const lookup = authEmailLookup({ projectId: 'leta-e7d8d', tokenProvider: { getToken: async () => 'ya29.token' }, fetchImpl });
    const emails = await lookup([...uids, 'u1']);
    assert.deepEqual([...emails.entries()], [['u1', 'one@example.com'], ['u120', 'late@example.com']]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://identitytoolkit.googleapis.com/v1/projects/leta-e7d8d/accounts:lookup');
    assert.equal(calls[0].headers.authorization, 'Bearer ya29.token');
    assert.equal(calls[0].body.localId.length, 100);
    assert.equal(calls[1].body.localId.length, 50);
  });

  test('emulator: Auth emulator host with the owner token; failures propagate', async () => {
    const { calls, fetchImpl } = toolkit([{ localId: 'u1', email: 'one@example.com' }]);
    const fs = { projectId: 'demo-leta', emulatorHost: '127.0.0.1:8242', tokenProvider: null, fetchImpl };
    const emails = await defaultAuthEmailLookup(fs, { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9242' })(['u1']);
    assert.equal(emails.get('u1'), 'one@example.com');
    assert.equal(calls[0].url, 'http://127.0.0.1:9242/identitytoolkit.googleapis.com/v1/projects/demo-leta/accounts:lookup');
    assert.equal(calls[0].headers.authorization, 'Bearer owner');

    const denied = authEmailLookup({ projectId: 'p', tokenProvider: { getToken: async () => 't' }, fetchImpl: async () => new Response('{"error":{"code":403}}', { status: 403 }) });
    await assert.rejects(denied(['u1']), /HTTP 403/);
    const noToken = authEmailLookup({ projectId: 'p', tokenProvider: { getToken: async () => null }, fetchImpl });
    await assert.rejects(noToken(['u1']), /no Google access token/);
    assert.equal((await noToken([])).size, 0, 'nothing to look up → no request');
  });
});
