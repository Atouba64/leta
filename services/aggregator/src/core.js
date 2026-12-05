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
export { autoIngestSources, getSource, isLoginWalledUrl, sourceForUrl, SOURCES } from '../../../packages/core/src/registry.js';
export { decodeEntities, escapeHtml, normalizeWhitespace, safeUrl, stripHtml, truncate } from '../../../packages/core/src/text.js';
export { formatLocation, normalizeState, US_STATES } from '../../../packages/core/src/taxonomy.js';
export { formatPay } from '../../../packages/core/src/pay.js';
export { fnv1a64, hashObject } from '../../../packages/core/src/hash.js';
export { matchJob } from '../../../packages/core/src/filters.js';
export { jobPostingToInput } from '../../../packages/core/src/importers.js';

import * as importers from '../../../packages/core/src/importers.js';
import { contentHash as hashOf, createJob as create, jobDocId as docId } from '../../../packages/core/src/schema.js';
import { fnv1a64 as fnv } from '../../../packages/core/src/hash.js';

/**
 * Turn a createJob input into a reviewable client draft, exactly like core's
 * importers.toDraft (status 'draft', sourceId 'leta-client', ids scoped per client).
 *
 * Uses core's exported `toDraft` when the lead exports it; the fallback below mirrors
 * packages/core/src/importers.js toDraft() so URL-import drafts have the same shape as
 * CSV/JSON/paste drafts. Delete the fallback once `toDraft` is exported.
 */
export function toDraft(input, { clientId = null, sourceLabel = 'Import' } = {}) {
  if (typeof importers.toDraft === 'function') return importers.toDraft(input, { clientId, sourceLabel });
  const job = create({ ...input, sourceId: 'leta-client', sourceName: 'Leta', status: 'draft', applyMode: 'leta' });
  job.import = { label: sourceLabel, originalExternalId: input.externalId || null, originalUrl: input.externalUrl || null };
  job.clientId = clientId;
  job.externalUrl = null;
  const ref = input.externalId || fnv(`${job.title}|${job.location.city}|${job.schedule.startDate}`);
  job.id = docId('leta-client', fnv(`${clientId || 'anon'}|${ref}`));
  job.contentHash = hashOf(job);
  return job;
}
