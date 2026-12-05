/**
 * Extract schema.org JobPosting objects from an HTML page's JSON-LD blocks.
 * Mapping to a createJob input is done by core's jobPostingToInput (packages/core/src/importers.js)
 * so the browser importer and this service share one mapper.
 */
import { decodeEntities, normalizeWhitespace } from '../core.js';

const SCRIPT_RE = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
const MAX_BLOCKS = 20;
const MAX_BLOCK_BYTES = 512 * 1024;

function parseLenient(src) {
  const cleaned = src.trim().replace(/^<!--/, '').replace(/-->$/, '').replace(/^\s*\/\/\s*<!\[CDATA\[/, '').replace(/\/\/\s*\]\]>\s*$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // Common publisher bug: raw newlines/tabs inside JSON strings.
    try {
      return JSON.parse(cleaned.replace(/[\u0000-\u001f]+/g, ' '));
    } catch {
      return undefined;
    }
  }
}

export function extractJsonLd(html) {
  const out = [];
  let m;
  let n = 0;
  SCRIPT_RE.lastIndex = 0;
  while ((m = SCRIPT_RE.exec(String(html || ''))) && n < MAX_BLOCKS) {
    n += 1;
    if (m[1].length > MAX_BLOCK_BYTES) continue;
    const parsed = parseLenient(m[1]);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

function hasType(node, type) {
  return [].concat(node?.['@type'] || []).some((t) => String(t).replace(/^.*[/#:]/, '') === type);
}

/** Walk JSON-LD (arrays, @graph, mainEntity, itemListElement) and collect JobPostings. */
export function findJobPostings(node, out = [], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8 || out.length >= 20) return out;
  if (Array.isArray(node)) {
    for (const n of node) findJobPostings(n, out, depth + 1);
    return out;
  }
  if (hasType(node, 'JobPosting')) {
    out.push(node);
    return out;
  }
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    if (node[key]) findJobPostings(node[key], out, depth + 1);
  }
  return out;
}

/** Page <title> / og:title / meta description, for a low-confidence fallback draft. */
export function extractMeta(html) {
  const s = String(html || '').slice(0, 200_000);
  const meta = (attr, name) => {
    const re = new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${name}["'][^>]*>`, 'i');
    const tag = re.exec(s)?.[0];
    const content = tag && /\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    return content ? normalizeWhitespace(decodeEntities(content[2] ?? content[3] ?? '')) : '';
  };
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(s)?.[1];
  return {
    title: meta('property', 'og:title') || (title ? normalizeWhitespace(decodeEntities(title)) : ''),
    description: meta('property', 'og:description') || meta('name', 'description'),
  };
}
