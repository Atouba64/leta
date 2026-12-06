/**
 * Single import point for the shared core library (packages/core, owned by the lead).
 *
 * The relative path below is the ONLY place the service reaches into packages/core.
 * The container image keeps the same layout (/app/packages/core/src and
 * /app/services/aggregator/src), so this works identically in the repo and in the image.
 */
export {
  APPLY_MODES,
  JOB_STATUS,
  contentHash,
  createJob,
  dedupeKey,
  isListable,
  jobDocId,
  validateJob,
} from '../../../packages/core/src/schema.js';
export { autoIngestSources, getSource, isLoginWalledUrl, searchLink, sourceForUrl, SOURCES } from '../../../packages/core/src/registry.js';
export { decodeEntities, escapeHtml, normalizeWhitespace, safeUrl, stripHtml, truncate } from '../../../packages/core/src/text.js';
export { formatLocation, normalizeState, skillLabel, US_STATES } from '../../../packages/core/src/taxonomy.js';
export { formatPay } from '../../../packages/core/src/pay.js';
export { fnv1a64, hashObject } from '../../../packages/core/src/hash.js';
export { matchJob, stateFromZip } from '../../../packages/core/src/filters.js';
export { recommendedJobsForProfile } from '../../../packages/core/src/search.js';
// toDraft: URL-import drafts get exactly the same shape and ids as CSV/JSON/paste drafts.
export { jobPostingToInput, toDraft } from '../../../packages/core/src/importers.js';
// Plan gating for saved-search alerts (alerts/alerts.js).
export { activePlans, limitFor } from '../../../packages/core/src/pricing.js';
