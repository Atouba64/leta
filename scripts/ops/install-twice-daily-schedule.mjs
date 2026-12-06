#!/usr/bin/env node
/**
 * Cross-platform installer for Leta's twice-daily 1099 pipeline schedule:
 *   - Morning run: ~5:30 AM local wall-clock time (default)
 *   - Evening run: ~4:00 PM / 16:00 local wall-clock time (default)
 *
 * Uses OS-native local wall-clock triggers so schedules follow the host's timezone automatically:
 *   - macOS (`darwin`): LaunchAgent ~/Library/LaunchAgents/repair.leta.1099-pipeline.plist
 *   - Linux (`linux`): User crontab managed block (# BEGIN leta-1099-pipeline ... # END leta-1099-pipeline)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const LAUNCHD_LABEL = 'repair.leta.1099-pipeline';
export const CRON_BEGIN = '# BEGIN leta-1099-pipeline';
export const CRON_END = '# END leta-1099-pipeline';

export function parseClockTime(raw, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw || fallback).trim());
  if (!m) throw new Error(`invalid HH:MM clock time "${raw}"`);
  const hour = Number.parseInt(m[1], 10);
  const minute = Number.parseInt(m[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`clock time out of range "${raw}"`);
  }
  return { hour, minute };
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Generate a macOS launchd plist with dual StartCalendarInterval triggers (local timezone). */
export function buildLaunchdPlist({
  rootDir = ROOT_DIR,
  morning = { hour: 5, minute: 30 },
  evening = { hour: 16, minute: 0 },
  extraArgs = [],
  label = LAUNCHD_LABEL,
} = {}) {
  const runner = resolve(rootDir, 'scripts/ops/run-1099.sh');
  const outLog = resolve(rootDir, '.leta/logs/launchd.out.log');
  const errLog = resolve(rootDir, '.leta/logs/launchd.err.log');
  const progArgs = [runner, '--force', ...extraArgs]
    .map((a) => `      <string>${xmlEscape(a)}</string>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xmlEscape(label)}</string>
    <key>WorkingDirectory</key>
    <string>${xmlEscape(rootDir)}</string>
    <key>ProgramArguments</key>
    <array>
${progArgs}
    </array>
    <key>StartCalendarInterval</key>
    <array>
      <dict>
        <key>Hour</key>
        <integer>${morning.hour}</integer>
        <key>Minute</key>
        <integer>${morning.minute}</integer>
      </dict>
      <dict>
        <key>Hour</key>
        <integer>${evening.hour}</integer>
        <key>Minute</key>
        <integer>${evening.minute}</integer>
      </dict>
    </array>
    <key>StandardOutPath</key>
    <string>${xmlEscape(outLog)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(errLog)}</string>
    <key>RunAtLoad</key>
    <false/>
  </dict>
</plist>
`;
}

/** Update a crontab string idempotently with Leta's local morning + evening entries. */
export function mergeCrontab(existing, {
  rootDir = ROOT_DIR,
  morning = { hour: 5, minute: 30 },
  evening = { hour: 16, minute: 0 },
  extraArgs = [],
  remove = false,
} = {}) {
  const cleanedLines = [];
  let skipping = false;
  for (const line of String(existing || '').split(/\r?\n/)) {
    if (line.trim() === CRON_BEGIN) {
      skipping = true;
      continue;
    }
    if (line.trim() === CRON_END) {
      skipping = false;
      continue;
    }
    if (!skipping) cleanedLines.push(line);
  }
  const base = cleanedLines.join('\n').trimEnd();
  if (remove) return base ? `${base}\n` : '';

  const runner = resolve(rootDir, 'scripts/ops/run-1099.sh');
  const logFile = resolve(rootDir, '.leta/logs/cron.log');
  const argStr = ['--force', ...extraArgs].join(' ');
  const block = [
    CRON_BEGIN,
    `${morning.minute} ${morning.hour} * * * cd "${rootDir}" && "${runner}" ${argStr} >> "${logFile}" 2>&1`,
    `${evening.minute} ${evening.hour} * * * cd "${rootDir}" && "${runner}" ${argStr} >> "${logFile}" 2>&1`,
    CRON_END,
  ].join('\n');

  return base ? `${base}\n${block}\n` : `${block}\n`;
}

export function main(argv = process.argv.slice(2), { platform = process.platform, home = homedir(), rootDir = ROOT_DIR } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      install: { type: 'boolean', default: false },
      uninstall: { type: 'boolean', default: false },
      status: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      morning: { type: 'string', default: '05:30' },
      evening: { type: 'string', default: '16:00' },
      states: { type: 'string', default: '' },
    },
    strict: true,
    allowPositionals: false,
  });

  const morning = parseClockTime(values.morning, '05:30');
  const evening = parseClockTime(values.evening, '16:00');
  const extraArgs = values.states ? ['--states', values.states] : [];
  const dryRun = Boolean(values['dry-run']);

  if (platform === 'darwin') {
    const plistPath = resolve(home, 'Library/LaunchAgents', `${LAUNCHD_LABEL}.plist`);
    if (values.uninstall) {
      if (!dryRun && existsSync(plistPath)) {
        try {
          execFileSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore' });
        } catch {
          // Already unloaded
        }
        unlinkSync(plistPath);
      }
      process.stdout.write(`${dryRun ? '[dry-run] would remove' : 'removed'} ${plistPath}\n`);
      return 0;
    }

    if (values.install) {
      const plist = buildLaunchdPlist({ rootDir, morning, evening, extraArgs });
      if (dryRun) {
        process.stdout.write(`[dry-run] would write ${plistPath}:\n${plist}`);
        return 0;
      }
      mkdirSync(dirname(plistPath), { recursive: true });
      mkdirSync(resolve(rootDir, '.leta/logs'), { recursive: true });
      writeFileSync(plistPath, plist, 'utf8');
      try {
        execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
      } catch {
        // Ignore if not previously loaded
      }
      execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'inherit' });
      process.stdout.write(`installed LaunchAgent: ${plistPath}\n`);
      return 0;
    }

    const installed = existsSync(plistPath);
    let loaded = false;
    try {
      const out = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
      loaded = out.includes(LAUNCHD_LABEL);
    } catch {
      loaded = false;
    }
    process.stdout.write(
      JSON.stringify(
        {
          platform,
          scheduler: 'launchd',
          label: LAUNCHD_LABEL,
          plistPath,
          installed,
          loaded,
          previewSnippet: installed ? readFileSync(plistPath, 'utf8').split('\n').slice(0, 8).join('\n') : null,
        },
        null,
        2
      ) + '\n'
    );
    return 0;
  }

  let current = '';
  try {
    current = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    current = '';
  }

  if (values.uninstall) {
    const next = mergeCrontab(current, { rootDir, remove: true });
    if (!dryRun) execFileSync('crontab', ['-'], { input: next, encoding: 'utf8' });
    process.stdout.write(`${dryRun ? '[dry-run] would clean' : 'uninstalled'} crontab block ${CRON_BEGIN}\n`);
    return 0;
  }

  if (values.install) {
    const next = mergeCrontab(current, { rootDir, morning, evening, extraArgs });
    if (dryRun) {
      process.stdout.write(`[dry-run] would write crontab:\n${next}`);
      return 0;
    }
    mkdirSync(resolve(rootDir, '.leta/logs'), { recursive: true });
    execFileSync('crontab', ['-'], { input: next, encoding: 'utf8' });
    process.stdout.write(`installed crontab schedule (${values.morning} & ${values.evening} local time)\n`);
    return 0;
  }

  const hasBlock = current.includes(CRON_BEGIN);
  process.stdout.write(JSON.stringify({ platform, scheduler: 'crontab', installed: hasBlock }, null, 2) + '\n');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = main();
}
