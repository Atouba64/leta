/**
 * Pure helpers for the public-read `config/mobile` document (no Firebase calls → unit-testable).
 * Used by scripts/mobile/set-mobile-config.mjs and tests/emulator/scripts.test.js.
 *
 * Shape (docs/mobile/ARCHITECTURE.md §10, docs/platform/data-model.md):
 *   { android: { minBuild, latestBuild, storeUrl }, ios: { minBuild, latestBuild, storeUrl },
 *     maintenance: { active, message }, features: { <FlagName>: boolean },
 *     supportUrl, deleteAccountUrl, updatedAt, updatedBy }
 *
 * The app compares integer build numbers (Android versionCode / iOS CFBundleVersion) with
 * minBuild (forced update) and latestBuild (soft update). An effective feature flag is
 * `built && (features[flag] ?? defaultOn)`, so this doc can only switch built features on or off.
 */

/** The app's FlagName set (mobile/src/lib/flags.ts). Unknown names are rejected. */
export const FLAG_NAMES = Object.freeze([
  'applyInLeta', 'guidedApply', 'savedSearches', 'alertDeliveryAllPlans', 'clientPosting', 'clientPasteImport',
  'supportTickets', 'pushNotifications', 'followUpReminders', 'contactAfterHire', 'crashReporting', 'onDemand',
  'googleSignIn', 'ticketOcr', 'shareTarget', 'csvImport', 'docUpload',
]);

export const MAX_BUILD = 2_100_000_000;
export const MAX_MAINTENANCE_MESSAGE = 280;
export const ANDROID_STORE_URL = 'https://play.google.com/store/apps/details?id=repair.leta.app';

/** Fresh defaults for a missing doc. Flags that gate backend work start off until it is deployed. */
export function defaultMobileConfig() {
  return {
    android: { minBuild: 1000001, latestBuild: 1000001, storeUrl: ANDROID_STORE_URL },
    ios: { minBuild: 0, latestBuild: 0, storeUrl: null },
    maintenance: { active: false, message: null },
    features: { pushNotifications: false, alertDeliveryAllPlans: false, contactAfterHire: false },
    supportUrl: 'https://leta.repair/app-legal/help.html',
    deleteAccountUrl: 'https://leta.repair/delete-account.html',
  };
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > 500) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Keep only the known keys of a stored doc (and known feature flags), filling gaps from the
 * defaults. Values are copied as-is (validateMobileConfig reports bad ones), so junk keys are
 * dropped but nothing is coerced.
 */
export function normalizeStored(stored) {
  const d = defaultMobileConfig();
  if (!isPlainObject(stored)) return d;
  const pick = (obj, keys, fallback) => {
    const src = isPlainObject(obj) ? obj : {};
    return Object.fromEntries(keys.map((k) => [k, k in src ? src[k] : fallback[k]]));
  };
  const features = {};
  if (isPlainObject(stored.features)) {
    // Flags the app doesn't know are dropped (the app would ignore them anyway).
    for (const [k, v] of Object.entries(stored.features)) if (FLAG_NAMES.includes(k)) features[k] = v;
  } else {
    Object.assign(features, d.features);
  }
  return {
    android: pick(stored.android, ['minBuild', 'latestBuild', 'storeUrl'], d.android),
    ios: pick(stored.ios, ['minBuild', 'latestBuild', 'storeUrl'], d.ios),
    maintenance: pick(stored.maintenance, ['active', 'message'], d.maintenance),
    features,
    supportUrl: 'supportUrl' in stored ? stored.supportUrl : d.supportUrl,
    deleteAccountUrl: 'deleteAccountUrl' in stored ? stored.deleteAccountUrl : d.deleteAccountUrl,
  };
}

/** @returns {string[]} problems (empty when valid) */
export function validateMobileConfig(cfg) {
  const errors = [];
  const build = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_BUILD;
  for (const platform of ['android', 'ios']) {
    const p = cfg?.[platform];
    if (!isPlainObject(p)) {
      errors.push(`${platform} must be an object`);
      continue;
    }
    if (!build(p.minBuild)) errors.push(`${platform}.minBuild must be an integer between 0 and ${MAX_BUILD}`);
    if (!build(p.latestBuild)) errors.push(`${platform}.latestBuild must be an integer between 0 and ${MAX_BUILD}`);
    if (build(p.minBuild) && build(p.latestBuild) && p.latestBuild < p.minBuild) {
      errors.push(`${platform}.latestBuild (${p.latestBuild}) must be >= ${platform}.minBuild (${p.minBuild})`);
    }
    if (p.storeUrl !== null && !httpsUrl(p.storeUrl)) errors.push(`${platform}.storeUrl must be an https URL or null`);
  }
  if (cfg?.android?.storeUrl === null) errors.push('android.storeUrl is required (the forced-update screen opens it)');
  const m = cfg?.maintenance;
  if (!isPlainObject(m) || typeof m.active !== 'boolean') errors.push('maintenance.active must be a boolean');
  else if (m.message !== null && (typeof m.message !== 'string' || !m.message.trim() || m.message.length > MAX_MAINTENANCE_MESSAGE)) {
    errors.push(`maintenance.message must be null or 1-${MAX_MAINTENANCE_MESSAGE} characters`);
  } else if (m.active && !m.message) errors.push('maintenance.message is required while maintenance is active');
  if (!isPlainObject(cfg?.features)) errors.push('features must be an object');
  else {
    for (const [k, v] of Object.entries(cfg.features)) {
      if (!FLAG_NAMES.includes(k)) errors.push(`features.${k} is not a known app flag (${FLAG_NAMES.join(', ')})`);
      else if (typeof v !== 'boolean') errors.push(`features.${k} must be true or false`);
    }
  }
  if (!httpsUrl(cfg?.supportUrl)) errors.push('supportUrl must be an https URL');
  if (!httpsUrl(cfg?.deleteAccountUrl)) errors.push('deleteAccountUrl must be an https URL');
  return errors;
}

/** Parse a build flag: digits only. Throws on anything else. */
export function parseBuild(raw, flag) {
  if (raw === undefined) return undefined;
  if (!/^\d{1,10}$/.test(String(raw).trim())) throw new Error(`${flag} must be a non-negative integer (got "${raw}")`);
  return Number(String(raw).trim());
}

/** Parse repeated `--feature name=true|false` values into { name: bool }. Throws on bad input. */
export function parseFeatureFlags(values = []) {
  const out = {};
  for (const raw of values) {
    const m = /^([A-Za-z]+)=(true|false)$/.exec(String(raw).trim());
    if (!m) throw new Error(`--feature expects name=true|false (got "${raw}")`);
    if (!FLAG_NAMES.includes(m[1])) throw new Error(`Unknown feature "${m[1]}". Known: ${FLAG_NAMES.join(', ')}`);
    out[m[1]] = m[2] === 'true';
  }
  return out;
}

/**
 * Apply CLI changes to the stored doc.
 * @param {object|null} stored   current Firestore data (or null when the doc doesn't exist)
 * @param {object} changes      { androidMinBuild, androidLatestBuild, iosMinBuild, iosLatestBuild,
 *                               iosStoreUrl (string|null), features: {name: bool}, maintenance: string|'off' }
 * @returns {{ before: object|null, after: object, changed: string[], errors: string[] }}
 */
export function applyMobileConfigChanges(stored, changes = {}) {
  const before = stored ? normalizeStored(stored) : null;
  const after = structuredClone(before || defaultMobileConfig());
  if (changes.androidMinBuild !== undefined) after.android.minBuild = changes.androidMinBuild;
  if (changes.androidLatestBuild !== undefined) after.android.latestBuild = changes.androidLatestBuild;
  if (changes.iosMinBuild !== undefined) after.ios.minBuild = changes.iosMinBuild;
  if (changes.iosLatestBuild !== undefined) after.ios.latestBuild = changes.iosLatestBuild;
  if (changes.iosStoreUrl !== undefined) after.ios.storeUrl = changes.iosStoreUrl;
  for (const [k, v] of Object.entries(changes.features || {})) after.features[k] = v;
  if (changes.maintenance !== undefined) {
    after.maintenance = changes.maintenance === 'off'
      ? { active: false, message: null }
      : { active: true, message: String(changes.maintenance).trim() };
  }
  const changed = diffPaths(before || {}, after);
  // A brand-new doc changes everything; report it as the top-level keys.
  return { before, after, changed: before ? changed : Object.keys(after), errors: validateMobileConfig(after) };
}

/** Dotted paths whose (JSON) value differs between a and b. */
export function diffPaths(a, b, prefix = '') {
  const keys = new Set([...Object.keys(isPlainObject(a) ? a : {}), ...Object.keys(isPlainObject(b) ? b : {})]);
  const out = [];
  for (const k of [...keys].sort()) {
    const va = isPlainObject(a) ? a[k] : undefined;
    const vb = isPlainObject(b) ? b[k] : undefined;
    const path = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(va) && isPlainObject(vb)) out.push(...diffPaths(va, vb, path));
    else if (JSON.stringify(va) !== JSON.stringify(vb)) out.push(path);
  }
  return out;
}
