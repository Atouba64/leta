import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import zlib from 'node:zlib';
import { assertSafeUrl, expandIpv6, isPublicAddress, safeFetch, SafeFetchError } from '../src/net/safe-fetch.js';

describe('address classification', () => {
  const blocked = [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.10', '168.63.129.16',
    '::', '::1', 'fe80::1', 'fc00::1', 'fd00:ec2::254', 'ff02::1', 'fec0::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::127.0.0.1', '64:ff9b::a9fe:a9fe',
    '2002:7f00:1::', '2001:0:4136:e378:8000:63bf:3fff:fdd2', 'not-an-ip',
  ];
  const allowed = ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '::ffff:8.8.8.8', '64:ff9b::808:808'];
  for (const ip of blocked) test(`blocks ${ip}`, () => assert.equal(isPublicAddress(ip), false));
  for (const ip of allowed) test(`allows ${ip}`, () => assert.equal(isPublicAddress(ip), true));

  test('expandIpv6', () => {
    assert.deepEqual(expandIpv6('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(expandIpv6('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
  });
});

describe('URL validation (before any network I/O)', () => {
  const bad = [
    ['http://example.com/', 'protocol_not_allowed'],
    ['ftp://example.com/', 'protocol_not_allowed'],
    ['https://user:pw@example.com/', 'credentials_in_url'],
    ['https://example.com:8443/', 'port_not_allowed'],
    ['https://localhost/', 'blocked_host'],
    ['https://foo.localhost/', 'blocked_host'],
    ['https://metadata.google.internal/computeMetadata/v1/', 'blocked_host'],
    ['https://printer.local/', 'blocked_host'],
    ['https://intranet/', 'blocked_host'],
    ['https://127.0.0.1/', 'blocked_address'],
    ['https://2130706433/', 'blocked_address'],
    ['https://0x7f.0.0.1/', 'blocked_address'],
    ['https://[::1]/', 'blocked_address'],
    ['https://[::ffff:169.254.169.254]/', 'blocked_address'],
    ['https://169.254.169.254/latest/meta-data/', 'blocked_address'],
    ['not a url', 'invalid_url'],
  ];
  for (const [url, code] of bad) {
    test(`rejects ${url} (${code})`, () => assert.throws(() => assertSafeUrl(url), (e) => e instanceof SafeFetchError && e.code === code));
  }
  test('accepts a normal https URL', () => assert.equal(assertSafeUrl('https://example.com/jobs/1').hostname, 'example.com'));
});

describe('safeFetch against a local server (policy relaxed only for 127.0.0.1)', () => {
  let server;
  let base;
  const big = 'x'.repeat(64 * 1024);
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      switch (u.pathname) {
        case '/ok':
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          return res.end('<h1>héllo</h1>');
        case '/gzip':
          res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
          return res.end(zlib.gzipSync('<p>zipped</p>'));
        case '/bomb':
          res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
          return res.end(zlib.gzipSync(Buffer.alloc(5 * 1024 * 1024, 65)));
        case '/big':
          res.writeHead(200, { 'content-type': 'text/html' });
          return res.end(big);
        case '/json':
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end('{}');
        case '/redirect':
          res.writeHead(302, { location: '/ok' });
          return res.end();
        case '/to-metadata':
          res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
          return res.end();
        case '/to-internal-name':
          res.writeHead(301, { location: 'http://internal.corp.example/' });
          return res.end();
        case '/loop':
          res.writeHead(302, { location: '/loop' });
          return res.end();
        case '/slow':
          return setTimeout(() => {
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('late');
          }, 1500);
        default:
          res.writeHead(404);
          return res.end();
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());

  const opts = (extra = {}) => ({
    allowedProtocols: ['http:'],
    allowedPorts: [String(server.address().port)],
    addressPolicy: (ip) => ip === '127.0.0.1',
    // Any hostname resolves to 10.0.0.5 (private) to prove the lookup hook is enforced.
    lookupImpl: (host, o, cb) => cb(null, [{ address: '10.0.0.5', family: 4 }]),
    ...extra,
  });

  test('fetches html and decodes charset', async () => {
    const r = await safeFetch(`${base}/ok`, opts());
    assert.equal(r.status, 200);
    assert.equal(r.text, '<h1>héllo</h1>');
  });

  test('follows a same-host redirect and re-validates it', async () => {
    const r = await safeFetch(`${base}/redirect`, opts());
    assert.equal(r.redirects, 1);
    assert.ok(r.url.endsWith('/ok'));
  });

  test('blocks redirects to metadata IPs and to names that resolve privately', async () => {
    await assert.rejects(safeFetch(`${base}/to-metadata`, opts({ allowedPorts: [String(server.address().port), ''] })), (e) => e.code === 'blocked_address');
    await assert.rejects(safeFetch(`${base}/to-internal-name`, opts({ allowedPorts: [String(server.address().port), ''] })), (e) => e.code === 'blocked_address');
  });

  test('caps redirects, size (also after decompression), content-type and time', async () => {
    await assert.rejects(safeFetch(`${base}/loop`, opts()), (e) => e.code === 'too_many_redirects');
    await assert.rejects(safeFetch(`${base}/big`, opts({ maxBytes: 1024 })), (e) => e.code === 'too_large');
    await assert.rejects(safeFetch(`${base}/bomb`, opts({ maxBytes: 1024 * 1024 })), (e) => e.code === 'too_large');
    await assert.rejects(safeFetch(`${base}/json`, opts()), (e) => e.code === 'unsupported_content_type');
    await assert.rejects(safeFetch(`${base}/slow`, opts({ timeoutMs: 300 })), (e) => e.code === 'timeout');
  });

  test('decompresses gzip', async () => {
    assert.equal((await safeFetch(`${base}/gzip`, opts())).text, '<p>zipped</p>');
  });

  test('default policy refuses loopback outright', async () => {
    await assert.rejects(safeFetch(`${base}/ok`, { allowedProtocols: ['http:'], allowedPorts: [String(server.address().port)] }), (e) => e.code === 'blocked_address');
  });
});
