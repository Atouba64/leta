/**
 * District of Columbia Office of Contracting & Procurement (Open Data DC ArcGIS, no key).
 * Layer: Solicitations from PASS (CC BY 4.0) — rows repeat per NIGP code, so dedupe on SOLICITATIONNUMBER.
 */
import { safeUrl } from '../core.js';
import { toIso } from './common.js';

export const DC_OCP_DEFAULT_URL =
  'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Government_Operations/MapServer/19/query?where=EVENTDISPLAYSTATUS%3D%27OPEN%27&outFields=*&f=json';
export const DC_OCP_PORTAL_URL = 'https://contracts.ocp.dc.gov/solicitations/search';
export const DC_OCP_SIGNUP_URL = 'https://ocp.dc.gov/node/557762';

const DC_APPLY_STEPS = [
  {
    title: 'Register or check existing TIN account in DC OCP eSourcing',
    detail: 'One account per Federal Tax ID; finish registration 24-48 business hours before the solicitation deadline.',
    url: DC_OCP_SIGNUP_URL,
  },
  {
    title: 'Search the solicitation number on the public OCP portal and submit',
    detail: 'Locate the solicitation in PASS/eSourcing, review all NIGP attachments, and follow submission instructions.',
    url: DC_OCP_PORTAL_URL,
  },
];

/** Strip ASCII control characters (e.g. DC PASS \x1A artifacts) and collapse whitespace. */
export function cleanDcText(value) {
  return String(value ?? '')
    .replace(/[\x00-\x1F\x7F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Group raw ArcGIS feature attribute rows by SOLICITATIONNUMBER (merging NIGP codes). */
export function groupDcFeatures(features = []) {
  const bySol = new Map();
  for (const feat of features) {
    const a = feat?.attributes || feat;
    if (!a || typeof a !== 'object') continue;
    const solNum = cleanDcText(a.SOLICITATIONNUMBER || '');
    const key = solNum || String(a.OBJECT_ID || '');
    if (!key) continue;

    let entry = bySol.get(key);
    if (!entry) {
      entry = { base: a, solNum: solNum || key, nigp: new Map() };
      bySol.set(key, entry);
    }
    const code = cleanDcText(a.NIGPCODE || '');
    const desc = cleanDcText(a.NIGPCODEDESCRIPTION || '');
    if (code || desc) entry.nigp.set(code || desc, desc ? `${code ? `${code}: ` : ''}${desc}` : code);
  }
  return [...bySol.values()];
}

/** Map one deduplicated DC OCP group to a createJob() input. */
export function mapDcSolicitation({ base, solNum, nigp }) {
  const title = cleanDcText(base.SOLICITATIONTITLE) || `DC Solicitation ${solNum}`;
  const agency = cleanDcText(base.AGENCY_NAME || base.AGENCYDESCRIPTION) || 'DC Office of Contracting & Procurement';
  const workSite = cleanDcText(base.WORKSITELOCATION);
  const marketType = cleanDcText(base.MARKETTYPE);
  const subReq = cleanDcText(base.SUBCONTRACTING_REQ);
  const procurementMethod = cleanDcText(base.PROCUREMENTMETHOD);
  const contact = cleanDcText(base.CONTRACTINGOFFICER || base.OWNER);
  const contactEmail = cleanDcText(base.COEMAILADDRESS || base.EMAIL);
  const nigpList = [...nigp.values()];
  const nigpCodes = [...nigp.keys()].filter((k) => /^\d+$/.test(k));

  const pickup = safeUrl(cleanDcText(base.PICKUPLOCATION));
  const summaryParts = [
    `Solicitation ${solNum}`,
    marketType ? `Market: ${marketType}` : null,
    subReq && subReq !== '0%' ? `Subcontracting req: ${subReq}` : null,
    nigpList.length ? `NIGP: ${nigpList.slice(0, 3).join('; ')}` : null,
    cleanDcText(base.SYNOPSIS),
    'Source: Open Data DC / OCP (CC BY 4.0).',
  ].filter(Boolean);

  const requirements = [
    marketType ? `Market type: ${marketType}` : null,
    procurementMethod ? `Method: ${procurementMethod}` : null,
    subReq ? `Subcontracting requirement: ${subReq}` : null,
    contact ? `Buyer contact: ${contact}${contactEmail ? ` (${contactEmail})` : ''}` : null,
    ...nigpList.slice(0, 4).map((n) => `NIGP ${n}`),
  ].filter(Boolean);

  return {
    externalId: solNum,
    externalUrl: pickup || DC_OCP_PORTAL_URL,
    title,
    summary: summaryParts.join(' · ').slice(0, 600),
    description: [cleanDcText(base.SYNOPSIS), ...requirements].filter(Boolean).join('\n'),
    kind: 'bid',
    postedAt: toIso(base.ISSUANCEDATE || base.OPENDATE || base.REC_CREATE_DATE),
    expiresAt: toIso(base.CLOSEDATE || base.DUE_DATE),
    locationText: workSite && !/citywide|various/i.test(workSite) ? workSite : 'Washington, DC',
    location: { city: 'Washington', state: 'DC', label: workSite || 'Washington, DC' },
    identifiers: { solicitationNumber: solNum, nigp: nigpCodes },
    requirements,
    applyMode: 'external_guided',
    applySteps: DC_APPLY_STEPS,
    sourceName: 'DC OCP (Open Data DC)',
    poster: { name: agency, type: 'agency' },
  };
}

export default {
  type: 'dc_ocp',
  snapshot: true,
  staleAfterDays: null,
  defaultDailyRequestBudget: null,

  missingConfig(config) {
    return config.feedUrl ? null : 'missing feedUrl for DC OCP ArcGIS endpoint';
  },

  async fetch(ctx) {
    const baseUrl = ctx.config.feedUrl || DC_OCP_DEFAULT_URL;
    const maxPages = Math.max(1, Number(ctx.config.maxPages) || 10);
    const pageSize = 1000;
    const features = [];
    const warnings = [];
    let complete = true;

    for (let page = 0; page < maxPages; page += 1) {
      const url = new URL(baseUrl);
      url.searchParams.set('resultOffset', String(page * pageSize));
      url.searchParams.set('resultRecordCount', String(pageSize));
      url.searchParams.set('f', 'json');
      try {
        const { json } = await ctx.http.json(url.toString());
        if (json?.error) throw new Error(json.error.message || 'ArcGIS query error');
        const rows = Array.isArray(json?.features) ? json.features : [];
        features.push(...rows);
        if (!rows.length || !json?.exceededTransferLimit) break;
        if (page + 1 >= maxPages) {
          warnings.push(`DC OCP truncated after ${features.length} feature rows`);
          complete = false;
        }
      } catch (err) {
        warnings.push(`DC OCP fetch failed: ${err.message}`);
        complete = false;
        break;
      }
    }

    const grouped = groupDcFeatures(features);
    return {
      items: grouped.map(mapDcSolicitation),
      complete,
      warnings,
      stats: { rawRows: features.length, uniqueSolicitations: grouped.length },
    };
  },
};
