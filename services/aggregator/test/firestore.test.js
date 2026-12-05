import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { FirestoreClient, FirestoreError } from '../src/firestore/client.js';
import { decodeFields, decodeValue, encodeFields, encodeValue, fieldPath } from '../src/firestore/value.js';
import { createFakeFirestore } from './helpers/fake-firestore.js';

describe('Firestore Value encoding', () => {
  test('encodes scalars, dates, bytes, arrays and maps', () => {
    assert.deepEqual(encodeValue(null), { nullValue: null });
    assert.deepEqual(encodeValue(true), { booleanValue: true });
    assert.deepEqual(encodeValue(42), { integerValue: '42' });
    assert.deepEqual(encodeValue(4.5), { doubleValue: 4.5 });
    assert.deepEqual(encodeValue(Number.NaN), { nullValue: null });
    assert.deepEqual(encodeValue(2n ** 60n), { integerValue: String(2n ** 60n) });
    assert.deepEqual(encodeValue('x'), { stringValue: 'x' });
    assert.deepEqual(encodeValue(new Date('2026-01-02T03:04:05Z')), { timestampValue: '2026-01-02T03:04:05.000Z' });
    assert.deepEqual(encodeValue(Buffer.from('hi')), { bytesValue: 'aGk=' });
    assert.deepEqual(encodeValue([1, 'a', null]), { arrayValue: { values: [{ integerValue: '1' }, { stringValue: 'a' }, { nullValue: null }] } });
    assert.deepEqual(encodeFields({ a: { b: 1 }, skip: undefined }), { a: { mapValue: { fields: { b: { integerValue: '1' } } } } });
  });

  test('rejects nested arrays', () => {
    assert.throws(() => encodeValue([[1]]), /nested arrays/);
  });

  test('round-trips a job-shaped object', () => {
    const job = { title: 'Tech', pay: { min: 45, max: null, period: 'hour' }, skills: ['networking'], location: { lat: 37.4, remote: false }, n: 0 };
    assert.deepEqual(decodeFields(encodeFields(job)), job);
  });

  test('decodes timestamps to ISO strings and large integers to strings', () => {
    assert.equal(decodeValue({ timestampValue: '2026-01-02T03:04:05.123456Z' }), '2026-01-02T03:04:05.123Z');
    assert.equal(decodeValue({ integerValue: '9007199254740993' }), '9007199254740993');
    assert.deepEqual(decodeValue({ geoPointValue: { latitude: 1 } }), { latitude: 1, longitude: 0 });
  });

  test('fieldPath quotes non-identifier segments', () => {
    assert.equal(fieldPath('jobs', 'sam-gov__ABC.1'), 'jobs.`sam-gov__ABC.1`');
    assert.equal(fieldPath('a_b', 'c'), 'a_b.c');
    assert.equal(fieldPath('we`ird'), '`we\\`ird`');
  });
});

describe('FirestoreClient', () => {
  const make = (fake, extra = {}) => new FirestoreClient({ projectId: 'test-project', emulatorHost: 'localhost:8080', fetchImpl: fake.fetch, ...extra });

  test('emulator mode: plain http + "Bearer owner"', async () => {
    const fake = createFakeFirestore();
    const fs = make(fake);
    assert.equal(await fs.getDoc('config/aggregator'), null);
    assert.match(fake.calls[0].url, /^http:\/\/localhost:8080\/v1\/projects\/test-project\/databases\/\(default\)\/documents\/config\/aggregator$/);
    assert.equal(fake.calls[0].headers.authorization, 'Bearer owner');
  });

  test('production mode: https + token from provider; fails clearly without a token', async () => {
    const fake = createFakeFirestore();
    const fs = new FirestoreClient({ projectId: 'test-project', fetchImpl: fake.fetch, tokenProvider: { getToken: async () => 'tok123' } });
    await fs.getDoc('a/b');
    assert.match(fake.calls[0].url, /^https:\/\/firestore\.googleapis\.com\/v1\//);
    assert.equal(fake.calls[0].headers.authorization, 'Bearer tok123');
    const noTok = new FirestoreClient({ projectId: 'p', fetchImpl: fake.fetch, tokenProvider: { getToken: async () => null } });
    await assert.rejects(noTok.getDoc('a/b'), FirestoreError);
  });

  test('commit + get + batchGet + masks + transforms', async () => {
    const fake = createFakeFirestore();
    const fs = make(fake);
    await fs.commit([fs.setWrite('jobs/a', { title: 'A', featured: true, n: 1 })]);
    await fs.commit([
      fs.setWrite('jobs/a', { title: 'A2' }, { merge: true, transforms: [FirestoreClient.increment('n', 2), FirestoreClient.serverTimestamp('touchedAt')] }),
      fs.setWrite('jobs/b', { title: 'B' }),
    ]);
    const a = await fs.getDoc('jobs/a');
    assert.equal(a.data.title, 'A2');
    assert.equal(a.data.featured, true, 'merge keeps fields outside the mask');
    assert.equal(a.data.n, 3);
    assert.match(a.data.touchedAt, /^\d{4}-\d\d-\d\dT/);
    const got = await fs.batchGet(['jobs/a', 'jobs/b', 'jobs/missing']);
    assert.equal(got.get('jobs/b').data.title, 'B');
    assert.equal(got.get('jobs/missing'), null);
    assert.equal(fs.stats.writes, 3);
    assert.equal(fs.stats.reads, 4);
  });

  test('commitChunked reports committed indexes and per-chunk errors', async () => {
    const fake = createFakeFirestore();
    const fs = make(fake);
    const writes = Array.from({ length: 5 }, (_, i) => fs.setWrite(`c/d${i}`, { i }));
    fake.failNextCommits(1);
    const { committed, errors } = await fs.commitChunked(writes, { chunkSize: 2 });
    assert.deepEqual(committed, [2, 3, 4]);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /injected failure/);
    assert.deepEqual(fake.paths('c/'), ['c/d2', 'c/d3', 'c/d4']);
  });

  test('runQuery: collection group with filter and cursor paging', async () => {
    const fake = createFakeFirestore();
    const fs = make(fake);
    for (let i = 0; i < 7; i += 1) fake.set(`users/u${i}/alerts/a${i}`, { active: i % 2 === 0, name: `n${i}` });
    fake.set('alerts/top', { active: true });
    fake.set('users/u9/other/x', { active: true });
    const docs = await fs.runQuery({ collectionId: 'alerts', allDescendants: true, where: [['active', '==', true]], pageSize: 2 });
    assert.deepEqual(docs.map((d) => d.path), ['alerts/top', 'users/u0/alerts/a0', 'users/u2/alerts/a2', 'users/u4/alerts/a4', 'users/u6/alerts/a6']);
    const q = fake.calls.filter((c) => c.url.endsWith(':runQuery'));
    assert.equal(q.length, 3, 'paged 2+2+1');
    assert.equal(q[0].body.structuredQuery.from[0].allDescendants, true);
    assert.ok(q[1].body.structuredQuery.startAt.values[0].referenceValue.endsWith('users/u0/alerts/a0'));
  });

  test('retries 503 then succeeds; maps errors to FirestoreError', async () => {
    let n = 0;
    const flaky = async () => {
      n += 1;
      return n === 1 ? new Response('{"error":{"status":"UNAVAILABLE"}}', { status: 503 }) : new Response('{"name":"projects/p/databases/(default)/documents/a/b","fields":{}}', { status: 200 });
    };
    const fs = new FirestoreClient({ projectId: 'p', emulatorHost: 'x:1', fetchImpl: flaky });
    assert.ok(await fs.getDoc('a/b'));
    assert.equal(n, 2);
    const denied = new FirestoreClient({ projectId: 'p', emulatorHost: 'x:1', fetchImpl: async () => new Response('{"error":{"code":403,"status":"PERMISSION_DENIED","message":"Missing or insufficient permissions."}}', { status: 403 }) });
    await assert.rejects(denied.getDoc('a/b'), (e) => e instanceof FirestoreError && e.status === 403 && e.grpcStatus === 'PERMISSION_DENIED');
  });
});
