/**
 * Small synchronous, dependency-free hashing for IDs and change detection.
 * NOT cryptographic — never use for secrets or signatures.
 */

/** 64-bit FNV-1a rendered as 16 hex chars (computed with BigInt for portability). */
export function fnv1a64(input) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const str = String(input ?? '');
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    // Feed UTF-16 code units as two bytes so non-ASCII input hashes deterministically.
    hash ^= BigInt(code & 0xff);
    hash = (hash * prime) & 0xffffffffffffffffn;
    code >>= 8;
    if (code) {
      hash ^= BigInt(code);
      hash = (hash * prime) & 0xffffffffffffffffn;
    }
  }
  return hash.toString(16).padStart(16, '0');
}

/** Stable JSON stringify (sorted keys) so equal objects hash equally. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function hashObject(value) {
  return fnv1a64(stableStringify(value));
}
