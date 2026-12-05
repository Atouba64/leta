import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cachedProvider, createTokenProvider, IAM_CREDENTIALS_URL, STS_URL } from '../src/auth/tokens.js';
import { loadConfig } from '../src/config.js';

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('token providers', () => {
  test('azure-wif: MI token → STS exchange → generateAccessToken, cached until near expiry', async () => {
    const calls = [];
    let clock = Date.parse('2026-12-01T00:00:00Z');
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith('http://localhost:42356/msi/token')) return jsonRes({ access_token: 'azure-jwt', expires_on: '1999999999' });
      if (url === STS_URL) return jsonRes({ access_token: 'federated', expires_in: 3600, token_type: 'Bearer' });
      if (String(url).startsWith(IAM_CREDENTIALS_URL)) return jsonRes({ accessToken: 'sa-token', expireTime: new Date(clock + 3600_000).toISOString() });
      return jsonRes({}, 404);
    };
    const config = loadConfig({
      GCP_AUTH_MODE: 'azure-wif',
      IDENTITY_ENDPOINT: 'http://localhost:42356/msi/token',
      IDENTITY_HEADER: 'secret-header',
      AZURE_CLIENT_ID: '00000000-1111-2222-3333-444444444444',
      AZURE_FEDERATION_AUDIENCE: 'api://abc',
      GCP_WIF_AUDIENCE: '//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/azure-lab/providers/aca',
      GCP_SERVICE_ACCOUNT: 'agg@lab.iam.gserviceaccount.com',
    });
    const provider = createTokenProvider(config.auth, { fetchImpl, now: () => clock });
    assert.equal(provider.name, 'azure-wif');
    assert.equal(await provider.getToken(), 'sa-token');

    const mi = new URL(calls[0].url);
    assert.equal(mi.searchParams.get('api-version'), '2019-08-01');
    assert.equal(mi.searchParams.get('resource'), 'api://abc');
    assert.equal(mi.searchParams.get('client_id'), '00000000-1111-2222-3333-444444444444');
    assert.equal(calls[0].init.headers['X-IDENTITY-HEADER'], 'secret-header');

    const sts = new URLSearchParams(calls[1].init.body);
    assert.equal(sts.get('grant_type'), 'urn:ietf:params:oauth:grant-type:token-exchange');
    assert.equal(sts.get('subject_token'), 'azure-jwt');
    assert.equal(sts.get('subject_token_type'), 'urn:ietf:params:oauth:token-type:jwt');
    assert.equal(sts.get('audience'), config.auth.wifAudience);

    assert.ok(calls[2].url.endsWith('/projects/-/serviceAccounts/agg%40lab.iam.gserviceaccount.com:generateAccessToken'));
    assert.equal(calls[2].init.headers.authorization, 'Bearer federated');
    assert.deepEqual(JSON.parse(calls[2].init.body).scope, ['https://www.googleapis.com/auth/datastore']);

    // Cached: no new calls until 5 min before expiry.
    clock += 50 * 60_000;
    await provider.getToken();
    assert.equal(calls.length, 3);
    clock += 6 * 60_000;
    await provider.getToken();
    assert.equal(calls.length, 6);
  });

  test('azure-wif reports which step failed', async () => {
    const fetchImpl = async (url) => (String(url) === STS_URL ? jsonRes({ error: 'invalid_grant' }, 400) : jsonRes({ access_token: 'azure-jwt' }));
    const provider = createTokenProvider(loadConfig({
      GCP_AUTH_MODE: 'aca-wif', IDENTITY_ENDPOINT: 'http://x/msi', IDENTITY_HEADER: 'h', AZURE_FEDERATION_AUDIENCE: 'api://a', GCP_WIF_AUDIENCE: '//iam/x', GCP_SERVICE_ACCOUNT: 'sa@x',
    }).auth, { fetchImpl });
    await assert.rejects(provider.getToken(), /STS token exchange failed/);
  });

  test('azure-wif requires its env vars', () => {
    assert.throws(() => createTokenProvider(loadConfig({ GCP_AUTH_MODE: 'azure-wif' }).auth), /missing IDENTITY_ENDPOINT/);
  });

  test('metadata provider sends Metadata-Flavor and caches', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonRes({ access_token: 'meta-token', expires_in: 3599 });
    };
    const p = createTokenProvider(loadConfig({ GCP_AUTH_MODE: 'metadata' }).auth, { fetchImpl });
    assert.equal(await p.getToken(), 'meta-token');
    assert.equal(await p.getToken(), 'meta-token');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /^http:\/\/metadata\.google\.internal\/computeMetadata\/v1\/instance\/service-accounts\/default\/token\?scopes=/);
    assert.equal(calls[0].init.headers['Metadata-Flavor'], 'Google');
  });

  test('auto mode selection', () => {
    assert.equal(createTokenProvider(loadConfig({}).auth, { emulatorHost: 'localhost:8080' }).name, 'none');
    assert.equal(createTokenProvider(loadConfig({ GOOGLE_OAUTH_ACCESS_TOKEN: 'ya29.x' }).auth).name, 'adc-token');
    assert.equal(createTokenProvider(loadConfig({ K_SERVICE: 'leta-aggregator-api' }).auth).name, 'metadata');
    assert.equal(createTokenProvider(loadConfig({ CLOUD_RUN_JOB: 'leta-aggregator-ingest' }).auth).name, 'metadata');
    assert.equal(createTokenProvider(loadConfig({}).auth).name, 'unconfigured');
    assert.throws(() => loadConfig({ GCP_AUTH_MODE: 'bogus' }), /GCP_AUTH_MODE/);
  });

  test('cachedProvider de-duplicates concurrent refreshes', async () => {
    let n = 0;
    const p = cachedProvider('t', async () => {
      n += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { token: `t${n}`, expiresAt: Date.now() + 3600_000 };
    });
    const [a, b] = await Promise.all([p.getToken(), p.getToken()]);
    assert.equal(a, 't1');
    assert.equal(b, 't1');
    assert.equal(n, 1);
  });
});
