import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import adzuna, { mapAdzunaResult } from '../src/connectors/adzuna.js';
import { BudgetExhaustedError } from '../src/connectors/common.js';
import greenhouse from '../src/connectors/greenhouse.js';
import lever, { parseLeverCompany } from '../src/connectors/lever.js';
import rss, { normalizeFeeds } from '../src/connectors/rss.js';
import sam, { pickMode, SamAuthError, samDate, samKeyAge, samToIso } from '../src/connectors/sam.js';
import { CsvStreamParser, parseCsvText } from '../src/feeds/csv.js';
import { HttpError } from '../src/util/http.js';
import { memoryLogger } from '../src/log.js';
import { createJob, validateJob } from '../src/core.js';
import { resolveSourceConfig } from '../src/ingest/config.js';
import { SOURCES, ctxFor, fakeHttp, fixtureJson, fixtureText, httpError } from './helpers/fixtures.js';

const normalize = (items, source) => items.map((i) => createJob(i, source));

describe('sam connector', () => {
  const apiCfg = (extra = {}) => ({ ...resolveSourceConfig(SOURCES.sam, {}, { SAM_API_KEY: 'k-123', SAM_MODE: 'api' }, sam), ...extra });
  const SAM = (u) => u.startsWith('https://api.sam.gov/opportunities/v2/search');

  test('API path: ONE unfiltered window query, local NAICS/PSC filtering, guided apply', async () => {
    const http = fakeHttp([[SAM, fixtureJson('sam-search.json')]]);
    const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config: apiCfg(), http }));
    assert.equal(http.urls.length, 1, 'one request regardless of how many NAICS codes are configured');
    const url = new URL(http.urls[0]);
    assert.equal(url.searchParams.get('api_key'), 'k-123');
    assert.equal(url.searchParams.get('postedFrom'), '12/03/2026', 'yesterday');
    assert.equal(url.searchParams.get('postedTo'), '12/04/2026');
    assert.equal(url.searchParams.get('ncode'), null);
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.equal(url.searchParams.get('offset'), '0');
    assert.deepEqual(url.searchParams.getAll('ptype'), ['o', 'k', 'r', 'p', 's']);
    assert.equal(out.complete, true);
    assert.equal(out.snapshot, false);
    // Award + archived + non-matching NAICS/PSC dropped; PSC-only match (J059) kept.
    assert.deepEqual(out.items.map((i) => i.externalId), ['a1b2c3d4e5f60718293a4b5c6d7e8f90', 'd4', 'e5']);

    const [job, job2, job3] = normalize(out.items, SOURCES.sam);
    assert.equal(validateJob(job).ok, true, validateJob(job).errors.join());
    assert.equal(job.kind, 'bid');
    assert.equal(job.externalUrl, 'https://sam.gov/opp/a1b2c3d4e5f60718293a4b5c6d7e8f90/view', 'public link, not uiLink');
    assert.equal(job.applyMode, 'external_guided');
    assert.equal(job.applySteps.length, 2);
    assert.match(job.applySteps[0].title, /SAM\.gov entity registration/);
    assert.equal(job.applySteps[0].url, 'https://sam.gov/content/entity-registration');
    assert.deepEqual(job.requirements, ['Total Small Business Set-Aside (FAR 19.5)']);
    assert.deepEqual([job.location.city, job.location.state], ['Lynchburg', 'VA']);
    assert.equal(job.identifiers.solicitationNumber, 'W91ABC26Q0042');
    assert.deepEqual(job.identifiers.naics, ['238210']);
    assert.equal(job.identifiers.psc, 'N058');
    assert.equal(job.expiresAt, '2026-12-20T19:00:00.000Z');
    assert.equal(job.poster.name, 'DEPT OF DEFENSE');
    assert.equal(job.poster.type, 'agency');
    assert.ok(job.skills.includes('cabling'));
    assert.equal(job2.location.state, 'MD');
    assert.equal(job3.expiresAt, '2026-12-30T17:00:00.000Z', 'misspelled reponseDeadLine is read');
    assert.equal(job3.identifiers.psc, 'J059');
  });

  test('offsetMode page (default) vs record; per-run request cap truncates', async () => {
    const page = (n) => ({ totalRecords: 2500, opportunitiesData: Array.from({ length: n }, (_, i) => ({ noticeId: `n${i}`, title: 'Network cabling install', type: 'Solicitation', naicsCode: '238210' })) });
    const offsets = async (cfg) => {
      const http = fakeHttp([[SAM, (u) => page(new URL(u).searchParams.get('offset') === (cfg.offsetMode === 'record' ? '2000' : '2') ? 500 : 1000)]]);
      const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config: cfg, http }));
      return { offs: http.urls.map((u) => new URL(u).searchParams.get('offset')), out };
    };
    assert.deepEqual((await offsets(apiCfg())).offs, ['0', '1', '2']);
    assert.deepEqual((await offsets(apiCfg({ offsetMode: 'record' }))).offs, ['0', '1000', '2000']);
    const capped = await offsets(apiCfg({ maxRequestsPerRun: 2 }));
    assert.deepEqual(capped.offs, ['0', '1']);
    assert.equal(capped.out.complete, false);
    assert.match(capped.out.warnings[0], /truncated/);
  });

  test('auth failures fail closed: empty-body 404, 401 and 403 on the first call', async () => {
    for (const err of [httpError(404), httpError(401), httpError(403)]) {
      await assert.rejects(
        sam.fetch(ctxFor({ source: SOURCES.sam, config: apiCfg(), http: fakeHttp([[SAM, err]]) })),
        (e) => e instanceof SamAuthError && !/k-123/.test(e.message),
      );
    }
  });

  test('404 WITH a body = no data; 403/429 after a success = quota exhausted (partial)', async () => {
    const noData = new HttpError('HTTP 404', { status: 404, body: '{"error":"No Data found"}' });
    const empty = await sam.fetch(ctxFor({ source: SOURCES.sam, config: apiCfg(), http: fakeHttp([[SAM, noData]]) }));
    assert.deepEqual([empty.items.length, empty.complete], [0, true]);

    let n = 0;
    const http = fakeHttp([[SAM, () => (n++ === 0 ? { totalRecords: 3000, opportunitiesData: Array(1000).fill({ title: 'x', type: 'Award Notice' }) } : httpError(429))]]);
    const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config: apiCfg(), http }));
    assert.equal(out.complete, false);
    assert.match(out.warnings.join(), /quota exhausted/);

    const budget = await sam.fetch(ctxFor({ source: SOURCES.sam, config: apiCfg(), http: fakeHttp([[SAM, new BudgetExhaustedError()]]) }));
    assert.equal(budget.complete, false);
  });

  test('CSV path: streams Windows-1252, multi-line fields, filters, conditional GET', async () => {
    const csv = [
      'NoticeId,Title,Sol#,Department/Ind.Agency,Sub-Tier,Office,PostedDate,Type,SetASide,ResponseDeadLine,NaicsCode,ClassificationCode,PopCity,PopState,PopZip,PopCountry,Active,Link,Description',
      'abc1,"Wi-Fi survey \x96 Building 7",SOL-1,DEPT OF THE NAVY,NAVFAC,NAVFAC MIDLANT,2026-12-03 10:15:22.123-05,Solicitation,Total Small Business Set-Aside (FAR 19.5),2026-12-18T14:00:00-05:00,541519,,Norfolk,VA,23511,USA,Yes,https://sam.gov/workspace/contract/opp/abc1/view,"Line one ""quoted""',
      'second line of the description"',
      'abc2,Award to vendor,SOL-2,DEPT OF THE NAVY,,,2026-12-03,Award Notice,,,541519,,,,,USA,Yes,,',
      'abc3,Inactive cabling,SOL-3,GSA,,,2026-12-02,Solicitation,,,238210,,,,,USA,No,,',
      'abc4,Help desk staffing,SOL-4,VA,,,2026-12-02,Sources Sought,,,561320,DE01,Baltimore,MD,,USA,Yes,,',
      'abc5,Roof repair,SOL-5,GSA,,,2026-12-02,Solicitation,,,238160,Z2AA,,,,USA,Yes,,',
    ].join('\r\n');
    const bytes = Buffer.from(csv, 'latin1'); // \x96 is the cp1252 en dash byte
    const chunks = [bytes.subarray(0, 37), bytes.subarray(37, 301), bytes.subarray(301)];
    const http = fakeHttp([[(u) => u.startsWith('https://sam.gov/api/prod/fileextractservices/'), { status: 200, headers: { etag: '"v1"', 'last-modified': 'Fri, 04 Dec 2026 04:30:00 GMT' }, chunks }]]);
    const cfg = resolveSourceConfig(SOURCES.sam, {}, {}, sam); // no key → CSV
    const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config: cfg, http }));
    assert.equal(out.snapshot, true);
    assert.deepEqual(out.items.map((i) => i.externalId), ['abc1', 'abc4']);
    assert.deepEqual(out.cursor.csv, { etag: '"v1"', lastModified: 'Fri, 04 Dec 2026 04:30:00 GMT', day: '2026-12-04' });
    assert.equal(out.stats.csvRows, 5);
    const [a, b] = normalize(out.items, SOURCES.sam);
    assert.equal(a.title, 'Wi-Fi survey – Building 7');
    assert.equal(a.externalUrl, 'https://sam.gov/opp/abc1/view');
    assert.equal(a.postedAt, '2026-12-03T15:15:22.123Z');
    assert.match(a.summary, /Line one "quoted" second line/);
    assert.equal(a.poster.name, 'DEPT OF THE NAVY');
    assert.equal(b.identifiers.psc, 'DE01');
    assert.equal(validateJob(a).ok, true);

    // Next run with the stored cursor sends validators; a 304 means "nothing changed".
    const http2 = fakeHttp([[() => true, { status: 304 }]]);
    const out2 = await sam.fetch(ctxFor({ source: SOURCES.sam, config: { ...cfg, mode: 'csv' }, http: http2, cursor: out.cursor }));
    assert.equal(out2.notModified, true);
    assert.equal(http2.streamHeaders[0]['if-none-match'], '"v1"');
    assert.equal(http2.streamHeaders[0]['if-modified-since'], 'Fri, 04 Dec 2026 04:30:00 GMT');
  });

  test('mode selection and skip rules', () => {
    const now = new Date('2026-12-04T12:00:00Z');
    assert.equal(pickMode({ mode: 'auto', apiKey: 'k' }, {}, now), 'csv', 'first run of the UTC day pulls the CSV');
    assert.equal(pickMode({ mode: 'auto', apiKey: 'k' }, { csv: { day: '2026-12-04' } }, now), 'api');
    assert.equal(pickMode({ mode: 'auto', apiKey: '' }, { csv: { day: '2026-12-04' } }, now), 'csv');
    assert.equal(sam.missingConfig(resolveSourceConfig(SOURCES.sam, {}, {}, sam)), null, 'no key needed in auto mode');
    assert.match(sam.missingConfig(resolveSourceConfig(SOURCES.sam, {}, { SAM_MODE: 'api' }, sam)), /SAM_API_KEY/);
    assert.equal(samDate(new Date('2026-03-07T00:00:00Z')), '03/07/2026');
    assert.equal(samToIso('2026-12-03'), '2026-12-03T00:00:00.000Z');
  });

  test('key age: warn from day 75, critical from day 85 (SAM_API_KEY_ISSUED_AT)', async () => {
    const now = new Date('2026-12-04T12:00:00Z');
    const cfgAt = (issued) => resolveSourceConfig(SOURCES.sam, {}, { SAM_API_KEY: 'k', SAM_MODE: 'api', SAM_API_KEY_ISSUED_AT: issued }, sam);
    assert.equal(samKeyAge(resolveSourceConfig(SOURCES.sam, {}, { SAM_API_KEY: 'k' }, sam), now), null, 'no issue date → no check');
    assert.equal(samKeyAge(cfgAt('2026-10-01'), now).level, 'ok'); // 64 days
    assert.equal(samKeyAge(cfgAt('2026-09-20'), now).level, 'warn'); // 75 days
    assert.equal(samKeyAge(cfgAt('2026-09-10'), now).level, 'critical'); // 85 days
    assert.equal(samKeyAge(cfgAt('not-a-date'), now).level, 'warn');

    const log = memoryLogger();
    const http = fakeHttp([[SAM, fixtureJson('sam-search.json')]]);
    const out = await sam.fetch({ ...ctxFor({ source: SOURCES.sam, config: cfgAt('2026-09-10'), http, now }), log });
    assert.match(out.warnings[0], /85 days old .*rotate/);
    assert.equal(out.stats.samKeyAgeDays, 85);
    const entry = log.lines.find((e) => e.samKeyAgeLevel === 'critical');
    assert.equal(entry?.level, 'error');
    assert.ok(!JSON.stringify(log.lines).includes('"k"'), 'key never logged');
  });

  test('CSV parser handles quotes, CRLF split across chunks and trailing rows', () => {
    const p = new CsvStreamParser();
    const rows = [...p.push('a,"b\r'), ...p.push('\nc",d\r'), ...p.push('\ne,"f""g"'), ...p.end()];
    assert.deepEqual(rows, [['a', 'b\r\nc', 'd'], ['e', 'f"g']]);
    assert.deepEqual(parseCsvText('x,,"",y\n'), [['x', '', '', 'y']]);
  });
});

describe('greenhouse connector', () => {
  test('fetches each board, decodes escaped HTML, maps fields', async () => {
    const config = resolveSourceConfig(SOURCES.greenhouse, {}, { GREENHOUSE_BOARDS: 'acmemsp, gone-board, bad/slug' }, greenhouse);
    const http = fakeHttp([
      [(u) => u.includes('/boards/acmemsp/jobs?content=true'), fixtureJson('greenhouse-board.json')],
      [(u) => u.includes('/boards/gone-board/'), httpError(404)],
    ]);
    const out = await greenhouse.fetch(ctxFor({ source: SOURCES.greenhouse, config, http }));
    assert.equal(http.urls.length, 2, 'invalid slug is never requested');
    assert.equal(out.complete, true, '404 board counts as empty, not as a failure');
    assert.equal(out.items.length, 2);
    const job = createJob(out.items[0], SOURCES.greenhouse);
    assert.equal(job.externalId, 'acmemsp-4012345001');
    assert.equal(job.poster.name, 'Acme MSP');
    assert.equal(job.location.city, 'Richmond');
    assert.equal(job.location.state, 'VA');
    assert.doesNotMatch(job.summary, /<|&lt;/);
    assert.match(job.summary, /Cat6/);
    assert.equal(job.pay.min, 32);
    assert.equal(job.pay.period, 'hour');
    assert.equal(validateJob(job).ok, true);
  });

  test('network error marks the run incomplete', async () => {
    const config = resolveSourceConfig(SOURCES.greenhouse, {}, { GREENHOUSE_BOARDS: 'acmemsp' }, greenhouse);
    const out = await greenhouse.fetch(ctxFor({ source: SOURCES.greenhouse, config, http: fakeHttp([[() => true, httpError(502)]]) }));
    assert.equal(out.complete, false);
  });
});

describe('lever connector', () => {
  test('maps postings incl. salary range, commitment and requirements', async () => {
    const config = resolveSourceConfig(SOURCES.lever, {}, { LEVER_COMPANIES: 'fieldco,eu:euco' }, lever);
    const http = fakeHttp([
      [(u) => u === 'https://api.lever.co/v0/postings/fieldco?mode=json', fixtureJson('lever-postings.json')],
      [(u) => u === 'https://api.eu.lever.co/v0/postings/euco?mode=json', []],
    ]);
    const out = await lever.fetch(ctxFor({ source: SOURCES.lever, config, http }));
    assert.equal(out.items.length, 1);
    const job = createJob(out.items[0], SOURCES.lever);
    assert.equal(job.kind, 'contract');
    assert.equal(job.workType, 'onsite');
    assert.deepEqual([job.pay.min, job.pay.max, job.pay.period, job.pay.type], [28, 34, 'hour', 'range']);
    assert.deepEqual(job.requirements, ['2+ years deskside support', "Valid driver's license"]);
    assert.equal(job.location.state, 'MD');
    assert.equal(job.externalUrl, 'https://jobs.lever.co/fieldco/5f3e1c2a-1111-4c3b-9a7e-0123456789ab');
    assert.equal(job.postedAt, new Date(1764500000000).toISOString());
    assert.equal(validateJob(job).ok, true);
    assert.deepEqual(parseLeverCompany('eu:x'), { region: 'eu', company: 'x' });
  });
});

describe('adzuna connector', () => {
  test('requests every query × location, keeps redirect_url, ignores predicted salary', async () => {
    const config = resolveSourceConfig(SOURCES.adzuna, {}, { ADZUNA_APP_ID: 'id1', ADZUNA_APP_KEY: 'key1' }, adzuna);
    const http = fakeHttp([[(u) => u.startsWith('https://api.adzuna.com/v1/api/jobs/us/search/1'), fixtureJson('adzuna-search.json')]]);
    const out = await adzuna.fetch(ctxFor({ source: SOURCES.adzuna, config, http }));
    const url = new URL(http.urls[0]);
    assert.equal(url.searchParams.get('app_id'), 'id1');
    assert.equal(url.searchParams.get('what'), 'field technician');
    assert.equal(url.searchParams.get('where'), 'Virginia');
    const [a, b] = normalize(out.items, SOURCES.adzuna);
    assert.equal(a.title, 'Field Technician - Low Voltage');
    assert.equal(a.externalUrl, 'https://www.adzuna.com/land/ad/4950001234?se=abc&utm_medium=api');
    assert.equal(a.kind, 'contract');
    assert.deepEqual([a.location.city, a.location.state], ['Norfolk', 'VA']);
    assert.equal(a.pay.period, 'hour');
    assert.equal(mapAdzunaResult(fixtureJson('adzuna-search.json').results[1]).pay, undefined);
    assert.equal(b.kind, 'job');
    assert.equal(validateJob(a).ok, true);
  });

  test('skips without credentials', () => {
    assert.match(adzuna.missingConfig(resolveSourceConfig(SOURCES.adzuna, {}, {}, adzuna)), /ADZUNA_APP_ID and ADZUNA_APP_KEY/);
  });
});

describe('rss connector', () => {
  test('parses RSS 2.0 + Atom feeds, applies per-feed title filter', async () => {
    const config = resolveSourceConfig(SOURCES.rss, { sources: { 'rss-feeds': { feeds: [
      { url: 'https://example.gov/bids.rss', name: 'City of Example', kind: 'bid', titleFilter: 'cabling|network|wi-?fi' },
      { url: 'https://jobs.example.org/feed.atom' },
      { url: 'http://insecure.example.com/feed' },
    ] } } }, {}, rss);
    const http = fakeHttp([
      [(u) => u === 'https://example.gov/bids.rss', fixtureText('rss2.xml')],
      [(u) => u === 'https://jobs.example.org/feed.atom', fixtureText('atom.xml')],
    ]);
    const out = await rss.fetch(ctxFor({ source: SOURCES.rss, config, http }));
    assert.equal(http.urls.length, 2, 'http:// feeds are never fetched');
    assert.equal(out.items.length, 2);
    const [bid, dc] = normalize(out.items, SOURCES.rss);
    assert.equal(bid.title, 'RFP 2026-14: Structured Cabling & Wi-Fi Upgrade');
    assert.equal(bid.kind, 'bid');
    assert.equal(bid.sourceName, 'City of Example (feed)');
    assert.equal(bid.location.state, 'VA');
    assert.doesNotMatch(bid.summary, /etc\/passwd|<b>/);
    assert.equal(dc.title, 'Smart Hands Technician – Data Center');
    assert.equal(dc.externalUrl, 'https://jobs.example.org/jobs/77');
    assert.equal(dc.pay.min, 40);
    assert.equal(validateJob(bid).ok, true);
    assert.equal(validateJob(dc).ok, true);
  });

  test('env feed syntax name|url|kind', () => {
    assert.deepEqual(normalizeFeeds('Board|https://a.example/f.xml|bid\nhttps://b.example/x.rss'), [
      { name: 'Board', url: 'https://a.example/f.xml', kind: 'bid', titleFilter: null },
      { url: 'https://b.example/x.rss', name: null, kind: null, titleFilter: null },
    ]);
  });
});
