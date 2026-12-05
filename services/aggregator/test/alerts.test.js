import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { processAlerts, renderDigestEmail, RESEND_URL } from '../src/alerts/alerts.js';
import { loadConfig } from '../src/config.js';
import { createJob } from '../src/core.js';
import { FirestoreClient } from '../src/firestore/client.js';
import { silentLogger } from '../src/log.js';
import { createFakeFirestore } from './helpers/fake-firestore.js';

const source = { id: 'ats-greenhouse', name: 'Employer boards', category: 'ats_public_board', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' } };
const job = (n, title, extra = {}) => createJob({ externalId: `j${n}`, externalUrl: `https://x.example/j${n}`, title, description: 'Richmond, VA. $35/hr.', ...extra }, source);

function setup(env = {}) {
  const fake = createFakeFirestore();
  const fs = new FirestoreClient({ projectId: 'test-project', emulatorHost: 'fake:1', fetchImpl: fake.fetch });
  const config = loadConfig(env);
  fake.set('users/pro1/alerts/a1', { active: true, name: 'Cabling in VA', channel: 'email', query: { q: 'cabling', states: ['VA'] } });
  fake.set('users/pro1/alerts/a2', { active: false, name: 'Inactive', query: {} });
  fake.set('users/free1/alerts/a3', { active: true, name: 'Everything', query: {} });
  fake.set('users/pro2/alerts/a4', { active: true, name: 'Remote only', channel: 'in_app', query: { remote: true } });
  fake.set('users/pro2', { email: 'pro2@example.com' });
  fake.set('entitlements/pro1', { plan: 'pro' });
  fake.set('entitlements/pro2', { plan: 'pro' });
  fake.set('entitlements/free1', { plan: 'free' });
  fake.set('users/pro1', { email: 'pro1@example.com', role: 'field_tech' });
  return { fake, fs, config: { alerts: config.alerts, publicSiteUrl: config.publicSiteUrl } };
}

describe('saved-search alerts', () => {
  test('pro users get in-app notifications; free users do not; no email without RESEND_API_KEY', async () => {
    const { fake, fs, config } = setup();
    const jobs = [job(1, 'Cabling Technician'), job(2, 'Desktop Support Tech'), job(3, 'Closed cabling job', { status: 'closed' })];
    const r = await processAlerts({ fs, newJobs: jobs, runId: 'run1', config, log: silentLogger });
    assert.equal(r.alertsScanned, 3);
    assert.equal(r.notPro, 1);
    assert.equal(r.notifications, 1);
    assert.equal(r.emails, 0);
    const n = fake.get('users/pro1/notifications/run1-a1');
    assert.equal(n.type, 'job_alert');
    assert.deepEqual(n.jobIds, [jobs[0].id]);
    assert.equal(n.read, false);
    assert.match(n.jobs[0].url, /^https:\/\/leta\.repair\/jobs\.html#job=/);
    assert.equal(n.title, 'New job for “Cabling in VA”');
    assert.equal(n.body, 'Cabling Technician');
    assert.equal(n.url, `/jobs.html#job=${encodeURIComponent(jobs[0].id)}`);
    assert.equal(n.jobId, jobs[0].id);
    assert.equal(fake.get('users/pro1/alerts/a1').lastMatchCount, 1);
    assert.equal(fake.paths('users/free1/notifications').length, 0);
    assert.equal(fake.paths('mail/').length, 0, 'no Firebase Trigger Email docs');
  });

  test('sends one digest per user through Resend with an idempotency key', async () => {
    const { fs, config } = setup({ RESEND_API_KEY: 're_test_123', ALERTS_EMAIL_FROM: 'Leta <alerts@leta.repair>' });
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push({ url, init });
      return new Response('{"id":"email_1"}', { status: 200 });
    };
    const r = await processAlerts({ fs, newJobs: [job(1, 'Cabling Technician <b>VA</b>'), job(2, 'Remote NOC analyst', { remote: true, workMode: 'remote' })], runId: 'run2', config, log: silentLogger, fetchImpl });
    assert.equal(r.emails, 1, "only channel: 'email' alerts are e-mailed (pro2's alert is in_app)");
    assert.equal(sent[0].url, RESEND_URL);
    assert.equal(sent[0].init.headers.authorization, 'Bearer re_test_123');
    assert.equal(sent[0].init.headers['idempotency-key'], 'run2-pro1');
    const body = JSON.parse(sent[0].init.body);
    assert.deepEqual(body.to, ['pro1@example.com']);
    assert.equal(body.from, 'Leta <alerts@leta.repair>');
    assert.match(body.subject, /Cabling in VA/);
    assert.doesNotMatch(body.html, /<b>VA<\/b>/, 'job text is escaped in HTML');
  });

  test('caps notifications per run and short-circuits when nothing is listable', async () => {
    const { fs, config } = setup({ ALERTS_MAX_NOTIFICATIONS_PER_RUN: '0' });
    const r = await processAlerts({ fs, newJobs: [job(1, 'Cabling Technician')], runId: 'run3', config, log: silentLogger });
    assert.equal(r.notifications, 0);
    assert.equal(r.capped, 1);
    const r2 = await processAlerts({ fs, newJobs: [job(2, 'x job', { status: 'closed' })], runId: 'run4', config, log: silentLogger });
    assert.equal(r2.skipped, 'no_listable_jobs');
  });

  test('digest email renders text + html', () => {
    const { subject, text, html } = renderDigestEmail({ alerts: [{ name: 'A & B', jobs: [{ title: 'T', location: 'Richmond, VA', pay: '$35/hr', sourceName: 'S', url: 'https://leta.repair/jobs.html?job=x' }], more: 2 }], siteUrl: 'https://leta.repair', manageUrl: 'https://leta.repair/account.html#alerts' });
    assert.equal(subject, '1 new job for “A & B”');
    assert.match(text, /and 2 more/);
    assert.match(html, /A &amp; B/);
    assert.match(text, /Lynchburg, VA/);
  });
});
