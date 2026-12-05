/**
 * Pure logic for the mobile backend: push payloads, device input, contact cards, account-deletion plans.
 * Firestore/Auth/Storage behaviour is covered by tests/emulator/mobile.test.js.
 */
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/platform/logic');

describe('notifications and push', () => {
  test('categories are derived from the notification type for docs without one', () => {
    assert.equal(logic.notificationCategory('job_alert'), 'job_alerts');
    assert.equal(logic.notificationCategory('application.hired'), 'applications');
    assert.equal(logic.notificationCategory('job.rejected'), 'my_jobs');
    assert.equal(logic.notificationCategory('offer.new'), 'offers');
    assert.equal(logic.notificationCategory('ticket.message'), 'messages');
    assert.equal(logic.notificationCategory('ticket.cancelled'), 'tickets');
    assert.equal(logic.notificationCategory('support.reply'), 'support');
    assert.equal(logic.notificationCategory('escalation.new'), 'live');
    assert.equal(logic.notificationCategory('verified.requested'), 'account');
    assert.equal(logic.notificationCategory(undefined), 'account');
    for (const c of ['job_alerts', 'applications', 'my_jobs', 'offers', 'tickets', 'messages', 'support', 'live', 'account', 'marketing']) {
      assert.ok(logic.NOTIFICATION_CATEGORIES.includes(c), c);
    }
  });

  test('push is skipped for push:false, >24 h old, deleted users and categories turned off', () => {
    const now = Date.parse('2026-12-05T12:00:00Z');
    const user = { notificationPrefs: { job_alerts: false, applications: true } };
    const fresh = { createdAt: new Date(now - 60e3) };
    assert.equal(logic.pushSkipReason(null, user, 'account', now), 'missing');
    assert.equal(logic.pushSkipReason({ ...fresh, push: false }, user, 'account', now), 'push-disabled');
    assert.equal(logic.pushSkipReason({ createdAt: new Date(now - 25 * 3600e3) }, user, 'account', now), 'stale');
    assert.equal(logic.pushSkipReason({ createdAt: '2026-12-04T11:00:00Z' }, user, 'account', now), 'stale', 'ISO strings (older aggregator docs)');
    assert.equal(logic.pushSkipReason({ createdAt: { seconds: now / 1000 - 30 } }, user, 'account', now), null);
    assert.equal(logic.pushSkipReason(fresh, null, 'account', now), 'no-user');
    assert.equal(logic.pushSkipReason(fresh, user, 'job_alerts', now), 'pref-off');
    assert.equal(logic.pushSkipReason(fresh, user, 'applications', now), null);
    assert.equal(logic.pushSkipReason({}, {}, 'support', now), null, 'missing createdAt counts as now');
  });

  test('FCM messages: string data incl. a JSON copy, Android channel = category, APNs fields, per-alert collapse', () => {
    const [m] = logic.buildPushMessages({
      uid: 'u1',
      notificationId: 'n1',
      category: 'applications',
      tokens: ['tok'],
      notification: { type: 'application.new', title: '  New applicant ', body: 'Hi', route: '/applicants/j__t', url: '/app/client/#applicants', jobId: 'j', applicationId: 'j__t', supportTicketId: null },
    });
    assert.equal(m.token, 'tok');
    assert.deepEqual(m.notification, { title: 'New applicant', body: 'Hi' });
    assert.deepEqual(Object.keys(m.data).sort(), ['applicationId', 'body', 'category', 'jobId', 'notificationId', 'route', 'type', 'uid', 'url']);
    assert.ok(Object.values(m.data).every((v) => typeof v === 'string'));
    assert.deepEqual(JSON.parse(m.data.body), { notificationId: 'n1', uid: 'u1', type: 'application.new', category: 'applications', route: '/applicants/j__t', url: '/app/client/#applicants', jobId: 'j', applicationId: 'j__t' });
    assert.deepEqual(m.android, { priority: 'normal', notification: { channelId: 'applications', tag: 'n1', color: '#2563EB' } });
    assert.deepEqual(m.apns, { headers: { 'apns-priority': '5' }, payload: { aps: { sound: 'default', 'thread-id': 'applications' } } });

    const [a] = logic.buildPushMessages({ uid: 'u1', notificationId: 'n2', category: 'job_alerts', tokens: ['t'], notification: { type: 'job_alert', title: '', alertId: 'al1', route: '/jobs?alert=al1' } });
    assert.equal(a.notification.title, 'Leta');
    assert.equal(a.notification.body, undefined);
    assert.equal(a.android.collapseKey, 'job_alert:al1');
    assert.equal(a.android.notification.tag, 'job_alert:al1');
    assert.equal(a.apns.headers['apns-collapse-id'], 'job_alert:al1');
    assert.equal(a.data.alertId, 'al1');
  });

  test('only token-level FCM errors prune a device', () => {
    assert.equal(logic.isPrunableFcmError({ code: 'messaging/registration-token-not-registered' }), true);
    assert.equal(logic.isPrunableFcmError({ code: 'messaging/invalid-registration-token' }), true);
    assert.equal(logic.isPrunableFcmError({ code: 'messaging/invalid-argument', message: 'The registration token is not a valid FCM registration token' }), true);
    assert.equal(logic.isPrunableFcmError({ code: 'messaging/invalid-argument', message: 'Invalid android.notification.color' }), false);
    assert.equal(logic.isPrunableFcmError({ code: 'messaging/quota-exceeded' }), false);
    assert.equal(logic.isPrunableFcmError({ errorInfo: { code: 'messaging/registration-token-not-registered' } }), true);
    assert.equal(logic.isPrunableFcmError(undefined), false);
  });
});

describe('devices', () => {
  const base = { deviceId: 'abcDEF_0123456789-x', provider: 'fcm', token: 'fcm:token/abc', platform: 'android', appVersion: '1.0.0', appBuild: 1000001 };

  test('valid input is normalised, optional fields default to null', () => {
    assert.deepEqual(logic.sanitizeDeviceInput(base), { ...base, osVersion: null, deviceModel: null, locale: null, timezone: null });
    const full = logic.sanitizeDeviceInput({ ...base, platform: 'ios', osVersion: '18.1', deviceModel: 'iPhone 16 “Pro”', locale: 'en-US', timezone: 'America/New_York', extra: 'dropped' });
    assert.equal(full.deviceModel, 'iPhone 16 “Pro”');
    assert.equal(full.extra, undefined);
  });

  test('invalid input is refused with a message', () => {
    const bad = [
      { deviceId: 'short' }, { deviceId: 'has spaces in it 1234' }, { deviceId: 'x'.repeat(65) },
      { provider: 'apns' }, { token: '' }, { token: 'a b' }, { token: 'x'.repeat(4097) },
      { platform: 'web' }, { appVersion: '' }, { appVersion: 'x'.repeat(33) }, { appBuild: 1.5 }, { appBuild: '1' }, { appBuild: -1 },
      { osVersion: 'x'.repeat(33) }, { deviceModel: 'x'.repeat(81) }, { deviceModel: 'bad\nmodel' }, { locale: 'en US' }, { timezone: 'America/New York' },
    ];
    for (const patch of bad) assert.throws(() => logic.sanitizeDeviceInput({ ...base, ...patch }), Error, JSON.stringify(patch));
    assert.throws(() => logic.sanitizeDeviceInput(null));
  });
});

describe('contact after hire', () => {
  test('both sides get name, Auth email and phone; client name prefers the company', () => {
    const c = logic.hireContact({
      application: { techName: 'Snapshot Name' },
      techProfile: { displayName: 'Tia Tech', phone: ' 434-555-0199 ', email: 'spoofed@evil.test' },
      clientProfile: { displayName: 'Pat', companyName: 'Hill City Retail', phone: '' },
      techEmail: 'Tech1@Example.com',
      clientEmail: 'not-an-email',
    });
    assert.deepEqual(c, { tech: { name: 'Tia Tech', email: 'tech1@example.com', phone: '434-555-0199' }, client: { name: 'Hill City Retail', email: null, phone: null } });
    assert.equal(logic.hireContact({ application: { techName: 'Snapshot Name' } }).tech.name, 'Snapshot Name');
  });
});

describe('account deletion plans', () => {
  const now = new Date('2026-12-05T12:00:00Z');

  test('request validation and recent login', () => {
    assert.deepEqual(logic.sanitizeDeletionRequest({ confirm: 'DELETE', source: 'android', reason: '  too many emails ' }), { source: 'android', reason: 'too many emails' });
    assert.deepEqual(logic.sanitizeDeletionRequest({ confirm: 'DELETE', source: 'web' }), { source: 'web', reason: null });
    for (const bad of [{}, { confirm: 'delete', source: 'web' }, { confirm: 'DELETE' }, { confirm: 'DELETE', source: 'web', reason: 5 }, { confirm: 'DELETE', source: 'web', reason: 'x'.repeat(501) }]) {
      assert.throws(() => logic.sanitizeDeletionRequest(bad), Error, JSON.stringify(bad));
    }
    const t = now.getTime();
    assert.equal(logic.isRecentLogin({ auth_time: t / 1000 - 299 }, t), true);
    assert.equal(logic.isRecentLogin({ auth_time: t / 1000 - 301 }, t), false);
    assert.equal(logic.isRecentLogin({ auth_time: t / 1000 + 30 }, t), true, 'small clock skew');
    assert.equal(logic.isRecentLogin({ auth_time: t / 1000 + 600 }, t), false);
    assert.equal(logic.isRecentLogin({}, t), false);
    assert.equal(logic.isRecentLogin(null, t), false);
  });

  test('jobs: drafts/review/rejected deleted, open closed with the boost parked, poster name removed', () => {
    for (const status of ['draft', 'pending_review', 'rejected']) assert.deepEqual(logic.clientJobDeletionPlan({ status }, now), { action: 'delete' });
    const open = logic.clientJobDeletionPlan({ status: 'open', featured: true, featuredUntil: '2026-12-07T12:00:00Z' }, now);
    assert.deepEqual(open, { action: 'update', patch: { 'poster.name': null, status: 'closed', closedReason: 'account_deleted', featured: false, featuredUntil: null, boostPendingDays: 2 } });
    assert.deepEqual(logic.clientJobDeletionPlan({ status: 'filled' }, now), { action: 'update', patch: { 'poster.name': null } });
  });

  test('applications and support tickets', () => {
    assert.deepEqual(logic.techApplicationDeletionPlan({ status: 'submitted' }), { action: 'delete' });
    assert.deepEqual(logic.techApplicationDeletionPlan({ status: 'withdrawn' }), { action: 'delete' });
    const hired = logic.techApplicationDeletionPlan({ status: 'hired' });
    assert.equal(hired.patch.techName, 'Former Leta technician');
    assert.deepEqual(hired.deleteFields, ['contact.tech']);
    assert.deepEqual(logic.clientApplicationDeletionPlan({}), { action: 'update', patch: {}, deleteFields: ['contact.client'] });
    assert.deepEqual(logic.supportTicketDeletionPlan({ category: 'billing' }), { action: 'retain', patch: { requesterEmail: null } });
    assert.deepEqual(logic.supportTicketDeletionPlan({ category: 'compliance' }).action, 'retain');
    assert.deepEqual(logic.supportTicketDeletionPlan({ category: 'job' }), { action: 'delete' });
  });

  test('legacy tickets: free text and contact removed, address reduced to city/state/ZIP', () => {
    assert.deepEqual(logic.reduceAddress({ formatted: '1 Main St, Lynchburg, VA 24501, USA', lat: 1, lng: 2 }), { city: 'Lynchburg', state: 'VA', zip: '24501' });
    assert.deepEqual(logic.reduceAddress({ formatted: 'Macon, GA' }), { city: 'Macon', state: 'GA', zip: null });
    assert.deepEqual(logic.reduceAddress({ city: 'Roanoke', state: 'va', zip: '24011-1234' }), { city: 'Roanoke', state: 'VA', zip: '24011' });
    assert.deepEqual(logic.reduceAddress({ formatted: 'somewhere' }), { city: null, state: null, zip: null });
    assert.equal(logic.reduceAddress(null), null);
    const patch = logic.ticketScrubPatch({ title: 'POS down — 1 Main St', issueType: 'POS down', description: 'code 1234', notes: '', poc: 'Pat', review: { stars: 5 }, address: { formatted: 'Lynchburg, VA 24501' }, amount: 120 });
    assert.deepEqual(patch, { description: null, poc: null, review: null, address: { city: 'Lynchburg', state: 'VA', zip: '24501' }, title: 'POS down' });
  });

  test('active on-demand work blocks deletion', () => {
    const ids = logic.activeWorkTicketIds({
      techTickets: [{ id: 't1', status: 'on_site' }, { id: 't2', status: 'assigned' }, { id: 't3', status: 'completed' }],
      customerTickets: [{ id: 'c1', status: 'in_progress' }, { id: 'c2', status: 'pending' }],
      sessions: [{ id: 's1', status: 'active', ticketId: 't9' }, { id: 's2', status: 'ended', ticketId: 't8' }, { id: 's3', status: 'waiting' }],
    });
    assert.deepEqual(ids, ['c1', 's3', 't1', 't9']);
    assert.deepEqual(logic.activeWorkTicketIds({}), []);
  });

  test('retained lines mirror the deletion page', () => {
    const minimal = logic.retainedLines({});
    assert.equal(minimal.length, 2);
    assert.match(minimal[0], /7 years/);
    assert.match(minimal[1], /audit/);
    const all = logic.retainedLines({ subscriptionsCancelled: 2, applicationsAnonymised: 1, supportTicketsRetained: 3, staffFlagsRetained: true, serviceTicketsScrubbed: 1, jobsKept: 4 });
    assert.equal(all.length, 8);
    assert.match(all.join('\n'), /2 subscriptions were cancelled/);
    assert.match(all.join('\n'), /3 billing or compliance support tickets/);
    assert.match(all.join('\n'), /4 closed job posts/);
    assert.equal(logic.addYears(new Date('2024-02-29T00:00:00Z'), 1).toISOString(), '2025-03-01T00:00:00.000Z');
  });
});
