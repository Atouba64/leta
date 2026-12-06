import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  activePlans,
  autoMapHeaders,
  buildAccountChecklist,
  calculateProfit,
  defaultLaunchpadAudience,
  fnv1a64,
  formatLocation,
  jobPostingToInput,
  launchpadHeroCopy,
  prioritizeLaunchpadSources,
  sourceForUrl,
  ticketToCalculatorInput,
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

/* ------------------------------------------------------------------------------------------ */
/* Regression tests for the core-correctness review findings (numbered as in the review).      */
/* ------------------------------------------------------------------------------------------ */

describe('review regressions: pay parsing', () => {
  test('#17 the period comes from the clause that owns the amount', () => {
    const t = parseTicketText('Printer swap at bank branch\nPay: $120 flat. Extra time billed at $45/hr.\nEst 3 hours\n20 miles');
    assert.equal(t.payType, 'fixed');
    assert.equal(t.amount, 120);
    assert.equal(calculateProfit(ticketToCalculatorInput(t)).gross, 120);
    assert.deepEqual(parsePay('Pay $45/hr. $120 flat for trip.'), { type: 'hourly', min: 45, max: null, currency: 'USD', period: 'hour' });
    assert.equal(parsePay('$150 flat, $50 per hour after 2 hours').type, 'fixed');
    assert.equal(parsePay('Flat rate $120. Overtime $45/hr').period, 'job');
    assert.equal(parsePay('Hourly position. Pay $45').period, 'hour', 'a period with no competing amount is still found');
  });

  test('#17 sign-on bonuses and reimbursements are not the pay', () => {
    assert.deepEqual(parsePay('$2,500 sign-on bonus! Pay $24/hr'), { type: 'hourly', min: 24, max: null, currency: 'USD', period: 'hour' });
    assert.equal(parsePay('Mileage reimbursed at $0.58/mile. Pay $300 per visit').min, 300);
    assert.equal(parsePay('Up to $5,000 sign-on bonus').type, 'unknown');
    const job = createJob({ title: 'Field technician', description: '$2,500 sign-on bonus! Pay $24/hr', sourceId: 'leta' });
    assert.equal(job.pay.min, 24);
    assert.equal(formatPay(job.pay), '$24/hr');
    // Amounts labelled as a per diem are skipped, even with their own "/day".
    assert.equal(parsePay('$50 per diem, $30/hr').min, 30);
    assert.equal(parsePay('Per diem: $50/day. Pay: $25/hr').min, 25);
    assert.equal(parsePay('$50/day per diem. Pay $25/hr').min, 25);
    assert.equal(parsePay('$500 referral bonus').type, 'unknown');
    assert.equal(parsePay('$2,500 (one-time) sign-on bonus').type, 'unknown');
  });

  test('#17 pay that comes "with" a bonus, stipend or per diem is still the pay', () => {
    const hourly = (min) => ({ type: 'hourly', min, max: null, currency: 'USD', period: 'hour' });
    assert.deepEqual(parsePay('$65/hr with performance bonus'), hourly(65));
    assert.deepEqual(parsePay('Pay: $28/hr with quarterly bonus potential'), hourly(28));
    assert.deepEqual(parsePay('$28/hr (bonus eligible)'), hourly(28));
    assert.deepEqual(parsePay('$28/hr (plus bonus)'), hourly(28));
    assert.deepEqual(parsePay('$45/hr including per diem'), hourly(45));
    assert.deepEqual(parsePay('$45/hr incl. per diem'), hourly(45));
    assert.deepEqual(parsePay('$30 per hour with travel stipend'), hourly(30));
    assert.deepEqual(parsePay('$25/hr w/ bonus'), hourly(25));
    assert.deepEqual(parsePay('Bonus-eligible role at $28/hr'), hourly(28));
    assert.deepEqual([parsePay('Salary $75,000 with annual bonus').min, parsePay('Salary $75,000 with annual bonus').period], [75000, 'year']);
    const range = parsePay('$60,000 - $70,000 per year with bonus');
    assert.deepEqual([range.type, range.min, range.max, range.period], ['range', 60000, 70000, 'year']);
    // End to end: aggregated jobs (description fallback) and pasted tickets.
    const job = createJob({ title: 'Field technician', description: 'Pay: $28/hr with quarterly bonus potential. Travel required.', sourceId: 'leta' });
    assert.equal(formatPay(job.pay), '$28/hr');
    const t = parseTicketText('POS install at store\n$65/hr with performance bonus\nest 3 hours\n20 miles');
    assert.deepEqual([t.payType, t.amount, t.missing], ['hourly', 65, []]);
    // A bonus with its own amount is still skipped.
    assert.equal(parsePay('Up to $5,000 sign-on bonus with 1 year commitment').type, 'unknown');
    assert.equal(parsePay('Eligible for a $1,000 bonus. $22/hr').min, 22);
  });

  test('#24 a k on the max applies to the min; a bare count is not a range max', () => {
    const salary = parsePay('$85-95K salary');
    assert.equal(salary.min, 85000);
    assert.equal(salary.max, 95000);
    assert.equal(salary.period, 'year');
    const small = parsePay('$500-1k');
    assert.equal(small.min, 500);
    assert.equal(small.max, 1000);
    assert.equal(parsePay('Pay: $200 - 3 hour job').max, null);
    assert.equal(parsePay('Pay: $200 - 3 hour job').min, 200);
    assert.equal(parsePay('$90 to 2 techs').max, null);
    assert.equal(parsePay('$35-50 per hour').max, 50, 'real bare ranges still work');
    const job = createJob({ title: 'Switch install', description: 'Pay: $150 - 2 hr minimum', sourceId: 'leta' });
    assert.deepEqual(validateJob(job), { ok: true, errors: [] });
  });
});

describe('review regressions: ticket parser and importers', () => {
  test('#18 an SLA window is not the job length; an explicit estimate wins', () => {
    const t = parseTicketText('Network switch replacement\n$55/hr, approx 2 hours.\nMust be completed within 24-48 hours of assignment.\n15 miles');
    assert.equal(t.estHours, 2);
    assert.equal(t.maxHours, null);
    assert.equal(parseTicketText('Printer repair\n$200 flat. Est 2 hrs onsite.\nRespond within 4-8 hours.').estHours, 2);
    const range = parseTicketText('Install, 2-3 hours');
    assert.equal(range.estHours, 2.5);
    assert.equal(range.maxHours, 3);
    const windowOnly = parseTicketText('Must be completed within 24 hours.');
    assert.equal(windowOnly.estHours, null);
    assert.ok(windowOnly.missing.includes('estimated hours'));
  });

  test('#18 the upper bound of a window range is not the job length either', () => {
    // No approx/est estimate anywhere: the range matcher skips the window, and the bare-hours
    // matcher must not then pick up its "48 hours".
    const t = parseTicketText('Network switch replacement\n$55/hr\nMust be completed within 24-48 hours of assignment.\n15 miles');
    assert.equal(t.estHours, null);
    assert.equal(t.maxHours, null);
    assert.ok(t.missing.includes('estimated hours'));
    assert.equal(parseTicketText('Must be completed within 24-48 hours.').estHours, null);
    assert.equal(parseTicketText('Server rack install. $400 flat. SLA 4-8 hrs.').estHours, null);
    assert.equal(parseTicketText('Respond within 4-8 hours. 2 hours onsite. $50/hr').estHours, 2);
    assert.equal(parseTicketText('Completion within 2 to 4 hours. 3 hours on site').estHours, 3);
    assert.equal(parseTicketText('Install, 2-3 hours').estHours, 2.5, 'a range outside a window still counts');
  });

  test('#19 rows without a work-order id get distinct, deterministic ids', () => {
    const csv = 'Title,Address,City,State,Zip,Scheduled Date,Pay\n'
      + 'POS terminal swap,100 Main St,Richmond,VA,23219,2026-12-10,$150\n'
      + 'POS terminal swap,2500 Broad St,Richmond,VA,23220,2026-12-10,$150\n'
      + 'POS terminal swap,77 Cary St,Richmond,VA,23221,2026-12-10,$150\n'
      + 'POS terminal swap,77 Cary St,Richmond,VA,23221,2026-12-10,$150\n';
    const a = importCsv(csv, { clientId: 'c1' });
    assert.equal(a.drafts.length, 4);
    assert.equal(new Set(a.drafts.map((d) => d.id)).size, 4, 'different addresses and exact duplicates all survive');
    assert.deepEqual(importCsv(csv, { clientId: 'c1' }).drafts.map((d) => d.id), a.drafts.map((d) => d.id), 're-import gives the same ids');
    // Rows with a work-order id keep their existing id scheme.
    const wo = importCsv('WO #,Title\nWO-1,Install 4 WAPs\n', { clientId: 'client-a' });
    assert.equal(wo.drafts[0].id, jobDocId('leta-client', fnv1a64('client-a|WO-1')));
  });

  test('#19 re-importing a corrected row (description, end date) updates the same job', () => {
    const head = 'Title,Address,City,State,Zip,Start Date,End Date,Description\n';
    const first = importCsv(`${head}POS terminal swap,100 Main St,Richmond,VA,23219,2026-12-10,2026-12-11,Swap the lane 3 terminal\n`, { clientId: 'c1' }).drafts[0];
    const fixed = importCsv(`${head}POS terminal swap,100 Main St,Richmond,VA,23219,2026-12-10,2026-12-12,Swap the lane 3 terminal. Bring a ladder.\n`, { clientId: 'c1' }).drafts[0];
    assert.equal(fixed.id, first.id);
    assert.notEqual(fixed.contentHash, first.contentHash, 'the content change is still detected');
    const json = (description) => importJson(JSON.stringify([{ title: 'Install 4 WAPs', city: 'Lynchburg', state: 'VA', description }]), { clientId: 'c1' }).drafts[0].id;
    assert.equal(json('Ceiling mounts'), json('Ceiling mounts, bring a lift'));
  });

  test('#19 JSON-LD postings with the same title and city but different addresses stay distinct', () => {
    const posting = (street, zip) => ({ '@type': 'JobPosting', title: 'Field Service Technician', jobLocation: { address: { streetAddress: street, addressLocality: 'Richmond', addressRegion: 'VA', postalCode: zip } } });
    const { drafts } = importJson(JSON.stringify([posting('100 Main St', '23219'), posting('2500 Broad St', '23220')]), { clientId: 'c1' });
    assert.equal(drafts.length, 2);
    assert.notEqual(drafts[0].id, drafts[1].id);
  });

  test('#19 two different pasted tickets with the same title and town get different ids', () => {
    const a = importText('Replace POS terminal\nLane 3 terminal is dead. $150 flat.\nLynchburg, VA 24501', { clientId: 'c1' }).drafts[0];
    const b = importText('Replace POS terminal\nLane 7 pin pad swap. $150 flat.\nLynchburg, VA 24501', { clientId: 'c1' }).drafts[0];
    assert.notEqual(a.id, b.id);
    assert.equal(importText('Replace POS terminal\nLane 3 terminal is dead. $150 flat.\nLynchburg, VA 24501', { clientId: 'c1' }).drafts[0].id, a.id, 'pasting the same ticket twice dedupes');
  });

  test('#20 a blended ticket never becomes "$100/hr"', () => {
    const { drafts, parsed } = importText('Replace POS terminals at store\n$100 for the first 2 hours, then $40/hr\nLynchburg, VA 24501\n15 miles');
    assert.equal(parsed.payType, 'blended');
    assert.equal(drafts[0].pay.period, 'job');
    assert.equal(drafts[0].pay.min, 100);
    assert.notEqual(formatPay(drafts[0].pay), '$100/hr');
    // With an estimate: guaranteed base fee → estimated total.
    const est = importText('Replace POS terminals at store\n$100 for the first 2 hours, then $40/hr. Est 3 hours.\nLynchburg, VA 24501').drafts[0];
    assert.deepEqual([est.pay.type, est.pay.min, est.pay.max, est.pay.period], ['range', 100, 140, 'job']);
  });
});

describe('review regressions: registry', () => {
  test('#21 a trailing dot in the hostname does not bypass the login-wall check', () => {
    assert.equal(isLoginWalledUrl('https://app.fieldnation.com./workorders/1'), true);
    assert.equal(isLoginWalledUrl('https://app.fieldnation。com。/x'), true);
    assert.equal(isLoginWalledUrl('https://WWW.FIELDNATION.COM./x'), true);
    assert.equal(sourceForUrl('https://fieldnation.com./x').id, 'field-nation');
  });

  test('#22 public corporate, university and SaaS pages are not login-walled', () => {
    for (const url of [
      'https://careers.leidos.com/jobs/12345-field-technician',
      'https://jobs.lockheedmartin.com/job/123',
      'https://careers.gdit.com/job/123',
      'https://careers.caci.com/global/en/job/1',
      'https://careers.boozallen.com/job/1',
      'https://www.liberty.edu/hr/jobs/',
      'https://www.lynchburg.edu/employment/',
      'https://podio.com/acme-msp/dispatch/apps/work-orders/items/42',
      'https://solutions.sciquest.com/apps/Router/SupplierLogin?CustOrg=Other',
      'https://acme.wd1.myworkdayjobs.com/en-US/careers/job/1',
      'https://www.governmentjobs.com/careers/lynchburg/jobs/1',
      'https://www.adp.com/',
      'https://sbsd.virginia.gov/about/',
    ]) assert.equal(isLoginWalledUrl(url), false, url);
    assert.equal(sourceForUrl('https://podio.com/acme-msp/x'), null, 'a Podio work order is not Lockheed Martin');
    assert.equal(sourceForUrl('https://app01.jaggaer.com/apps/Router/SupplierLogin?CustOrg=Other'), null);
    // The actual portals stay walled.
    for (const url of ['https://supplier-portal.leidos.com/', 'https://suppliers.gendyn.com/Default.aspx', 'https://workmarket.adp.com/contractors/join-workmarket', 'https://app.fieldnation.com/workorders/1', 'https://certification-app.sbsd.virginia.gov/boLogin']) {
      assert.equal(isLoginWalledUrl(url), true, url);
    }
  });

  test('#22 no walled source matches a bare .edu/.gov/.mil parent or a shared SaaS host', () => {
    const shared = new Set(['podio.com', 'sciquest.com', 'solutions.sciquest.com', 'jaggaer.com', 'app01.jaggaer.com', 'myworkdayjobs.com', 'adp.com', 'governmentjobs.com']);
    for (const s of SOURCES) {
      for (const h of s.hosts || []) assert.ok(!shared.has(h), `${s.id} claims shared host ${h}`);
      if (s.access?.listingsVisibility === 'login_required' || s.access?.integrationMode === 'launchpad_only') {
        for (const h of s.hosts || []) assert.doesNotMatch(h, /^[^.]+\.(?:edu|gov|mil)$/, `${s.id} claims ${h}`);
      }
    }
  });
});

describe('review regressions: taxonomy and schema', () => {
  test('#23 "remote" mentions in onsite tickets do not mark the job remote', () => {
    const { drafts } = importText('ATM service call at bank branch\nOnsite only. Remote support line: 800-555-1234\n$150 flat, est. 2 hours\nBedford, VA 24523');
    assert.equal(drafts[0].location.remote, false);
    const job = createJob({ title: 'Smart hands visit', description: 'Onsite smart hands. A remote engineer will walk you through it by phone.', location: { city: 'Lynchburg', state: 'VA' }, sourceId: 'leta', status: 'open' });
    assert.equal(job.location.remote, false);
    assert.equal(formatLocation(job.location), 'Lynchburg, VA');
    assert.equal(matchJob(job, { remote: true }), false);
    assert.equal(matchJob(job, { states: ['MD'], remote: true }), false);
    const vm = createJob({ title: 'Rack and stack', description: 'Deploy virtual machines at client data center', location: { city: 'Richmond', state: 'VA' }, sourceId: 'leta' });
    assert.equal(vm.location.remote, false);
    assert.equal(parseLocation('Virtual machines and servers').remote, false);
    // Real remote signals still work.
    assert.equal(parseLocation('Virtual').remote, true);
    assert.equal(parseLocation('Remote - US').remote, true);
    assert.equal(createJob({ title: 'Remote help desk analyst', description: 'Work from home, tier 1 tickets.', sourceId: 'leta' }).location.remote, true);
  });

  test('#26 city names and everyday words do not tag skills', () => {
    assert.deepEqual(inferSkills('San Antonio, TX'), []);
    assert.deepEqual(inferSkills('Please register on our portal'), []);
    assert.deepEqual(inferSkills('Cable a 12,000 square foot office'), ['cabling']);
    assert.ok(inferSkills('Replace the cash register and Square POS reader').includes('pos'));
    assert.ok(inferSkills('Zone the SAN storage array').includes('servers'));
    const job = createJob({ title: 'Desktop Support Technician', description: 'Image and deploy laptops', locationText: 'San Antonio, TX', sourceId: 'leta' });
    assert.deepEqual(job.skills, ['desktop']);
    assert.equal(job.location.city, 'San Antonio');
  });

  test('#30 "1099, no benefits" is a work order, not a staffing role', () => {
    assert.equal(inferKind('Work order: install POS terminal. 1099 contractor, no benefits.'), 'gig');
    assert.equal(inferKind('Dispatch: 1099, no PTO'), 'gig');
    assert.equal(inferKind('Field tech needed, 1099, not full-time'), 'gig');
    assert.equal(inferKind('Not a W-2 role. Site visit.'), 'gig');
    assert.equal(inferKind('Full-time field tech, dispatch to sites, benefits'), 'job');
    assert.equal(inferKind('W2 hourly, 1099 not accepted'), 'job');
    // W-2 postings that exclude contractors stay staffing roles.
    assert.equal(inferKind('Salary plus benefits. No 1099 contractors.'), 'job');
    assert.equal(inferKind('Full-time position with benefits. Not a 1099 role.'), 'job');
    assert.equal(inferKind('Full-time position with benefits; 1099 contractors need not apply'), 'job');
    assert.equal(inferKind('1099 contractor, full-time hours available'), 'gig');
    assert.equal(importText('Install POS terminal\nWork order #4411, Lynchburg, VA 24502\n$150 flat. 1099 contractor, no benefits.').drafts[0].kind, 'gig');
  });

  test('#29 date-only values keep their calendar day in US time zones', () => {
    const day = (iso, timeZone) => new Date(iso).toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' });
    const iso = importCsv('Title,Start Date\nPOS swap at store 1,2026-12-10\n').drafts[0].schedule.startDate;
    const us = importCsv('Title,Start Date\nPOS swap at store 1,12/10/2026\n').drafts[0].schedule.startDate;
    assert.equal(iso, us, 'ISO and M/D/YYYY mean the same day');
    for (const tz of ['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Pacific/Honolulu']) assert.equal(day(iso, tz), 'Dec 10', tz);

    const job = createJob({ ...jobPostingToInput({ '@type': 'JobPosting', title: 'Field Service Technician', validThrough: '2026-12-31', datePosted: '2026-12-01' }), status: 'open' });
    assert.ok(isListable(job, new Date('2026-12-30T21:00:00-05:00')), 'not hidden the evening before');
    assert.ok(isListable(job, new Date('2026-12-31T20:00:00-05:00')), 'listed through its last day');
    assert.equal(isListable(job, new Date('2027-01-01T00:00:01-05:00')), false);
    for (const tz of ['America/New_York', 'America/Los_Angeles', 'Pacific/Honolulu']) assert.equal(day(job.expiresAt, tz), 'Dec 31', tz);
    assert.equal(job.postedAt, '2026-12-01T05:00:00.000Z', 'posted = start of the day in Eastern time');
    // Daylight time and invalid days.
    assert.equal(createJob({ title: 'Summer install', expiresAt: '2026-07-04', sourceId: 'leta' }).expiresAt, '2026-07-05T03:59:59.000Z');
    assert.equal(createJob({ title: 'Bad date job', expiresAt: '2026-02-31', sourceId: 'leta' }).expiresAt, null);
    // Full timestamps are kept as given.
    assert.equal(createJob({ title: 'Timed job', expiresAt: '2026-12-31T10:00:00Z', sourceId: 'leta' }).expiresAt, '2026-12-31T10:00:00.000Z');
  });
});

describe('review regressions: filters and pricing', () => {
  const posJob = createJob({ title: 'POS Terminal Install', sourceId: 'leta', status: 'open' });
  const positionJob = createJob({ title: 'Field Service Technician', summary: 'This position supports network installs', sourceId: 'leta', status: 'open' });
  const purposeJob = createJob({ title: 'Desktop Support Tech', summary: 'Purpose of the role is deskside support', sourceId: 'leta', status: 'open' });

  test('#25 short search terms match whole words only', () => {
    assert.equal(matchJob(positionJob, { q: 'POS' }), false);
    assert.equal(matchJob(purposeJob, { q: 'POS' }), false);
    assert.equal(matchJob(posJob, { q: 'POS' }), true);
    assert.equal(matchJob(posJob, { q: 'pos.' }), true);
    assert.equal(matchJob(createJob({ title: 'Postal network tech', sourceId: 'leta' }), { q: 'pos' }), false);
    assert.equal(matchJob(positionJob, { q: 'network' }), true);
    assert.equal(matchJob(createJob({ title: 'Networking install', sourceId: 'leta' }), { q: 'network' }), true, 'longer terms still match word prefixes');
    assert.equal(matchJob(createJob({ title: 'CompTIA Security+ field tech', sourceId: 'leta' }), { q: 'security+' }), true);
    assert.equal(sortJobs([positionJob, posJob], 'relevance', 'pos')[0].title, 'POS Terminal Install');
  });

  test('#25 short terms still match their plurals; ".net" matches inside "asp.net"', () => {
    const job = (title) => createJob({ title, sourceId: 'leta', status: 'open' });
    assert.equal(matchJob(job('Service ATMs at 4 branches'), { q: 'atm' }), true);
    assert.equal(matchJob(job('Replace PCs at bank branch'), { q: 'pc' }), true);
    assert.equal(matchJob(job('Install 12 APs in warehouse'), { q: 'ap' }), true);
    assert.equal(matchJob(job('Install IDFs and MDFs'), { q: 'idf' }), true);
    assert.equal(matchJob(job('ASP.NET support'), { q: '.net' }), true);
    assert.equal(matchJob(job('Possible site survey'), { q: 'pos' }), false, '"poss…" is not a plural');
    assert.equal(matchJob(positionJob, { q: 'pos' }), false);
  });

  test('#27 states + remote accepts jobs that are remote by work type', () => {
    const job = { title: 'Remote help desk', workType: 'remote', location: { state: null, remote: false } };
    assert.equal(matchJob(job, { remote: true }), true);
    assert.equal(matchJob(job, { states: ['VA'], remote: true }), true);
    assert.equal(matchJob(job, { states: ['VA'] }), false);
    assert.equal(matchJob({ title: 'Onsite tech', workType: 'onsite', location: { state: 'MD', remote: false } }, { states: ['VA'], remote: true }), false);
  });

  test('#28 a past_due secondary subscription does not grant features', () => {
    const future = '2099-01-01T00:00:00.000Z';
    const ent = (proStatus) => ({
      plan: 'bid_desk',
      status: 'active',
      currentPeriodEnd: future,
      subscriptions: { sub_bid: { plan: 'bid_desk', status: 'active', currentPeriodEnd: future }, sub_pro: { plan: 'pro', status: proStatus, currentPeriodEnd: future } },
      addOns: [{ plan: 'pro', until: future, subscriptionId: 'sub_pro' }, { plan: 'boost', until: future, jobId: 'j1' }],
    });
    assert.deepEqual(activePlans(ent('past_due')).sort(), ['bid_desk', 'boost']);
    assert.equal(hasFeature(ent('past_due'), 'tracker.unlimited'), false);
    assert.equal(limitFor(ent('past_due'), 'trackerItems'), 10);
    assert.deepEqual(activePlans(ent('active')).sort(), ['bid_desk', 'boost', 'pro']);
    assert.ok(hasFeature(ent('trialing'), 'tracker.unlimited'));
    // A subscription add-on whose status can't be found grants nothing.
    assert.deepEqual(activePlans({ plan: 'free', addOns: [{ plan: 'pro', until: future, subscriptionId: 'sub_missing' }] }), []);
  });
});

import { adaptiveSearchJobs, explainSearchQuery, recommendedJobsForProfile, stateFromZip } from '../src/index.js';

describe('adaptive search engine: zips, tools, objects, weird queries & typos', () => {
  const vaCabling = createJob({
    title: 'Low-Voltage Cat6 Technician',
    summary: 'Pull Cat6 ethernet drops, terminate RJ45 jacks, mount 2 APs in warehouse.',
    sourceId: 'leta',
    kind: 'gig',
    applyMode: 'leta',
    status: 'open',
    location: { city: 'Danville', state: 'VA', zip: '24541' },
  });
  const vaRoanokePos = createJob({
    title: 'Replace 2 Verifone POS Terminals',
    summary: 'Swap Toast pinpad and receipt printer at retail store.',
    sourceId: 'leta',
    kind: 'gig',
    applyMode: 'leta',
    status: 'open',
    location: { city: 'Roanoke', state: 'VA', zip: '24011' },
  });
  const gaSmartHands = createJob({
    title: 'Data Center Smart Hands Engineer',
    summary: 'Rack and stack Cisco switch, install PDU and UPS battery backup in IDF closet.',
    sourceId: 'workmarket',
    externalUrl: 'https://example.com/wm/1',
    kind: 'contract',
    status: 'open',
    location: { city: 'Atlanta', state: 'GA', zip: '30301' },
  });
  const remoteHelpdesk = createJob({
    title: 'Remote M365 & Endpoint Support',
    summary: 'Work from home supporting Microsoft Intune, SSO and firewall tickets.',
    sourceId: 'ats-greenhouse',
    externalUrl: 'https://example.com/gh/1',
    workType: 'remote',
    kind: 'job',
    status: 'open',
    location: { remote: true },
  });
  const all = [gaSmartHands, remoteHelpdesk, vaRoanokePos, vaCabling];

  test('USPS ZIP prefix maps accurately and ZIP search ranks exact -> 3-digit region -> state', () => {
    assert.equal(stateFromZip('24541'), 'VA');
    assert.equal(stateFromZip('30301'), 'GA');
    assert.equal(stateFromZip('90210'), 'CA');
    assert.equal(stateFromZip('20147'), 'VA');
    assert.equal(stateFromZip('10001'), 'NY');

    assert.equal(matchJob(vaCabling, { q: '24541' }), true);
    assert.equal(matchJob(gaSmartHands, { q: '24541' }), false);
    const ranked = sortJobs([vaRoanokePos, vaCabling, gaSmartHands], 'relevance', '24541');
    assert.equal(ranked[0].id, vaCabling.id);
    assert.equal(matchJob(vaRoanokePos, { q: '24541' }), true, 'same state VA also matches when city is nearby');
  });

  test('tools, hardware objects, vendor names & 1099 slang match related skills', () => {
    assert.equal(matchJob(vaCabling, { q: 'crimper' }), true);
    assert.equal(matchJob(vaCabling, { q: 'punchdown fluke' }), true);
    assert.equal(matchJob(vaCabling, { q: 'unifi' }), true);
    assert.equal(matchJob(vaRoanokePos, { q: 'clover emv' }), true);
    assert.equal(matchJob(gaSmartHands, { q: 'server rack console cable' }), true);
    assert.equal(matchJob(remoteHelpdesk, { q: 'wfh azure' }), true);
    assert.equal(matchJob(vaCabling, { q: '1099' }), true);
  });

  test('full state names (including two-word states like North Carolina) and typos (len >= 5) match', () => {
    assert.equal(matchJob(vaCabling, { q: 'virginia' }), true);
    assert.equal(matchJob(gaSmartHands, { q: 'georgia' }), true);
    const ncJob = createJob({ title: 'Camera install', summary: 'CCTV NVR', sourceId: 'leta', status: 'open', location: { city: 'Charlotte', state: 'NC' } });
    assert.equal(matchJob(ncJob, { q: 'north carolina' }), true);
    assert.equal(matchJob(ncJob, { q: 'north carolina' }), true);
    assert.equal(matchJob(vaCabling, { q: 'ethrnet cablng' }), true);
    assert.equal(matchJob(vaRoanokePos, { q: 'verifne termnal' }), true);
  });

  test('weird conversational queries work cleanly and adaptiveSearchJobs never dead-ends on valid skill/tool queries', () => {
    const weird = adaptiveSearchJobs(all, { q: 'I have a ladder and crimper near 24541' });
    assert.ok(weird.jobs.length >= 1);
    assert.equal(weird.jobs[0].id, vaCabling.id);

    const broadened = adaptiveSearchJobs(all, { q: 'toast wyoming' });
    assert.ok(broadened.jobs.length >= 1);
    assert.equal(broadened.jobs[0].id, vaRoanokePos.id);
    assert.notEqual(broadened.mode, 'exact');

    const hint = explainSearchQuery('I need verifone work near 24541');
    assert.ok(hint.skills.includes('pos'));
    assert.ok(hint.zipStates.includes('VA'));
  });

  test('recommendedJobsForProfile ranks local + matching skill + Leta 1099 gigs first', () => {
    const recs = recommendedJobsForProfile(all, { skills: ['pos', 'cabling'], state: 'VA', zip: '24541' });
    assert.equal(recs[0].id, vaCabling.id);
    assert.ok(recs.some((j) => j.id === vaRoanokePos.id));
    assert.equal(recs.some((j) => j.id === gaSmartHands.id), false, 'excludes out-of-state onsite gig when home state is VA');
    assert.ok(recs.some((j) => j.id === remoteHelpdesk.id), 'keeps remote option');
  });
});

describe('role-aware launchpad', () => {
  test('selects default audience and personalized hero copy for tech, customer, staff, and balanced guest', () => {
    assert.equal(defaultLaunchpadAudience('field_tech'), 'technician');
    assert.equal(defaultLaunchpadAudience('customer'), 'business');
    assert.equal(defaultLaunchpadAudience('staff'), 'all');
    assert.equal(defaultLaunchpadAudience(null), 'all');

    const techHero = launchpadHeroCopy({ role: 'field_tech', profile: { displayName: 'Jordan Lee', state: 'GA' } });
    assert.equal(techHero.mode, 'field_tech');
    assert.match(techHero.title, /Jordan/);
    assert.match(techHero.subtitle, /Georgia \(GA\)/);

    const custHero = launchpadHeroCopy({ role: 'customer', profile: { companyName: 'Blue Ridge IT', state: 'VA' } });
    assert.equal(custHero.mode, 'customer');
    assert.match(custHero.title, /Blue Ridge IT/);
    assert.match(custHero.subtitle, /Virginia \(VA\)/);

    const guestHero = launchpadHeroCopy({ role: null });
    assert.equal(guestHero.mode, 'guest');
    assert.match(guestHero.title, /techs and teams hiring them/i);
  });

  test('prioritizes state-matched portals and balances guest lists across tech & business tracks', () => {
    const scList = prioritizeLaunchpadSources(launchpadSources({ audience: 'business' }), { role: 'customer', state: 'SC' });
    assert.equal(scList[0].source.id, 'south-carolina-scbo');
    assert.equal(scList[0].regionMatch, true);
    assert.equal(scList[0].matchReason, 'Matches SC');

    const cbe = scList.find((x) => x.source.id === 'dc-dslbd-cbe');
    assert.equal(cbe?.dcOnlyWarning, true);
    assert.equal(cbe?.matchReason, 'DC-based businesses only');

    const guestBalanced = prioritizeLaunchpadSources(launchpadSources(), { role: null });
    const topAuds = new Set(guestBalanced.slice(0, 6).map((x) => x.audience));
    assert.ok(topAuds.has('technician') || topAuds.has('both'));
    assert.ok(topAuds.has('business') || topAuds.has('both'));
  });

  test('builds live onboarding milestones per role and balanced preview for guests', () => {
    const techChecklist = buildAccountChecklist({
      role: 'field_tech',
      profile: { displayName: 'Jordan', state: 'NC', zip: '28202', skills: ['cabling'] },
      stats: { launchpadStarted: 1, alertsCount: 1 },
      techOpsSummary: { readyCount: 3 },
    });
    assert.equal(techChecklist.mode, 'field_tech');
    assert.equal(techChecklist.doneCount, 5);
    assert.equal(techChecklist.totalCount, 5);

    const custChecklist = buildAccountChecklist({
      role: 'customer',
      profile: { companyName: 'Piedmont Ops', phone: '434-555-0100', state: 'GA' },
      stats: { clientJobsCount: 1, importedJobsCount: 0, launchpadStarted: 0, clientAppsCount: 0 },
    });
    assert.equal(custChecklist.mode, 'customer');
    assert.equal(custChecklist.doneCount, 3);
    assert.equal(custChecklist.totalCount, 5);

    const guestChecklist = buildAccountChecklist({ role: null });
    assert.equal(guestChecklist.mode, 'guest');
    assert.ok(guestChecklist.balancedPreview.tech.bullets.length >= 3);
    assert.ok(guestChecklist.balancedPreview.customer.bullets.length >= 3);
  });
});
