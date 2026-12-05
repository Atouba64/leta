/**
 * Firestore REST "Value" encoding/decoding.
 * Reference: https://cloud.google.com/firestore/docs/reference/rest/v1/Value
 *
 * JS → Firestore
 *   null/undefined-in-array → nullValue      boolean → booleanValue
 *   safe integer / bigint  → integerValue (string)   other finite number → doubleValue
 *   non-finite number      → nullValue (Firestore JSON would need "NaN" strings; we never want them)
 *   string → stringValue   Date → timestampValue   Uint8Array/Buffer → bytesValue (base64)
 *   Array → arrayValue (nested arrays are rejected: Firestore does not allow them)
 *   plain object → mapValue (undefined members are skipped)
 *
 * Firestore → JS: timestamps decode to ISO strings (the job schema stores ISO strings),
 * integers to Number when safe (else string), bytes to Buffer, references to their path.
 */

export function encodeValue(v, inArray = false) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'bigint') return { integerValue: v.toString() };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { nullValue: null };
    return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return { nullValue: null };
    return { timestampValue: v.toISOString() };
  }
  if (v instanceof Uint8Array) return { bytesValue: Buffer.from(v).toString('base64') };
  if (Array.isArray(v)) {
    if (inArray) throw new TypeError('Firestore does not support nested arrays');
    return { arrayValue: { values: v.map((item) => encodeValue(item, true)) } };
  }
  if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
  throw new TypeError(`Cannot encode ${typeof v} as a Firestore value`);
}

export function encodeFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    fields[k] = encodeValue(v);
  }
  return fields;
}

export function decodeValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) {
    const n = Number(v.integerValue);
    return Number.isSafeInteger(n) ? n : String(v.integerValue);
  }
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) {
    const d = new Date(v.timestampValue);
    return Number.isNaN(d.getTime()) ? v.timestampValue : d.toISOString();
  }
  if ('bytesValue' in v) return Buffer.from(v.bytesValue, 'base64');
  if ('referenceValue' in v) return v.referenceValue;
  if ('geoPointValue' in v) return { latitude: v.geoPointValue.latitude ?? 0, longitude: v.geoPointValue.longitude ?? 0 };
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  return null;
}

export function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

/** REST document → { id, path, name, data, createTime, updateTime }. `docsRoot` = "projects/…/documents". */
export function decodeDocument(doc, docsRoot) {
  const name = doc.name;
  const path = docsRoot && name.startsWith(`${docsRoot}/`) ? name.slice(docsRoot.length + 1) : name;
  return {
    id: name.slice(name.lastIndexOf('/') + 1),
    name,
    path,
    data: decodeFields(doc.fields || {}),
    createTime: doc.createTime || null,
    updateTime: doc.updateTime || null,
  };
}

const SIMPLE_SEGMENT = /^[A-Za-z_][A-Za-z_0-9]*$/;

/** Field path from segments, quoting non-identifier segments with backticks. */
export function fieldPath(...segments) {
  return segments
    .map((s) => (SIMPLE_SEGMENT.test(s) ? s : `\`${String(s).replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``))
    .join('.');
}
