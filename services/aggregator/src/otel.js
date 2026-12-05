/**
 * Minimal OpenTelemetry exporter: OTLP/HTTP with JSON encoding, logs + monotonic counters.
 *
 * Why not the OTel SDK? It is ~40 transitive packages; this service ships with zero runtime
 * dependencies so its SBOM and CVE surface stay tiny. The OTLP JSON wire format is stable
 * (https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) and is all we need to
 * ship logs and a handful of counters to the Grafana Cloud OTLP gateway.
 *
 * Enabled only when OTEL_EXPORTER_OTLP_ENDPOINT is set. Headers come from
 * OTEL_EXPORTER_OTLP_HEADERS ("k=v,k2=v2", values URL-encoded — Grafana Cloud uses
 * "Authorization=Basic%20<base64(instanceId:token)>").
 *
 * Export failures are swallowed (one stderr line) — telemetry must never take the service down.
 */

const SEVERITY_NUMBER = { debug: 5, info: 9, warn: 13, error: 17 };

export function parseOtlpHeaders(raw) {
  const headers = {};
  for (const part of String(raw || '').split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      headers[key] = decodeURIComponent(value);
    } catch {
      headers[key] = value;
    }
  }
  return headers;
}

function anyValue(v) {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  if (v == null) return { stringValue: '' };
  try {
    return { stringValue: JSON.stringify(v) };
  } catch {
    return { stringValue: String(v) };
  }
}

export function toAttributes(obj = {}) {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

function parseResourceAttributes(raw) {
  const out = {};
  for (const part of String(raw || '').split(',')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

const nowNanos = () => String(BigInt(Date.now()) * 1_000_000n);

/** Exporter that does nothing (OTel disabled). Same surface as the real one. */
export function noopTelemetry() {
  return {
    enabled: false,
    emitLog() {},
    counter() {
      return { add() {} };
    },
    async flush() {},
    async shutdown() {},
  };
}

/**
 * @param {object} opts
 * @param {string} opts.endpoint     base OTLP endpoint (…/otlp); /v1/logs and /v1/metrics are appended
 * @param {string} [opts.headers]    raw OTEL_EXPORTER_OTLP_HEADERS
 * @param {string} opts.serviceName
 * @param {string} [opts.serviceVersion]
 * @param {string} [opts.resourceAttributes] raw OTEL_RESOURCE_ATTRIBUTES
 */
export function createTelemetry({
  endpoint,
  headers = '',
  serviceName,
  serviceVersion = 'dev',
  resourceAttributes = '',
  fetchImpl = globalThis.fetch,
  flushIntervalMs = 5000,
  metricsIntervalMs = 60_000,
  maxQueue = 2000,
  maxBatch = 256,
  timeoutMs = 5000,
} = {}) {
  if (!endpoint) return noopTelemetry();

  const base = endpoint.replace(/\/+$/, '');
  const httpHeaders = { 'content-type': 'application/json', ...parseOtlpHeaders(headers) };
  const resource = {
    attributes: toAttributes({
      'service.name': serviceName,
      'service.version': serviceVersion,
      ...parseResourceAttributes(resourceAttributes),
    }),
  };
  const scope = { name: 'leta-aggregator', version: serviceVersion };
  const startNanos = nowNanos();
  let queue = [];
  let dropped = 0;
  const counters = new Map(); // key → { name, description, attrs, value }
  let lastWarn = 0;

  async function post(path, body) {
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: httpHeaders,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok && Date.now() - lastWarn > 60_000) {
        lastWarn = Date.now();
        process.stderr.write(`${JSON.stringify({ level: 'warn', severity: 'WARNING', message: 'otlp export rejected', path, status: res.status })}\n`);
      }
      // Drain body so the socket can be reused.
      await res.text().catch(() => {});
    } catch (err) {
      if (Date.now() - lastWarn > 60_000) {
        lastWarn = Date.now();
        process.stderr.write(`${JSON.stringify({ level: 'warn', severity: 'WARNING', message: 'otlp export failed', path, error: err.message })}\n`);
      }
    }
  }

  function emitLog(record) {
    if (queue.length >= maxQueue) {
      dropped += 1;
      return;
    }
    const { time, level, severity, message, ...rest } = record;
    queue.push({
      timeUnixNano: String(BigInt(Date.parse(time) || Date.now()) * 1_000_000n),
      observedTimeUnixNano: nowNanos(),
      severityNumber: SEVERITY_NUMBER[level] || 9,
      severityText: String(level || 'info').toUpperCase(),
      body: { stringValue: String(message ?? '') },
      attributes: toAttributes(rest),
    });
    if (queue.length >= maxBatch) void flushLogs();
  }

  async function flushLogs() {
    while (queue.length) {
      const batch = queue.splice(0, maxBatch);
      if (dropped) {
        batch.push({ timeUnixNano: nowNanos(), severityNumber: 13, severityText: 'WARN', body: { stringValue: `otlp queue overflow: dropped ${dropped} log records` }, attributes: [] });
        dropped = 0;
      }
      await post('/v1/logs', { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: batch }] }] });
    }
  }

  function counter(name, description = '') {
    return {
      add(value = 1, attrs = {}) {
        const key = `${name}|${JSON.stringify(Object.entries(attrs).sort())}`;
        const entry = counters.get(key) || { name, description, attrs, value: 0 };
        entry.value += value;
        counters.set(key, entry);
      },
    };
  }

  async function flushMetrics() {
    if (!counters.size) return;
    const byName = new Map();
    const t = nowNanos();
    for (const c of counters.values()) {
      if (!byName.has(c.name)) byName.set(c.name, { name: c.name, description: c.description, unit: '1', points: [] });
      byName.get(c.name).points.push({ attributes: toAttributes(c.attrs), startTimeUnixNano: startNanos, timeUnixNano: t, asInt: String(Math.round(c.value)) });
    }
    const metrics = [...byName.values()].map((m) => ({
      name: m.name,
      description: m.description,
      unit: m.unit,
      // aggregationTemporality 2 = CUMULATIVE
      sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: m.points },
    }));
    await post('/v1/metrics', { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics }] }] });
  }

  async function flush() {
    await flushLogs();
    await flushMetrics();
  }

  let lastMetrics = Date.now();
  const timer = setInterval(() => {
    void flushLogs();
    if (Date.now() - lastMetrics >= metricsIntervalMs) {
      lastMetrics = Date.now();
      void flushMetrics();
    }
  }, flushIntervalMs);
  timer.unref?.();

  return {
    enabled: true,
    emitLog,
    counter,
    flush,
    async shutdown() {
      clearInterval(timer);
      await flush();
    },
  };
}
