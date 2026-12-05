/**
 * Google access-token providers, selected by GCP_AUTH_MODE.
 *
 *   metadata   (PRODUCTION) Cloud Run / GKE / GCE metadata server → token for the
 *              attached service account. Native ADC: no keys, no federation hop.
 *   azure-wif  (AZURE LAB) Azure Container Apps managed identity → Google STS token
 *              exchange (Workload Identity Federation) → service-account impersonation.
 *              GCP's WIF client libraries only know Azure *VM* IMDS; Container Apps exposes
 *              IDENTITY_ENDPOINT/IDENTITY_HEADER instead, so this is the "custom token
 *              supplier" the GCP docs tell you to write.
 *   adc-token  GOOGLE_OAUTH_ACCESS_TOKEN (e.g. `gcloud auth print-access-token`) for local dev.
 *   none       Firestore emulator (no auth).
 *   auto       emulator → none; GOOGLE_OAUTH_ACCESS_TOKEN → adc-token; IDENTITY_ENDPOINT +
 *              GCP_WIF_AUDIENCE → azure-wif; K_SERVICE/CLOUD_RUN_JOB → metadata; else unconfigured.
 *
 * Every provider caches its token until shortly before expiry and de-duplicates concurrent
 * refreshes (single in-flight promise).
 */
import { fetchJson } from '../util/http.js';

export const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
export const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
export const STS_URL = 'https://sts.googleapis.com/v1/token';
export const IAM_CREDENTIALS_URL = 'https://iamcredentials.googleapis.com/v1';

export class TokenError extends Error {
  constructor(message, { provider = '', cause } = {}) {
    super(message, { cause });
    this.name = 'TokenError';
    this.provider = provider;
  }
}

/**
 * Wrap a `fetchToken(): Promise<{ token, expiresAt }>` with caching.
 * Tokens are refreshed `refreshSkewMs` before expiry (default 5 min).
 */
export function cachedProvider(name, fetchToken, { refreshSkewMs = 5 * 60_000, now = Date.now } = {}) {
  let cached = null;
  let inflight = null;
  return {
    name,
    async getToken() {
      if (cached && cached.expiresAt - refreshSkewMs > now()) return cached.token;
      if (!inflight) {
        inflight = (async () => {
          try {
            const t = await fetchToken();
            if (!t?.token) throw new TokenError(`${name}: empty token`, { provider: name });
            cached = { token: t.token, expiresAt: t.expiresAt ?? now() + 55 * 60_000 };
            return cached.token;
          } finally {
            inflight = null;
          }
        })();
      }
      return inflight;
    },
    /** Drop the cached token (e.g. after a 401). */
    invalidate() {
      cached = null;
    },
  };
}

export function noneProvider() {
  return { name: 'none', async getToken() { return null; }, invalidate() {} };
}

export function unconfiguredProvider() {
  return {
    name: 'unconfigured',
    async getToken() {
      throw new TokenError('No Google credentials configured. Set GCP_AUTH_MODE (metadata | azure-wif | adc-token | none) — see services/aggregator/README.md', { provider: 'unconfigured' });
    },
    invalidate() {},
  };
}

/** Static token from GOOGLE_OAUTH_ACCESS_TOKEN (local dev; ~1h lifetime, not refreshable). */
export function adcTokenProvider(token) {
  return { name: 'adc-token', async getToken() { return token; }, invalidate() {} };
}

/** GCE/Cloud Run/GKE metadata server. */
export function metadataProvider({ host = 'metadata.google.internal', scopes = [FIRESTORE_SCOPE, CLOUD_PLATFORM_SCOPE], fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  return cachedProvider('metadata', async () => {
    const url = `http://${host}/computeMetadata/v1/instance/service-accounts/default/token?scopes=${encodeURIComponent(scopes.join(','))}`;
    try {
      const { json } = await fetchJson(url, { headers: { 'Metadata-Flavor': 'Google' }, timeoutMs: 5000, retries: 2, fetchImpl });
      return { token: json.access_token, expiresAt: now() + Number(json.expires_in || 3600) * 1000 };
    } catch (err) {
      throw new TokenError(`metadata server token request failed: ${err.message}`, { provider: 'metadata', cause: err });
    }
  }, { now });
}

/**
 * Azure Container Apps managed identity → GCP WIF → SA impersonation.
 *
 * 1. GET  $IDENTITY_ENDPOINT?api-version=2019-08-01&resource=<audience>&client_id=<UAMI>
 *         header X-IDENTITY-HEADER: $IDENTITY_HEADER  → Entra v1 access token (JWT,
 *         iss=https://sts.windows.net/<tenant>/, aud=<audience>, oid/sub=<MI principal id>)
 * 2. POST https://sts.googleapis.com/v1/token (RFC 8693 token exchange) → federated token
 * 3. POST iamcredentials …/serviceAccounts/<sa>:generateAccessToken → SA access token
 */
export function azureWifProvider({
  identityEndpoint,
  identityHeader,
  azureClientId = '',
  azureAudience,
  wifAudience,
  serviceAccount,
  scopes = [FIRESTORE_SCOPE],
  lifetimeSeconds = 3600,
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) {
  const missing = Object.entries({ IDENTITY_ENDPOINT: identityEndpoint, IDENTITY_HEADER: identityHeader, AZURE_FEDERATION_AUDIENCE: azureAudience, GCP_WIF_AUDIENCE: wifAudience, GCP_SERVICE_ACCOUNT: serviceAccount })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) throw new TokenError(`azure-wif: missing ${missing.join(', ')}`, { provider: 'azure-wif' });

  return cachedProvider('azure-wif', async () => {
    // 1. Azure managed identity token.
    const miUrl = new URL(identityEndpoint);
    miUrl.searchParams.set('api-version', '2019-08-01');
    miUrl.searchParams.set('resource', azureAudience);
    if (azureClientId) miUrl.searchParams.set('client_id', azureClientId);
    let azureToken;
    try {
      const { json } = await fetchJson(miUrl.toString(), { headers: { 'X-IDENTITY-HEADER': identityHeader }, timeoutMs: 8000, retries: 2, fetchImpl });
      azureToken = json.access_token;
    } catch (err) {
      throw new TokenError(`azure-wif: managed identity token request failed: ${err.message}`, { provider: 'azure-wif', cause: err });
    }
    if (!azureToken) throw new TokenError('azure-wif: managed identity returned no access_token', { provider: 'azure-wif' });

    // 2. Google STS token exchange.
    let federated;
    try {
      const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        audience: wifAudience,
        scope: CLOUD_PLATFORM_SCOPE,
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token: azureToken,
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      });
      const { json } = await fetchJson(STS_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(), timeoutMs: 8000, retries: 2, fetchImpl });
      federated = json.access_token;
    } catch (err) {
      throw new TokenError(`azure-wif: STS token exchange failed (check pool/provider audience, issuer and attribute condition): ${err.message}`, { provider: 'azure-wif', cause: err });
    }

    // 3. Impersonate the service account.
    try {
      const url = `${IAM_CREDENTIALS_URL}/projects/-/serviceAccounts/${encodeURIComponent(serviceAccount)}:generateAccessToken`;
      const { json } = await fetchJson(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${federated}`, 'content-type': 'application/json' },
        body: JSON.stringify({ scope: scopes, lifetime: `${lifetimeSeconds}s` }),
        timeoutMs: 8000,
        retries: 2,
        fetchImpl,
      });
      const expiresAt = Date.parse(json.expireTime);
      return { token: json.accessToken, expiresAt: Number.isFinite(expiresAt) ? expiresAt : now() + lifetimeSeconds * 1000 };
    } catch (err) {
      throw new TokenError(`azure-wif: generateAccessToken failed (needs roles/iam.workloadIdentityUser on ${serviceAccount}): ${err.message}`, { provider: 'azure-wif', cause: err });
    }
  }, { now });
}

/** Pick a provider from config (see config.js `auth`). */
export function createTokenProvider(auth, { emulatorHost = '', fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let mode = auth.mode;
  if (mode === 'auto') {
    if (emulatorHost) mode = 'none';
    else if (auth.staticToken) mode = 'adc-token';
    else if (auth.identityEndpoint && auth.identityHeader && auth.wifAudience) mode = 'azure-wif';
    else if (auth.isCloudRun) mode = 'metadata';
    else return unconfiguredProvider();
  }
  switch (mode) {
    case 'none':
      return noneProvider();
    case 'adc-token':
      if (!auth.staticToken) throw new TokenError('adc-token: GOOGLE_OAUTH_ACCESS_TOKEN is empty', { provider: 'adc-token' });
      return adcTokenProvider(auth.staticToken);
    case 'metadata':
      return metadataProvider({ host: auth.metadataHost, fetchImpl, now });
    case 'azure-wif':
      return azureWifProvider({ ...auth, fetchImpl, now });
    default:
      throw new TokenError(`unknown auth mode ${mode}`);
  }
}
