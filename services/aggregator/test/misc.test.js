import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createRateLimiter } from '../src/api/rate-limit.js';
import { envList, loadConfig } from '../src/config.js';
import adzuna from '../src/connectors/adzuna.js';
import greenhouse from '../src/connectors/greenhouse.js';
import { maskConfig, resolveSourceConfig } from '../src/ingest/config.js';
import { parseIngestArgs } from '../src/ingest.js';
import { memoryLogger, redact } from '../src/log.js';
import { createTelemetry, parseOtlpHeaders } from '../src/otel.js';
import { redactUrl } from '../src/util/http.js';
import { SOURCES } from './helpers/fixtures.js';

describe('config resolution: Firestore → env → registry', () => {
  test('precedence per field', () => {
    const env = { GREENHOUSE_BOARDS: 'env-a, env-b', GREENHOUSE_TITLE_FILTER: 'env-filter' };
    const remote = { sources: { 'ats-greenhouse': { boards: ['remote-a'] } } };
    const cfg = resolveSourceConfig(SOURCES.greenhouse, remote, env, greenhouse);
    assert.deepEqual(cfg.boards, ['remote-a']);
    assert.equal(cfg.titleFilter, 'env-filter');
    assert.equal(cfg.minIntervalMinutes, 120);
    assert.deepEqual(resolveSourceConfig(SOURCES.greenhouse, {}, env, greenhouse).boards, ['env-a', 'env-b']);
    assert.equal(resolveSourceConfig(SOURCES.greenhouse, {}, {}, greenhouse).titleFilter, 'technician|field');
  });

  test('secrets are never taken from Firestore', () => {
    const remote = { sources: { adzuna: { appId: 'leaked', appKey: 'leaked', appKeyEnv: 'PATH' } } };
    const cfg = resolveSourceConfig(SOURCES.adzuna, remote, {}, adzuna);
    assert.equal(cfg.appId, '');
    assert.equal(cfg.appKey, '');
    assert.equal(cfg.dailyRequestBudget, 200);
    const masked = maskConfig(resolveSourceConfig(SOURCES.adzuna, {}, { ADZUNA_APP_ID: 'abcdef', ADZUNA_APP_KEY: 'secret-key' }, adzuna));
    assert.equal(masked.appKey, 'se…(10)');
  });

  test('loadConfig defaults', () => {
    const c = loadConfig({});
    assert.equal(c.projectId, 'leta-e7d8d');
    assert.equal(c.ingest.maxWritesPerRun, 300);
    assert.deepEqual(c.server.corsOrigins, ['https://leta.repair', 'https://www.leta.repair', 'http://localhost:5173']);
    assert.equal(c.auth.mode, 'auto');
    assert.deepEqual(envList({ X: 'a,\n b ,,c' }, 'X'), ['a', 'b', 'c']);
  });
});

describe('logging & redaction', () => {
  test('redacts secret-looking keys and URL query secrets', () => {
    assert.deepEqual(redact({ authorization: 'Bearer x', nested: { apiKey: 'k', ok: 1 } }), { authorization: '[redacted]', nested: { apiKey: '[redacted]', ok: 1 } });
    assert.equal(redactUrl('https://api.sam.gov/x?api_key=SECRET&limit=1'), 'https://api.sam.gov/x?api_key=***&limit=1');
    const log = memoryLogger();
    log.info('hello', { token: 'abc', error: new Error('boom') });
    assert.equal(log.lines[0].token, '[redacted]');
    assert.equal(log.lines[0].error.message, 'boom');
    assert.equal(log.lines[0].severity, 'INFO');
  });
});

describe('OTLP exporter', () => {
  test('parses Grafana-style headers', () => {
    assert.deepEqual(parseOtlpHeaders('Authorization=Basic%20abc%3D,X-Scope=1'), { Authorization: 'Basic abc=', 'X-Scope': '1' });
  });

  test('ships logs and cumulative counters as OTLP/HTTP JSON', async () => {
    const posts = [];
    const fetchImpl = async (url, init) => {
      posts.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response('{}', { status: 200 });
    };
    const t = createTelemetry({ endpoint: 'https://otlp.example/otlp/', headers: 'Authorization=Basic%20xyz', serviceName: 'svc', serviceVersion: '1.2.3', fetchImpl, flushIntervalMs: 60_000 });
    t.emitLog({ time: '2026-12-04T00:00:00.000Z', level: 'warn', severity: 'WARNING', message: 'hi', runId: 'r1', n: 2 });
    t.counter('ingest_runs_total').add(2, { source: 'a' });
    t.counter('ingest_runs_total').add(1, { source: 'a' });
    await t.shutdown();
    const logs = posts.find((p) => p.url === 'https://otlp.example/otlp/v1/logs');
    const metrics = posts.find((p) => p.url === 'https://otlp.example/otlp/v1/metrics');
    assert.equal(logs.headers.Authorization, 'Basic xyz');
    const rec = logs.body.resourceLogs[0].scopeLogs[0].logRecords[0];
    assert.equal(rec.severityNumber, 13);
    assert.equal(rec.body.stringValue, 'hi');
    assert.deepEqual(rec.attributes.find((a) => a.key === 'n').value, { intValue: '2' });
    assert.deepEqual(logs.body.resourceLogs[0].resource.attributes.find((a) => a.key === 'service.name').value, { stringValue: 'svc' });
    const m = metrics.body.resourceMetrics[0].scopeMetrics[0].metrics[0];
    assert.equal(m.name, 'ingest_runs_total');
    assert.equal(m.sum.isMonotonic, true);
    assert.equal(m.sum.dataPoints[0].asInt, '3');
  });

  test('disabled without an endpoint; export failures never throw', async () => {
    assert.equal(createTelemetry({}).enabled, false);
    const t = createTelemetry({ endpoint: 'https://otlp.example', serviceName: 's', fetchImpl: async () => { throw new Error('down'); }, flushIntervalMs: 60_000 });
    t.emitLog({ time: new Date().toISOString(), level: 'info', message: 'x' });
    const origWrite = process.stderr.write;
    process.stderr.write = () => true;
    try {
      await t.shutdown();
    } finally {
      process.stderr.write = origWrite;
    }
  });
});

describe('rate limiter', () => {
  test('token bucket refills over time', () => {
    let t = 0;
    const rl = createRateLimiter({ perMinute: 2, now: () => t });
    assert.equal(rl.take('k').ok, true);
    assert.equal(rl.take('k').ok, true);
    const denied = rl.take('k');
    assert.equal(denied.ok, false);
    assert.equal(denied.retryAfterSec, 30);
    t += 30_000;
    assert.equal(rl.take('k').ok, true);
    rl.stop();
  });
});

describe('ingest CLI args', () => {
  test('parses flags and rejects unknown ones', () => {
    assert.deepEqual(parseIngestArgs(['--once', '--source', 'a', '--source', 'b', '--dry-run']), { only: ['a', 'b'], dryRun: true, force: false, json: false, help: false });
    assert.throws(() => parseIngestArgs(['--bogus']));
  });
});
