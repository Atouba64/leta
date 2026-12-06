/**
 * Job search: matching, sorting and URL-query (de)serialization.
 * Used by the jobs board (browser) and saved-search alerts (aggregator service).
 *
 * Query shape:
 *   { q, skills[], kinds[], categories[], groups[], states[], remote, minHourly, sourceIds[], applyModes[] }
 */
import { hourlyEquivalent } from './pay.js';
import { categoryOf, SOURCE_CATEGORIES } from './registry.js';
import { skillLabel } from './taxonomy.js';

export const SORTS = {
  newest: 'Newest',
  pay: 'Highest pay',
  closing: 'Closing soon',
  relevance: 'Best match',
};

export function emptyQuery() {
  return { q: '', skills: [], kinds: [], categories: [], groups: [], states: [], remote: false, minHourly: null, sourceIds: [], applyModes: [] };
}

const STATE_NAMES = {
  AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california',
  CO: 'colorado', CT: 'connecticut', DE: 'delaware', FL: 'florida', GA: 'georgia',
  HI: 'hawaii', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa',
  KS: 'kansas', KY: 'kentucky', LA: 'louisiana', ME: 'maine', MD: 'maryland',
  MA: 'massachusetts', MI: 'michigan', MN: 'minnesota', MS: 'mississippi', MO: 'missouri',
  MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire', NJ: 'new jersey',
  NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota', OH: 'ohio',
  OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania', RI: 'rhode island', SC: 'south carolina',
  SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah', VT: 'vermont',
  VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin', WY: 'wyoming',
  DC: 'district of columbia', PR: 'puerto rico',
};

const STATE_BY_NAME = Object.fromEntries(Object.entries(STATE_NAMES).map(([code, name]) => [name, code]));
const MULTIWORD_STATES = Object.keys(STATE_BY_NAME)
  .filter((n) => n.includes(' '))
  .sort((a, b) => b.length - a.length);

// USPS 3-digit ZIP prefix ranges -> USPS state code.
const ZIP_RANGES = [
  [5, 5, 'NY'], [6, 9, 'PR'], [10, 27, 'MA'], [28, 29, 'RI'], [30, 38, 'NH'],
  [39, 49, 'ME'], [50, 59, 'VT'], [60, 69, 'CT'], [70, 89, 'NJ'], [100, 149, 'NY'],
  [150, 196, 'PA'], [197, 199, 'DE'], [200, 200, 'DC'], [201, 201, 'VA'], [202, 205, 'DC'],
  [206, 219, 'MD'], [220, 246, 'VA'], [247, 268, 'WV'], [270, 289, 'NC'], [290, 299, 'SC'],
  [300, 319, 'GA'], [320, 349, 'FL'], [350, 369, 'AL'], [370, 385, 'TN'], [386, 397, 'MS'],
  [398, 399, 'GA'], [400, 427, 'KY'], [430, 459, 'OH'], [460, 479, 'IN'], [480, 499, 'MI'],
  [500, 528, 'IA'], [530, 549, 'WI'], [550, 567, 'MN'], [569, 569, 'DC'], [570, 577, 'SD'],
  [580, 588, 'ND'], [590, 599, 'MT'], [600, 629, 'IL'], [630, 658, 'MO'], [660, 679, 'KS'],
  [680, 693, 'NE'], [700, 714, 'LA'], [716, 729, 'AR'], [730, 749, 'OK'], [750, 799, 'TX'],
  [800, 816, 'CO'], [820, 831, 'WY'], [832, 838, 'ID'], [840, 847, 'UT'], [850, 865, 'AZ'],
  [870, 884, 'NM'], [885, 885, 'TX'], [889, 898, 'NV'], [900, 961, 'CA'], [967, 968, 'HI'],
  [970, 979, 'OR'], [980, 994, 'WA'], [995, 999, 'AK'],
];

const DMV_STATES = new Set(['DC', 'MD', 'VA']);

/** Map a 3- or 5-digit US ZIP code (or prefix) to its 2-letter USPS state code, or null. */
export function stateFromZip(zip) {
  const m = /^(\d{3})/.exec(String(zip || '').trim());
  if (!m) return null;
  const p = Number.parseInt(m[1], 10);
  for (const [lo, hi, st] of ZIP_RANGES) {
    if (p >= lo && p <= hi) return st;
  }
  return null;
}

/**
 * Bidirectional field-IT concept clusters: tools, objects, hardware, vendors, abbreviations, and 1099 slang.
 * Keys inside each group map queries in either direction without breaking short-token word boundaries (#25).
 */
export const SEARCH_CONCEPTS = [
  {
    id: 'cabling',
    skills: ['cabling'],
    terms: [
      'cabling', 'low voltage', 'low-voltage', 'structured cabling', 'cat5', 'cat5e', 'cat6', 'cat6a', 'cat7',
      'rj45', 'rj11', 'ethernet', 'punchdown', 'punch-down', 'punch down', 'crimper', 'crimp', 'keystone',
      'patch panel', 'cable', 'cables', 'cable drop', 'cable drops', 'coax', 'rg6', 'rg59', 'bnc', 'j-hook', 'conduit', 'fish tape',
      'toner', 'tone probe', 'fluke', '110 block', '66 block', 'mdf', 'idf', 'biscuit jack', 'wall jack',
      'bicsi', 'cable pull', 'pulling cable', 'terminate', 'termination',
    ],
  },
  {
    id: 'fiber',
    skills: [],
    terms: [
      'fiber', 'fiber optic', 'fiber optics', 'splicing', 'splicer', 'fusion splicer', 'otdr', 'sfp',
      'lc fiber', 'sc fiber', 'apc', 'upc', 'singlemode', 'multimode', 'dark fiber', 'ftth', 'fios', 'osp', 'cleaver',
    ],
  },
  {
    id: 'networking',
    skills: ['networking'],
    terms: [
      'networking', 'network', 'switch', 'switches', 'router', 'routers', 'firewall', 'firewalls',
      'cisco', 'meraki', 'juniper', 'aruba', 'ubiquiti', 'unifi', 'fortinet', 'fortigate', 'palo alto',
      'sonicwall', 'cradlepoint', 'peplink', 'sd-wan', 'sdwan', 'vlan', 'wan', 'lan', 'console', 'console cable',
      'rollover', 'putty', 'modem', 'gateway', 'layer 2', 'layer 3', 'server rack', 'patch panel', 'subnet',
    ],
  },
  {
    id: 'wireless',
    skills: ['wireless'],
    terms: [
      'wireless', 'wifi', 'wi-fi', 'wlan', 'access point', 'access points', 'ap', 'ekahau',
      'heatmap', 'site survey', 'mesh', 'antenna', 'unifi', 'aruba', 'meraki', 'ruckus',
    ],
  },
  {
    id: 'pos',
    skills: ['pos'],
    terms: [
      'pos', 'point of sale', 'point-of-sale', 'register', 'cash register', 'pinpad', 'pin pad',
      'emv', 'verifone', 'ingenico', 'pax', 'clover', 'toast', 'square', 'aloha', 'micros', 'ncr',
      'receipt printer', 'cash drawer', 'barcode scanner', 'checkout lane', 'cash till', 'self checkout', 'self-checkout',
      'sco', 'kds', 'kitchen display', 'card reader',
    ],
  },
  {
    id: 'security',
    skills: ['security'],
    terms: [
      'security', 'cctv', 'camera', 'cameras', 'ip camera', 'dome camera', 'ptz', 'nvr', 'dvr',
      'surveillance', 'access control', 'badge reader', 'hid', 'maglock', 'mag lock', 'electric strike',
      'door controller', 'intercom', 'buzzer', 'keycard', 'turnstile', 'axis', 'hikvision', 'verkada',
      'brivo', 'kisi', 'genetec', 'milestone', 'security alarm',
    ],
  },
  {
    id: 'servers',
    skills: ['servers', 'networking'],
    terms: [
      'server', 'servers', 'smart hands', 'remote hands', 'data center', 'datacenter', 'rack', 'server rack',
      'rack and stack', 'rack & stack', 'server cabinet', 'cage nut', 'rail kit', 'ups', 'pdu', 'kvm',
      'blade', 'storage array', 'san', 'nas', 'power cycle', 'reboot', 'hard drive', 'ssd', 'hdd',
      'transceiver', 'decommission', 'decom', 'battery backup',
    ],
  },
  {
    id: 'desktop',
    skills: ['desktop', 'helpdesk'],
    terms: [
      'desktop', 'pc', 'laptop', 'laptops', 'workstation', 'monitor', 'monitors', 'docking station',
      'laptop dock', 'imaging', 'pxe', 'windows', 'macos', 'bios', 'break-fix', 'break fix', 'brake fix',
      'dell', 'lenovo', 'hp', 'refresh', 'rollout', 'device swap', 'imac', 'macbook', 'chromebook', 'tablet',
      'ipad', 'thin client', 'deskside', 'hardware swap', 'helpdesk', 'help desk', 'end user',
    ],
  },
  {
    id: 'printers',
    skills: ['printers'],
    terms: [
      'printer', 'printers', 'zebra', 'lexmark', 'brother', 'xerox', 'ricoh', 'kyocera',
      'thermal printer', 'label printer', 'fuser', 'maintenance kit', 'roller', 'copier', 'mfp', 'plotter',
    ],
  },
  {
    id: 'av',
    skills: ['av'],
    terms: [
      'av', 'audio visual', 'audiovisual', 'tv', 'display', 'displays', 'wall mount', 'bracket', 'vesa',
      'projector', 'speaker', 'speakers', 'amplifier', 'microphone', 'conference room', 'zoom room',
      'teams room', 'poly', 'logitech rally', 'crestron', 'extron', 'qsc', 'menu board',
      'digital signage', 'signage', 'led wall', 'media player', 'brightsign', 'display screen',
    ],
  },
  {
    id: 'atm',
    skills: ['atm'],
    terms: [
      'atm', 'kiosk', 'kiosks', 'check scanner', 'bill acceptor', 'coin dispenser', 'smart safe', 'vault',
      'vending', 'ev charger', 'locker', 'amazon locker', 'time clock', 'timeclock', 'kronos', 'ukg',
    ],
  },
  {
    id: 'telecom',
    skills: ['telecom'],
    terms: [
      'telecom', 'voip', 'sip', 'pbx', 'phone', 'phones', 'polycom', 'yealink', 'ata', 'fax',
      'paging', 'overhead paging', 'pots', 'demarc', 'dmarc', 't1', 'pri', 'circuit', 'starlink',
      'satellite', 'cellular', '5g', 'repeater', 'das', 'bdas',
    ],
  },
  {
    id: 'electrical',
    skills: ['electrical'],
    terms: [
      'electrical', 'electrician', 'ups', 'battery', 'inverter', 'breaker', 'electrical panel', 'conduit',
      'power supply', 'pdu', 'surge', 'grounding', 'multimeter', 'voltage', 'generator',
    ],
  },
  {
    id: 'field_tools',
    skills: ['cabling', 'av', 'security', 'electrical'],
    terms: [
      'ladder', 'a-frame', 'extension ladder', 'drill', 'hammer drill', 'stud finder', 'multimeter',
      'screwdriver', 'wrench', 'toolkit', 'anchor', 'anchors', 'drywall', 'ceiling tile',
      'scissor lift', 'boom lift', 'osha',
    ],
  },
  {
    id: 'cloud',
    skills: ['cloud'],
    terms: ['cloud', 'aws', 'azure', 'gcp', 'm365', 'intune', 'okta', 'entra', 'sso', 'mfa'],
  },
  {
    id: 'cyber',
    skills: ['cyber'],
    terms: ['cyber', 'cybersecurity', 'soc', 'siem', 'endpoint', 'edr', 'pentest', 'security+'],
  },
  {
    id: 'contract_1099',
    skills: [],
    terms: [
      '1099', 'contractor', 'independent contractor', 'freelance', 'gig', 'gigs', 'dispatch',
      'work order', 'work orders', 'truck roll', 'field tech', 'field service', 'field engineer',
      'c2c', 'corp to corp', 'contract', 'bid', 'rfp', 'rfq', 'solicitation',
    ],
  },
  {
    id: 'remote_work',
    skills: [],
    terms: ['remote', 'wfh', 'work from home', 'work-from-home', 'telecommute', 'virtual'],
  },
];

// Single-token synonyms mapped cleanly at module load -> Set of related concept terms + skill labels.
const CONCEPT_BY_TERM = new Map();
for (const group of SEARCH_CONCEPTS) {
  const allTerms = new Set(group.terms);
  for (const s of group.skills) allTerms.add(s);
  for (const term of group.terms) {
    if (!CONCEPT_BY_TERM.has(term)) CONCEPT_BY_TERM.set(term, new Set());
    const bucket = CONCEPT_BY_TERM.get(term);
    for (const rel of allTerms) bucket.add(rel);
  }
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'for', 'with', 'without', 'near', 'around', 'close', 'by',
  'from', 'to', 'of', 'in', 'at', 'on', 'into', 'about', 'i', 'me', 'my', 'we', 'our', 'you',
  'your', 'any', 'some', 'find', 'search', 'show', 'get', 'looking', 'look', 'need', 'want',
  'have', 'has', 'had', 'do', 'does', 'can', 'could', 'that', 'this', 'these', 'those', 'use',
  'using', 'things', 'thing', 'stuff', 'object', 'objects', 'tool', 'tools', 'item', 'items',
  'zip', 'zipcode', 'code', 'area', 'city', 'state',
]);

const SOFT_WORDS = new Set(['job', 'jobs', 'work', 'works', 'fixing', 'fix', 'repair', 'install', 'installing', 'setup', 'help']);

function tokens(q) {
  return String(q || '')
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((t) => t.replace(/\.+$/, '')) // sentence punctuation ("POS."), keeping "node.js" / ".net"
    .filter((t) => t.length > 1);
}

/** Tokenizes a query cleanly while preserving uppercase 2-letter state codes like IN / OR and multi-word US states. */
function analyzeQuery(rawQ) {
  const raw = String(rawQ || '').trim();
  if (!raw) return { terms: [], softTerms: [], rawTokens: [] };

  let normalized = ` ${raw.toLowerCase()} `;
  const injectedStates = [];
  for (const name of MULTIWORD_STATES) {
    if (normalized.includes(` ${name} `)) {
      const code = STATE_BY_NAME[name];
      if (code) injectedStates.push(code.toLowerCase());
      normalized = normalized.replaceAll(` ${name} `, ' ');
    }
  }

  // Keep uppercase two-letter state codes (e.g. "IN", "OR") before lowercasing drops stopword collisions.
  const explicitUpperStates = [];
  for (const m of raw.matchAll(/\b([A-Z]{2})\b/g)) {
    if (STATE_NAMES[m[1]]) explicitUpperStates.push(m[1].toLowerCase());
  }

  const baseTokens = [...tokens(normalized), ...injectedStates];
  const dedup = [];
  const seen = new Set();
  for (const t of baseTokens) {
    if (!seen.has(t)) {
      seen.add(t);
      dedup.push(t);
    }
  }
  const upperSet = new Set(explicitUpperStates);

  const terms = [];
  const softTerms = [];
  for (const t of dedup) {
    if (STOPWORDS.has(t) && !upperSet.has(t)) continue;
    if (SOFT_WORDS.has(t)) {
      softTerms.push(t);
      continue;
    }
    terms.push(t);
  }

  if (!terms.length && softTerms.length) {
    return { terms: softTerms, softTerms: [], rawTokens: dedup };
  }
  if (!terms.length && dedup.length) {
    return { terms: dedup, softTerms: [], rawTokens: dedup };
  }
  return { terms, softTerms, rawTokens: dedup };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MATCHER_CACHE = new Map();

/**
 * Word-aware matcher for one search term. Short terms (≤ 3 chars: pos, atm, av, pc, nas) must be a
 * whole word, optionally plural ("ATMs", "PCs", "APs") — as prefixes they hit "position",
 * "possible", "travel". Longer terms match at the start of a word, so "network" still finds
 * "networking" and "tech" finds "technician". A term that starts with punctuation (".net") has no
 * leading word boundary, so it still matches inside "asp.net".
 */
function termMatcher(t) {
  let re = MATCHER_CACHE.get(t);
  if (!re) {
    const head = /^[a-z0-9]/.test(t) ? '(?:^|[^a-z0-9])' : '';
    const tail = t.length <= 3 ? 's?(?=$|[^a-z0-9])' : '';
    re = new RegExp(`${head}${escapeRe(t)}${tail}`);
    if (MATCHER_CACHE.size < 500) MATCHER_CACHE.set(t, re);
  }
  return re;
}

const WHOLE_WORD_CACHE = new Map();
function wholeWordMatcher(t) {
  let re = WHOLE_WORD_CACHE.get(t);
  if (!re) {
    const head = /^[a-z0-9]/.test(t) ? '(?:^|[^a-z0-9])' : '';
    re = new RegExp(`${head}${escapeRe(t)}(?:s|es)?(?=$|[^a-z0-9])`);
    if (WHOLE_WORD_CACHE.size < 500) WHOLE_WORD_CACHE.set(t, re);
  }
  return re;
}

/** True if two strings of length >= 5 differ by at most 1 edit (insert, delete, replace, adjacent swap). */
function editDistanceOne(a, b) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (a === b) return true;
  if (la === lb) {
    let diffs = 0;
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        // Adjacent transposition (e.g. "netwrok" vs "network").
        if (diffs === 0 && i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i]) {
          i += 1;
          diffs += 1;
        } else {
          diffs += 1;
        }
        if (diffs > 1) return false;
      }
    }
    return diffs === 1;
  }
  const short = la < lb ? a : b;
  const long = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
    } else if (skipped) {
      return false;
    } else {
      skipped = true;
      j += 1;
    }
  }
  return true;
}

// sortJobs('relevance') scores every job for the same query: cache analyzed query once.
let lastQuery = null;
let lastAnalysis = { terms: [], softTerms: [], rawTokens: [] };
function analyzedFor(q) {
  if (q !== lastQuery) {
    lastQuery = q;
    lastAnalysis = analyzeQuery(q);
  }
  return lastAnalysis;
}

/** Remote-friendly by either signal: the location flag or the work type (e.g. Lever "remote" postings located "United States"). */
const isRemoteJob = (job) => Boolean(job.location?.remote) || job.workType === 'remote' || job.workType === 'hybrid';

function haystack(job) {
  const stCode = job.location?.state ? String(job.location.state).toUpperCase() : '';
  const stName = stCode && STATE_NAMES[stCode] ? STATE_NAMES[stCode] : '';
  const kindExtras =
    job.kind === 'gig' || job.kind === 'contract'
      ? '1099 independent contractor gig dispatch work order'
      : job.kind === 'bid'
        ? 'bid rfp rfq solicitation government'
        : '';
  const remoteExtras = isRemoteJob(job) ? 'remote wfh work from home' : 'onsite on-site field truck roll';
  const letaExtras = job.applyMode === 'leta' || job.sourceId === 'leta' ? 'leta direct apply' : '';
  return [
    job.title,
    job.summary,
    job.description ? String(job.description).slice(0, 2500) : '',
    job.sourceName,
    job.poster?.name,
    job.location?.city,
    stCode,
    stName,
    job.location?.zip,
    job.location?.label,
    job.workType,
    job.kind,
    kindExtras,
    remoteExtras,
    letaExtras,
    ...(job.requirements || []),
    job.identifiers?.solicitationNumber,
    ...(job.identifiers?.naics || []),
    ...(job.skills || []).flatMap((s) => [s, skillLabel(s)]),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

const JOB_SEARCH_CACHE = new WeakMap();

function jobIndex(job) {
  let entry = JOB_SEARCH_CACHE.get(job);
  const title = String(job.title || '').toLowerCase();
  const skillsKey = Array.isArray(job.skills) ? job.skills.join(',') : '';
  const sig = `${job.id || ''}|${title}|${job.summary || ''}|${job.location?.state || ''}|${job.location?.zip || ''}|${skillsKey}`;
  if (!entry || entry.sig !== sig) {
    const hay = haystack(job);
    const words = [...new Set(hay.split(/[^a-z0-9+#.]+/).filter((w) => w.length >= 4))];
    entry = { sig, title, hay, words };
    JOB_SEARCH_CACHE.set(job, entry);
  }
  return entry;
}

function groupOf(job) {
  return SOURCE_CATEGORIES[job.sourceCategory]?.group || categoryOf(job.sourceId)?.group || null;
}

function scoreSingleTerm(job, idx, term, { allowFuzzy = true } = {}) {
  // 1. US ZIP code (5-digit) or 3-digit SCF prefix -> exact ZIP, 3-digit region, or inferred state
  if (/^\d{5}$/.test(term)) {
    const jobZip = String(job.location?.zip || '').trim();
    const jobState = String(job.location?.state || '').toUpperCase();
    if (jobZip === term) return 10;
    if (jobZip && jobZip.slice(0, 3) === term.slice(0, 3)) return 6;
    const targetState = stateFromZip(term);
    if (targetState && jobState === targetState) return 3;
    if (targetState && DMV_STATES.has(targetState) && DMV_STATES.has(jobState)) return 1.5;
    if (termMatcher(term).test(idx.hay)) return 2.5;
    return 0;
  }
  if (/^\d{3}$/.test(term)) {
    const jobZip = String(job.location?.zip || '').trim();
    const jobState = String(job.location?.state || '').toUpperCase();
    if (jobZip && jobZip.startsWith(term)) return 6;
    const targetState = stateFromZip(term);
    if (targetState && jobState === targetState) return 2.5;
  }

  // 2. Direct exact / word-boundary match
  const direct = termMatcher(term);
  if (direct.test(idx.title)) return 5;
  if (direct.test(idx.hay)) return 2.5;

  // 3. Single-word US state name or 2-letter code -> state match
  const upper = term.toUpperCase();
  const stateCode = STATE_BY_NAME[term] || (STATE_NAMES[upper] ? upper : null);
  if (stateCode && String(job.location?.state || '').toUpperCase() === stateCode) {
    return 3.5;
  }

  // 4. Field-IT tools, objects, vendors, and slang concepts (preserve short-term safety #25)
  const concepts = CONCEPT_BY_TERM.get(term);
  if (concepts) {
    let best = 0;
    for (const syn of concepts) {
      if (syn === term) continue;
      if (syn.length < 2) continue;
      const re = wholeWordMatcher(syn);
      if (re.test(idx.title)) best = Math.max(best, 3);
      else if (re.test(idx.hay)) best = Math.max(best, 1.5);
    }
    if (best > 0) return best;
  }

  // 5. Typo tolerance (Levenshtein/transposition <= 1, including plural stem) ONLY for words length >= 5
  if (allowFuzzy && term.length >= 5) {
    for (const w of idx.words) {
      if (Math.abs(w.length - term.length) <= 1 && editDistanceOne(term, w)) {
        return 1.5;
      }
      if (w.length >= 6 && w.endsWith('s') && Math.abs(w.length - 1 - term.length) <= 1 && editDistanceOne(term, w.slice(0, -1))) {
        return 1.5;
      }
    }
  }

  return 0;
}

/**
 * Adaptive relevance score (0 = no match on text). Handles exact words, ZIP codes/prefixes,
 * state names/codes, tools/objects/vendors/1099 slang, natural queries, and typos (len >= 5),
 * while strictly keeping short-word boundaries (#25).
 */
export function scoreJob(job, q) {
  const { terms, softTerms } = analyzedFor(String(q || ''));
  if (!terms.length && !softTerms.length) return 1;
  const idx = jobIndex(job);

  // Check multi-word phrase boost first (e.g. "smart hands", "point of sale", "low voltage")
  const rawLower = String(q || '').toLowerCase();
  let phraseBonus = 0;
  for (const [term, synSet] of CONCEPT_BY_TERM.entries()) {
    if (term.includes(' ') && rawLower.includes(term)) {
      for (const syn of synSet) {
        if (termMatcher(syn).test(idx.hay)) {
          phraseBonus += 2;
          break;
        }
      }
    }
  }

  let matched = 0;
  let score = phraseBonus;
  for (const t of terms) {
    const s = scoreSingleTerm(job, idx, t);
    if (s > 0) {
      matched += 1;
      score += s;
    }
  }

  // For 1-2 meaningful terms, require every meaningful term to match (strict AND with expansion).
  // For 3+ conversational terms ("I have a crimper and ladder in 24541"), allow >= 60% overlap.
  const required = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
  if (matched < required) return 0;

  if (matched === terms.length && terms.length > 0) score += 3;
  for (const s of softTerms) {
    if (scoreSingleTerm(job, idx, s, { allowFuzzy: false }) > 0) score += 0.5;
  }

  // Small tiebreaker prioritizing apply-in-Leta 1099 gigs when search relevance ties.
  if (job.applyMode === 'leta' || job.sourceId === 'leta') score += 0.5;
  if (job.kind === 'gig' || job.kind === 'contract') score += 0.25;
  return score;
}

export function matchJob(job, query = {}) {
  if (!job) return false;
  const q = { ...emptyQuery(), ...query };
  if (q.q && scoreJob(job, q.q) === 0) return false;
  if (q.skills.length && !q.skills.some((s) => job.skills?.includes(s))) return false;
  if (q.kinds.length && !q.kinds.includes(job.kind)) return false;
  if (q.categories.length && !q.categories.includes(job.sourceCategory)) return false;
  if (q.groups.length && !q.groups.includes(groupOf(job))) return false;
  if (q.sourceIds.length && !q.sourceIds.includes(job.sourceId)) return false;
  if (q.applyModes.length && !q.applyModes.includes(job.applyMode)) return false;
  // States + remote = "in these states, or remote-friendly anywhere" — the same remote test as remote alone.
  if (q.states.length && !(job.location?.state && q.states.includes(job.location.state)) && !(q.remote && isRemoteJob(job))) return false;
  if (q.remote && !q.states.length && !isRemoteJob(job)) return false;
  if (q.minHourly != null && q.minHourly > 0) {
    const hourly = hourlyEquivalent(job.pay, job.schedule?.estHours);
    if (hourly == null || hourly < q.minHourly) return false;
  }
  return true;
}

function time(v) {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isNaN(t) ? null : t;
}

export function sortJobs(jobs, sort = 'newest', q = '') {
  const list = [...jobs];
  const featuredFirst = (a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured));
  switch (sort) {
    case 'pay':
      return list.sort((a, b) => featuredFirst(a, b) || (hourlyEquivalent(b.pay, b.schedule?.estHours) ?? -1) - (hourlyEquivalent(a.pay, a.schedule?.estHours) ?? -1));
    case 'closing':
      return list.sort((a, b) => featuredFirst(a, b) || (time(a.expiresAt) ?? Infinity) - (time(b.expiresAt) ?? Infinity));
    case 'relevance':
      return list.sort((a, b) => featuredFirst(a, b) || scoreJob(b, q) - scoreJob(a, q) || (time(b.postedAt) ?? 0) - (time(a.postedAt) ?? 0));
    case 'newest':
    default:
      return list.sort((a, b) => featuredFirst(a, b) || (time(b.postedAt) ?? 0) - (time(a.postedAt) ?? 0));
  }
}

/** Facet counts for the current result set (used to render filter chips with counts). */
export function facetCounts(jobs) {
  const counts = { kinds: {}, groups: {}, categories: {}, states: {}, skills: {}, sourceIds: {} };
  const bump = (bucket, key) => {
    if (key) bucket[key] = (bucket[key] || 0) + 1;
  };
  for (const job of jobs) {
    bump(counts.kinds, job.kind);
    bump(counts.groups, groupOf(job));
    bump(counts.categories, job.sourceCategory);
    bump(counts.states, job.location?.state);
    bump(counts.sourceIds, job.sourceId);
    for (const s of job.skills || []) bump(counts.skills, s);
  }
  return counts;
}

const LIST_KEYS = ['skills', 'kinds', 'categories', 'groups', 'states', 'sourceIds', 'applyModes'];
const URL_ALIASES = { skill: 'skills', kind: 'kinds', category: 'categories', group: 'groups', state: 'states', source: 'sourceIds', apply: 'applyModes' };

/** Parse a URLSearchParams / query string into a query object. Accepts `loc` as state or free text. */
export function queryFromParams(params) {
  const sp = typeof params === 'string' ? new URLSearchParams(params) : params;
  const query = emptyQuery();
  query.q = (sp.get('q') || '').slice(0, 120);
  for (const [alias, key] of Object.entries(URL_ALIASES)) {
    const values = sp.getAll(alias).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
    query[key] = [...new Set(values)].slice(0, 30);
  }
  const loc = (sp.get('loc') || '').trim();
  if (loc) {
    const upper = loc.toUpperCase();
    if (/^[A-Z]{2}$/.test(upper)) query.states = [...new Set([...query.states, upper])];
    else query.q = [query.q, loc].filter(Boolean).join(' ');
  }
  query.remote = sp.get('remote') === '1' || sp.get('remote') === 'true';
  const minHourly = Number(sp.get('min'));
  query.minHourly = Number.isFinite(minHourly) && minHourly > 0 ? minHourly : null;
  return query;
}

export function paramsFromQuery(query) {
  const sp = new URLSearchParams();
  if (query.q) sp.set('q', query.q);
  for (const [alias, key] of Object.entries(URL_ALIASES)) {
    if (LIST_KEYS.includes(key) && query[key]?.length) sp.set(alias, query[key].join(','));
  }
  if (query.remote) sp.set('remote', '1');
  if (query.minHourly) sp.set('min', String(query.minHourly));
  return sp;
}

/** Human-readable summary of a query, e.g. for saved-search names. */
export function describeQuery(query) {
  const parts = [];
  if (query.q) parts.push(`"${query.q}"`);
  if (query.skills?.length) parts.push(query.skills.map(skillLabel).join(', '));
  if (query.states?.length) parts.push(`in ${query.states.join(', ')}`);
  if (query.remote) parts.push('remote OK');
  if (query.minHourly) parts.push(`≥ $${query.minHourly}/hr`);
  return parts.join(' · ') || 'All jobs';
}
