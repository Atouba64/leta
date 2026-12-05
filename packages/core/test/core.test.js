import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  autoMapHeaders,
  calculateProfit,
  can,
  canAssignTitle,
  createJob,
  decodeEntities,
  ECONOMICS,
  getSource,
  launchpadSources,
  SOURCE_CATEGORIES,
  SOURCES,
  dedupeKey,
  escapeHtml,
  formatPay,
  hasFeature,
  importCsv,
  importJson,
  importText,
  inferKind,
  inferSkills,
  isListable,
  isLoginWalledUrl,
  jobDocId,
  limitFor,
  matchJob,
  modulesFor,
  paramsFromQuery,
  parseCsv,
  parseLocation,
  parsePay,
  parseTicketText,
  permsForTitle,
  permsFromClaims,
  queryFromParams,
  safeUrl,
  sortJobs,
  STAFF_TITLES,
  stripHtml,
  truncate,
  validateJob,
} from '../src/index.js';

describe('text', () => {
  test('stripHtml removes tags/scripts and decodes entities', () => {
    assert.equal(stripHtml('<p>Hello&nbsp;<b>world</b></p><script>alert(1)</script>'), 'Hello world');
    assert.equal(decodeEntities('&#x24;45 &amp; up'), '$45 & up');
  });
  test('truncate cuts on a word boundary', () => {
    const out = truncate('Replace four POS terminals at a busy retail location downtown', 30);
    assert.ok(out.length <= 30);
    assert.ok(out.endsWith('…'));
  });
  test('escapeHtml and safeUrl block injection', () => {
    assert.equal(escapeHtml('<img onerror="x">'), '&lt;img onerror=&quot;x&quot;&gt;');
    assert.equal(safeUrl('javascript:alert(1)'), null);
    assert.equal(safeUrl('https://sam.gov/opp/1'), 'https://sam.gov/opp/1');
  });
});

describe('taxonomy', () => {
  test('inferSkills finds field-IT skills on word boundaries', () => {
    assert.deepEqual(inferSkills('Install Meraki switches and terminate Cat6 drops'), ['networking', 'cabling']);
    assert.deepEqual(inferSkills('Superposition'), []); // "pos" must not match inside words
  });
  test('parseLocation handles City, ST ZIP and state names', () => {
    assert.deepEqual(parseLocation('Site: Lynchburg, VA 24502'), { city: 'Lynchburg', state: 'VA', zip: '24502', remote: false });
    assert.equal(parseLocation('Anywhere in Maryland').state, 'MD');
    assert.equal(parseLocation('Remote OK').remote, true);
  });
  test('inferKind distinguishes bids, contracts, jobs and gigs', () => {
    assert.equal(inferKind('Request for Quotation: network cabling'), 'bid');
    assert.equal(inferKind('6 month contract, C2C OK'), 'contract');
    assert.equal(inferKind('Full-time W2 with benefits'), 'job');
    assert.equal(inferKind('Work order: same-day dispatch'), 'gig');
  });
});

describe('pay', () => {
  test('parses hourly, range, flat and salary', () => {
    assert.deepEqual(parsePay('$45/hr'), { type: 'hourly', min: 45, max: null, currency: 'USD', period: 'hour' });
    assert.equal(parsePay('$35 - $50 per hour').type, 'range');
    assert.deepEqual(parsePay('Flat rate $180 for the visit'), { type: 'fixed', min: 180, max: null, currency: 'USD', period: 'job' });
    const salary = parsePay('$85k-$95k salary');
    assert.equal(salary.min, 85000);
    assert.equal(salary.max, 95000);
    assert.equal(salary.period, 'year');
  });
  test('formatPay', () => {
    assert.equal(formatPay(parsePay('$45/hr')), '$45/hr');
    assert.equal(formatPay({ type: 'unknown' }), 'Pay not listed');
  });
});

describe('schema', () => {
  const source = { id: 'sam-gov', name: 'SAM.gov', category: 'federal_procurement', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' } };

  test('createJob normalizes and validates an external job', () => {
    const job = createJob(
      { title: 'RFQ – Structured cabling, Lynchburg VA', description: 'Install Cat6 cabling. Lynchburg, VA 24501.', externalId: 'abc-123', externalUrl: 'https://sam.gov/opp/abc-123/view', expiresAt: '2099-01-01' },
      source,
    );
    assert.equal(job.id, 'sam-gov__abc-123');
    assert.equal(job.kind, 'bid');
    assert.equal(job.applyMode, 'external_direct');
    assert.equal(job.location.state, 'VA');
    assert.equal(job.description, '', 'third-party descriptions are never stored in full');
    assert.ok(job.skills.includes('cabling'));
    assert.deepEqual(validateJob(job), { ok: true, errors: [] });
    assert.ok(isListable(job));
  });

  test('external jobs require a URL; Leta jobs start in review', () => {
    const ext = createJob({ title: 'POS swap', externalId: '1' }, { id: 'x', access: {} });
    assert.equal(validateJob(ext).ok, false);
    const leta = createJob({ title: 'Deskside support – 2 days', sourceId: 'leta' });
    assert.equal(leta.status, 'pending_review');
    assert.equal(leta.applyMode, 'leta');
    assert.ok(validateJob(leta).ok);
    assert.equal(isListable(leta), false);
  });

  test('jobDocId is Firestore-safe and deterministic', () => {
    assert.equal(jobDocId('Lever', 'a/b c'), jobDocId('Lever', 'a/b c'));
    assert.match(jobDocId('lever', 'a/b c'), /^lever__[0-9a-f]{16}$/);
  });

  test('dedupeKey ignores punctuation/case', () => {
    const a = createJob({ title: 'Field Tech - Roanoke', location: { city: 'Roanoke', state: 'VA' }, sourceId: 'leta' });
    const b = createJob({ title: 'field tech roanoke', location: { city: 'roanoke', state: 'VA' }, sourceId: 'leta' });
    assert.equal(dedupeKey(a), dedupeKey(b));
  });
});

describe('filters', () => {
  const jobs = [
    createJob({ title: 'Network technician', sourceId: 'leta', status: 'open', location: { city: 'Richmond', state: 'VA' }, pay: { min: 40, period: 'hour' }, postedAt: '2026-12-01' }),
    createJob({ title: 'Cabling RFQ', externalUrl: 'https://sam.gov/x', externalId: 'x', location: { state: 'MD' }, postedAt: '2026-12-03', expiresAt: '2026-12-20' }, { id: 'sam-gov', category: 'federal_procurement', access: {} }),
    createJob({ title: 'Remote help desk', sourceId: 'leta', status: 'open', location: { remote: true }, pay: { min: 25, period: 'hour' }, postedAt: '2026-11-20' }),
  ];

  test('matchJob applies text, state, group and pay filters', () => {
    assert.equal(jobs.filter((j) => matchJob(j, { q: 'network' })).length, 1);
    assert.equal(jobs.filter((j) => matchJob(j, { states: ['VA'] })).length, 1);
    assert.equal(jobs.filter((j) => matchJob(j, { groups: ['government'] })).length, 1);
    assert.equal(jobs.filter((j) => matchJob(j, { minHourly: 30 })).length, 1);
    assert.equal(jobs.filter((j) => matchJob(j, { remote: true })).length, 1);
  });

  test('sortJobs by newest and pay', () => {
    assert.equal(sortJobs(jobs, 'newest')[0].title, 'Cabling RFQ');
    assert.equal(sortJobs(jobs, 'pay')[0].title, 'Network technician');
  });

  test('query <-> URL params round trip', () => {
    const q = queryFromParams('q=pos&state=VA,MD&remote=1&min=30&loc=Lynchburg');
    assert.equal(q.q, 'pos Lynchburg');
    assert.deepEqual(q.states, ['VA', 'MD']);
    assert.equal(q.minHourly, 30);
    assert.equal(paramsFromQuery(q).get('state'), 'VA,MD');
    assert.deepEqual(queryFromParams('loc=va').states, ['VA']);
  });
});

describe('calculator', () => {
  test('fixed ticket with fees, mileage and tax', () => {
    const r = calculateProfit({ payType: 'fixed', amount: 200, estHours: 2, travelMilesOneWay: 20, travelMinutesOneWay: 30, mileageRate: 0.7, platformFeePct: 10, taxRatePct: 25, targetHourly: 35 });
    assert.equal(r.gross, 200);
    assert.equal(r.platformFee, 20);
    assert.equal(r.vehicleCost, 28); // 40 mi × $0.70
    assert.equal(r.netBeforeTax, 152);
    assert.equal(r.taxSetAside, 38);
    assert.equal(r.netAfterTax, 114);
    assert.equal(r.hours.total, 3);
    assert.equal(r.effectiveHourly, 38);
    assert.equal(r.verdict, 'take');
  });

  test('counter-offer hits the target exactly', () => {
    const r = calculateProfit({ payType: 'fixed', amount: 100, estHours: 2, travelMilesOneWay: 30, travelMinutesOneWay: 40, mileageRate: 0.7, platformFeePct: 10, taxRatePct: 25, targetHourly: 35 });
    assert.notEqual(r.verdict, 'take');
    const check = calculateProfit({ payType: 'fixed', amount: r.counterOffer.gross, estHours: 2, travelMilesOneWay: 30, travelMinutesOneWay: 40, mileageRate: 0.7, platformFeePct: 10, taxRatePct: 25, targetHourly: 35 });
    assert.equal(check.verdict, 'take');
  });

  test('blended and hourly-with-cap pay', () => {
    const blended = calculateProfit({ payType: 'blended', blended: { baseAmount: 100, baseHours: 2, hourlyAfter: 40 }, estHours: 3, travelMilesOneWay: 0, travelMinutesOneWay: 0 });
    assert.equal(blended.gross, 140);
    const capped = calculateProfit({ payType: 'hourly', amount: 50, estHours: 5, maxHours: 3, travelMilesOneWay: 0, travelMinutesOneWay: 0 });
    assert.equal(capped.gross, 150);
  });

  test('money-losing ticket is a pass', () => {
    const r = calculateProfit({ payType: 'fixed', amount: 40, estHours: 1, travelMilesOneWay: 60, travelMinutesOneWay: 60, mileageRate: 0.7 });
    assert.equal(r.verdict, 'pass');
    assert.ok(r.netAfterTax < 0);
  });
});

describe('ticket parser', () => {
  test('parses a blended work order with a link', () => {
    const t = parseTicketText(`Replace 2 Verifone POS terminals
https://app.fieldnation.com/workorders/123456
Pay: $100 for the first 2 hours, then $40/hr. Up to 4 hours.
Location: Danville, VA 24541 — about 48 miles away.
Background check required. Must bring a laptop and console cable.`);
    assert.equal(t.payType, 'blended');
    assert.deepEqual(t.blended, { baseAmount: 100, baseHours: 2, hourlyAfter: 40 });
    assert.equal(t.maxHours, 4);
    assert.equal(t.travelMilesOneWay, 48);
    assert.equal(t.location.city, 'Danville');
    assert.ok(t.skills.includes('pos'));
    assert.ok(t.requirements.length >= 1);
    assert.equal(t.title, 'Replace 2 Verifone POS terminals');
  });

  test('parses hourly with estimate and reports missing fields', () => {
    const t = parseTicketText('Network switch install. $55/hr, approximately 3 hours.');
    assert.equal(t.payType, 'hourly');
    assert.equal(t.amount, 55);
    assert.equal(t.estHours, 3);
    assert.deepEqual(t.missing, ['distance']);
  });
});

describe('importers', () => {
  test('parseCsv handles quotes, commas and newlines', () => {
    const rows = parseCsv('Title,Notes\n"Swap ""POS"" lane 3","line1\nline2, more"\n');
    assert.deepEqual(rows, [['Title', 'Notes'], ['Swap "POS" lane 3', 'line1\nline2, more']]);
  });

  test('autoMapHeaders maps common export headers', () => {
    const { mapping } = autoMapHeaders(['Work Order ID', 'Work Order Title', 'Site City', 'State', 'Zip Code', 'Pay Rate', 'Scheduled Date']);
    assert.equal(mapping.externalId, 0);
    assert.equal(mapping.title, 1);
    assert.equal(mapping.city, 2);
    assert.equal(mapping.state, 3);
    assert.equal(mapping.zip, 4);
    assert.equal(mapping.pay, 5);
    assert.equal(mapping.startDate, 6);
  });

  test('importCsv builds per-client draft jobs', () => {
    const csv = 'WO #,Title,City,State,Rate,Pay Type\nWO-1,Install 4 WAPs,Lynchburg,VA,65,Hourly\nWO-2,,Roanoke,VA,200,Fixed\n';
    const a = importCsv(csv, { clientId: 'client-a' });
    const b = importCsv(csv, { clientId: 'client-b' });
    assert.equal(a.drafts.length, 1);
    assert.equal(a.errors.length, 1);
    const d = a.drafts[0];
    assert.equal(d.status, 'draft');
    assert.equal(d.applyMode, 'leta');
    assert.equal(d.pay.type, 'hourly');
    assert.equal(d.pay.min, 65);
    assert.equal(d.location.city, 'Lynchburg');
    assert.equal(d.import.originalExternalId, 'WO-1');
    assert.notEqual(d.id, b.drafts[0].id, 'same WO number from different clients must not collide');
    assert.ok(validateJob(d).ok);
  });

  test('importJson reads JSON-LD JobPosting', () => {
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'JobPosting', title: 'Field Service Technician', identifier: { value: 'FST-9' }, employmentType: 'CONTRACTOR', jobLocation: { address: { addressLocality: 'Charlottesville', addressRegion: 'VA' } }, baseSalary: { currency: 'USD', value: { minValue: 30, maxValue: 38, unitText: 'HOUR' } } }],
    });
    const { drafts } = importJson(ld, { clientId: 'c1' });
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].kind, 'contract');
    assert.equal(drafts[0].pay.type, 'range');
    assert.equal(drafts[0].location.city, 'Charlottesville');
  });

  test('importText creates one draft from a pasted ticket', () => {
    const { drafts } = importText('Printer repair at bank branch\n$150 flat, est. 2 hours\nBedford, VA 24523');
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].pay.min, 150);
    assert.equal(drafts[0].location.state, 'VA');
  });
});

describe('registry', () => {
  test('known hosts resolve', () => {
    assert.equal(isLoginWalledUrl('https://sam.gov/opp/1/view'), false);
    assert.equal(isLoginWalledUrl('https://example.com/job'), false);
  });
});

describe('rbac', () => {
  test('titles map to permissions; founder has everything', () => {
    assert.ok(permsForTitle('founder').includes('staff.manage'));
    assert.equal(permsForTitle('dispatcher').includes('staff.manage'), false);
    assert.deepEqual(permsForTitle('nope'), []);
    for (const title of Object.keys(STAFF_TITLES)) assert.ok(permsForTitle(title).includes('dashboard.view'), title);
  });

  test('only staff claims carry permissions; unknown perms are filtered', () => {
    assert.equal(can({ role: 'admin' }, 'billing.manage'), false, 'legacy self-assignable roles are not trusted');
    assert.equal(can({ role: 'customer', perms: ['staff.manage'] }, 'staff.manage'), false);
    assert.deepEqual(permsFromClaims({ role: 'staff', perms: ['jobs.moderate', 'root.everything'] }), ['jobs.moderate']);
    assert.ok(can({ role: 'staff', staffTitle: 'finance' }, 'billing.view'));
    assert.equal(can({ role: 'customer' }, 'dashboard.view'), false);
  });

  test('cannot grant a title with more power than you have', () => {
    const ops = { role: 'staff', staffTitle: 'ops_manager' };
    assert.equal(canAssignTitle(ops, 'dispatcher'), false, 'ops managers lack staff.manage');
    const founder = { role: 'staff', staffTitle: 'founder' };
    assert.ok(canAssignTitle(founder, 'finance'));
    assert.equal(canAssignTitle(founder, 'emperor'), false);
  });

  test('modulesFor shows only permitted modules', () => {
    const ids = modulesFor({ role: 'staff', staffTitle: 'tech_success' }).map((m) => m.id);
    assert.ok(ids.includes('techs'));
    assert.equal(ids.includes('billing'), false);
  });
});

describe('pricing', () => {
  test('features and limits follow entitlements', () => {
    assert.equal(hasFeature(null, 'alerts.instant'), false);
    assert.equal(limitFor(null, 'trackerItems'), 10);
    const pro = { plan: 'pro', status: 'active', currentPeriodEnd: '2099-01-01' };
    assert.ok(hasFeature(pro, 'alerts.instant'));
    assert.equal(limitFor(pro, 'trackerItems'), Infinity);
    assert.equal(hasFeature({ plan: 'pro', status: 'canceled' }, 'alerts.instant'), false);
    assert.equal(hasFeature({ plan: 'pro', status: 'active', currentPeriodEnd: '2000-01-01' }, 'alerts.instant'), false);
  });
});

describe('registry merge', () => {
  test('research is merged onto connector entries and the launchpad excludes data plumbing', () => {
    const sam = getSource('sam-gov');
    assert.ok(sam.connector, 'connector kept');
    assert.ok(sam.sources.length >= 1);
    const ids = launchpadSources().map((s) => s.id);
    assert.ok(ids.includes('field-nation'));
    assert.equal(ids.includes('adzuna'), false);
    assert.equal(ids.includes('ats-greenhouse'), false);
    assert.equal(ids.includes('leta'), false);
    const techIds = launchpadSources({ audience: 'technician' }).map((s) => s.id);
    assert.ok(techIds.includes('workmarket'));
    assert.ok(launchpadSources({ audience: 'business' }).every((s) => ['business', 'both'].includes(s.onboarding.audience)));
  });

  test('every source is well-formed', () => {
    const modes = new Set(['auto_ingest', 'deep_link', 'launchpad_only']);
    const seen = new Set();
    for (const s of SOURCES) {
      assert.ok(!seen.has(s.id), `duplicate ${s.id}`);
      seen.add(s.id);
      assert.ok(SOURCE_CATEGORIES[s.category], `${s.id} category ${s.category}`);
      assert.ok(modes.has(s.access?.integrationMode), `${s.id} mode`);
      for (const url of [s.homepage, s.signupUrl, s.searchUrl].filter(Boolean)) assert.match(url, /^https?:\/\//, `${s.id} ${url}`);
      if (s.economics?.providerFeePct != null) assert.ok(s.economics.providerFeePct >= 0 && s.economics.providerFeePct < 50);
    }
  });

  test('2026 IRS mileage rate', () => {
    assert.equal(ECONOMICS.irsMileageRate, 0.725);
  });
});
