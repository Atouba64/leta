/**
 * Ingest runner: for each DUE auto-ingest source → connector → createJob → validateJob →
 * diff against ingest_state/{sourceId} → write only new/changed/closed jobs.
 *
 * Firestore footprint per run (free tier: 50k reads / 20k writes per day, shared with the app):
 *   reads : 1 (config/aggregator) + 1 per source (ingest_state batchGet); first run of a source
 *           also batchGets its job ids once to preserve firstSeenAt ("bootstrap reconciliation")
 *   writes: only diffs + 1 state + 1 health per attempted source + 1 run summary, all under a
 *           hard per-run cap (INGEST_MAX_WRITES_PER_RUN, default 300). Work over the cap is
 *           deferred, not dropped: it is not recorded in state, so the next run picks it up.
 *
 * ingest_state/{sourceId}:
 *   { sourceId, connector, lastRunAt, lastSuccessAt, lastRunId, schema: 1,
 *     jobs:   { <jobId>: { h: contentHash, s: 'YYYY-MM-DD' last seen, e: expiresAt|null } },
 *     closed: { <jobId>: 'YYYY-MM-DD' }   // closed in the last 30 days (keeps firstSeenAt on reappearance)
 *     budget: { day: 'YYYY-MM-DD', used: <upstream requests today> } }
 *   (The brief asked for { jobId: contentHash }; `s`/`e` were added because windowed sources —
 *    SAM, Adzuna, RSS — need last-seen/expiry to close jobs correctly. ~70 bytes per job, so a
 *    1 MiB doc holds >12k jobs per source.)
 *
 * Failure isolation: each source runs in its own try/catch with its own timeout. The process
 * exit code is non-zero only when every attempted source failed.
 */
import { randomBytes } from 'node:crypto';
import { getConnector } from '../connectors/index.js';
import { BudgetExhaustedError, compileTitleFilter } from '../connectors/common.js';
import { createJob, validateJob } from '../core.js';
import { FirestoreClient } from '../firestore/client.js';
import { safeFetch } from '../net/safe-fetch.js';
import { USER_AGENT, fetchJson, sleep } from '../util/http.js';
import { resolveSourceConfig } from './config.js';

export const STAFF_OWNED_FIELDS = ['featured', 'featuredUntil', 'visibility'];
const CLOSED_RETENTION_DAYS = 30;
const MASS_CLOSE_GUARD = 3;

export function newRunId(now = new Date()) {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`;
}

const day = (d) => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);

export function isDue(lastRunAt, minIntervalMinutes, now) {
  if (!lastRunAt) return true;
  const last = Date.parse(lastRunAt);
  if (!Number.isFinite(last)) return true;
  const intervalMs = Math.max(0, Number(minIntervalMinutes) || 0) * 60_000;
  // Slack so a cron that fires a few seconds early (or a run that started late last time)
  // does not skip a whole cycle.
  const slack = Math.min(5 * 60_000, intervalMs * 0.1);
  return now.getTime() - last >= intervalMs - slack;
}

export function emptyState(sourceId) {
  return { sourceId, schema: 1, lastRunAt: null, lastSuccessAt: null, lastRunId: null, jobs: {}, closed: {}, budget: { day: null, used: 0 } };
}

export function normalizeState(sourceId, data) {
  const s = { ...emptyState(sourceId), ...(data || {}) };
  s.jobs = s.jobs && typeof s.jobs === 'object' ? s.jobs : {};
  s.closed = s.closed && typeof s.closed === 'object' ? s.closed : {};
  s.budget = s.budget && typeof s.budget === 'object' ? s.budget : { day: null, used: 0 };
  return s;
}

/** Budget-aware HTTP surface handed to connectors. */
export function createConnectorHttp({ limit = null, used = 0, signal, fetchImpl = globalThis.fetch, safeFetchImpl = safeFetch } = {}) {
  let count = 0;
  const take = () => {
    if (limit != null && used + count >= limit) throw new BudgetExhaustedError();
    count += 1;
  };
  return {
    get requests() {
      return count;
    },
    async json(url, opts = {}) {
      take();
      // Budgeted upstreams (SAM, Adzuna) count retries against the daily quota, so don't retry.
      return fetchJson(url, { timeoutMs: 20_000, retries: limit != null ? 0 : 1, ...opts, signal, fetchImpl });
    },
    async safeText(url, opts = {}) {
      take();
      return safeFetchImpl(url, { accept: opts.accept, maxBytes: opts.maxBytes, timeoutMs: opts.timeoutMs, signal });
    },
    /**
     * Streaming GET for large official extracts (e.g. the SAM.gov nightly CSV). Fixed, trusted
     * URLs only — never user/console input. 304 is returned as a status, not thrown.
     * @returns {Promise<{ status: number, headers: Headers, body: AsyncIterable<Uint8Array> }>}
     */
    async stream(url, opts = {}) {
      if (opts.budgeted !== false) take();
      const timeout = AbortSignal.timeout(opts.timeoutMs || 120_000);
      const res = await fetchImpl(url, {
        headers: { 'user-agent': USER_AGENT, ...(opts.headers || {}) },
        redirect: 'follow',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.status === 304) {
        await res.body?.cancel?.();
        return { status: 304, headers: res.headers, body: [] };
      }
      if (!res.ok) {
        await res.body?.cancel?.();
        return { status: res.status, headers: res.headers, body: [] };
      }
      return { status: res.status, headers: res.headers, body: res.body };
    },
  };
}

function stripStaffFields(job) {
  const out = { ...job };
  for (const f of STAFF_OWNED_FIELDS) delete out[f];
  return out;
}

/**
 * @param {object} opts
 * @param {FirestoreClient|null} opts.fs      null → no Firestore (dry-run only)
 * @param {object[]} opts.sources             registry entries with connectors
 * @param {object} opts.config                loadConfig()
 * @param {object} opts.env
 * @param {object} opts.log
 */
export async function runIngest({
  fs,
  sources,
  config,
  env = process.env,
  log,
  telemetry = null,
  now = () => new Date(),
  dryRun = false,
  force = false,
  only = [],
  signal,
  httpFactory = createConnectorHttp,
  connectorLookup = getConnector,
  onCreatedJobs = null,
  onValidJobs = null,
  sleepImpl = sleep,
}) {
  const started = now();
  const runId = newRunId(started);
  const rlog = log.child({ runId, dryRun });
  const counters = telemetry
    ? { runs: telemetry.counter('ingest_source_runs_total', 'Ingest source runs by status'), writes: telemetry.counter('ingest_job_writes_total', 'Job document writes by operation') }
    : null;

  let selected = sources.filter((s) => s.connector);
  if (config.ingest.sources.length) selected = selected.filter((s) => config.ingest.sources.includes(s.id));
  if (only.length) {
    for (const id of only) if (!selected.some((s) => s.id === id)) rlog.warn('requested source is not an enabled auto-ingest source', { sourceId: id });
    selected = selected.filter((s) => only.includes(s.id));
  }

  // ---- shared reads: config doc + all state docs (1 + N reads)
  let remote = {};
  const states = new Map();
  if (fs) {
    try {
      remote = (await fs.getDoc('config/aggregator'))?.data || {};
    } catch (err) {
      rlog.warn('config/aggregator unreadable; using env + registry defaults', { error: err.message });
    }
    try {
      const docs = await fs.batchGet(selected.map((s) => `ingest_state/${s.id}`));
      for (const s of selected) {
        const d = docs.get(`ingest_state/${s.id}`);
        states.set(s.id, { exists: Boolean(d), state: normalizeState(s.id, d?.data) });
      }
    } catch (err) {
      if (!dryRun) throw err; // without state we cannot diff safely
      rlog.warn('ingest_state unreadable; dry-run continues with empty state', { error: err.message });
    }
  }
  for (const s of selected) if (!states.has(s.id)) states.set(s.id, { exists: false, state: emptyState(s.id) });

  // Oldest-run first, so a source starved by the write cap gets priority next time.
  selected.sort((a, b) => String(states.get(a.id).state.lastRunAt || '').localeCompare(String(states.get(b.id).state.lastRunAt || '')));

  const budget = { limit: config.ingest.maxWritesPerRun, used: 0 };
  const reserved = 1; // run summary doc
  const results = {};
  const createdJobs = [];

  for (let idx = 0; idx < selected.length; idx += 1) {
    if (signal?.aborted) {
      results[selected[idx].id] = { sourceId: selected[idx].id, status: 'aborted' };
      continue;
    }
    const source = selected[idx];
    const remainingSources = selected.length - idx;
    const res = await runSource({
      source,
      fs,
      remote,
      env,
      config,
      log: rlog.child({ sourceId: source.id }),
      now: now(),
      runId,
      dryRun,
      force,
      signal,
      httpFactory,
      connectorLookup,
      onValidJobs,
      sleepImpl,
      entry: states.get(source.id),
      // Fair share of what's left; leftovers roll forward to later sources.
      writeAllowance: Math.max(0, Math.floor((budget.limit - budget.used - reserved) / remainingSources)),
    });
    budget.used += res.writes || 0;
    results[source.id] = res.summary;
    createdJobs.push(...(res.createdJobs || []));
    counters?.runs.add(1, { source: source.id, status: res.summary.status });
    for (const op of ['created', 'updated', 'closed']) if (res.summary[op]) counters?.writes.add(res.summary[op], { source: source.id, op });
  }

  // ---- saved-search alerts (best effort; never fails the run)
  let alerts = { skipped: 'disabled' };
  if (!dryRun && fs && onCreatedJobs && createdJobs.length) {
    try {
      alerts = await onCreatedJobs(createdJobs, { runId });
    } catch (err) {
      rlog.warn('alerts failed', { error: err.message });
      alerts = { error: err.message };
    }
  } else if (!createdJobs.length) {
    alerts = { skipped: 'no_new_jobs' };
  }

  const attempted = Object.values(results).filter((r) => ['ok', 'partial', 'failed'].includes(r.status));
  const failed = attempted.filter((r) => r.status === 'failed');
  const status = !attempted.length ? 'idle' : failed.length === attempted.length ? 'failed' : failed.length || attempted.some((r) => r.status === 'partial') ? 'partial' : 'ok';
  const totals = {};
  for (const r of Object.values(results)) for (const k of ['fetched', 'valid', 'invalid', 'created', 'updated', 'unchanged', 'closed', 'deferred']) totals[k] = (totals[k] || 0) + (r[k] || 0);
  const finished = now();
  const summary = {
    runId,
    status,
    dryRun,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: finished - started,
    trigger: env.CLOUD_RUN_EXECUTION ? `cloud-run:${env.CLOUD_RUN_EXECUTION}` : env.CONTAINER_APP_JOB_EXECUTION_NAME ? `aca:${env.CONTAINER_APP_JOB_EXECUTION_NAME}` : 'manual',
    version: config.version,
    totals,
    writeBudget: { limit: budget.limit, used: budget.used },
    sources: results,
    alerts,
    firestore: fs ? { ...fs.stats } : null,
  };

  if (!dryRun && fs && attempted.length) {
    try {
      await fs.commit([fs.setWrite(`ingest_runs/${runId}`, summary)]);
    } catch (err) {
      rlog.warn('could not write ingest_runs summary', { error: err.message });
    }
  }
  rlog.info('ingest run finished', { status, totals, writeBudget: summary.writeBudget, firestore: summary.firestore, alerts });
  return { runId, status, exitCode: status === 'failed' ? 1 : 0, summary, createdJobs };
}

async function runSource({ source, fs, remote, env, config, log, now, runId, dryRun, force, signal, httpFactory, connectorLookup, onValidJobs, sleepImpl, entry, writeAllowance }) {
  const t0 = Date.now();
  const type = source.connector?.type;
  const connector = connectorLookup(type);
  const state = entry.state;
  const nowIso = now.toISOString();
  const today = day(now);
  const summary = { sourceId: source.id, connector: type, status: 'ok', fetched: 0, valid: 0, invalid: 0, filtered: 0, expired: 0, duplicates: 0, created: 0, updated: 0, unchanged: 0, closed: 0, deferred: 0, requests: 0, warnings: [] };
  const finish = (extra = {}) => ({ ...extra, summary: { ...summary, durationMs: Date.now() - t0 } });
  const saveMeta = (stateMode) => {
    summary.durationMs = Date.now() - t0;
    return writeHealth({ fs, dryRun, source, summary, state, runId, nowIso, today, stateMode });
  };

  if (!connector) {
    summary.status = 'failed';
    summary.error = `unknown connector type "${type}"`;
    log.error('source failed', { error: summary.error });
    return finish({ writes: await saveMeta('meta') });
  }

  const cfg = resolveSourceConfig(source, remote, env, connector);
  if (!cfg.enabled) {
    summary.status = 'disabled';
    return finish({ writes: 0 });
  }
  if (!force && !isDue(state.lastRunAt, cfg.minIntervalMinutes, now)) {
    summary.status = 'not_due';
    summary.nextDueAt = new Date(Date.parse(state.lastRunAt) + cfg.minIntervalMinutes * 60_000).toISOString();
    return finish({ writes: 0 });
  }
  const reason = connector.missingConfig(cfg);
  if (reason) {
    summary.status = 'skipped';
    summary.skipReason = reason;
    log.info('source skipped', { reason });
    return finish({ writes: await saveMeta('meta') });
  }

  // ---- fetch
  const usedToday = state.budget?.day === today ? Number(state.budget.used) || 0 : 0;
  const csignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(config.ingest.connectorTimeoutMs)]) : AbortSignal.timeout(config.ingest.connectorTimeoutMs);
  const http = httpFactory({ limit: cfg.dailyRequestBudget ?? null, used: usedToday, signal: csignal });
  let out;
  try {
    out = await connector.fetch({ source, config: cfg, http, log, now, signal: csignal, sleep: (ms) => sleepImpl(ms, csignal), cursor: state.cursor || {} });
  } catch (err) {
    summary.requests = http.requests;
    summary.status = 'failed';
    summary.error = String(err.message || err).slice(0, 500);
    state.budget = { day: today, used: usedToday + http.requests };
    log.error('source failed', { error: err });
    return finish({ writes: await saveMeta('meta') });
  }
  summary.requests = http.requests;
  summary.warnings = (out.warnings || []).slice(0, 10);
  state.budget = { day: today, used: usedToday + http.requests };
  // Connector-owned cursor (e.g. ETag/Last-Modified of a bulk extract), persisted in state.
  if (out.cursor) state.cursor = out.cursor;
  if (out.stats) summary.stats = out.stats;
  // A connector may change semantics per run (SAM: CSV run = full snapshot, API run = window).
  const snapshot = out.snapshot ?? connector.snapshot;
  if (out.notModified) summary.notModified = true;

  // ---- normalize + validate + filter + dedupe
  const filter = compileTitleFilter(cfg.titleFilter, log);
  const jobsNow = new Map();
  let loggedInvalid = 0;
  for (const raw of out.items || []) {
    summary.fetched += 1;
    let job;
    try {
      job = createJob(raw, source);
    } catch (err) {
      summary.invalid += 1;
      if (loggedInvalid++ < 3) log.warn('createJob threw', { error: err.message });
      continue;
    }
    if (filter && !filter.test(job.title)) {
      summary.filtered += 1;
      continue;
    }
    const v = validateJob(job);
    if (!v.ok) {
      summary.invalid += 1;
      if (loggedInvalid++ < 3) log.warn('invalid job dropped', { externalId: job.externalId, errors: v.errors });
      continue;
    }
    if (job.expiresAt && job.expiresAt < nowIso) {
      summary.expired += 1;
      continue;
    }
    if (jobsNow.has(job.id)) {
      summary.duplicates += 1;
      continue;
    }
    jobsNow.set(job.id, job);
  }
  summary.valid = jobsNow.size;
  if (onValidJobs && jobsNow.size) {
    try {
      await onValidJobs([...jobsNow.values()], { source, summary });
    } catch (err) {
      log.warn('onValidJobs callback failed', { error: err.message });
    }
  }

  // ---- diff
  const creates = [];
  const reopens = [];
  const updates = [];
  const unchanged = [];
  for (const job of jobsNow.values()) {
    const prev = state.jobs[job.id];
    if (prev) (prev.h === job.contentHash ? unchanged : updates).push(job);
    else if (state.closed[job.id]) reopens.push(job);
    else creates.push(job);
  }

  // First run for this source (no state doc): find docs that already exist so we keep their
  // firstSeenAt instead of overwriting them. One-time cost of N reads.
  if (!entry.exists && creates.length && fs && !dryRun) {
    try {
      const existing = await fs.batchGet(creates.map((j) => `jobs/${j.id}`), { mask: ['firstSeenAt'] });
      for (let i = creates.length - 1; i >= 0; i -= 1) {
        if (existing.get(`jobs/${creates[i].id}`)) reopens.push(...creates.splice(i, 1));
      }
    } catch (err) {
      log.warn('bootstrap reconciliation failed; treating all as new', { error: err.message });
    }
  }

  // ---- closures
  const prevIds = Object.keys(state.jobs);
  const snapshotCloseAllowed = snapshot && !out.notModified && out.complete !== false && !(jobsNow.size === 0 && prevIds.length > MASS_CLOSE_GUARD);
  if (snapshot && !out.notModified && !snapshotCloseAllowed && prevIds.length) {
    summary.warnings.push(out.complete === false ? 'incomplete fetch: snapshot closures skipped this run' : 'empty result with existing jobs: closures skipped (mass-close guard)');
  }
  const closes = [];
  let notModifiedKept = 0;
  for (const id of prevIds) {
    if (jobsNow.has(id)) continue;
    const e = state.jobs[id];
    const expired = Boolean(e?.e && e.e < nowIso);
    if (out.notModified) {
      // Upstream says nothing changed (HTTP 304): only deadlines can close jobs.
      if (expired) closes.push(id);
      else notModifiedKept += 1;
      continue;
    }
    const stale = !snapshot && connector.staleAfterDays && e?.s && daysBetween(e.s, today) > connector.staleAfterDays;
    if (expired || stale || snapshotCloseAllowed) closes.push(id);
  }

  // ---- apply the write allowance (2 writes reserved for state + health)
  const ops = [
    ...creates.map((job) => ({ op: 'create', id: job.id, job })),
    ...reopens.map((job) => ({ op: 'reopen', id: job.id, job })),
    ...updates.map((job) => ({ op: 'update', id: job.id, job })),
    ...closes.map((id) => ({ op: 'close', id })),
  ];
  const allowance = Math.max(0, writeAllowance - 2);
  const planned = ops.slice(0, allowance);
  summary.deferred = ops.length - planned.length;
  if (summary.deferred) summary.warnings.push(`write cap reached: ${summary.deferred} writes deferred to the next run`);

  const ingestMeta = { connector: type, sourceId: source.id, runId, fetchedAt: nowIso };
  const writes = fs
    ? planned.map(({ op, id, job }) => {
      const path = `jobs/${id}`;
      if (op === 'create') return fs.setWrite(path, { ...job, firstSeenAt: nowIso, updatedAt: nowIso, closedAt: null, ingest: ingestMeta });
      if (op === 'close') return fs.setWrite(path, { status: 'closed', closedAt: nowIso, updatedAt: nowIso, ingest: ingestMeta }, { merge: true });
      // update / reopen: never overwrite firstSeenAt or staff-owned fields.
      return fs.setWrite(path, { ...stripStaffFields(job), updatedAt: nowIso, closedAt: null, ingest: ingestMeta }, { merge: true });
    })
    : [];

  let committed = planned.map((_, i) => i);
  let commitErrors = [];
  if (!dryRun && fs) {
    ({ committed, errors: commitErrors } = await fs.commitChunked(writes));
  }
  const committedSet = new Set(committed);
  const createdJobs = [];
  planned.forEach((p, i) => {
    if (!committedSet.has(i)) return;
    if (p.op === 'close') {
      summary.closed += 1;
      delete state.jobs[p.id];
      state.closed[p.id] = today;
      return;
    }
    if (p.op === 'create') {
      summary.created += 1;
      createdJobs.push(p.job);
    } else summary.updated += 1;
    state.jobs[p.id] = { h: p.job.contentHash, s: today, e: p.job.expiresAt || null };
    delete state.closed[p.id];
  });
  summary.unchanged = unchanged.length + notModifiedKept;
  for (const job of unchanged) state.jobs[job.id] = { h: job.contentHash, s: today, e: job.expiresAt || null };
  for (const [id, closedDay] of Object.entries(state.closed)) if (daysBetween(closedDay, today) > CLOSED_RETENTION_DAYS) delete state.closed[id];

  if (commitErrors.length) {
    summary.status = 'partial';
    summary.error = commitErrors.map((e) => e.message).join('; ').slice(0, 500);
    log.error('some job writes failed', { error: summary.error });
  } else if (out.complete === false) {
    summary.status = 'partial';
  }
  summary.activeJobs = Object.keys(state.jobs).length;

  const metaWrites = await saveMeta('full');
  log.info('source done', { status: summary.status, fetched: summary.fetched, valid: summary.valid, created: summary.created, updated: summary.updated, closed: summary.closed, unchanged: summary.unchanged, deferred: summary.deferred, requests: summary.requests });
  return finish({ writes: (dryRun ? 0 : committed.length) + metaWrites, createdJobs: dryRun ? [] : createdJobs });
}

/**
 * Write sources_health/{id} and ingest_state/{id} together.
 * stateMode 'full' rewrites the whole state doc (after a successful fetch); 'meta' merges only
 * run metadata (failure/skip) so the jobs map is untouched.
 */
async function writeHealth({ fs, dryRun, source, summary, state, runId, nowIso, today, stateMode }) {
  if (dryRun || !fs) return 0;
  const ok = summary.status === 'ok' || summary.status === 'partial';
  state.lastRunAt = nowIso;
  state.lastRunId = runId;
  if (ok) state.lastSuccessAt = nowIso;
  state.sourceId = source.id;
  state.connector = summary.connector;

  const health = {
    sourceId: source.id,
    sourceName: source.name,
    connector: summary.connector,
    lastRunAt: nowIso,
    lastRunId: runId,
    lastStatus: summary.status,
    lastDurationMs: summary.durationMs ?? null,
    counts: { fetched: summary.fetched, valid: summary.valid, invalid: summary.invalid, created: summary.created, updated: summary.updated, unchanged: summary.unchanged, closed: summary.closed, deferred: summary.deferred },
    warnings: summary.warnings.slice(0, 5),
    requestsToday: state.budget?.day === today ? state.budget.used : 0,
    activeJobs: Object.keys(state.jobs).length,
  };
  const transforms = [];
  if (ok) Object.assign(health, { lastSuccessAt: nowIso, lastError: null, consecutiveFailures: 0, skipReason: null });
  else if (summary.status === 'skipped') Object.assign(health, { skipReason: summary.skipReason });
  else {
    Object.assign(health, { lastError: summary.error || 'unknown error', lastErrorAt: nowIso });
    transforms.push(FirestoreClient.increment('consecutiveFailures', 1));
  }

  const stateWrite = stateMode === 'full'
    ? fs.setWrite(`ingest_state/${source.id}`, state)
    : fs.setWrite(`ingest_state/${source.id}`, { sourceId: source.id, connector: summary.connector, lastRunAt: nowIso, lastRunId: runId, budget: state.budget }, { merge: true });
  try {
    await fs.commit([stateWrite, fs.setWrite(`sources_health/${source.id}`, health, { merge: true, transforms })]);
    return 2;
  } catch (err) {
    summary.warnings.push(`state/health write failed: ${err.message}`);
    return 0;
  }
}
