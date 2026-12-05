#!/usr/bin/env node
/**
 * HTTP API entrypoint (same image as the ingest job):  node src/server.js
 *
 * The API needs NO Google credentials: it verifies Firebase ID tokens against Google's public
 * JWKs and returns drafts to the browser, which saves them with the user's own permissions.
 * So the Cloud Run service runs as a service account with zero IAM roles.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './api/app.js';
import { createRateLimiter } from './api/rate-limit.js';
import { createFirebaseVerifier } from './auth/firebase-jwt.js';
import { loadConfig } from './config.js';
import { createUrlImporter } from './importer/url-import.js';
import { createLogger } from './log.js';
import { createTelemetry } from './otel.js';

export function buildServer({ config, log, telemetry, verifier, importer }) {
  let shuttingDown = false;
  const app = createApp({
    config,
    log,
    verifier,
    importer,
    telemetry,
    ipLimiter: createRateLimiter({ perMinute: config.server.ipPerMinute }),
    uidLimiter: createRateLimiter({ perMinute: config.server.uidPerMinute }),
    isReady: () => !shuttingDown,
  });
  const server = http.createServer(app);
  // Front ends (Google Front End / Envoy) keep upstream connections alive; outlive their
  // idle timeout to avoid races that surface as 502s.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;
  return {
    server,
    markShuttingDown() {
      shuttingDown = true;
    },
  };
}

export async function main(env = process.env) {
  const config = loadConfig(env);
  const telemetry = createTelemetry({
    endpoint: config.otel.endpoint,
    headers: config.otel.headers,
    serviceName: config.serviceName,
    serviceVersion: config.version,
    resourceAttributes: `deployment.environment=${config.environment},service.component=api${config.otel.resourceAttributes ? `,${config.otel.resourceAttributes}` : ''}`,
  });
  const log = createLogger({ level: config.logLevel, base: { service: config.serviceName, component: 'api', version: config.version }, exporter: telemetry });

  const allowEmulator = Boolean(config.server.authEmulatorHost && config.server.allowEmulatorAuth);
  if (allowEmulator && config.environment === 'production') {
    log.error('refusing to start: ALLOW_EMULATOR_AUTH is set in production');
    process.exit(78);
  }
  if (allowEmulator) log.warn('ACCEPTING UNSIGNED FIREBASE AUTH EMULATOR TOKENS — local development only');

  const verifier = createFirebaseVerifier({ projectId: config.projectId, allowEmulator });
  const importer = createUrlImporter({ log });
  const { server, markShuttingDown } = buildServer({ config, log, telemetry, verifier, importer });

  server.listen(config.server.port, config.server.host, () => {
    log.info('api listening', { port: config.server.port, projectId: config.projectId, corsOrigins: config.server.corsOrigins, otel: telemetry.enabled });
    void verifier.warm();
  });

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    markShuttingDown();
    log.info('shutdown requested', { signal });
    const force = setTimeout(() => {
      log.warn('graceful shutdown timed out; closing remaining connections');
      server.closeAllConnections?.();
    }, config.server.shutdownTimeoutMs);
    force.unref();
    server.close(async () => {
      clearTimeout(force);
      await telemetry.shutdown().catch(() => {});
      log.info('shutdown complete');
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => log.error('unhandled rejection', { error: reason instanceof Error ? reason : String(reason) }));
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((err) => {
    process.stderr.write(`${JSON.stringify({ level: 'error', severity: 'ERROR', message: 'api failed to start', error: err.message })}\n`);
    process.exit(1);
  });
}
