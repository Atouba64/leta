/**
 * In-memory fake of the Firestore REST v1 API, served through a fetch() stand-in, so tests
 * exercise the real FirestoreClient (URLs, Value encoding, masks, transforms, cursors).
 * Supports: GET doc, :batchGet, :commit (update/updateMask/updateTransforms/delete), :runQuery
 * (collection + collection-group, EQUAL / AND filters, __name__ ordering, startAt cursor, limit).
 */
import { decodeFields, encodeValue } from '../../src/firestore/value.js';

function unquote(seg) {
  return seg.startsWith('`') ? seg.slice(1, -1).replace(/\\`/g, '`').replace(/\\\\/g, '\\') : seg;
}

function splitFieldPath(fp) {
  const out = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < fp.length; i += 1) {
    const c = fp[i];
    if (c === '\\' && inQuote) {
      cur += c + fp[i + 1];
      i += 1;
    } else if (c === '`') {
      inQuote = !inQuote;
      cur += c;
    } else if (c === '.' && !inQuote) {
      out.push(unquote(cur));
      cur = '';
    } else cur += c;
  }
  out.push(unquote(cur));
  return out;
}

export function createFakeFirestore({ projectId = 'test-project' } = {}) {
  const root = `projects/${projectId}/databases/(default)/documents`;
  const docs = new Map(); // path → { fields, createTime, updateTime }
  const calls = [];
  let failCommits = 0;
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const ts = () => new Date((clock += 1000)).toISOString();

  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const docOut = (path) => {
    const d = docs.get(path);
    return { name: `${root}/${path}`, fields: d.fields, createTime: d.createTime, updateTime: d.updateTime };
  };

  function applyWrite(w) {
    if (w.delete) {
      docs.delete(w.delete.slice(root.length + 1));
      return;
    }
    const path = w.update.name.slice(root.length + 1);
    const existing = docs.get(path);
    if (w.currentDocument?.exists === true && !existing) throw Object.assign(new Error('precondition: not found'), { http: 404, status: 'NOT_FOUND' });
    if (w.currentDocument?.exists === false && existing) throw Object.assign(new Error('precondition: exists'), { http: 409, status: 'ALREADY_EXISTS' });
    let fields;
    if (w.updateMask) {
      fields = { ...(existing?.fields || {}) };
      for (const fp of w.updateMask.fieldPaths) {
        const [top] = splitFieldPath(fp);
        if (top in w.update.fields) fields[top] = w.update.fields[top];
        else delete fields[top];
      }
    } else fields = { ...w.update.fields };
    for (const t of w.updateTransforms || []) {
      const [top] = splitFieldPath(t.fieldPath);
      if (t.setToServerValue === 'REQUEST_TIME') fields[top] = { timestampValue: new Date(clock).toISOString() };
      if (t.increment) {
        const prev = Number(fields[top]?.integerValue ?? fields[top]?.doubleValue ?? 0);
        fields[top] = encodeValue(prev + Number(t.increment.integerValue ?? t.increment.doubleValue));
      }
    }
    const now = ts();
    docs.set(path, { fields, createTime: existing?.createTime || now, updateTime: now });
  }

  function matches(path, data, sq, parentPath) {
    const segs = path.split('/');
    const coll = segs[segs.length - 2];
    const from = sq.from[0];
    if (coll !== from.collectionId) return false;
    const prefix = parentPath ? `${parentPath}/` : '';
    if (prefix && !path.startsWith(prefix)) return false;
    const rel = path.slice(prefix.length).split('/');
    if (!from.allDescendants && rel.length !== 2) return false;
    const filters = sq.where ? (sq.where.compositeFilter ? sq.where.compositeFilter.filters : [sq.where]) : [];
    return filters.every(({ fieldFilter: f }) => {
      const v = decodeFields({ x: data[f.field.fieldPath] || { nullValue: null } }).x;
      const want = decodeFields({ x: f.value }).x;
      if (f.op === 'EQUAL') return v === want;
      throw new Error(`fake: unsupported op ${f.op}`);
    });
  }

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method || 'GET', url, headers: init.headers || {}, body });
    const p = decodeURIComponent(u.pathname.replace(/^\/v1\//, ''));

    if (p.endsWith(':batchGet')) {
      return json(200, body.documents.map((name) => {
        const path = name.slice(root.length + 1);
        return docs.has(path) ? { found: docOut(path), readTime: ts() } : { missing: name, readTime: ts() };
      }));
    }
    if (p.endsWith(':commit')) {
      if (failCommits > 0) {
        failCommits -= 1;
        return json(400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'injected failure' } });
      }
      const snapshot = new Map(docs);
      try {
        for (const w of body.writes) applyWrite(w);
      } catch (e) {
        docs.clear();
        for (const [k, v] of snapshot) docs.set(k, v);
        return json(e.http || 400, { error: { code: e.http || 400, status: e.status || 'FAILED_PRECONDITION', message: e.message } });
      }
      return json(200, { commitTime: ts(), writeResults: body.writes.map(() => ({ updateTime: ts() })) });
    }
    if (p.endsWith(':runQuery')) {
      const parentName = p.slice(0, -':runQuery'.length);
      const parentPath = parentName === root ? '' : parentName.slice(root.length + 1);
      const sq = body.structuredQuery;
      let list = [...docs.keys()].filter((path) => matches(path, docs.get(path).fields, sq, parentPath)).sort();
      if (sq.startAt) {
        const after = sq.startAt.values[0].referenceValue.slice(root.length + 1);
        list = list.filter((path) => path > after);
      }
      if (sq.limit) list = list.slice(0, sq.limit);
      const out = list.map((path) => ({ document: docOut(path), readTime: ts() }));
      return json(200, out.length ? out : [{ readTime: ts() }]);
    }
    if ((init.method || 'GET') === 'GET') {
      const path = p.slice(root.length + 1);
      return docs.has(path) ? json(200, docOut(path)) : json(404, { error: { code: 404, status: 'NOT_FOUND', message: 'not found' } });
    }
    return json(400, { error: { code: 400, message: `fake: unhandled ${init.method} ${p}` } });
  }

  return {
    fetch,
    calls,
    root,
    docs,
    /** Decoded data of a document, or undefined. */
    get(path) {
      const d = docs.get(path);
      return d ? decodeFields(d.fields) : undefined;
    },
    /** Seed a document from plain JS data. */
    set(path, data) {
      const now = ts();
      docs.set(path, { fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, encodeValue(v)])), createTime: now, updateTime: now });
    },
    paths(prefix = '') {
      return [...docs.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
    failNextCommits(n = 1) {
      failCommits = n;
    },
    commitCount() {
      return calls.filter((c) => c.url.endsWith(':commit')).length;
    },
  };
}
