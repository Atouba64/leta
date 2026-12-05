/**
 * HTTP request handler (node:http). Routes:
 *   GET  /healthz          liveness  — process is up
 *   GET  /readyz           readiness — not shutting down
 *   POST /v1/import/url    { url } → { drafts, warnings }   (Firebase ID token required)
 *
 * Cross-cutting: request ids, JSON access logs, security headers, CORS allow-list,
 * per-IP (pre-auth) and per-uid (post-auth) rate limits, 16 KB body cap.
 */
import { createHash, randomUUID } from 'node:crypto';
import { AuthError } from '../auth/firebase-jwt.js';

const MAX_BODY = 16 * 1024;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

export const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'cross-origin-resource-policy': 'same-site',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cache-control': 'no-store',
};

export function clientIp(req, trustProxyHops) {
  if (trustProxyHops > 0) {
    const xff = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // Each trusted proxy appends the address it saw; the client is `hops` from the right.
    if (xff.length >= trustProxyHops) return xff[xff.length - trustProxyHops];
  }
  return req.socket?.remoteAddress || 'unknown';
}

const uidHash = (uid) => createHash('sha256').update(String(uid)).digest('hex').slice(0, 12);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { code: 'too_large' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {object} deps
 * @param {object} deps.config        loadConfig()
 * @param {object} deps.log
 * @param {{ verify(token): Promise<{ uid }> }} deps.verifier
 * @param {{ importUrl(url, ctx): Promise<{ status, body }> }} deps.importer
 * @param {{ take(key): { ok, retryAfterSec } }} deps.ipLimiter
 * @param {{ take(key): { ok, retryAfterSec } }} deps.uidLimiter
 * @param {() => boolean} deps.isReady
 */
export function createApp({ config, log, verifier, importer, ipLimiter, uidLimiter, isReady = () => true, telemetry = null }) {
  const origins = new Set(config.server.corsOrigins);
  const reqCounter = telemetry?.counter('http_requests_total', 'HTTP requests by route and status');

  return async function handler(req, res) {
    const started = process.hrtime.bigint();
    const incomingId = String(req.headers['x-request-id'] || '');
    const requestId = REQUEST_ID_RE.test(incomingId) ? incomingId : randomUUID();
    const url = new URL(req.url || '/', 'http://local');
    const path = url.pathname;
    let route = 'other';
    let uid = null;
    let outcome = null;

    const send = (status, body, extraHeaders = {}) => {
      if (res.headersSent) return;
      const payload = body === undefined ? '' : JSON.stringify(body);
      res.writeHead(status, {
        ...SECURITY_HEADERS,
        ...corsHeaders(),
        'x-request-id': requestId,
        ...(payload ? { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) } : {}),
        ...extraHeaders,
      });
      res.end(payload);
    };

    function corsHeaders() {
      const origin = req.headers.origin;
      if (!origin || !origins.has(origin)) return { vary: 'Origin' };
      return {
        'access-control-allow-origin': origin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, x-request-id',
        'access-control-expose-headers': 'x-request-id, retry-after',
        'access-control-max-age': '600',
        vary: 'Origin',
      };
    }

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      reqCounter?.add(1, { route, status: String(res.statusCode) });
      log[res.statusCode >= 500 ? 'error' : 'info']('http request', {
        requestId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: Math.round(durationMs),
        uidHash: uid ? uidHash(uid) : undefined,
        outcome: outcome || undefined,
      });
    });

    try {
      if (req.method === 'OPTIONS') {
        route = 'preflight';
        return send(204);
      }
      if (path === '/healthz') {
        route = 'healthz';
        return req.method === 'GET' || req.method === 'HEAD' ? send(200, { status: 'ok' }) : send(405, { code: 'method_not_allowed' }, { allow: 'GET' });
      }
      if (path === '/readyz') {
        route = 'readyz';
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { code: 'method_not_allowed' }, { allow: 'GET' });
        return isReady() ? send(200, { status: 'ready' }) : send(503, { status: 'shutting_down' });
      }
      if (path === '/v1/import/url') {
        route = 'import_url';
        if (req.method !== 'POST') return send(405, { code: 'method_not_allowed' }, { allow: 'POST, OPTIONS' });

        const ip = clientIp(req, config.server.trustProxyHops);
        const ipCheck = ipLimiter.take(`ip:${ip}`);
        if (!ipCheck.ok) {
          outcome = 'rate_limited_ip';
          return send(429, { code: 'rate_limited', message: 'Too many requests. Try again shortly.' }, { 'retry-after': String(ipCheck.retryAfterSec) });
        }

        const authz = String(req.headers.authorization || '');
        const m = /^Bearer\s+(\S+)$/i.exec(authz);
        if (!m) {
          outcome = 'missing_token';
          return send(401, { code: 'unauthenticated', message: 'Sign in to import jobs.' }, { 'www-authenticate': 'Bearer' });
        }
        try {
          ({ uid } = await verifier.verify(m[1]));
        } catch (e) {
          outcome = e instanceof AuthError ? e.code : 'auth_error';
          if (!(e instanceof AuthError)) log.warn('token verification error', { requestId, error: e.message });
          return send(401, { code: 'unauthenticated', message: 'Your session is invalid or expired. Sign in again.' }, { 'www-authenticate': 'Bearer error="invalid_token"' });
        }

        const uidCheck = uidLimiter.take(`uid:${uid}`);
        if (!uidCheck.ok) {
          outcome = 'rate_limited_uid';
          return send(429, { code: 'rate_limited', message: 'Too many imports. Try again shortly.' }, { 'retry-after': String(uidCheck.retryAfterSec) });
        }

        if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
          outcome = 'bad_content_type';
          return send(415, { code: 'unsupported_media_type', message: 'Send application/json.' });
        }
        let body;
        try {
          body = JSON.parse(await readBody(req, MAX_BODY));
        } catch (e) {
          outcome = e.code === 'too_large' ? 'body_too_large' : 'bad_json';
          return e.code === 'too_large' ? send(413, { code: 'payload_too_large' }) : send(400, { code: 'invalid_json', message: 'Body must be JSON: { "url": "https://…" }' });
        }
        const result = await importer.importUrl(body?.url, { uid });
        outcome = result.body?.code || `drafts:${result.body?.drafts?.length ?? 0}`;
        return send(result.status, result.body);
      }
      return send(404, { code: 'not_found' });
    } catch (e) {
      log.error('unhandled request error', { requestId, error: e });
      return send(500, { code: 'internal', message: 'Something went wrong.', requestId });
    }
  };
}
