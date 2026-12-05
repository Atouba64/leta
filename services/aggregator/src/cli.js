#!/usr/bin/env node
/**
 * Operator CLI.
 *
 *   node src/cli.js ingest [--source <id>]… [--dry-run] [--force] [--json]   (same as src/ingest.js --once)
 *   node src/cli.js sources                                                   resolved connector config (secrets masked)
 *   node src/cli.js serve                                                     same as src/server.js
 */
import { pathToFileURL } from 'node:url';
import { getConnector } from './connectors/index.js';
import { loadConfig } from './config.js';
import { autoIngestSources } from './core.js';
import { maskConfig, resolveSourceConfig } from './ingest/config.js';

const HELP = `Leta aggregator CLI

  node src/cli.js ingest [--source <id>]... [--dry-run] [--force] [--json]
  node src/cli.js sources
  node src/cli.js serve
`;

export async function main(argv = process.argv.slice(2), env = process.env) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'ingest': {
      const { main: ingest } = await import('./ingest.js');
      return ingest(rest, env);
    }
    case 'serve': {
      const { main: serve } = await import('./server.js');
      await serve(env);
      return null; // keep running
    }
    case 'sources': {
      const config = loadConfig(env);
      const rows = autoIngestSources()
        .filter((s) => !config.ingest.sources.length || config.ingest.sources.includes(s.id))
        .map((s) => {
          const connector = getConnector(s.connector.type);
          const cfg = resolveSourceConfig(s, {}, env, connector);
          return { id: s.id, name: s.name, type: s.connector.type, snapshot: connector?.snapshot ?? null, skipReason: connector ? connector.missingConfig(cfg) : 'unknown connector', config: maskConfig(cfg) };
        });
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n(Firestore config/aggregator overrides are not shown; they are applied at run time.)\n`);
      return 0;
    }
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(HELP);
      return 0;
    default:
      process.stderr.write(`unknown command "${cmd}"\n${HELP}`);
      return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then((code) => {
    if (code != null) process.exitCode = code;
  });
}
