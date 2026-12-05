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

  test('string lists (tech certifications) are cleaned, de-duplicated and bounded', () => {
    assert.deepEqual(logic.cleanStringList([' CompTIA A+ ', 'CompTIA A+', '', 7, { x: 1 }, 'BICSI\u0007 Installer 1'], 20, 80), ['CompTIA A+', 'BICSI Installer 1']);
    assert.deepEqual(logic.cleanStringList('CompTIA A+, Network+\nCCNA', 20, 80), ['CompTIA A+', 'Network+', 'CCNA']);
    assert.equal(logic.cleanStringList(Array.from({ length: 30 }, (_, i) => `Cert ${i}`), 20, 80).length, 20);
    assert.equal(logic.cleanStringList(['y'.repeat(200)], 20, 80)[0].length, 80);
    assert.deepEqual(logic.cleanStringList(null, 20, 80), []);
    assert.deepEqual(logic.cleanStringList({ a: 'b' }, 20, 80), []);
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

  test('approve refuses jobs past their closing date and clears a stale closedReason', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const expired = { status: 'closed', closedReason: 'expired', expiresAt: '2026-12-01T00:00:00.000Z' };
    assert.throws(() => logic.moderationPatch('approve', expired, { now }), /closing date has passed/);
    const reopened = logic.moderationPatch('approve', { ...expired, expiresAt: '2027-01-01T00:00:00.000Z' }, { now, actorUid: 's1' });
    assert.equal(reopened.status, 'open');
    assert.equal(reopened.closedReason, null);
    assert.equal(logic.isPastExpiry({ expiresAt: '2026-12-01T00:00:00Z' }, now), true);
    assert.equal(logic.isPastExpiry({ expiresAt: '2026-12-05T00:00:00Z' }, now), false);
    assert.equal(logic.isPastExpiry({ expiresAt: null }, now), false);
    assert.equal(logic.isPastExpiry({ expiresAt: 'not a date' }, now), false);
  });

  test('a boost paid while in review starts on approval, not at payment', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const approved = logic.moderationPatch('approve', { status: 'pending_review', boostPendingDays: 14 }, { now, actorUid: 's1' });
    assert.equal(approved.featured, true);
    assert.equal(approved.featuredUntil, '2026-12-18T12:00:00.000Z');
    assert.equal(approved.boostPendingDays, null);
    // Nothing pending → approval doesn't touch the boost fields.
    const plain = logic.moderationPatch('approve', { status: 'pending_review' }, { now, actorUid: 's1' });
    assert.equal('featured' in plain, false);
    assert.equal('boostPendingDays' in plain, false);
  });
});

describe('boost clock', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  test('pending days start now, or extend a boost that is still running', () => {
    assert.deepEqual(logic.pendingBoostPatch({ boostPendingDays: 14 }, now), { featured: true, featuredUntil: '2026-12-18T12:00:00.000Z', boostPendingDays: null });
    const running = logic.pendingBoostPatch({ boostPendingDays: 14, featured: true, featuredUntil: '2026-12-10T12:00:00.000Z' }, now);
    assert.equal(running.featuredUntil, '2026-12-24T12:00:00.000Z');
    const lapsed = logic.pendingBoostPatch({ boostPendingDays: 14, featured: true, featuredUntil: '2026-11-01T00:00:00.000Z' }, now);
    assert.equal(lapsed.featuredUntil, '2026-12-18T12:00:00.000Z');
    assert.deepEqual(logic.pendingBoostPatch({ boostPendingDays: 0 }, now), {});
    assert.deepEqual(logic.pendingBoostPatch({ boostPendingDays: null }, now), {});
    assert.deepEqual(logic.pendingBoostPatch({}, now), {});
  });

  test('a live job taken down parks the rest of its running boost; it restarts in full', () => {
    const live = { status: 'open', featured: true, featuredUntil: '2026-12-14T00:00:00.000Z' }; // 9.5 days left
    const paused = logic.pauseBoostPatch(live, now);
    assert.deepEqual(paused, { featured: false, featuredUntil: null, boostPendingDays: 9.5 });
    // Added to anything already parked, and pendingBoostPatch gives the whole remainder back later.
    assert.equal(logic.pauseBoostPatch({ ...live, boostPendingDays: 14 }, now).boostPendingDays, 23.5);
    const later = new Date('2026-12-20T00:00:00Z');
    assert.equal(logic.pendingBoostPatch(paused, later).featuredUntil, '2026-12-29T12:00:00.000Z');
    // Nothing running → nothing to park.
    assert.deepEqual(logic.pauseBoostPatch({ ...live, status: 'pending_review' }, now), {});
    assert.deepEqual(logic.pauseBoostPatch({ ...live, featured: false }, now), {});
    assert.deepEqual(logic.pauseBoostPatch({ ...live, featuredUntil: '2026-12-01T00:00:00.000Z' }, now), {});
    assert.deepEqual(logic.pauseBoostPatch({ ...live, featuredUntil: null }, now), {});
  });

  test('staff rejecting or closing a live boosted job pauses the boost', () => {
    const live = { status: 'open', featured: true, featuredUntil: '2026-12-11T12:00:00.000Z' };
    for (const action of ['reject', 'close']) {
      const patch = logic.moderationPatch(action, live, { now, actorUid: 's1' });
      assert.equal(patch.featured, false, action);
      assert.equal(patch.featuredUntil, null, action);
      assert.equal(patch.boostPendingDays, 7, action);
    }
    // A job still in review has nothing running.
    assert.equal('boostPendingDays' in logic.moderationPatch('reject', { status: 'pending_review', boostPendingDays: 14 }, { now }), false);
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

  test('the plan follows the price the subscription is billed at now, never checkout metadata', () => {
    const env = { STRIPE_PRICE_TECH_PRO_MONTHLY: 'price_pro_m', STRIPE_PRICE_CLIENT_BUSINESS_MONTHLY: 'price_biz_m', STRIPE_PRICE_CLIENT_BOOST: 'price_boost' };
    const sub = (price, planId = 'client_business_monthly') => ({ metadata: { uid: 'u1', planId }, items: { data: [{ price: { id: price } }] } });
    // Switched Business → Pro in the Billing Portal: metadata still says Business.
    assert.equal(logic.subscriptionPlanId(core.PLANS, sub('price_pro_m'), env), 'tech_pro_monthly');
    assert.equal(logic.subscriptionPlanId(core.PLANS, sub('price_biz_m', 'tech_pro_monthly'), env), 'client_business_monthly');
    // Unknown prices, one-off prices and missing items never fall back to metadata.planId.
    assert.equal(logic.subscriptionPlanId(core.PLANS, sub('price_unknown'), env), null);
    assert.equal(logic.subscriptionPlanId(core.PLANS, sub('price_boost'), env), null);
    assert.equal(logic.subscriptionPlanId(core.PLANS, { metadata: { planId: 'client_business_monthly' } }, env), null);
    // An unset STRIPE_PRICE_* env never matches.
    assert.equal(logic.subscriptionPlanId(core.PLANS, { items: { data: [{ price: { id: undefined } }] } }, {}), null);
    // Unexpanded price ids work; with several items the highest plan wins.
    assert.equal(logic.subscriptionPlanId(core.PLANS, { items: { data: [{ price: 'price_pro_m' }, { price: { id: 'price_biz_m' } }] } }, env), 'client_business_monthly');
  });

  test('period end is read from the subscription or its first item', () => {
    assert.equal(logic.subscriptionPeriodEnd({ current_period_end: 4102444800 }), '2100-01-01T00:00:00.000Z');
    assert.equal(logic.subscriptionPeriodEnd({ items: { data: [{ current_period_end: 4102444800 }] } }), '2100-01-01T00:00:00.000Z');
    assert.equal(logic.subscriptionPeriodEnd({}), null);
  });
});

describe('core loader', () => {
  test('local runs use the monorepo source even when a vendored copy is left over from a deploy', () => {
    const path = require('node:path');
    const { corePath } = require('../lib/core');
    assert.equal(corePath(), path.join(__dirname, '..', '..', 'packages', 'core', 'src', 'index.js'));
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
