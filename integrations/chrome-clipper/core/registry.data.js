/**
 * The source registry = hand-maintained connector entries (registry.core.js) merged with the
 * research-backed directory (registry.research.js, generated from packages/core/data/sources.*.json
 * by scripts/registry/build-registry.mjs).
 *
 * When a research entry describes a source that already has a connector (e.g. the SAM.gov API),
 * the connector entry keeps its id, connector and integration mode, and gains the research's
 * ToS notes, onboarding, links and citations.
 */
import { CORE_ENTRIES } from './registry.core.js';
import { RESEARCH_SOURCES, RESEARCH_ALIASES } from './registry.research.js';

const pick = (...values) => values.find((v) => v !== undefined && v !== null && v !== '') ?? null;

function mergeInto(core, research) {
  return {
    ...research,
    ...core,
    homepage: pick(core.homepage, research.homepage),
    signupUrl: pick(core.signupUrl, research.signupUrl),
    searchUrl: pick(core.searchUrl, research.searchUrl),
    searchUrlTemplate: pick(core.searchUrlTemplate, research.searchUrlTemplate),
    hosts: [...new Set([...(core.hosts || []), ...(research.hosts || [])])],
    access: { ...core.access, ...research.access, integrationMode: core.access?.integrationMode || research.access?.integrationMode },
    onboarding: core.onboarding || research.onboarding || null,
    fitForLeta: pick(research.fitForLeta, core.fitForLeta),
    economics: core.economics || research.economics || null,
    lastVerified: pick(research.lastVerified, core.lastVerified),
    sources: [...new Set([...(core.sources || []), ...(research.sources || [])])],
    researchId: research.id,
  };
}

function buildRegistry() {
  const byId = new Map(CORE_ENTRIES.map((entry) => [entry.id, { ...entry }]));
  for (const research of RESEARCH_SOURCES) {
    const targetId = RESEARCH_ALIASES[research.id] || research.id;
    const existing = byId.get(targetId);
    byId.set(targetId, existing ? mergeInto(existing, research) : { connector: null, ...research });
  }
  return [...byId.values()];
}

export const REGISTRY_ENTRIES = buildRegistry();
