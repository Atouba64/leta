/**
 * Loads @leta/core (pure ESM) from CommonJS Cloud Functions.
 *
 * Deployed bundle: `functions/vendor/core/` — copied from packages/core/src by the firebase.json
 * predeploy hook (scripts/functions/vendor-core.mjs). Local dev/tests fall back to the monorepo copy.
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let corePromise = null;

function corePath() {
  const vendored = path.join(__dirname, '..', 'vendor', 'core', 'index.js');
  if (fs.existsSync(vendored)) return vendored;
  return path.join(__dirname, '..', '..', 'packages', 'core', 'src', 'index.js');
}

/** @returns {Promise<typeof import('../../packages/core/src/index.js')>} */
function loadCore() {
  if (!corePromise) corePromise = import(pathToFileURL(corePath()).href);
  return corePromise;
}

module.exports = { loadCore, corePath };
