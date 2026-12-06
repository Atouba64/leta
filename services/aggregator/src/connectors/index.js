/** Connector registry: registry `connector.type` → implementation. Add new connectors here. */
import adzuna from './adzuna.js';
import ashby from './ashby.js';
import dcOcp from './dc-ocp.js';
import greenhouse from './greenhouse.js';
import lever from './lever.js';
import montgomeryMd from './montgomery-md.js';
import rss from './rss.js';
import sam from './sam.js';
import smartrecruiters from './smartrecruiters.js';

export const CONNECTORS = Object.freeze({
  sam,
  greenhouse,
  lever,
  ashby,
  smartrecruiters,
  dc_ocp: dcOcp,
  montgomery_md: montgomeryMd,
  adzuna,
  rss,
});

export function getConnector(type) {
  return CONNECTORS[type] || null;
}
