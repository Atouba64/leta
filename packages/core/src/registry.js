/**
 * Source registry — every platform Leta aggregates from or guides technicians onto.
 *
 * Integration modes (see website/sources.html for the public policy):
 *   auto_ingest    — official API / feed / public job-board endpoint whose terms allow it.
 *                    The aggregator service pulls listings on a schedule.
 *   deep_link      — listings are public but there is no sanctioned feed: we link to a
 *                    pre-filled search on the source and never copy listings.
 *   launchpad_only — login-walled or terms prohibit automated access: we provide a guided
 *                    onboarding path + Paste-a-Ticket calculator; listings are never ingested.
 *
 * Entry shape: see SOURCE_SHAPE in docs/platform/aggregator-service.md. Platform facts
 * are backed by docs/research/sources-*.md (with citations). Keep `lastVerified` honest.
 */
import { REGISTRY_ENTRIES } from './registry.data.js';

export const SOURCE_CATEGORIES = {
  leta: { label: 'Leta', group: 'leta', description: 'Jobs posted on Leta by clients or dispatched by the Leta team.' },
  b2b_marketplace: { label: 'Field service marketplace', group: 'marketplaces', description: 'On-demand B2B platforms that dispatch IT work orders to 1099 technicians.' },
  staffing_board: { label: 'Staffing & job board', group: 'staffing', description: 'Contract, C2C and W-2 IT roles from staffing boards.' },
  freelance_marketplace: { label: 'Freelance marketplace', group: 'staffing', description: 'Freelance platforms where IT pros bid on projects.' },
  home_services: { label: 'Home services', group: 'staffing', description: 'Consumer/residential lead platforms.' },
  job_aggregator_api: { label: 'Job feed', group: 'staffing', description: 'Licensed job-search APIs that aggregate employer listings.' },
  ats_public_board: { label: 'Employer career board', group: 'staffing', description: 'Public career boards of MSPs and field-service companies.' },
  rfp_aggregator: { label: 'RFP aggregator', group: 'government', description: 'Services that aggregate public bids and RFPs.' },
  state_procurement: { label: 'State procurement', group: 'government', description: 'State eProcurement portals (VA, MD, GA, DC and more).' },
  local_procurement: { label: 'Local procurement', group: 'government', description: 'City, county, school and college buyers.' },
  federal_procurement: { label: 'Federal procurement', group: 'government', description: 'Federal contract opportunities and subcontracting.' },
  defense_prime: { label: 'Defense prime supplier', group: 'government', description: 'Supplier portals of major defense/federal IT primes.' },
  small_business_support: { label: 'Small-business support', group: 'government', description: 'Free counseling and certification programs.' },
};

export const CATEGORY_GROUPS = {
  leta: 'Leta',
  marketplaces: 'Field marketplaces',
  staffing: 'Staffing & freelance',
  government: 'Government & defense',
};

export const SOURCES = REGISTRY_ENTRIES;

const BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

export function getSource(id) {
  return BY_ID.get(id) || null;
}

export function categoryOf(sourceOrId) {
  const source = typeof sourceOrId === 'string' ? getSource(sourceOrId) : sourceOrId;
  return SOURCE_CATEGORIES[source?.category] || null;
}

/** Sources the aggregator service pulls automatically. */
export function autoIngestSources() {
  return SOURCES.filter((s) => s.connector && s.access?.integrationMode === 'auto_ingest');
}

/** Sources shown in the Launchpad (anything a tech/business registers on). */
/** Categories whose "onboarding" is Leta getting API access — not something users join. */
const INTEGRATION_CATEGORIES = new Set(['job_aggregator_api', 'ats_public_board']);

/**
 * Platforms with a step-by-step onboarding guide.
 * @param {{ audience?: 'technician'|'business'|null, includeIntegrations?: boolean }} [options]
 *   audience: 'technician' → individual techs; 'business' → firms registering as vendors (Bid Desk).
 */
export function launchpadSources({ audience = null, includeIntegrations = false } = {}) {
  return SOURCES.filter((s) => {
    if (!s.onboarding?.steps?.length || s.id === 'leta') return false;
    if (!includeIntegrations && INTEGRATION_CATEGORIES.has(s.category)) return false;
    if (!audience) return true;
    const a = s.onboarding.audience || 'both';
    return a === 'both' || a === audience;
  });
}

/** Build a deep link into a source's public search, or null. */
export function searchLink(source, { q = '', location = '', naics = '', state = '' } = {}) {
  const tpl = source?.searchUrlTemplate;
  if (!tpl) return source?.searchUrl || null;
  return tpl
    .replace('{q}', encodeURIComponent(q))
    .replace('{location}', encodeURIComponent(location))
    .replace('{naics}', encodeURIComponent(naics))
    .replace('{state}', encodeURIComponent(state));
}

const LOGIN_WALLED_HOSTS = new Map();
for (const s of SOURCES) {
  if (s.access?.listingsVisibility === 'login_required' || s.access?.integrationMode === 'launchpad_only') {
    for (const host of s.hosts || []) LOGIN_WALLED_HOSTS.set(host, s.id);
  }
}

/** Identify which registry source a URL belongs to (by hostname). */
export function sourceForUrl(url) {
  let host;
  try {
    // Drop the trailing FQDN dot(s) first ("app.fieldnation.com." — WHATWG URL keeps it, and maps
    // "。" to "."): DNS and fetch treat it as the same host, so the login-wall check must too.
    host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
  } catch {
    return null;
  }
  for (const s of SOURCES) {
    if ((s.hosts || []).some((h) => host === h || host.endsWith(`.${h}`))) return s;
  }
  return null;
}

/** True when Leta must not fetch the URL server-side (login wall / terms). */
export function isLoginWalledUrl(url) {
  const s = sourceForUrl(url);
  return Boolean(s && (s.access?.listingsVisibility === 'login_required' || s.access?.integrationMode === 'launchpad_only'));
}
