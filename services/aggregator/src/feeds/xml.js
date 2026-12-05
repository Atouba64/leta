/**
 * Tiny, dependency-free, non-validating XML parser — just enough for RSS 2.0 / RSS 1.0 / Atom.
 *
 * Security properties (feeds are untrusted input):
 *   - No DTD processing and no entity *definitions*: <!DOCTYPE …> (incl. internal subsets) is
 *     skipped, so XXE and "billion laughs" are impossible. Only the predefined XML entities and
 *     numeric references (plus a few common HTML ones) are decoded.
 *   - Bounded: max depth and max element count; malformed markup degrades gracefully
 *     (unclosed tags are closed by their parent's end tag, stray end tags are ignored).
 *
 * Output: { name, attrs, children: Element[], text } where `name` is lower-cased and keeps any
 * namespace prefix ("content:encoded", "dc:date"). `text` is the concatenated character data
 * (entities decoded, CDATA verbatim) of that element only.
 */
import { decodeEntities } from '../core.js';

export class XmlError extends Error {}

const NAME_CHAR = /[^\s/>]/;

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s=/]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(src))) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** Index of the '>' that ends the tag starting at `from`, honoring quoted attribute values. */
function tagEnd(xml, from) {
  let quote = null;
  for (let i = from; i < xml.length; i += 1) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i;
  }
  return -1;
}

/** Skip <!DOCTYPE …> including an internal subset in [ … ]. */
function doctypeEnd(xml, from) {
  let depth = 0;
  for (let i = from; i < xml.length; i += 1) {
    const c = xml[i];
    if (c === '[') depth += 1;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === '>' && depth === 0) return i;
  }
  return -1;
}

export function parseXml(xml, { maxDepth = 64, maxElements = 100_000 } = {}) {
  const src = String(xml ?? '').replace(/^﻿/, '');
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let count = 0;
  let i = 0;
  const top = () => stack[stack.length - 1];

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      top().text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top().text += decodeEntities(src.slice(i, lt));

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      top().text += src.slice(lt + 9, end === -1 ? src.length : end);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      const end = doctypeEnd(src, lt + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }

    const end = tagEnd(src, lt + 1);
    if (end === -1) {
      // Unterminated tag: treat the rest as text.
      top().text += decodeEntities(src.slice(lt));
      break;
    }
    const inner = src.slice(lt + 1, end);
    i = end + 1;

    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim().toLowerCase();
      const idx = stack.findLastIndex((el, k) => k > 0 && el.name === name);
      if (idx > 0) stack.length = idx; // close it and anything left open inside it
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    let n = 0;
    while (n < body.length && NAME_CHAR.test(body[n])) n += 1;
    const name = body.slice(0, n).toLowerCase();
    if (!name) continue;

    count += 1;
    if (count > maxElements) throw new XmlError(`too many elements (> ${maxElements})`);
    const el = { name, attrs: parseAttrs(body.slice(n)), children: [], text: '' };
    top().children.push(el);
    if (!selfClosing) {
      if (stack.length > maxDepth) throw new XmlError(`nesting deeper than ${maxDepth}`);
      stack.push(el);
    }
  }
  return root;
}

export function child(el, name) {
  return el?.children.find((c) => c.name === name) || null;
}

export function children(el, name) {
  return el ? el.children.filter((c) => c.name === name) : [];
}

export function textOf(el, name) {
  const c = name ? child(el, name) : el;
  return c ? c.text.trim() : '';
}

/** Depth-first search for the first element with one of the given names. */
export function findFirst(el, names) {
  const set = new Set([].concat(names));
  const queue = [el];
  while (queue.length) {
    const cur = queue.shift();
    if (cur !== el && set.has(cur.name)) return cur;
    queue.push(...cur.children);
  }
  return null;
}
