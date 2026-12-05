#!/usr/bin/env node
/**
 * One-shot ingest entrypoint — what the Cloud Run Job / ACA Job / k8s CronJob runs:
 *
 *   node src/ingest.js --once [--source <id>]… [--dry-run] [--force] [--json]
 *
 *   --once      run a single pass and exit (the only mode; accepted for explicitness)
 *   --source    limit to one or more registry source ids (repeatable)
 *   --force     ignore minIntervalMinutes
 *   --dry-run   fetch + normalize + diff, but write nothing (works without credentials)
 *   --json      print the run summary JSON to stdout at the end
 *
 * Exit codes: 0 = success / partial / nothing due, 1 = every attempted source failed,
 *             2 = usage error, 3 = fatal (config, credentials, state unreadable).
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { processAlerts } from './alerts/alerts.js';
import { createTokenProvider } from './auth/tokens.js';
import { loadConfig } from './config.js';
import { autoIngestSources } from './core.js';
import { FirestoreClient } from './firestore/client.js';
import { runIngest } from './ingest/runner.js';
import { createLogger } from './log.js';
import { createTelemetry } from './otel.js';

export const USAGE = 'usage: node src/ingest.js --once [--source <id>]... [--dry-run] [--force] [--json]';

export function parseIngestArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      once: { type: 'boolean', default: true },
      source: { type: 'string', multiple: true, default: [] },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  return { only: values.source, dryRun: values['dry-run'], force: values.force, json: values.json, help: values.help };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let args;
  try {
    args = parseIngestArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const config = loadConfig(env);
  const telemetry = createTelemetry({
    endpoint: config.otel.endpoint,
    headers: config.otel.headers,
    serviceName: config.serviceName,
    serviceVersion: config.version,
    resourceAttributes: `deployment.environment=${config.environment},service.component=ingest${config.otel.resourceAttributes ? `,${config.otel.resourceAttributes}` : ''}`,
  });
  const log = createLogger({ level: config.logLevel, base: { service: config.serviceName, component: 'ingest', version: config.version }, exporter: telemetry });

  const controller = new AbortController();
  const onSignal = (sig) => {
    log.warn('termination signal received; finishing current step and stopping', { signal: sig });
    controller.abort(new Error(`received ${sig}`));
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  const runTimeout = setTimeout(() => controller.abort(new Error('INGEST_TIMEOUT_MS exceeded')), config.ingest.timeoutMs);
  runTimeout.unref();

  try {
    const tokenProvider = createTokenProvider(config.auth, { emulatorHost: config.emulatorHost });
    let fs = new FirestoreClient({ projectId: config.projectId, databaseId: config.databaseId, emulatorHost: config.emulatorHost, tokenProvider });
    if (args.dryRun && tokenProvider.name === 'unconfigured' && !config.emulatorHost) {
      log.info('dry-run without Google credentials: Firestore disabled, diffing against empty state');
      fs = null;
    }
    log.info('ingest starting', { projectId: config.projectId, emulator: Boolean(config.emulatorHost), auth: tokenProvider.name, dryRun: args.dryRun, force: args.force, only: args.only, maxWritesPerRun: config.ingest.maxWritesPerRun });

    const result = await runIngest({
      fs,
      sources: autoIngestSources(),
      config,
      env,
      log,
      telemetry,
      dryRun: args.dryRun,
      force: args.force,
      only: args.only,
      signal: controller.signal,
      onCreatedJobs: (jobs, { runId }) => processAlerts({ fs, newJobs: jobs, runId, config: { alerts: config.alerts, publicSiteUrl: config.publicSiteUrl }, log: log.child({ runId, step: 'alerts' }) }),
    });
    if (args.json) process.stdout.write(`${JSON.stringify(result.summary, null, 2)}\n`);
    return result.exitCode;
  } catch (err) {
    log.error('ingest failed', { error: err });
    return 3;
  } finally {
    clearTimeout(runTimeout);
    await telemetry.shutdown().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
