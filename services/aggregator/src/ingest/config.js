/**
 * Connector configuration resolution. Precedence (first non-empty wins, per field):
 *
 *   1. Firestore  config/aggregator → sources.<sourceId>.<field>   (staff edit in the console)
 *   2. Environment variables named by the registry entry (GREENHOUSE_BOARDS, …)
 *   3. Registry defaults (packages/core/src/registry.data.js → connector.*)
 *
 * Secrets (API keys) are read from the environment ONLY — never from Firestore, even if
 * someone puts them there. In production they come from Secret Manager (Cloud Run) or Key
 * Vault references (Azure lab), surfaced as env vars.
 *
 * config/aggregator shape:
 *   {
 *     sources: {
 *       "ats-greenhouse": { enabled: true, boards: ["acme"], titleFilter: "technician|…", minIntervalMinutes: 120 },
 *       "rss-feeds":      { feeds: [{ url, name, kind, titleFilter }] },
 *       "sam-gov":        { naics: ["541512"], lookbackDays: 3, dailyRequestBudget: 8 }
 *     }
 *   }
 */
import { asList } from '../connectors/common.js';

// Secrets, env-var indirections and fetch targets that must never be console-editable.
const SECRET_FIELDS = new Set(['apiKey', 'appId', 'appKey', 'keyEnv', 'appIdEnv', 'appKeyEnv', 'boardsEnv', 'companiesEnv', 'feedsEnv', 'csvUrl']);

function present(v) {
  if (v == null) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.trim() !== '';
  return true;
}

function pick(...candidates) {
  for (const c of candidates) if (present(c)) return c;
  return candidates[candidates.length - 1];
}

function envNum(env, name) {
  if (!name || env[name] == null || env[name] === '') return undefined;
  const n = Number(env[name]);
  return Number.isFinite(n) ? n : undefined;
}

/** Strip anything secret-looking from a Firestore override block. */
export function sanitizeRemote(remote) {
  const out = {};
  for (const [k, v] of Object.entries(remote || {})) if (!SECRET_FIELDS.has(k)) out[k] = v;
  return out;
}

/**
 * @param {object} source registry entry with a `connector`
 * @param {object} remoteDoc data of config/aggregator (or {})
 * @param {object} env process.env-like
 * @param {object} [connector] implementation (for defaultDailyRequestBudget)
 */
export function resolveSourceConfig(source, remoteDoc, env, connector = null) {
  const reg = source.connector || {};
  const remote = sanitizeRemote(remoteDoc?.sources?.[source.id]);
  const type = reg.type;
  const prefix = String(type || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');

  const cfg = {
    type,
    enabled: remote.enabled !== false,
    minIntervalMinutes: Number(pick(remote.minIntervalMinutes, envNum(env, `${prefix}_MIN_INTERVAL_MINUTES`), reg.minIntervalMinutes, 60)),
    titleFilter: pick(remote.titleFilter, env[`${prefix}_TITLE_FILTER`], reg.titleFilter, null),
    dailyRequestBudget: pick(remote.dailyRequestBudget, envNum(env, `${prefix}_DAILY_REQUEST_BUDGET`), reg.dailyRequestBudget, connector?.defaultDailyRequestBudget ?? null),
  };

  switch (type) {
    case 'sam':
      Object.assign(cfg, {
        keyEnv: reg.keyEnv || 'SAM_API_KEY',
        apiKey: env[reg.keyEnv || 'SAM_API_KEY'] || '',
        // Env only (set alongside the key on rotation): drives the day-75/day-85 expiry warnings.
        apiKeyIssuedAt: env[`${reg.keyEnv || 'SAM_API_KEY'}_ISSUED_AT`] || '',
        mode: pick(remote.mode, env.SAM_MODE, reg.mode, 'auto'),
        naics: asList(pick(remote.naics, asList(env.SAM_NAICS), reg.naics, [])),
        psc: asList(pick(remote.psc, asList(env.SAM_PSC), reg.psc, [])),
        states: asList(pick(remote.states, asList(env.SAM_STATES), reg.states, [])),
        ptypes: asList(pick(remote.ptypes, asList(env.SAM_PTYPES), reg.ptypes, ['o', 'k', 'r', 'p', 's'])),
        lookbackDays: Number(pick(remote.lookbackDays, envNum(env, 'SAM_LOOKBACK_DAYS'), reg.lookbackDays, 1)),
        offsetMode: pick(remote.offsetMode, env.SAM_OFFSET_MODE, reg.offsetMode, 'page'),
        maxRequestsPerRun: Number(pick(remote.maxRequestsPerRun, envNum(env, 'SAM_MAX_REQUESTS_PER_RUN'), reg.maxRequestsPerRun, 3)),
        // The extract URL is fixed in code by default; overriding it is env-only (not console-editable).
        csvUrl: env.SAM_CSV_URL || reg.csvUrl || undefined,
        limit: 1000,
      });
      break;
    case 'greenhouse':
      Object.assign(cfg, {
        boardsEnv: reg.boardsEnv || 'GREENHOUSE_BOARDS',
        boards: asList(pick(remote.boards, asList(env[reg.boardsEnv || 'GREENHOUSE_BOARDS']), reg.boards, [])),
      });
      break;
    case 'lever':
      Object.assign(cfg, {
        companiesEnv: reg.companiesEnv || 'LEVER_COMPANIES',
        companies: asList(pick(remote.companies, asList(env[reg.companiesEnv || 'LEVER_COMPANIES']), reg.companies, [])),
      });
      break;
    case 'ashby':
      Object.assign(cfg, {
        boardsEnv: reg.boardsEnv || 'ASHBY_BOARDS',
        boards: asList(pick(remote.boards, asList(env[reg.boardsEnv || 'ASHBY_BOARDS']), reg.boards, [])),
      });
      break;
    case 'smartrecruiters':
      Object.assign(cfg, {
        companiesEnv: reg.companiesEnv || 'SMARTRECRUITERS_COMPANIES',
        companies: asList(pick(remote.companies, asList(env[reg.companiesEnv || 'SMARTRECRUITERS_COMPANIES']), reg.companies, [])),
        country: pick(remote.country, env.SMARTRECRUITERS_COUNTRY, reg.country, 'us'),
        maxPages: Number(pick(remote.maxPages, envNum(env, 'SMARTRECRUITERS_MAX_PAGES'), reg.maxPages, 5)),
      });
      break;
    case 'dc_ocp':
      Object.assign(cfg, {
        feedUrl: pick(remote.feedUrl, env.DC_OCP_FEED_URL, reg.feedUrl),
        maxPages: Number(pick(remote.maxPages, envNum(env, 'DC_OCP_MAX_PAGES'), reg.maxPages, 10)),
      });
      break;
    case 'montgomery_md':
      Object.assign(cfg, {
        feedUrl: pick(remote.feedUrl, env.MONTGOMERY_MD_FEED_URL, reg.feedUrl),
        maxPages: Number(pick(remote.maxPages, envNum(env, 'MONTGOMERY_MD_MAX_PAGES'), reg.maxPages, 5)),
      });
      break;
    case 'adzuna':
      Object.assign(cfg, {
        appIdEnv: reg.appIdEnv || 'ADZUNA_APP_ID',
        appKeyEnv: reg.appKeyEnv || 'ADZUNA_APP_KEY',
        appId: env[reg.appIdEnv || 'ADZUNA_APP_ID'] || '',
        appKey: env[reg.appKeyEnv || 'ADZUNA_APP_KEY'] || '',
        country: pick(remote.country, env.ADZUNA_COUNTRY, reg.country, 'us'),
        queries: asList(pick(remote.queries, asList(env.ADZUNA_QUERIES), reg.queries, [])),
        locations: asList(pick(remote.locations, asList(env.ADZUNA_LOCATIONS), reg.locations, [])),
        maxPages: Number(pick(remote.maxPages, envNum(env, 'ADZUNA_MAX_PAGES'), reg.maxPages, 1)),
        maxDaysOld: Number(pick(remote.maxDaysOld, envNum(env, 'ADZUNA_MAX_DAYS_OLD'), reg.maxDaysOld, 14)),
        delayMs: Number(pick(remote.delayMs, envNum(env, 'ADZUNA_DELAY_MS'), reg.delayMs, 2500)),
      });
      break;
    case 'rss': {
      // Env form is newline/comma separated "url" or "name|url|kind".
      Object.assign(cfg, {
        feedsEnv: reg.feedsEnv || 'RSS_FEEDS',
        feeds: pick(remote.feeds, asList(env[reg.feedsEnv || 'RSS_FEEDS']), reg.feeds, []),
      });
      break;
    }
    default:
      Object.assign(cfg, { ...reg, ...remote });
  }
  return cfg;
}

/** Mask secrets for display (`cli.js sources`). */
export function maskConfig(cfg) {
  const out = { ...cfg };
  for (const k of ['apiKey', 'appId', 'appKey']) if (out[k]) out[k] = `${String(out[k]).slice(0, 2)}…(${String(out[k]).length})`;
  return out;
}
