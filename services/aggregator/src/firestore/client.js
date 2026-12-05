/**
 * Minimal Firestore REST client (v1) — no firebase-admin, no gRPC, no dependencies.
 *
 * Supports exactly what the aggregator needs: get, batchGet, commit (atomic, chunked),
 * runQuery (incl. collection-group via allDescendants, with cursor paging), write builders
 * with update masks, preconditions and field transforms (server timestamp, increment).
 *
 * Emulator: when FIRESTORE_EMULATOR_HOST is set we talk plain HTTP to the emulator and send
 * "Authorization: Bearer owner", which the emulator treats as an admin (bypasses rules).
 *
 * Quota accounting: `stats` counts billable document reads/writes so each ingest run can
 * report (and cap) its footprint against the 50k reads / 20k writes per day free tier.
 */
import { HttpError, fetchText, sleep } from '../util/http.js';
import { decodeDocument, encodeFields, encodeValue, fieldPath } from './value.js';

export class FirestoreError extends Error {
  constructor(message, { status = 0, grpcStatus = '', details = null } = {}) {
    super(message);
    this.name = 'FirestoreError';
    this.status = status;
    this.grpcStatus = grpcStatus;
    this.details = details;
  }
}

const OPS = {
  '==': 'EQUAL',
  '!=': 'NOT_EQUAL',
  '<': 'LESS_THAN',
  '<=': 'LESS_THAN_OR_EQUAL',
  '>': 'GREATER_THAN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  'array-contains': 'ARRAY_CONTAINS',
  'array-contains-any': 'ARRAY_CONTAINS_ANY',
  in: 'IN',
  'not-in': 'NOT_IN',
};

const RETRYABLE = new Set([429, 500, 502, 503, 504]);
export const MAX_WRITES_PER_COMMIT = 400;

export class FirestoreClient {
  /**
   * @param {object} opts
   * @param {string} opts.projectId
   * @param {string} [opts.databaseId]
   * @param {string} [opts.emulatorHost]  host:port
   * @param {{ getToken(): Promise<string|null> }} [opts.tokenProvider]
   * @param {typeof fetch} [opts.fetchImpl]
   */
  constructor({ projectId, databaseId = '(default)', emulatorHost = '', tokenProvider = null, fetchImpl = globalThis.fetch, timeoutMs = 20_000, retries = 3 } = {}) {
    if (!projectId) throw new Error('FirestoreClient: projectId is required');
    this.projectId = projectId;
    this.databaseId = databaseId;
    this.emulatorHost = emulatorHost;
    this.tokenProvider = tokenProvider;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.baseUrl = emulatorHost ? `http://${emulatorHost}/v1` : 'https://firestore.googleapis.com/v1';
    this.dbPath = `projects/${projectId}/databases/${databaseId}`;
    this.docsRoot = `${this.dbPath}/documents`;
    this.stats = { reads: 0, writes: 0, requests: 0 };
  }

  docName(path) {
    return `${this.docsRoot}/${String(path).replace(/^\/+/, '')}`;
  }

  async authHeaders() {
    if (this.emulatorHost) return { authorization: 'Bearer owner' };
    const token = await this.tokenProvider?.getToken();
    if (!token) throw new FirestoreError('No Google credentials available for Firestore (set GCP_AUTH_MODE / see README)');
    return { authorization: `Bearer ${token}` };
  }

  async request(method, path, body, { allow404 = false } = {}) {
    const url = `${this.baseUrl}/${path}`;
    let attempt = 0;
    for (;;) {
      this.stats.requests += 1;
      // Credential errors are not retried here: token providers already retry their own calls.
      const auth = await this.authHeaders();
      try {
        const res = await fetchText(url, {
          method,
          headers: { ...auth, 'content-type': 'application/json', accept: 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          timeoutMs: this.timeoutMs,
          retries: 0,
          fetchImpl: this.fetchImpl,
          okStatuses: allow404 ? [200, 404] : [200],
        });
        if (res.status === 404) return null;
        return res.text ? JSON.parse(res.text) : {};
      } catch (err) {
        if (err instanceof HttpError) {
          if (RETRYABLE.has(err.status) && attempt < this.retries) {
            attempt += 1;
            await sleep(250 * 2 ** attempt + Math.random() * 250);
            continue;
          }
          let parsed = null;
          try {
            parsed = JSON.parse(err.body || 'null');
          } catch {
            /* non-JSON error body */
          }
          const e = parsed?.error || parsed?.[0]?.error || {};
          throw new FirestoreError(`Firestore ${method} ${path.split('?')[0]} failed: ${err.status} ${e.status || ''} ${e.message || err.message}`.trim(), {
            status: err.status,
            grpcStatus: e.status || '',
            details: e.details || null,
          });
        }
        if (attempt < this.retries) {
          attempt += 1;
          await sleep(250 * 2 ** attempt);
          continue;
        }
        throw err;
      }
    }
  }

  // ---------------------------------------------------------------- reads

  /** @returns {Promise<null | { id, path, data, updateTime }>} */
  async getDoc(path, { mask = null } = {}) {
    const qs = mask ? `?${mask.map((f) => `mask.fieldPaths=${encodeURIComponent(f)}`).join('&')}` : '';
    const doc = await this.request('GET', `${this.docName(path)}${qs}`, undefined, { allow404: true });
    this.stats.reads += 1;
    return doc ? decodeDocument(doc, this.docsRoot) : null;
  }

  /** @returns {Promise<Map<string, null | { id, path, data }>>} keyed by the input path */
  async batchGet(paths, { mask = null, chunkSize = 100 } = {}) {
    const out = new Map();
    const unique = [...new Set(paths)];
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      const body = { documents: chunk.map((p) => this.docName(p)) };
      if (mask) body.mask = { fieldPaths: mask };
      const results = await this.request('POST', `${this.docsRoot}:batchGet`, body);
      for (const r of results || []) {
        if (r.found) {
          const d = decodeDocument(r.found, this.docsRoot);
          out.set(d.path, d);
        } else if (r.missing) {
          out.set(r.missing.slice(this.docsRoot.length + 1), null);
        }
      }
      this.stats.reads += chunk.length;
    }
    for (const p of unique) if (!out.has(p)) out.set(p, null);
    return out;
  }

  /**
   * Structured query. `parent` is a document path for subcollection queries ('' = root).
   * where: [[field, op, value], …] (AND-ed). Pages with __name__ cursors up to `maxDocs`.
   */
  async runQuery({ collectionId, allDescendants = false, parent = '', where = [], select = null, pageSize = 300, maxDocs = 1000 } = {}) {
    const parentName = parent ? this.docName(parent) : this.docsRoot;
    const filters = where.map(([field, op, value]) => {
      if (!OPS[op]) throw new Error(`Unsupported operator ${op}`);
      return { fieldFilter: { field: { fieldPath: field }, op: OPS[op], value: encodeValue(value) } };
    });
    const base = { from: [{ collectionId, allDescendants }], orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }] };
    if (filters.length === 1) base.where = filters[0];
    else if (filters.length > 1) base.where = { compositeFilter: { op: 'AND', filters } };
    if (select) base.select = { fields: select.map((f) => ({ fieldPath: f })) };

    const docs = [];
    let cursor = null;
    while (docs.length < maxDocs) {
      const structuredQuery = { ...base, limit: Math.min(pageSize, maxDocs - docs.length) };
      if (cursor) structuredQuery.startAt = { values: [{ referenceValue: cursor }], before: false };
      const results = await this.request('POST', `${parentName}:runQuery`, { structuredQuery });
      const page = (results || []).filter((r) => r.document).map((r) => decodeDocument(r.document, this.docsRoot));
      this.stats.reads += Math.max(1, page.length);
      docs.push(...page);
      if (page.length < structuredQuery.limit) break;
      cursor = page[page.length - 1].name;
    }
    return docs;
  }

  // --------------------------------------------------------------- writes

  /**
   * Build an update/set write.
   * @param {string} path
   * @param {object} data
   * @param {object} [opts]
   * @param {string[]|true} [opts.merge]  true = mask of data's top-level keys; array = explicit field paths
   * @param {boolean} [opts.exists]       precondition
   * @param {object[]} [opts.transforms]  from serverTimestamp()/increment()
   */
  setWrite(path, data, { merge = null, exists, transforms = [] } = {}) {
    const write = { update: { name: this.docName(path), fields: encodeFields(data) } };
    if (merge === true) write.updateMask = { fieldPaths: Object.keys(data).filter((k) => data[k] !== undefined).map((k) => fieldPath(k)) };
    else if (Array.isArray(merge)) write.updateMask = { fieldPaths: merge };
    if (exists !== undefined) write.currentDocument = { exists };
    if (transforms.length) write.updateTransforms = transforms;
    return write;
  }

  deleteWrite(path) {
    return { delete: this.docName(path) };
  }

  static serverTimestamp(field) {
    return { fieldPath: fieldPath(...String(field).split('.')), setToServerValue: 'REQUEST_TIME' };
  }

  static increment(field, by = 1) {
    return { fieldPath: fieldPath(...String(field).split('.')), increment: encodeValue(by) };
  }

  /** Atomic commit of ≤ MAX_WRITES_PER_COMMIT writes. */
  async commit(writes) {
    if (!writes.length) return { commitTime: null, writeResults: [] };
    if (writes.length > MAX_WRITES_PER_COMMIT) throw new Error(`commit: max ${MAX_WRITES_PER_COMMIT} writes per call`);
    const res = await this.request('POST', `${this.docsRoot}:commit`, { writes });
    this.stats.writes += writes.length;
    return res;
  }

  /**
   * Commit in atomic chunks. Each chunk succeeds or fails independently; returns which
   * write indexes were committed so callers can record state only for durable writes.
   */
  async commitChunked(writes, { chunkSize = MAX_WRITES_PER_COMMIT } = {}) {
    const committed = [];
    const errors = [];
    for (let i = 0; i < writes.length; i += chunkSize) {
      const chunk = writes.slice(i, i + chunkSize);
      try {
        await this.commit(chunk);
        for (let j = 0; j < chunk.length; j += 1) committed.push(i + j);
      } catch (err) {
        errors.push(err);
      }
    }
    return { committed, errors };
  }
}
