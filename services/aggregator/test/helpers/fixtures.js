import { readFileSync } from 'node:fs';
import { HttpError } from '../../src/util/http.js';
import { silentLogger } from '../../src/log.js';

const dir = new URL('../fixtures/', import.meta.url);

export const fixtureText = (name) => readFileSync(new URL(name, dir), 'utf8');
export const fixtureJson = (name) => JSON.parse(fixtureText(name));

/**
 * Fake connector http. `routes` is [[matcher(url) → bool, handler(url) → value | Error]].
 * json() resolves { json }, safeText() resolves { text }. Records every URL requested.
 */
export function fakeHttp(routes) {
  const urls = [];
  const streamHeaders = [];
  const resolve = (url) => {
    urls.push(url);
    for (const [match, handler] of routes) {
      if (match(url)) {
        const out = typeof handler === 'function' ? handler(url) : handler;
        if (out instanceof Error) throw out;
        return out;
      }
    }
    throw new HttpError(`no fake route for ${url}`, { status: 404, url });
  };
  return {
    urls,
    streamHeaders,
    get requests() {
      return urls.length;
    },
    async json(url) {
      return { json: resolve(url) };
    },
    async safeText(url) {
      return { text: resolve(url), url };
    },
    /** handler returns { status, headers?: object, chunks?: Uint8Array[] } */
    async stream(url, opts = {}) {
      streamHeaders.push(opts.headers || {});
      const out = resolve(url);
      return { status: out.status ?? 200, headers: new Headers(out.headers || {}), body: out.chunks || [] };
    },
  };
}

export const httpError = (status, msg = `HTTP ${status}`) => new HttpError(msg, { status });

export function ctxFor({ source, config, http, now = new Date('2026-12-04T12:00:00Z'), cursor = {} }) {
  return { source, config, http, log: silentLogger, now, signal: undefined, sleep: async () => {}, cursor };
}

/** Registry-shaped fixture sources (tests never depend on the live registry data). */
export const SOURCES = {
  sam: { id: 'sam-gov', name: 'SAM.gov', category: 'federal_procurement', defaultKind: 'bid', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' }, connector: { type: 'sam', mode: 'auto', minIntervalMinutes: 360, naics: ['541512', '541513', '541519', '811210', '238210', '561621'], psc: ['DE01', 'DG01', 'DE02', 'DC01', 'DD01', 'J059', 'N059', 'J063', 'N063'], ptypes: ['o', 'k', 'r', 'p', 's'], lookbackDays: 1, offsetMode: 'page', maxRequestsPerRun: 3, keyEnv: 'SAM_API_KEY' } },
  greenhouse: { id: 'ats-greenhouse', name: 'Employer boards (Greenhouse)', category: 'ats_public_board', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' }, connector: { type: 'greenhouse', minIntervalMinutes: 120, boards: [], boardsEnv: 'GREENHOUSE_BOARDS', titleFilter: 'technician|field' } },
  lever: { id: 'ats-lever', name: 'Employer boards (Lever)', category: 'ats_public_board', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' }, connector: { type: 'lever', minIntervalMinutes: 120, companies: [], companiesEnv: 'LEVER_COMPANIES' } },
  adzuna: { id: 'adzuna', name: 'Adzuna job feed', category: 'job_aggregator_api', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' }, connector: { type: 'adzuna', minIntervalMinutes: 180, country: 'us', queries: ['field technician'], locations: ['Virginia'], appIdEnv: 'ADZUNA_APP_ID', appKeyEnv: 'ADZUNA_APP_KEY' } },
  rss: { id: 'rss-feeds', name: 'Public bid & job feeds (RSS)', category: 'rfp_aggregator', access: { integrationMode: 'auto_ingest', listingsVisibility: 'public' }, connector: { type: 'rss', minIntervalMinutes: 120, feeds: [], feedsEnv: 'RSS_FEEDS' } },
};
