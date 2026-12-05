/** Connector registry: registry `connector.type` → implementation. Add new connectors here. */
import adzuna from './adzuna.js';
import greenhouse from './greenhouse.js';
import lever from './lever.js';
import rss from './rss.js';
import sam from './sam.js';

export const CONNECTORS = Object.freeze({ sam, greenhouse, lever, adzuna, rss });

export function getConnector(type) {
  return CONNECTORS[type] || null;
}
