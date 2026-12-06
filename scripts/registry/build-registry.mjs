#!/usr/bin/env node
/**
 * Generate packages/core/src/registry.research.js from the research data files
 * packages/core/data/sources.*.json (see docs/research/sources-*.md for the evidence).
 *
 *   node scripts/registry/build-registry.mjs          # write
 *   node scripts/registry/build-registry.mjs --check  # exit 1 if the generated file is stale
 *
 * Adds what the research files don't carry: matching hostnames (for URL import / login-wall
 * detection), provider fee percentages for the Paste-a-Ticket calculator, and id aliases onto
 * the hand-maintained connector entries in registry.core.js.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dataDir = join(root, 'packages', 'core', 'data');
const outFile = join(root, 'packages', 'core', 'src', 'registry.research.js');
const check = process.argv.includes('--check');

/** Research id → connector id in registry.core.js */
const ALIASES = {
  'sam-gov-opportunities': 'sam-gov',
  'sam-gov-opportunities-api': 'sam-gov',
  'greenhouse-job-board-api': 'ats-greenhouse',
  'lever-postings-api': 'ats-lever',
  'ashby-posting-api': 'ats-ashby',
  'smartrecruiters-posting-api': 'ats-smartrecruiters',
  'adzuna-api': 'adzuna',
};

/** Extra hostnames the URLs in the research don't reveal. */
const HOST_OVERRIDES = {
  workmarket: ['workmarket.com', 'workmarket.adp.com'],
  'field-nation': ['fieldnation.com'],
  fieldengineer: ['fieldengineer.com'],
  'cloudwork-pro': ['cloudworkpro.com'],
  'techlink-services': ['techlinkservices.com', 'techlinksvc.net'],
  upwork: ['upwork.com'],
  angi: ['angi.com', 'angieslist.com'],
  thumbtack: ['thumbtack.com'],
  linkedin: ['linkedin.com'],
  indeed: ['indeed.com'],
};

/**
 * Typical platform fee the technician pays, as a % of the ticket (for the calculator's default).
 * Values come from the research notes; null = not a percentage model or unpublished.
 */
const ECONOMICS = {
  'field-nation': { providerFeePct: 10, feeNote: '10% service fee; about 1.5% more without your own GL COI. Field Nation Pro: 13.9% total.' },
  fieldengineer: { providerFeePct: 10, feeNote: '10% of all payments; +1.5% without your own GL policy.' },
  'fieldtechnicians-com': { providerFeePct: 7.5, feeNote: '7.5% with a qualifying COI, 8.75% without.' },
  workmarket: { providerFeePct: 0, feeNote: 'No worker fee (clients pay). FastFunds early pay costs 2.5%.' },
  'techlink-services': { providerFeePct: 0, feeNote: 'No mandatory fee. Optional 1.5% insurance and 6% ExpressPay.' },
  'cloudwork-pro': { providerFeePct: null, feeNote: 'Fee schedule unpublished (ToS 06-21-26 adds a technician fee). Confirm before accepting.' },
  upwork: { providerFeePct: 10, feeNote: 'Variable 0–15% per contract (10% used as a default — check your contract).' },
};

/**
 * Match hosts decide which URLs registry.js sourceForUrl() attributes to an entry — and, for
 * launchpad_only / login_required entries, which URLs isLoginWalledUrl() refuses to fetch. Every
 * subdomain of a match host matches too, so a host must belong to the platform itself.
 *
 * Categories whose `homepage` is an informational page on an organisation's main website (a defense
 * prime's /suppliers page, a university's procurement page, an agency site). For walled entries in
 * these categories the homepage host is NOT a match host: it would cover the org's public careers,
 * HR and news pages (careers.leidos.com, jobs.lockheedmartin.com, liberty.edu/hr/jobs). Their
 * supplier portals come from signupUrl / searchUrl (supplier-portal.leidos.com) or HOST_OVERRIDES.
 */
const ORG_HOMEPAGE_CATEGORIES = new Set(['defense_prime', 'local_procurement', 'state_procurement', 'federal_procurement', 'small_business_support']);

/**
 * Multi-tenant SaaS / shared hosts. One customer's form or portal URL on these (a Podio webform,
 * a JAGGAER/SciQuest "?CustOrg=" login, a Workday or NEOGOV job board) must never claim the whole
 * host for that customer. Exact-host match: tenant subdomains such as workmarket.adp.com stay allowed.
 */
const SHARED_HOSTS = new Set([
  'podio.com',
  'sciquest.com',
  'solutions.sciquest.com',
  'jaggaer.com',
  'app01.jaggaer.com',
  'myworkdayjobs.com',
  'workday.com',
  'adp.com',
  'governmentjobs.com',
  'neogov.com',
  'icims.com',
  'taleo.net',
  'ultipro.com',
  'paylocity.com',
  'exostar.com',
  'docs.google.com',
  'forms.gle',
  'forms.office.com',
  'smartsheet.com',
  'surveymonkey.com',
  'jotform.com',
]);

const isWalled = (entry) => entry.access?.listingsVisibility === 'login_required' || entry.access?.integrationMode === 'launchpad_only';
/** Bare university / government / military parent domains (liberty.edu, virginia.gov). */
const isInstitutionParent = (host) => /^[^.]+\.(?:edu|gov|mil)$/.test(host);

/** The hosts an entry matches on (see the notes on ORG_HOMEPAGE_CATEGORIES and SHARED_HOSTS). */
function matchHosts(entry, file) {
  const walled = isWalled(entry);
  const orgHomepage = walled && ORG_HOMEPAGE_CATEGORIES.has(entry.category) ? hostOf(entry.homepage) : null;
  const explicit = [...(entry.hosts || []), ...(HOST_OVERRIDES[entry.id] || [])];
  const derived = [entry.homepage, entry.signupUrl, entry.searchUrl, entry.searchUrlTemplate?.replace(/\{[a-z]+\}/g, 'x')]
    .map(hostOf)
    .filter((h) => h && h !== orgHomepage);
  const keep = (h, isExplicit) => {
    const reason = SHARED_HOSTS.has(h) ? 'a shared multi-tenant host' : walled && isInstitutionParent(h) ? 'a whole university/government parent domain' : null;
    if (reason && isExplicit) warnings.push(`${file}: ${entry.id} host ${h} dropped — ${reason}`);
    return !reason;
  };
  return [...new Set([...explicit.filter((h) => keep(h, true)), ...derived.filter((h) => keep(h, false))])];
}

const AUDIENCE = { individual_tech: 'technician', technician: 'technician', tech: 'technician', business: 'business', both: 'both' };
const MODES = new Set(['auto_ingest', 'deep_link', 'launchpad_only']);

function hostOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

const files = readdirSync(dataDir).filter((f) => /^sources\..+\.json$/.test(f)).sort();
const entries = new Map();
const constants = {};
const warnings = [];

for (const file of files) {
  const list = JSON.parse(readFileSync(join(dataDir, file), 'utf8'));
  const items = Array.isArray(list) ? list : list.sources || [];
  for (const raw of items) {
    if (!raw?.id) continue;
    if (raw.id.startsWith('_')) {
      Object.assign(constants, raw);
      delete constants.id;
      continue;
    }
    const entry = structuredClone(raw);
    entry.hosts = matchHosts(entry, file);
    if (entry.onboarding) entry.onboarding.audience = AUDIENCE[entry.onboarding.audience] || 'both';
    if (ECONOMICS[entry.id]) entry.economics = ECONOMICS[entry.id];
    if (!MODES.has(entry.access?.integrationMode)) warnings.push(`${file}: ${entry.id} has invalid integrationMode ${entry.access?.integrationMode}`);
    for (const step of entry.onboarding?.steps || []) {
      if (step.url && !hostOf(step.url)) warnings.push(`${file}: ${entry.id} step "${step.title}" has a non-http URL`);
    }
    entry.researchFile = `docs/research/${file.replace(/^sources\.(.+)\.json$/, 'sources-$1.md')}`;
    if (entries.has(entry.id)) {
      warnings.push(`${file}: ${entry.id} defined twice — merging (later file wins)`);
      entries.set(entry.id, { ...entries.get(entry.id), ...entry });
    } else {
      entries.set(entry.id, entry);
    }
  }
}

const body = `/**
 * GENERATED by scripts/registry/build-registry.mjs from packages/core/data/sources.*.json — do not edit.
 * Evidence and citations: docs/research/sources-*.md
 */
export const RESEARCH_ALIASES = ${JSON.stringify(ALIASES, null, 2)};

export const RESEARCH_CONSTANTS = ${JSON.stringify(constants, null, 2)};

export const RESEARCH_SOURCES = ${JSON.stringify([...entries.values()], null, 2)};
`;

for (const w of warnings) console.warn(`warn: ${w}`);
if (check) {
  const current = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
  if (current !== body) {
    console.error('registry.research.js is stale — run: node scripts/registry/build-registry.mjs');
    process.exit(1);
  }
  console.log('registry.research.js is up to date');
} else {
  writeFileSync(outFile, body);
  console.log(`wrote ${entries.size} sources from ${files.join(', ')} → ${outFile}`);
}
