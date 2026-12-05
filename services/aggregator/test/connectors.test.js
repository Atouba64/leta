import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import adzuna, { mapAdzunaResult } from '../src/connectors/adzuna.js';
import { BudgetExhaustedError } from '../src/connectors/common.js';
import greenhouse from '../src/connectors/greenhouse.js';
import lever, { parseLeverCompany } from '../src/connectors/lever.js';
import rss, { normalizeFeeds } from '../src/connectors/rss.js';
import sam, { samDate } from '../src/connectors/sam.js';
import { createJob, validateJob } from '../src/core.js';
import { resolveSourceConfig } from '../src/ingest/config.js';
import { SOURCES, ctxFor, fakeHttp, fixtureJson, fixtureText, httpError } from './helpers/fixtures.js';

const normalize = (items, source) => items.map((i) => createJob(i, source));

describe('sam connector', () => {
  const config = resolveSourceConfig(SOURCES.sam, {}, { SAM_API_KEY: 'k-123' }, sam);

  test('builds the v2 search request and maps notices', async () => {
    const http = fakeHttp([[(u) => u.startsWith('https://api.sam.gov/opportunities/v2/search'), fixtureJson('sam-search.json')]]);
    const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config, http }));
    const url = new URL(http.urls[0]);
    assert.equal(url.searchParams.get('api_key'), 'k-123');
    assert.equal(url.searchParams.get('postedFrom'), '12/01/2026');
    assert.equal(url.searchParams.get('postedTo'), '12/04/2026');
    assert.equal(url.searchParams.get('ncode'), '238210');
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.deepEqual(url.searchParams.getAll('ptype'), ['o', 'k', 'p', 'r']);
    assert.equal(out.complete, true);
    // Award notice + archived notice are dropped.
    assert.deepEqual(out.items.map((i) => i.externalId), ['a1b2c3d4e5f60718293a4b5c6d7e8f90', 'd4']);

    const [job, job2] = normalize(out.items, SOURCES.sam);
    assert.equal(validateJob(job).ok, true, validateJob(job).errors.join());
    assert.equal(job.kind, 'bid');
    assert.equal(job.externalUrl, 'https://sam.gov/opp/a1b2c3d4e5f60718293a4b5c6d7e8f90/view');
    assert.equal(job.location.city, 'Lynchburg');
    assert.equal(job.location.state, 'VA');
    assert.equal(job.identifiers.solicitationNumber, 'W91ABC26Q0042');
    assert.deepEqual(job.identifiers.naics, ['238210']);
    assert.equal(job.identifiers.psc, 'N058');
    assert.equal(job.expiresAt, '2026-12-20T19:00:00.000Z');
    assert.equal(job.poster.name, 'DEPT OF DEFENSE');
    assert.match(job.summary, /Total Small Business/);
    assert.ok(job.skills.includes('cabling'));
    assert.equal(job2.location.state, 'MD');
  });

  test('skips without a key and is a non-snapshot source', () => {
    const noKey = resolveSourceConfig(SOURCES.sam, {}, {}, sam);
    assert.match(sam.missingConfig(noKey), /SAM_API_KEY/);
    assert.equal(sam.snapshot, false);
    assert.equal(samDate(new Date('2026-03-07T00:00:00Z')), '03/07/2026');
  });

  test('bad key on first request fails the source; budget exhaustion makes it partial', async () => {
    await assert.rejects(sam.fetch(ctxFor({ source: SOURCES.sam, config, http: fakeHttp([[() => true, httpError(403)]]) })), /403/);
    const budget = fakeHttp([[() => true, new BudgetExhaustedError()]]);
    const out = await sam.fetch(ctxFor({ source: SOURCES.sam, config, http: budget }));
    assert.equal(out.complete, false);
    assert.match(out.warnings[0], /budget/);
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
