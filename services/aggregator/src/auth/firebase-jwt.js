/**
 * Firebase ID token verification with node:crypto only (no firebase-admin).
 *
 * Follows https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
 *   header:  alg = RS256, kid ∈ Google's securetoken JWKs
 *   payload: iss = https://securetoken.google.com/<projectId>, aud = <projectId>,
 *            exp in the future, iat and auth_time in the past, sub non-empty (≤128 chars)
 * JWKs are cached for the Cache-Control max-age the endpoint returns; an unknown kid triggers
 * at most one refetch per minute (so forged kids cannot be used to hammer Google).
 */
import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import { fetchJson } from '../util/http.js';

export const SECURETOKEN_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export class AuthError extends Error {
  constructor(message, code = 'invalid_token') {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

function b64urlJson(part, what) {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new AuthError(`malformed token ${what}`);
  }
}

export function parseMaxAge(cacheControl) {
  const m = /max-age=(\d+)/i.exec(cacheControl || '');
  return m ? Number(m[1]) : null;
}

/**
 * @param {object} opts
 * @param {string} opts.projectId
 * @param {boolean} [opts.allowEmulator] accept unsigned (alg "none") Auth-emulator tokens
 */
export function createFirebaseVerifier({ projectId, fetchImpl = globalThis.fetch, now = Date.now, jwksUrl = SECURETOKEN_JWKS_URL, allowEmulator = false, clockSkewSec = 30 } = {}) {
  if (!projectId) throw new Error('createFirebaseVerifier: projectId is required');
  const issuer = `https://securetoken.google.com/${projectId}`;
  let keys = new Map();
  let expiresAt = 0;
  let lastForcedRefresh = 0;
  let inflight = null;

  async function refresh() {
    if (!inflight) {
      inflight = (async () => {
        try {
          const { json, headers } = await fetchJson(jwksUrl, { timeoutMs: 5000, retries: 2, fetchImpl });
          const next = new Map();
          for (const jwk of json?.keys || []) {
            if (jwk.kty !== 'RSA' || !jwk.kid) continue;
            next.set(jwk.kid, createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: 'jwk' }));
          }
          if (!next.size) throw new AuthError('no signing keys in JWKS response', 'jwks_unavailable');
          keys = next;
          const maxAge = parseMaxAge(headers?.get?.('cache-control'));
          expiresAt = now() + (maxAge ?? 3600) * 1000;
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  }

  async function keyFor(kid) {
    if (now() >= expiresAt || !keys.size) await refresh();
    if (!keys.has(kid) && now() - lastForcedRefresh > 60_000) {
      lastForcedRefresh = now();
      await refresh();
    }
    return keys.get(kid) || null;
  }

  return {
    /** Warm the JWKS cache (best effort). */
    async warm() {
      try {
        await refresh();
      } catch {
        /* first request will retry */
      }
    },

    /** @returns {Promise<{ uid: string, email: string|null, emailVerified: boolean, claims: object }>} */
    async verify(token) {
      if (typeof token !== 'string' || token.length > 4096) throw new AuthError('missing or oversized token', 'missing_token');
      const parts = token.split('.');
      if (parts.length !== 3) throw new AuthError('token must have three parts');
      const [h, p, s] = parts;
      const header = b64urlJson(h, 'header');
      const payload = b64urlJson(p, 'payload');

      if (header.alg === 'none' && allowEmulator) {
        // Firebase Auth emulator tokens are unsigned. Only reachable when explicitly enabled.
      } else {
        if (header.alg !== 'RS256') throw new AuthError('unexpected alg');
        if (!header.kid || typeof header.kid !== 'string') throw new AuthError('missing kid');
        const key = await keyFor(header.kid);
        if (!key) throw new AuthError('unknown kid');
        const ok = cryptoVerify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
        if (!ok) throw new AuthError('bad signature');
      }

      const t = Math.floor(now() / 1000);
      if (payload.iss !== issuer) throw new AuthError('wrong issuer');
      if (payload.aud !== projectId) throw new AuthError('wrong audience');
      if (typeof payload.exp !== 'number' || payload.exp + clockSkewSec <= t) throw new AuthError('token expired', 'token_expired');
      if (typeof payload.iat !== 'number' || payload.iat - clockSkewSec > t) throw new AuthError('token issued in the future');
      if (payload.auth_time != null && (typeof payload.auth_time !== 'number' || payload.auth_time - clockSkewSec > t)) throw new AuthError('auth_time in the future');
      if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) throw new AuthError('invalid sub');

      return { uid: payload.sub, email: payload.email || null, emailVerified: Boolean(payload.email_verified), claims: payload };
    },
  };
}
