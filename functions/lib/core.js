/**
 * Loads @leta/core (pure ESM) from CommonJS Cloud Functions.
 *
 * Locally (dev, unit tests, emulators) the monorepo `packages/core/src` is preferred whenever it is
 * present, so tests always run the current source — never a stale `functions/vendor/core` left
 * behind by an earlier deploy. Deployed: the upload contains only `functions/` (no `packages/`), so
 * the bundle uses `vendor/core`, which the firebase.json predeploy hook
 * (scripts/functions/vendor-core.mjs) copies from packages/core/src right before every deploy.
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let corePromise = null;

function corePath() {
  const monorepo = path.join(__dirname, '..', '..', 'packages', 'core', 'src', 'index.js');
  if (fs.existsSync(monorepo)) return monorepo;
  return path.join(__dirname, '..', 'vendor', 'core', 'index.js');
}

/** @returns {Promise<typeof import('../../packages/core/src/index.js')>} */
function loadCore() {
  if (!corePromise) corePromise = import(pathToFileURL(corePath()).href);
  return corePromise;
}

module.exports = { loadCore, corePath };
