import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { validateJob } from '../src/core.js';
import { extractJsonLd, extractMeta, findJobPostings } from '../src/importer/jsonld.js';
import { createUrlImporter, LOGIN_WALLED_MESSAGE, parseGreenhouseUrl, parseLeverUrl } from '../src/importer/url-import.js';
import { SafeFetchError } from '../src/net/safe-fetch.js';
import { silentLogger } from '../src/log.js';
import { fixtureJson, fixtureText } from './helpers/fixtures.js';

const WALLED = { id: 'fieldnation', hosts: ['fieldnation.com'], access: { listingsVisibility: 'login_required', integrationMode: 'launchpad_only' } };
const fixtureRegistry = {
  sourceForUrl: (u) => (new URL(u).hostname.replace(/^www\./, '').endsWith('fieldnation.com') ? WALLED : null),
  isLoginWalledUrl: (u) => new URL(u).hostname.replace(/^www\./, '').endsWith('fieldnation.com'),
};

function importer({ fetchImpl, safeFetchImpl } = {}) {
  const calls = { fetch: [], safe: [] };
  const imp = createUrlImporter({
    ...fixtureRegistry,
    log: silentLogger,
    fetchImpl: async (url, init) => {
      calls.fetch.push(String(url));
      return fetchImpl ? fetchImpl(url, init) : new Response('{}', { status: 404 });
    },
    safeFetchImpl: async (url) => {
      calls.safe.push(url);
      if (!safeFetchImpl) throw new Error('unexpected fetch');
      return safeFetchImpl(url);
    },
  });
  return { imp, calls };
}

describe('URL import', () => {
  test('login-walled platforms are refused WITHOUT any network request', async () => {
    const { imp, calls } = importer();
    const r = await imp.importUrl('https://app.fieldnation.com/workorders/12345', { uid: 'u1' });
    assert.equal(r.status, 422);
    assert.deepEqual(r.body, { code: 'login_walled', message: LOGIN_WALLED_MESSAGE, sourceId: 'fieldnation' });
    assert.equal(calls.fetch.length + calls.safe.length, 0);
  });

  test('input validation', async () => {
    const { imp } = importer();
    assert.equal((await imp.importUrl('', {})).status, 400);
    assert.equal((await imp.importUrl('javascript:alert(1)', {})).status, 400);
    assert.equal((await imp.importUrl('https://x.example/'.padEnd(3000, 'a'), {})).status, 400);
    assert.equal((await imp.importUrl('http://plain.example.com/job', {})).body.code, 'https_required');
  });

  test('Greenhouse job URLs use the public Job Board API', async () => {
    const gh = fixtureJson('greenhouse-board.json').jobs[0];
    const { imp, calls } = importer({ fetchImpl: async () => new Response(JSON.stringify(gh), { status: 200 }) });
    const r = await imp.importUrl('https://job-boards.greenhouse.io/acmemsp/jobs/4012345001?gh_src=x', { uid: 'u1' });
    assert.equal(r.status, 200);
    assert.equal(calls.fetch[0], 'https://boards-api.greenhouse.io/v1/boards/acmemsp/jobs/4012345001?pay_transparency=true');
    assert.equal(calls.safe.length, 0);
    const [d] = r.body.drafts;
    assert.equal(d.status, 'draft');
    assert.equal(d.sourceId, 'leta-client');
    assert.equal(d.clientId, 'u1');
    assert.equal(d.title, 'Field Service Technician - Smart Hands');
    assert.equal(d.import.originalUrl, gh.absolute_url);
    assert.match(d.id, /^leta-client__/);
  });

  test('Lever posting URLs use the public Postings API', async () => {
    const p = fixtureJson('lever-postings.json')[0];
    const { imp, calls } = importer({ fetchImpl: async () => new Response(JSON.stringify(p), { status: 200 }) });
    const r = await imp.importUrl(`https://jobs.lever.co/fieldco/${p.id}/apply`, { uid: 'u2' });
    assert.equal(r.status, 200);
    assert.equal(calls.fetch[0], `https://api.lever.co/v0/postings/fieldco/${p.id}?mode=json`);
    assert.equal(r.body.drafts[0].kind, 'contract');
  });

  test('generic pages: JSON-LD JobPosting → drafts via core jobPostingToInput', async () => {
    const { imp, calls } = importer({ safeFetchImpl: async (url) => ({ url, status: 200, contentType: 'text/html', text: fixtureText('jobposting.html') }) });
    const r = await imp.importUrl('https://careers.example.com/jobs/991', { uid: 'u3' });
    assert.equal(r.status, 200);
    assert.equal(calls.safe[0], 'https://careers.example.com/jobs/991');
    const [d] = r.body.drafts;
    assert.equal(d.title, 'POS Installation Technician');
    assert.equal(d.kind, 'contract');
    assert.deepEqual([d.location.city, d.location.state, d.location.zip], ['Roanoke', 'VA', '24011']);
    assert.deepEqual([d.pay.min, d.pay.max, d.pay.period], [30, 38, 'hour']);
    assert.equal(d.poster.name, 'Example Co');
    assert.match(d.description, /Install Verifone terminals/);
    assert.doesNotMatch(d.description, /&lt;|<p>/);
    assert.equal(d.import.originalExternalId, 'EX-991');
    assert.equal(validateJob(d).ok, true, validateJob(d).errors.join());
  });

  test('pages without JSON-LD fall back to a flagged title-only draft', async () => {
    const html = '<html><head><title>Network Tech Opening</title><meta name="description" content="Join us &amp; grow"></head></html>';
    const { imp } = importer({ safeFetchImpl: async (url) => ({ url, text: html }) });
    const r = await imp.importUrl('https://example.org/careers', { uid: 'u4' });
    assert.equal(r.body.drafts.length, 1);
    assert.equal(r.body.drafts[0].title, 'Network Tech Opening');
    assert.match(r.body.warnings[0], /No structured job data/);
  });

  test('SSRF errors map to safe client errors', async () => {
    const { imp } = importer({ safeFetchImpl: async () => { throw new SafeFetchError('x', 'blocked_address'); } });
    const r = await imp.importUrl('https://evil.example/', { uid: 'u5' });
    assert.deepEqual([r.status, r.body.code], [422, 'blocked_destination']);
  });

  test('URL parsers', () => {
    assert.deepEqual(parseGreenhouseUrl(new URL('https://boards.greenhouse.io/embed/job_app?for=acme&token=123')), { board: 'acme', id: '123' });
    assert.equal(parseGreenhouseUrl(new URL('https://boards.greenhouse.io/acme')), null);
    assert.equal(parseLeverUrl(new URL('https://jobs.lever.co/acme')), null);
    assert.equal(parseLeverUrl(new URL('https://jobs.eu.lever.co/acme/5f3e1c2a-1111-4c3b-9a7e-0123456789ab')).region, 'eu');
  });

  test('JSON-LD helpers tolerate junk and nesting', () => {
    const blocks = extractJsonLd('<script type="application/ld+json">{bad json</script><script type=application/ld+json>[{"@type":["Thing","JobPosting"],"title":"A"}]</script>');
    assert.equal(blocks.length, 1);
    assert.equal(findJobPostings(blocks).length, 1);
    assert.equal(findJobPostings({ mainEntity: { '@type': 'http://schema.org/JobPosting' } }).length, 1);
    assert.equal(extractMeta('<meta property="og:title" content="T &amp; U">').title, 'T & U');
  });
});
