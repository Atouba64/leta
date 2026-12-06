/**
 * Shared vocabularies: skills, US states, job kinds — plus lightweight inference helpers
 * used by connectors (server) and importers / filters (browser).
 */

/** Field-IT skill taxonomy. `keywords` are matched case-insensitively on word boundaries. */
export const SKILLS = [
  { id: 'networking', label: 'Networking', keywords: ['network', 'networking', 'switch', 'router', 'firewall', 'vlan', 'meraki', 'cisco', 'juniper', 'fortinet', 'sd-wan', 'wan', 'lan'] },
  { id: 'cabling', label: 'Structured cabling', keywords: ['cabling', 'cable', 'cat5', 'cat5e', 'cat6', 'cat6a', 'fiber', 'fibre', 'low voltage', 'low-voltage', 'terminate', 'termination', 'patch panel', 'bicsi'] },
  { id: 'wireless', label: 'Wireless / Wi-Fi', keywords: ['wireless', 'wi-fi', 'wifi', 'access point', 'access points', 'wap', 'site survey', 'ekahau'] },
  // Not bare 'register' / 'square': "register on our portal", "12,000 square foot office".
  { id: 'pos', label: 'POS / retail', keywords: ['pos', 'point of sale', 'point-of-sale', 'verifone', 'ingenico', 'ncr', 'toast', 'square pos', 'square terminal', 'square register', 'square reader', 'aloha', 'micros', 'cash register', 'cash registers', 'pos register', 'pos registers', 'kiosk'] },
  { id: 'desktop', label: 'Desktop / deskside', keywords: ['desktop', 'deskside', 'laptop', 'pc', 'workstation', 'imaging', 'windows 11', 'windows 10', 'end user', 'end-user', 'tech refresh', 'refresh'] },
  { id: 'printers', label: 'Printers / MFP', keywords: ['printer', 'printers', 'mfp', 'copier', 'zebra', 'label printer', 'plotter'] },
  // Not bare 'san': it tags every job in San Antonio / San Jose / San Diego.
  { id: 'servers', label: 'Servers / data center', keywords: ['server', 'servers', 'rack', 'racking', 'data center', 'datacenter', 'smart hands', 'smart-hands', 'blade', 'storage area network', 'san storage', 'san array', 'san switch', 'san fabric', 'nas', 'colo', 'colocation'] },
  { id: 'av', label: 'Audio / video', keywords: ['audio visual', 'audio-visual', 'a/v', 'av install', 'projector', 'display', 'digital signage', 'signage', 'conference room', 'zoom room', 'teams room', 'crestron', 'extron'] },
  { id: 'security', label: 'Cameras / access control', keywords: ['cctv', 'camera', 'cameras', 'surveillance', 'access control', 'badge reader', 'alarm', 'nvr', 'dvr', 'video surveillance'] },
  { id: 'telecom', label: 'Telecom / VoIP', keywords: ['voip', 'telecom', 'pbx', 'phone system', 'phones', 'demarc', 'circuit', 'mitel', 'avaya', 'polycom', 'poly'] },
  { id: 'mobile', label: 'Mobile devices', keywords: ['mobile device', 'tablet', 'ipad', 'iphone', 'android', 'handheld', 'scanner', 'rugged'] },
  { id: 'atm', label: 'ATM / banking', keywords: ['atm', 'bank', 'banking', 'diebold', 'hyosung', 'teller'] },
  { id: 'cloud', label: 'Cloud / sysadmin', keywords: ['azure', 'aws', 'gcp', 'm365', 'office 365', 'microsoft 365', 'active directory', 'intune', 'sysadmin', 'system administrator', 'vmware'] },
  { id: 'cyber', label: 'Cybersecurity', keywords: ['cybersecurity', 'cyber security', 'security+', 'cmmc', 'nist', 'rmf', 'soc', 'siem', 'vulnerability'] },
  { id: 'electrical', label: 'Electrical (licensed)', keywords: ['electrician', 'electrical', 'conduit', 'nec', 'licensed electrician'] },
  { id: 'helpdesk', label: 'Help desk', keywords: ['help desk', 'helpdesk', 'service desk', 'tier 1', 'tier 2', 'ticketing'] },
];

const SKILL_BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

export function skillLabel(id) {
  return SKILL_BY_ID.get(id)?.label || id;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

const SKILL_PATTERNS = SKILLS.map((skill) => ({
  id: skill.id,
  re: new RegExp(`(?:^|[^a-z0-9])(?:${skill.keywords.map(escapeRe).join('|')})(?=$|[^a-z0-9])`, 'i'),
}));

/** Infer skill ids from free text. Returns ids ordered by taxonomy order. */
export function inferSkills(text) {
  if (!text) return [];
  const haystack = String(text).toLowerCase();
  return SKILL_PATTERNS.filter((p) => p.re.test(haystack)).map((p) => p.id);
}

export const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

const STATE_BY_NAME = new Map(Object.entries(US_STATES).map(([abbr, name]) => [name.toLowerCase(), abbr]));

/** Normalize "Virginia" | "va" | "VA " → "VA"; returns null when unknown. */
export function normalizeState(input) {
  if (!input) return null;
  const s = String(input).trim();
  const upper = s.toUpperCase();
  if (US_STATES[upper]) return upper;
  return STATE_BY_NAME.get(s.toLowerCase()) || null;
}

const REMOTE_RE = /\b(remote|work from home|wfh|telework|telecommute)\b/i;
/** Onsite signals that override a "remote" mention ("Onsite only. Remote support line: …"). Same guard as inferWorkType. */
const ONSITE_RE = /\b(on[- ]?site|onsite|in[- ]person|field)\b/i;
/** "Virtual" only as a location label ("Virtual", "Virtual (US)") or "virtual position/role" — not "virtual machines". */
const VIRTUAL_RE = /^\s*virtual\s*(?:$|[,(/-])|\bvirtual\s+(?:position|role|job|opportunity|work|office)\b/i;

/**
 * Best-effort location extraction from free text:
 *   "Lynchburg, VA 24502" → { city: 'Lynchburg', state: 'VA', zip: '24502' }
 *   "Remote"              → { remote: true }
 */
export function parseLocation(text) {
  const out = { city: null, state: null, zip: null, remote: false };
  if (!text) return out;
  const s = String(text);
  if ((REMOTE_RE.test(s) || VIRTUAL_RE.test(s)) && !ONSITE_RE.test(s)) out.remote = true;

  const cityStateZip = s.match(/\b([A-Z][A-Za-z.'-]+(?:[ -][A-Z][A-Za-z.'-]+){0,3}),\s*([A-Z]{2})\b(?:\s+(\d{5})(?:-\d{4})?)?/);
  if (cityStateZip && US_STATES[cityStateZip[2]]) {
    out.city = cityStateZip[1].trim();
    out.state = cityStateZip[2];
    if (cityStateZip[3]) out.zip = cityStateZip[3];
  }
  if (!out.zip) {
    const zip = s.match(/\b(\d{5})(?:-\d{4})?\b/);
    // Avoid treating dollar amounts / years as ZIPs.
    if (zip && !/\$\s*$/.test(s.slice(0, zip.index)) && !/^(19|20)\d{2}$/.test(zip[1])) out.zip = zip[1];
  }
  if (!out.state) {
    const named = s.match(new RegExp(`\\b(${[...STATE_BY_NAME.keys()].map(escapeRe).join('|')})\\b`, 'i'));
    if (named) out.state = STATE_BY_NAME.get(named[1].toLowerCase()) || null;
  }
  return out;
}

export function formatLocation(loc) {
  if (!loc) return 'Location TBD';
  if (loc.label) return loc.label;
  const parts = [loc.city, loc.state].filter(Boolean).join(', ');
  if (loc.remote && !parts) return 'Remote';
  if (loc.remote) return `${parts} · Remote OK`;
  return parts || (loc.zip ? `ZIP ${loc.zip}` : 'Location TBD');
}

/**
 * Job kinds:
 *  gig      — short work order / dispatch (hours to days), typically 1099
 *  contract — multi-week 1099 / C2C engagement
 *  bid      — procurement solicitation (RFP/RFQ/IFB) a business responds to
 *  job      — W-2 / staffing role
 */
export const JOB_KINDS = ['gig', 'contract', 'bid', 'job'];

export const JOB_KIND_LABELS = {
  gig: 'Work order',
  contract: 'Contract',
  bid: 'Bid / RFP',
  job: 'Staffing role',
};

export function inferKind(text, fallback = 'gig') {
  const s = String(text || '').toLowerCase();
  if (/\b(rfp|rfq|rfi|ifb|solicitation|invitation (to|for) bid|sources sought|request for (proposal|quote|quotation|information)|presolicitation|combined synopsis)\b/.test(s)) return 'bid';
  if (/\b(c2c|corp[- ]to[- ]corp|contract[- ]to[- ]hire|\d+\s*(month|mo|week|wk)s?\s+contract|long[- ]term contract)\b/.test(s)) return 'contract';
  // Negated signals ("1099, no benefits", "not full-time", "non-W2", "No 1099 contractors",
  // "Not a 1099 role") are not signals.
  const affirmed = s.replace(/\b(no|not|non|without)[- ]+(a[- ]+)?(w-?2|1099|full[- ]time|part[- ]time|salary|salaried|benefits|401k|pto)\b/g, ' ');
  // "1099 contractors need not apply" / "1099 not accepted" rule 1099 out after the fact.
  const excludes1099 = /\b1099\b[^.;!?\n]{0,30}\b(need not apply|not accepted|not eligible|not considered)\b/.test(affirmed);
  // An explicit W-2 wins; an explicit 1099 beats softer signals like benefits/PTO/salary.
  if (/\bw-?2\b/.test(affirmed)) return 'job';
  if (/\b1099\b/.test(affirmed) && !excludes1099) return 'gig';
  if (/\b(full[- ]time|part[- ]time|salary|benefits|401k|pto)\b/.test(affirmed)) return 'job';
  if (/\b(work order|wo#|dispatch|site visit|truck roll|same[- ]day|next[- ]day|per visit|flat rate)\b/.test(s)) return 'gig';
  return fallback;
}

export function inferWorkType(text) {
  const s = String(text || '').toLowerCase();
  if (/\bhybrid\b/.test(s)) return 'hybrid';
  if (REMOTE_RE.test(s) && !ONSITE_RE.test(s)) return 'remote';
  return 'onsite';
}
