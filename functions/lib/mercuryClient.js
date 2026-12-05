/**
 * Mercury API Client
 * 
 * Provides helper functions for interacting with the Mercury Bank API.
 * Requires MERCURY_API_TOKEN to be set in the environment; the webhook route additionally requires
 * MERCURY_WEBHOOK_SECRET (it fails closed without it).
 */

const crypto = require('crypto');

const MERCURY_API_URL = 'https://api.mercury.com/api/v1';

/**
 * Checks if the Mercury API token is configured.
 */
function isMercuryConfigured() {
  return !!process.env.MERCURY_API_TOKEN;
}

/**
 * Fetches all accounts associated with the Mercury API token.
 * @returns {Promise<Object>} The accounts data.
 */
async function getAccounts() {
  if (!isMercuryConfigured()) {
    throw new Error('MERCURY_API_TOKEN is not configured.');
  }

  const response = await fetch(`${MERCURY_API_URL}/accounts`, {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${process.env.MERCURY_API_TOKEN}`,
      'Accept': 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`Mercury API error: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

/** Max clock skew accepted for a timestamped signature (replay window). */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/** Only lowercase/uppercase hex SHA-256 digests (64 chars) are ever compared. */
const HEX_SHA256 = /^[0-9a-f]{64}$/i;

function hmacHex(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/** Constant-time compare of two hex digests; false (never throws) on any mismatch in shape. */
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !HEX_SHA256.test(a) || !HEX_SHA256.test(b)) return false;
  const ba = Buffer.from(a.toLowerCase(), 'hex');
  const bb = Buffer.from(b.toLowerCase(), 'hex');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Verifies a Mercury webhook delivery. FAILS CLOSED: returns false when the secret is missing, the
 * body isn't the raw bytes, the header is missing/malformed, or the HMAC doesn't match. Never throws.
 *
 * The exact Mercury header format isn't documented in this repo, so both common HMAC-SHA256 schemes
 * are accepted — verify against Mercury's webhook docs before relying on this in production:
 *   1. `Mercury-Signature: t=<unix seconds>,v1=<hex>` (Stripe-style). The signed payload is
 *      `${t}.${rawBody}`; `t` must be within SIGNATURE_TOLERANCE_SECONDS of now; any `v1` may match.
 *   2. `Mercury-Signature: <hex>` (optionally `sha256=<hex>`): HMAC-SHA256 of the raw body.
 * The secret (MERCURY_WEBHOOK_SECRET) is used as-is (UTF-8) as the HMAC key.
 *
 * @param {Object} headers Request headers (Node lowercases names)
 * @param {Buffer|string} rawBody The exact bytes Mercury sent (req.rawBody) — never re-serialised JSON
 * @param {{ secret?: string, nowMs?: number }} [opts] Overrides for tests
 * @returns {boolean} True only for a valid signature
 */
function validateMercuryWebhook(headers, rawBody, opts = {}) {
  try {
    const secret = opts.secret ?? process.env.MERCURY_WEBHOOK_SECRET;
    if (!secret) return false;
    if (!Buffer.isBuffer(rawBody) && typeof rawBody !== 'string') return false;
    const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');

    const h = headers || {};
    let header = h['mercury-signature'] ?? h['x-mercury-signature'];
    if (Array.isArray(header)) header = header[0];
    if (typeof header !== 'string' || !header.trim()) return false;
    header = header.trim();

    if (/(^|,)\s*t=/.test(header)) {
      // Scheme 1: t=<ts>,v1=<hex>[,v1=<hex>…]
      let ts = null;
      const sigs = [];
      for (const part of header.split(',')) {
        const idx = part.indexOf('=');
        if (idx < 0) continue;
        const key = part.slice(0, idx).trim();
        const value = part.slice(idx + 1).trim();
        if (key === 't') ts = value;
        else if (key === 'v1') sigs.push(value);
      }
      if (!ts || !/^\d{1,16}$/.test(ts) || !sigs.length) return false;
      const tsNum = Number(ts);
      const tsSeconds = tsNum > 1e12 ? tsNum / 1000 : tsNum; // tolerate millisecond timestamps
      const nowSeconds = (opts.nowMs ?? Date.now()) / 1000;
      if (Math.abs(nowSeconds - tsSeconds) > SIGNATURE_TOLERANCE_SECONDS) return false;
      const expected = hmacHex(secret, Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), body]));
      return sigs.some((sig) => safeEqualHex(sig, expected));
    }

    // Scheme 2: bare hex (optionally "sha256=" prefixed) over the raw body.
    const sig = header.startsWith('sha256=') ? header.slice('sha256='.length) : header;
    return safeEqualHex(sig, hmacHex(secret, body));
  } catch (_err) {
    return false;
  }
}

module.exports = {
  isMercuryConfigured,
  getAccounts,
  validateMercuryWebhook,
  SIGNATURE_TOLERANCE_SECONDS,
};
