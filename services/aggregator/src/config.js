/**
 * Environment → typed configuration. Every knob the service reads lives here so the
 * README / .env.example / IaC can be checked against one list.
 */

export const DEFAULT_PROJECT_ID = 'leta-e7d8d';
export const DEFAULT_CORS_ORIGINS = ['https://leta.repair', 'https://www.leta.repair', 'http://localhost:5173'];

export function envStr(env, name, def = '') {
  const v = env[name];
  return v == null || String(v).trim() === '' ? def : String(v).trim();
}

export function envInt(env, name, def, { min = -Infinity, max = Infinity } = {}) {
  const raw = envStr(env, name, '');
  if (raw === '') return def;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

export function envBool(env, name, def = false) {
  const raw = envStr(env, name, '').toLowerCase();
  if (raw === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

/** Comma- or newline-separated list → trimmed, non-empty strings. */
export function envList(env, name, def = []) {
  const raw = envStr(env, name, '');
  if (!raw) return def;
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const AUTH_MODE_ALIASES = {
  auto: 'auto',
  metadata: 'metadata',
  'azure-wif': 'azure-wif',
  'aca-wif': 'azure-wif',
  'adc-token': 'adc-token',
  static: 'adc-token',
  none: 'none',
};

export function loadConfig(env = process.env) {
  const rawMode = envStr(env, 'GCP_AUTH_MODE', 'auto').toLowerCase();
  const authMode = AUTH_MODE_ALIASES[rawMode];
  if (!authMode) throw new Error(`GCP_AUTH_MODE must be one of ${Object.keys(AUTH_MODE_ALIASES).join(', ')} (got "${rawMode}")`);

  const projectId = envStr(env, 'FIREBASE_PROJECT_ID', envStr(env, 'GOOGLE_CLOUD_PROJECT', DEFAULT_PROJECT_ID));

  return {
    serviceName: envStr(env, 'OTEL_SERVICE_NAME', 'leta-aggregator'),
    version: envStr(env, 'APP_VERSION', envStr(env, 'GIT_SHA', 'dev')),
    environment: envStr(env, 'APP_ENV', envStr(env, 'NODE_ENV', 'development')),
    logLevel: envStr(env, 'LOG_LEVEL', 'info').toLowerCase(),
    projectId,
    databaseId: envStr(env, 'FIRESTORE_DATABASE', '(default)'),
    emulatorHost: envStr(env, 'FIRESTORE_EMULATOR_HOST', ''),
    publicSiteUrl: envStr(env, 'PUBLIC_SITE_URL', 'https://leta.repair').replace(/\/+$/, ''),
    auth: {
      mode: authMode,
      staticToken: envStr(env, 'GOOGLE_OAUTH_ACCESS_TOKEN', ''),
      metadataHost: envStr(env, 'GCE_METADATA_HOST', 'metadata.google.internal'),
      // Azure managed identity → GCP WIF (lab). IDENTITY_* are injected by Container Apps.
      identityEndpoint: envStr(env, 'IDENTITY_ENDPOINT', ''),
      identityHeader: envStr(env, 'IDENTITY_HEADER', ''),
      azureClientId: envStr(env, 'AZURE_CLIENT_ID', ''),
      azureAudience: envStr(env, 'AZURE_FEDERATION_AUDIENCE', ''),
      wifAudience: envStr(env, 'GCP_WIF_AUDIENCE', ''),
      serviceAccount: envStr(env, 'GCP_SERVICE_ACCOUNT', ''),
      isCloudRun: Boolean(envStr(env, 'K_SERVICE', '') || envStr(env, 'CLOUD_RUN_JOB', '')),
    },
    ingest: {
      sources: envList(env, 'INGEST_SOURCES'),
      maxWritesPerRun: envInt(env, 'INGEST_MAX_WRITES_PER_RUN', 300, { min: 10, max: 20000 }),
      // 13 min: finishes (and saves state) inside the common 15-minute task/replica timeout.
      timeoutMs: envInt(env, 'INGEST_TIMEOUT_MS', 13 * 60_000, { min: 10_000 }),
      connectorTimeoutMs: envInt(env, 'INGEST_CONNECTOR_TIMEOUT_MS', 5 * 60_000, { min: 5_000 }),
    },
    alerts: {
      enabled: envBool(env, 'ALERTS_ENABLED', true),
      maxNotificationsPerRun: envInt(env, 'ALERTS_MAX_NOTIFICATIONS_PER_RUN', 500, { min: 0, max: 1000 }),
      maxEmailsPerRun: envInt(env, 'ALERTS_MAX_EMAILS_PER_RUN', 25, { min: 0, max: 100 }),
      maxAlertDocs: envInt(env, 'ALERTS_MAX_ALERT_DOCS', 2000, { min: 1, max: 20000 }),
      resendApiKey: envStr(env, 'RESEND_API_KEY', ''),
      emailFrom: envStr(env, 'ALERTS_EMAIL_FROM', 'Leta Alerts <alerts@leta.repair>'),
      manageUrl: envStr(env, 'ALERTS_MANAGE_URL', ''),
    },
    server: {
      port: envInt(env, 'PORT', 8080, { min: 1, max: 65535 }),
      host: envStr(env, 'HOST', '0.0.0.0'),
      corsOrigins: envList(env, 'CORS_ORIGINS', DEFAULT_CORS_ORIGINS),
      trustProxyHops: envInt(env, 'TRUST_PROXY_HOPS', 0, { min: 0, max: 5 }),
      ipPerMinute: envInt(env, 'RATE_LIMIT_IP_PER_MIN', 30, { min: 1 }),
      uidPerMinute: envInt(env, 'RATE_LIMIT_UID_PER_MIN', 10, { min: 1 }),
      shutdownTimeoutMs: envInt(env, 'SHUTDOWN_TIMEOUT_MS', 10_000, { min: 0, max: 60_000 }),
      // Firebase Auth emulator issues unsigned tokens. Accepted only when BOTH are set and
      // NODE_ENV is not production (enforced in server.js).
      authEmulatorHost: envStr(env, 'FIREBASE_AUTH_EMULATOR_HOST', ''),
      allowEmulatorAuth: envBool(env, 'ALLOW_EMULATOR_AUTH', false),
    },
    otel: {
      endpoint: envStr(env, 'OTEL_EXPORTER_OTLP_ENDPOINT', '').replace(/\/+$/, ''),
      headers: envStr(env, 'OTEL_EXPORTER_OTLP_HEADERS', ''),
      resourceAttributes: envStr(env, 'OTEL_RESOURCE_ATTRIBUTES', ''),
    },
  };
}
