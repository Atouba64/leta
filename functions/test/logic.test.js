const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../lib/platform/logic');
const { claimsForUserDoc } = require('../lib/platform/handlers');
const { loadCore } = require('../lib/core');

let core;
before(async () => {
  core = await loadCore();
});

describe('client drafts', () => {
  test('server decides source, status, apply mode and ownership', () => {
    const job = logic.clientDraftToJob(core, {
      title: 'Replace 6 POS terminals — Lynchburg, VA',
      description: 'Swap Verifone units, test card readers.',
      sourceId: 'field-nation', // ignored
      status: 'open', // ignored
      applyMode: 'external_direct', // ignored
      featured: true, // ignored
      externalUrl: 'https://evil.example/phish', // ignored
      payText: '$300 flat',
      locationText: 'Lynchburg, VA 24501',
    }, { uid: 'client-1', posterName: 'Hill City Retail' });
    assert.equal(job.sourceId, 'leta-client');
    assert.equal(job.status, 'draft');
    assert.equal(job.applyMode, 'leta');
    assert.equal(job.featured, false);
    assert.equal(job.externalUrl, null);
    assert.equal(job.clientId, 'client-1');
    assert.equal(job.poster.name, 'Hill City Retail');
    assert.equal(job.poster.type, 'client');
    assert.equal(job.location.state, 'VA');
  });

  test('invalid drafts are rejected with a reason', () => {
    assert.throws(() => logic.clientDraftToJob(core, { title: 'x' }, { uid: 'u' }), /title/);
    assert.throws(() => logic.clientDraftToJob(core, ['nope'], { uid: 'u' }), /object/);
  });

  test('client job ids are owner-scoped unless a valid leta-client id is supplied', () => {
    const job = logic.clientDraftToJob(core, { title: 'Network drop install', externalId: 'WO-1' }, { uid: 'a' });
    const idA = logic.clientJobId(core, 'a', {}, job);
    const idB = logic.clientJobId(core, 'b', {}, job);
    assert.notEqual(idA, idB);
    assert.ok(idA.startsWith('leta-client__'));
    assert.equal(logic.clientJobId(core, 'a', { id: 'leta-client__abc123' }, job), 'leta-client__abc123');
    assert.notEqual(logic.clientJobId(core, 'a', { id: 'sam-gov__123' }, job), 'sam-gov__123');
  });

  test('client actions follow the job lifecycle', () => {
    assert.equal(logic.clientActionStatus('publish', 'draft'), 'pending_review');
    assert.equal(logic.clientActionStatus('publish', 'draft', { autoApprove: true }), 'open');
    assert.equal(logic.clientActionStatus('close', 'open'), 'closed');
    assert.equal(logic.clientActionStatus('reopen', 'closed'), 'pending_review');
    assert.equal(logic.clientActionStatus('delete', 'draft'), null);
    assert.throws(() => logic.clientActionStatus('delete', 'open'), /Only drafts/);
    assert.throws(() => logic.clientActionStatus('publish', 'open'));
    assert.throws(() => logic.clientActionStatus('hack', 'draft'), /Unknown/);
  });
});

describe('applications', () => {
  test('who may move an application where', () => {
    assert.ok(logic.canTransitionApplication('tech', 'submitted', 'withdrawn'));
    assert.equal(logic.canTransitionApplication('tech', 'submitted', 'hired'), false);
    assert.ok(logic.canTransitionApplication('client', 'submitted', 'shortlisted'));
    assert.ok(logic.canTransitionApplication('client', 'shortlisted', 'hired'));
    assert.equal(logic.canTransitionApplication('client', 'withdrawn', 'hired'), false);
    assert.ok(logic.canTransitionApplication('staff', 'withdrawn', 'submitted'));
    assert.equal(logic.canTransitionApplication('staff', 'submitted', 'bogus'), false);
  });

  test('application input is bounded', () => {
    assert.deepEqual(logic.sanitizeApplicationInput({ note: ' hi ', rate: '45.555', availability: 'Mon' }), { note: 'hi', rate: 45.56, availability: 'Mon' });
    assert.equal(logic.sanitizeApplicationInput({ rate: '' }).rate, null);
    assert.throws(() => logic.sanitizeApplicationInput({ rate: -1 }));
    assert.equal(logic.sanitizeApplicationInput({ note: 'x'.repeat(5000) }).note.length, 2000);
  });
});

describe('moderation', () => {
  test('approve opens and re-stamps postedAt; feature lasts 14 days', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const approved = logic.moderationPatch('approve', { status: 'pending_review' }, { now, actorUid: 's1' });
    assert.equal(approved.status, 'open');
    assert.equal(approved.postedAt, now.toISOString());
    assert.equal(approved.moderation.by, 's1');
    const featured = logic.moderationPatch('feature', { status: 'open' }, { now, actorUid: 's1' });
    assert.equal(featured.featuredUntil, '2026-12-18T12:00:00.000Z');
    assert.throws(() => logic.moderationPatch('approve', { status: 'open' }, { now }));
  });
});

describe('technician onboarding form', () => {
  test('drops server-controlled and unsafe keys, requires an email', () => {
    const r = logic.sanitizeOnboarding({ email: 'Tech@Example.com', status: 'approved', review: { status: 'ok' }, 'bad key': 1, nested: { a: 1 }, skills: ['cabling', { x: 1 }], legal_first_name: 'Sam' });
    assert.ok(r.ok);
    assert.equal(r.data.email, 'tech@example.com');
    assert.equal(r.data.status, undefined);
    assert.equal(r.data.review, undefined);
    assert.equal(r.data.nested, undefined);
    assert.equal(r.data['bad key'], undefined);
    assert.deepEqual(r.data.skills, ['cabling']);
    assert.equal(logic.sanitizeOnboarding({ name: 'no email' }).ok, false);
    assert.equal(logic.sanitizeOnboarding({ email: 'a@b.co', website: 'http://spam' }).spam, true);
  });
});

describe('entitlements', () => {
  const future = '2099-01-01T00:00:00.000Z';
  test('highest live subscription wins; others become add-ons; boosts survive', () => {
    const existing = { addOns: [{ plan: 'boost', until: future, jobId: 'j1' }, { plan: 'boost', until: '2000-01-01T00:00:00Z' }] };
    const ent = logic.computeEntitlements(existing, {
      sub_pro: { plan: 'pro', status: 'active', currentPeriodEnd: future },
      sub_biz: { plan: 'business', status: 'active', currentPeriodEnd: future },
      sub_old: { plan: 'bid_desk', status: 'canceled', currentPeriodEnd: future },
    });
    assert.equal(ent.plan, 'business');
    assert.equal(ent.subscriptionId, 'sub_biz');
    assert.deepEqual(ent.addOns.map((a) => a.plan).sort(), ['boost', 'pro']);
    assert.deepEqual(core.activePlans(ent).sort(), ['boost', 'business', 'pro']);
  });

  test('cancelled subscriptions fall back to free', () => {
    const ent = logic.computeEntitlements({}, { s: { plan: 'pro', status: 'canceled', currentPeriodEnd: future } });
    assert.equal(ent.plan, 'free');
    assert.equal(core.hasFeature(ent, 'tracker.unlimited'), false);
  });

  test('period end is read from the subscription or its first item', () => {
    assert.equal(logic.subscriptionPeriodEnd({ current_period_end: 4102444800 }), '2100-01-01T00:00:00.000Z');
    assert.equal(logic.subscriptionPeriodEnd({ items: { data: [{ current_period_end: 4102444800 }] } }), '2100-01-01T00:00:00.000Z');
    assert.equal(logic.subscriptionPeriodEnd({}), null);
  });
});

describe('claims sync', () => {
  test('self-serve roles map to claims; staff and legacy admin are never granted from the user doc', () => {
    assert.deepEqual(claimsForUserDoc('u1', { role: 'field_tech' }), { role: 'field_tech', tenantId: null });
    assert.deepEqual(claimsForUserDoc('u1', { role: 'partner_dispatcher', tenantId: 'partner_someoneelse' }), { role: 'partner_dispatcher', tenantId: 'partner_u1' });
    assert.deepEqual(claimsForUserDoc('u1', { role: 'admin' }), {});
    assert.equal(claimsForUserDoc('u1', { role: 'staff' }), null);
    assert.equal(claimsForUserDoc('u1', { role: 'customer' }, { role: 'staff', perms: [] }), null);
  });
});
