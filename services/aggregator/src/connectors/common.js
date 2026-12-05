/**
 * Connector contract
 * ------------------
 * Each connector module default-exports:
 *
 *   {
 *     type: 'greenhouse',                  // matches registry connector.type
 *     snapshot: true,                      // true  = every run returns the FULL listing, so a job
 *                                          //         missing from a complete run is closed
 *                                          // false = windowed/paged results (search APIs, feeds);
 *                                          //         jobs close on expiresAt or after staleAfterDays unseen
 *     staleAfterDays: null | number,       // only for snapshot: false
 *     defaultDailyRequestBudget: null | n, // upstream daily request limit we stay under
 *     missingConfig(config) → string|null, // reason to SKIP (e.g. no API key) — not an error
 *     async fetch(ctx) → {
 *       items, complete, warnings,         // required
 *       snapshot?,                         // per-run override of `snapshot` (SAM: CSV run = true)
 *       notModified?,                      // upstream said 304: keep state, close only expired jobs
 *       cursor?,                           // persisted in ingest_state and passed back next run
 *       stats?,                            // free-form numbers copied into the run summary
 *     }
 *   }
 *
 * ctx = { source, config, http, log, now: Date, signal, sleep(ms), cursor }
 *   http.json(url, opts)      → { json, … } (budgeted against the daily request budget, timeouts)
 *   http.safeText(url, opts)  → { text, contentType, url } via the SSRF-safe fetcher
 *   http.stream(url, opts)    → { status, headers, body: AsyncIterable<Uint8Array> } for large
 *                               downloads (conditional GET headers allowed; 304 is a status)
 *   cursor                    → the connector's own `cursor` from the previous run ({} at first)
 *   `items` are createJob() inputs; the runner normalizes, validates, filters and diffs them.
 *   `complete: false` means "some sub-request failed or was truncated" — the runner then skips
 *   snapshot closures for this run so a transient upstream error never mass-closes jobs.
 *
 * Connectors never touch Firestore and never see other sources' data.
 */

export class BudgetExhaustedError extends Error {
  constructor(message = 'daily request budget exhausted') {
    super(message);
    this.name = 'BudgetExhaustedError';
    this.code = 'budget_exhausted';
  }
}

/** Board tokens / company slugs / country codes go into URL paths: allow a strict charset only. */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

export function asList(value) {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v.trim() : v)).filter((v) => v !== '' && v != null);
  return String(value)
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Compile a case-insensitive title filter. Returns null when unset/invalid (invalid → warning). */
export function compileTitleFilter(pattern, log) {
  if (!pattern) return null;
  const src = String(pattern);
  if (src.length > 500) {
    log?.warn('titleFilter ignored: longer than 500 chars');
    return null;
  }
  try {
    return new RegExp(src, 'i');
  } catch (err) {
    log?.warn('titleFilter ignored: invalid regular expression', { error: err.message });
    return null;
  }
}

export function prettySlug(slug) {
  return String(slug || '')
    .replace(/[-_.]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function toIso(value) {
  if (value == null || value === '') return null;
  const d = typeof value === 'number' ? new Date(value) : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
