import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AuthError } from '../src/auth/firebase-jwt.js';
import { loadConfig } from '../src/config.js';
import { clientIp } from '../src/api/app.js';
import { memoryLogger } from '../src/log.js';
import { buildServer } from '../src/server.js';

describe('HTTP API', () => {
  let srv;
  let base;
  let ctl;
  const log = memoryLogger();
  const imports = [];

  before(async () => {
    const config = loadConfig({ RATE_LIMIT_UID_PER_MIN: '2', RATE_LIMIT_IP_PER_MIN: '50' });
    const verifier = {
      async verify(token) {
        if (token === 'good') return { uid: 'user-1' };
        if (token.startsWith('good')) return { uid: `user-${token}` };
        throw new AuthError('bad signature');
      },
    };
    const importer = {
      async importUrl(url, ctx) {
        imports.push({ url, ctx });
        if (url === 'boom') throw new Error('kaboom');
        return { status: 200, body: { drafts: [{ title: 'Draft' }], warnings: [] } };
      },
    };
    ctl = buildServer({ config, log, telemetry: null, verifier, importer });
    srv = ctl.server;
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${srv.address().port}`;
  });
  after(() => srv.close());

  const post = (body, headers = {}) => fetch(`${base}/v1/import/url`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

  test('healthz / readyz with security headers', async () => {
    const r = await fetch(`${base}/healthz`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { status: 'ok' });
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.ok(r.headers.get('x-request-id'));
    assert.equal((await fetch(`${base}/readyz`)).status, 200);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/healthz`, { method: 'POST' })).status, 405);
  });

  test('CORS: allow-listed origins only', async () => {
    const ok = await fetch(`${base}/v1/import/url`, { method: 'OPTIONS', headers: { origin: 'https://leta.repair', 'access-control-request-method': 'POST' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://leta.repair');
    assert.match(ok.headers.get('access-control-allow-headers'), /authorization/);
    const bad = await fetch(`${base}/v1/import/url`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
    const local = await fetch(`${base}/healthz`, { headers: { origin: 'http://localhost:5173' } });
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  });

  test('auth: missing / invalid tokens → 401 with WWW-Authenticate', async () => {
    const r1 = await post({ url: 'https://x.example' });
    assert.equal(r1.status, 401);
    assert.equal(r1.headers.get('www-authenticate'), 'Bearer');
    const r2 = await post({ url: 'https://x.example' }, { authorization: 'Bearer forged' });
    assert.equal(r2.status, 401);
    assert.equal((await r2.json()).code, 'unauthenticated');
  });

  test('happy path passes url + uid to the importer', async () => {
    const r = await post({ url: 'https://careers.example.com/1' }, { authorization: 'Bearer good', 'x-request-id': 'req-abcdef12' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-request-id'), 'req-abcdef12');
    assert.equal((await r.json()).drafts.length, 1);
    assert.deepEqual(imports.at(-1), { url: 'https://careers.example.com/1', ctx: { uid: 'user-1' } });
    const line = log.lines.find((l) => l.message === 'http request' && l.requestId === 'req-abcdef12');
    assert.equal(line.status, 200);
    assert.match(line.uidHash, /^[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(log.lines).includes('Bearer good'), 'tokens are never logged');
  });

  test('content-type, body size and JSON validation', async () => {
    const auth = { authorization: 'Bearer good2' };
    assert.equal((await fetch(`${base}/v1/import/url`, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: 'x' })).status, 415);
    assert.equal((await post('{nope', auth)).status, 400);
  });

  test('per-uid rate limit → 429 with Retry-After', async () => {
    const auth = { authorization: 'Bearer good' };
    let last;
    for (let i = 0; i < 4; i += 1) last = await post({ url: 'https://a.example' }, auth);
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) >= 1);
  });

  test('importer exceptions → 500 without leaking details', async () => {
    const r = await post({ url: 'boom' }, { authorization: 'Bearer good3' });
    assert.equal(r.status, 500);
    const body = await r.json();
    assert.equal(body.code, 'internal');
    assert.doesNotMatch(JSON.stringify(body), /kaboom/);
  });

  test('readyz flips to 503 while shutting down', async () => {
    ctl.markShuttingDown();
    assert.equal((await fetch(`${base}/readyz`)).status, 503);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
  });

  test('clientIp honours TRUST_PROXY_HOPS from the right', () => {
    const req = { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, socket: { remoteAddress: '10.0.0.1' } };
    assert.equal(clientIp(req, 0), '10.0.0.1');
    assert.equal(clientIp(req, 1), '203.0.113.9');
    assert.equal(clientIp(req, 2), '6.6.6.6');
  });
});
