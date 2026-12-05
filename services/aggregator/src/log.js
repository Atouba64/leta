/**
 * Structured JSON logging to stdout (one object per line), with key-based redaction and
 * an optional exporter hook (OTLP, see otel.js). No dependencies.
 *
 * Cloud Run / Cloud Logging parse `severity` and `message`; Container Apps' log stream and
 * Grafana/Loki read the same JSON. We emit both `level` and `severity` for that reason.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SEVERITY = { debug: 'DEBUG', info: 'INFO', warn: 'WARNING', error: 'ERROR' };
const REDACT_KEY = /(authorization|token|secret|password|passwd|api[_-]?key|app[_-]?key|cookie|private[_-]?key|credential)/i;

export function serializeError(err) {
  if (!(err instanceof Error)) return err;
  const out = { name: err.name, message: err.message };
  if (err.code) out.code = err.code;
  if (err.status) out.status = err.status;
  if (err.stack) out.stack = err.stack.split('\n').slice(0, 8).join('\n');
  return out;
}

export function redact(value, depth = 0) {
  if (value == null || typeof value !== 'object') return value;
  if (value instanceof Error) return serializeError(value);
  if (depth > 6) return '[depth]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    out[k] = REDACT_KEY.test(k) && v ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

/**
 * @param {object} opts
 * @param {string} [opts.level]
 * @param {object} [opts.base]  fields added to every line (service, version, …)
 * @param {(line: string) => void} [opts.write]
 * @param {{ emitLog?: (rec: object) => void }} [opts.exporter]
 */
export function createLogger({ level = 'info', base = {}, write = (line) => process.stdout.write(`${line}\n`), exporter = null } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  function emit(lvl, msg, fields) {
    if (LEVELS[lvl] < threshold) return;
    const record = {
      time: new Date().toISOString(),
      level: lvl,
      severity: SEVERITY[lvl],
      message: msg,
      ...base,
      ...redact(fields || {}),
    };
    let line;
    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({ time: record.time, level: lvl, severity: SEVERITY[lvl], message: msg, ...base, note: 'unserializable fields dropped' });
    }
    write(line);
    if (exporter?.emitLog) {
      try {
        exporter.emitLog(record);
      } catch {
        /* exporting must never break the caller */
      }
    }
  }

  const make = (extra) => {
    const merged = { ...base, ...extra };
    const child = createLogger({ level, base: merged, write, exporter });
    return child;
  };

  return {
    level,
    debug: (msg, fields) => emit('debug', msg, fields),
    info: (msg, fields) => emit('info', msg, fields),
    warn: (msg, fields) => emit('warn', msg, fields),
    error: (msg, fields) => emit('error', msg, fields),
    child: make,
  };
}

/** Logger that drops everything (tests). */
export const silentLogger = createLogger({ level: 'error', write: () => {} });

/** Logger that records lines in memory (tests). */
export function memoryLogger() {
  const lines = [];
  const log = createLogger({ level: 'debug', write: (l) => lines.push(JSON.parse(l)) });
  log.lines = lines;
  return log;
}
