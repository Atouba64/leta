/**
 * Parse a pasted work order (text and/or link) into calculator inputs + a job draft seed.
 * Heuristic and conservative: anything we're unsure about is left null for the tech to fill.
 * Pure function — nothing is fetched, so login-walled tickets stay on the tech's device.
 */
import { parsePay } from './pay.js';
import { sourceForUrl } from './registry.js';
import { inferSkills, parseLocation } from './taxonomy.js';
import { normalizeWhitespace, safeUrl } from './text.js';

const NUM = '(\\d+(?:\\.\\d+)?)';

function findUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"')]+/i);
  return m ? safeUrl(m[0].replace(/[.,;]+$/, '')) : null;
}

function parseBlended(text) {
  // "$100 for the first 2 hours, then $40/hr" | "$95 first 1 hr + $35 per additional hour"
  const re = new RegExp(
    `\\$\\s?${NUM}\\s*(?:for\\s+)?(?:the\\s+)?(?:first\\s+)?${NUM}\\s*(?:hours?|hrs?)\\b[^$]{0,60}?\\$\\s?${NUM}\\s*(?:\\/|per|an?|each)\\s*(?:additional\\s+)?(?:hr|hour)`,
    'i',
  );
  const m = text.match(re);
  if (!m) return null;
  return { baseAmount: Number(m[1]), baseHours: Number(m[2]), hourlyAfter: Number(m[3]) };
}

function parseHours(text) {
  const out = { estHours: null, maxHours: null };
  const max = text.match(new RegExp(`(?:up to|max(?:imum)?(?: of)?|not to exceed|nte)\\s*${NUM}\\s*(?:hours?|hrs?)`, 'i'));
  if (max) out.maxHours = Number(max[1]);
  const range = text.match(new RegExp(`${NUM}\\s*(?:-|–|to)\\s*${NUM}\\s*(?:hours?|hrs?)\\b`, 'i'));
  if (range) {
    out.estHours = (Number(range[1]) + Number(range[2])) / 2;
    if (!out.maxHours) out.maxHours = Number(range[2]);
    return out;
  }
  const est = text.match(new RegExp(`(?:approx(?:imately|\\.)?|about|around|est(?:imated|\\.)?|expected|duration:?|~)\\s*${NUM}\\s*(?:hours?|hrs?)\\b`, 'i'));
  if (est) {
    out.estHours = Number(est[1]);
    return out;
  }
  const plain = text.match(new RegExp(`\\b${NUM}\\s*(?:hours?|hrs?)\\b(?!\\s*(?:\\/|per|ago))`, 'i'));
  if (plain) out.estHours = Number(plain[1]);
  if (out.estHours == null && out.maxHours != null) out.estHours = out.maxHours;
  return out;
}

function parseMiles(text) {
  const m = text.match(new RegExp(`${NUM}\\s*(?:mi|miles)\\b(?:\\s*(?:away|one[- ]way|from you))?`, 'i'));
  return m ? Number(m[1]) : null;
}

function firstMeaningfulLine(text) {
  for (const raw of String(text || '').split(/\n+/)) {
    const line = normalizeWhitespace(raw);
    if (line.length >= 6 && !/^https?:\/\//i.test(line) && !/^\$/.test(line)) return line.slice(0, 140);
  }
  return null;
}

function requirementLines(text) {
  return String(text || '')
    .split(/\n+|(?<=\.)\s+/)
    .map((l) => normalizeWhitespace(l))
    .filter((l) => l.length > 8 && l.length < 200 && /\b(required|must|need(?:ed|s)? to|bring|certif|background check|drug (?:test|screen)|insurance|clearance)\b/i.test(l))
    .slice(0, 8);
}

/**
 * @param {string} text pasted ticket text (may include a URL)
 * @returns {{
 *   url:string|null, sourceId:string|null, sourceName:string|null, title:string|null,
 *   payType:'fixed'|'hourly'|'blended'|null, amount:number|null,
 *   blended:{baseAmount:number,baseHours:number,hourlyAfter:number}|null,
 *   estHours:number|null, maxHours:number|null, travelMilesOneWay:number|null,
 *   location:{city:string|null,state:string|null,zip:string|null,remote:boolean},
 *   skills:string[], requirements:string[], confidence:number, missing:string[]
 * }}
 */
export function parseTicketText(text) {
  const s = String(text || '');
  const url = findUrl(s);
  const source = url ? sourceForUrl(url) : null;
  const blended = parseBlended(s);
  const pay = blended ? null : parsePay(s);
  const hours = parseHours(s);

  let payType = null;
  let amount = null;
  if (blended) {
    payType = 'blended';
  } else if (pay && pay.min != null) {
    payType = pay.period === 'hour' ? 'hourly' : 'fixed';
    amount = pay.min; // conservative: for a range, evaluate the low end
  }

  const result = {
    url,
    sourceId: source?.id || null,
    sourceName: source?.name || null,
    title: firstMeaningfulLine(s),
    payType,
    amount,
    blended,
    estHours: hours.estHours,
    maxHours: hours.maxHours,
    travelMilesOneWay: parseMiles(s),
    location: parseLocation(s),
    skills: inferSkills(s),
    requirements: requirementLines(s),
  };

  const missing = [];
  if (!result.payType) missing.push('pay');
  if (result.estHours == null) missing.push('estimated hours');
  if (result.travelMilesOneWay == null) missing.push('distance');
  result.missing = missing;
  result.confidence = Math.round(((3 - missing.length) / 3) * 100) / 100;
  return result;
}

/** Map a parsed ticket onto calculator inputs (only the fields we found). */
export function ticketToCalculatorInput(parsed, source = null) {
  const input = {};
  if (parsed.payType) input.payType = parsed.payType;
  if (parsed.amount != null) input.amount = parsed.amount;
  if (parsed.blended) input.blended = parsed.blended;
  if (parsed.estHours != null) input.estHours = parsed.estHours;
  if (parsed.maxHours != null) input.maxHours = parsed.maxHours;
  if (parsed.travelMilesOneWay != null) input.travelMilesOneWay = parsed.travelMilesOneWay;
  const feePct = source?.economics?.providerFeePct;
  if (Number.isFinite(feePct)) input.platformFeePct = feePct;
  return input;
}
