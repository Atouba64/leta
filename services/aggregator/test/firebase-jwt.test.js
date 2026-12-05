import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, test } from 'node:test';
import { AuthError, createFirebaseVerifier, parseMaxAge } from '../src/auth/firebase-jwt.js';

const PROJECT = 'leta-test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-1', alg: 'RS256', use: 'sig' };

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function makeToken({ header = {}, payload = {}, key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'RS256', kid: 'kid-1', typ: 'JWT', ...header });
  const p = b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'uid-123', iat: now - 10, exp: now + 3600, auth_time: now - 10, email: 'a@b.co', email_verified: true, ...payload });
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
  return `${h}.${p}.${s}`;
}

function jwksFetch(counter = { n: 0 }) {
  return async () => {
    counter.n += 1;
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=19302, must-revalidate, no-transform' } });
  };
}

describe('Firebase ID token verification', () => {
  test('accepts a valid token and caches the JWKs', async () => {
    const counter = { n: 0 };
    const v = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch(counter) });
    const r = await v.verify(makeToken());
    assert.equal(r.uid, 'uid-123');
    assert.equal(r.email, 'a@b.co');
    assert.equal(r.emailVerified, true);
    await v.verify(makeToken());
    assert.equal(counter.n, 1);
  });

  const cases = [
    ['wrong audience', { payload: { aud: 'other' } }, /wrong audience/],
    ['wrong issuer', { payload: { iss: 'https://securetoken.google.com/other' } }, /wrong issuer/],
    ['expired', { payload: { exp: Math.floor(Date.now() / 1000) - 120 } }, /expired/],
    ['issued in the future', { payload: { iat: Math.floor(Date.now() / 1000) + 600 } }, /future/],
    ['empty sub', { payload: { sub: '' } }, /invalid sub/],
    ['HS256 alg', { header: { alg: 'HS256' } }, /unexpected alg/],
    ['unknown kid', { header: { kid: 'nope' } }, /unknown kid/],
    ['signed by another key', { key: other.privateKey }, /bad signature/],
  ];
  for (const [name, opts, re] of cases) {
    test(`rejects ${name}`, async () => {
      const v = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch() });
      await assert.rejects(v.verify(makeToken(opts)), (e) => e instanceof AuthError && re.test(e.message));
    });
  }

  test('rejects alg none unless emulator mode is explicitly enabled', async () => {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'emu', iat: now, exp: now + 60 })}.`;
    const strict = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch() });
    await assert.rejects(strict.verify(unsigned), /unexpected alg/);
    const emu = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch(), allowEmulator: true });
    assert.equal((await emu.verify(unsigned)).uid, 'emu');
  });

  test('rejects malformed tokens', async () => {
    const v = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch() });
    await assert.rejects(v.verify('a.b'), AuthError);
    await assert.rejects(v.verify('x'.repeat(5000)), AuthError);
    await assert.rejects(v.verify('!!!.???.***'), AuthError);
  });

  test('unknown kid refetch is rate limited', async () => {
    const counter = { n: 0 };
    const v = createFirebaseVerifier({ projectId: PROJECT, fetchImpl: jwksFetch(counter) });
    await assert.rejects(v.verify(makeToken({ header: { kid: 'forged-1' } })));
    await assert.rejects(v.verify(makeToken({ header: { kid: 'forged-2' } })));
    await assert.rejects(v.verify(makeToken({ header: { kid: 'forged-3' } })));
    assert.ok(counter.n <= 2, `fetched JWKS ${counter.n} times`);
  });

  test('parseMaxAge', () => {
    assert.equal(parseMaxAge('public, max-age=19302, must-revalidate'), 19302);
    assert.equal(parseMaxAge(''), null);
  });
});
