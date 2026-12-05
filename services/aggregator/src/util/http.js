/**
 * Thin wrappers over the built-in fetch: timeouts, bounded retries with backoff,
 * size caps, and URL redaction so API keys never reach logs or error messages.
 */

export const USER_AGENT = 'LetaAggregator/1.0 (+https://leta.repair/sources.html)';

const SECRET_PARAMS = /^(api_key|apikey|app_key|app_id|key|token|access_token|client_secret)$/i;

export class HttpError extends Error {
  constructor(message, { status = 0, url = '', body = '' } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.body = String(body || '').slice(0, 500);
  }
}

/** Replace secret query-string values with *** (for logs). */
export function redactUrl(url) {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (SECRET_PARAMS.test(k)) u.searchParams.set(k, '***');
    return u.toString();
  } catch {
    return '[invalid-url]';
  }
}

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => {
      clearTimeout(t);
      reject(signal.reason || new Error('aborted'));
    }, { once: true });
  });

function retryAfterMs(res) {
  const ra = res.headers?.get?.('retry-after');
  if (!ra) return null;
  const secs = Number(ra);
  if (Number.isFinite(secs)) return Math.min(secs * 1000, 10_000);
  const at = Date.parse(ra);
  return Number.isFinite(at) ? Math.min(Math.max(0, at - Date.now()), 10_000) : null;
}

/**
 * fetch → text with timeout, retries on 429/5xx and network errors, and a byte cap.
 * @returns {Promise<{ status: number, headers: Headers, text: string, url: string }>}
 */
export async function fetchText(url, {
  method = 'GET',
  headers = {},
  body,
  timeoutMs = 15_000,
  retries = 2,
  retryOn = [429, 500, 502, 503, 504],
  maxBytes = 20 * 1024 * 1024,
  fetchImpl = globalThis.fetch,
  signal,
  okStatuses = null,
} = {}) {
  let attempt = 0;
  for (;;) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { 'user-agent': USER_AGENT, ...headers },
        body,
        signal: combined,
        redirect: 'follow',
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (attempt < retries) {
        attempt += 1;
        await sleep(400 * 2 ** attempt + Math.random() * 200, signal);
        continue;
      }
      throw new HttpError(`request failed: ${err.message} (${redactUrl(url)})`, { url: redactUrl(url) });
    }
    if (retryOn.includes(res.status) && attempt < retries) {
      attempt += 1;
      await res.text().catch(() => {});
      await sleep(retryAfterMs(res) ?? 400 * 2 ** attempt + Math.random() * 200, signal);
      continue;
    }
    const len = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(len) && len > maxBytes) {
      throw new HttpError(`response too large (${len} bytes) from ${redactUrl(url)}`, { status: res.status, url: redactUrl(url) });
    }
    const text = await res.text();
    if (text.length > maxBytes) throw new HttpError(`response too large from ${redactUrl(url)}`, { status: res.status, url: redactUrl(url) });
    const ok = okStatuses ? okStatuses.includes(res.status) : res.ok;
    if (!ok) throw new HttpError(`HTTP ${res.status} from ${redactUrl(url)}`, { status: res.status, url: redactUrl(url), body: text });
    return { status: res.status, headers: res.headers, text, url: res.url || url };
  }
}

export async function fetchJson(url, opts = {}) {
  const res = await fetchText(url, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  try {
    return { ...res, json: res.text ? JSON.parse(res.text) : null };
  } catch {
    throw new HttpError(`invalid JSON from ${redactUrl(url)}`, { status: res.status, url: redactUrl(url), body: res.text });
  }
}
