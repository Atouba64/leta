#!/usr/bin/env node
/**
 * Leta 1099 Regional Opportunity Bootstrap Pipeline
 * ==================================================
 * Manual + automated twice-daily orchestrator (early morning ~5:30 AM & ~4:00 PM local time,
 * regardless of timezone) targeting 1099 / field IT / subcontracting opportunities across:
 *   Georgia (GA), South Carolina (SC), North Carolina (NC), and the DMV (VA, MD, DC).
 *
 * Strictly adheres to docs/platform/aggregation-policy.md:
 *   - Never bypasses login walls, CAPTCHAs, or restricted sites.
 *   - Ingests only sanctioned public APIs, RSS/Atom feeds, and open data portals.
 *   - Generates pre-filled Chrome Clipper Deep-Link Radar URLs for GA/SC/NC/DMV portals & job boards.
 *   - Triggers saved-search alerts, morning personalized tech digests (5 AM slot), and optional
 *     3-person staff Resend briefing email + local JSON/Markdown briefing reports (.leta/reports/).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { processAlerts, RESEND_URL } from '../../services/aggregator/src/alerts/alerts.js';
import { sendDailyTechDigests } from '../../services/aggregator/src/alerts/daily-digest.js';
import { createTokenProvider } from '../../services/aggregator/src/auth/tokens.js';
import { loadConfig } from '../../services/aggregator/src/config.js';
import {
  autoIngestSources,
  escapeHtml,
  formatLocation,
  formatPay,
  normalizeState,
  searchLink,
  SOURCES,
  stateFromZip,
  US_STATES,
} from '../../services/aggregator/src/core.js';
import { FirestoreClient } from '../../services/aggregator/src/firestore/client.js';
import { runIngest } from '../../services/aggregator/src/ingest/runner.js';
import { createLogger } from '../../services/aggregator/src/log.js';
import { fetchJson } from '../../services/aggregator/src/util/http.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_TARGET_STATES = ['GA', 'SC', 'NC', 'VA', 'MD', 'DC'];
export const DEFAULT_ALLOWED_HOURS = [5, 16];

/** Verified HTTP 200 public ATS boards used when env vars / Firestore omit custom lists. */
export const DEFAULT_SEED_BOARDS = Object.freeze({
  GREENHOUSE_BOARDS: 'connectwise,ninjaone,simplisafe',
  ASHBY_BOARDS: 'crusoe,lambda',
  SMARTRECRUITERS_COMPANIES: 'Vivint,BoschGroup',
});

const CONTRACT_1099_RE = /\b(1099|c2c|corp[- ]to[- ]corp|independent contractor|subcontract(?:or|ing)?|per[- ]?(?:job|ticket|site)|work[- ]?order|dispatch|smart[- ]?hands|field (?:tech|technician|engineer|service)|low[- ]?voltage|structured cabling|cat ?[56]a?|pos |break[- ]?fix)\b/i;

export const USAGE = [
  'Usage: node scripts/ops/bootstrap-1099.mjs [options]',
  '',
  'Options:',
  '  --dry-run           Fetch, normalize & generate reports without writing Firestore or sending emails',
  '  --fast              Skip full-CSV SAM extract when SAM_API_KEY is unset (quick dry check)',
  '  --force             Ignore minIntervalMinutes caching and scheduled hour gate',
  '  --scheduled         Apply timezone hour gate (runs only in --hours windows)',
  '  --tz <IANA>         Timezone for slot & hour gate (default LETA_PIPELINE_TZ or system local TZ)',
  '  --hours <csv>       Allowed local hours 0-23 (default LETA_PIPELINE_HOURS or "5,16")',
  '  --slot <name>       morning | evening | manual (auto-detected from --tz local clock)',
  '  --states <csv>      Target US states (default "GA,SC,NC,VA,MD,DC")',
  '  --source <id>       Limit to specific source id(s) (repeatable)',
  '  --with-digest       Force running morning tech digest (default: automatic during morning live runs)',
  '  --no-digest         Skip personalized tech digest email step',
  '  --no-seed-boards    Do not inject verified public ATS board seeds when env vars are unset',
  '  --strict-store      Fail exit 3 if Firestore auth is unconfigured instead of preview fallback',
  '  --out-dir <path>    Directory for JSON/Markdown reports (default .leta/reports)',
  '  --json              Print structured summary JSON to stdout',
  '  -h, --help          Show this help message',
].join('\n');

/** Parse dotenv-format file into a key/value map without mutating caller state prematurely. */
export function parseDotEnv(text) {
  const out = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** Merge `.env` and `services/aggregator/.env` into an env copy without overwriting set vars or leaking secrets. */
export function loadMergedEnv(baseEnv = process.env, rootDir = ROOT_DIR) {
  const merged = { ...baseEnv };
  for (const rel of ['.env', 'services/aggregator/.env']) {
    const p = resolve(rootDir, rel);
    if (!existsSync(p)) continue;
    const parsed = parseDotEnv(readFileSync(p, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (merged[k] === undefined || merged[k] === '') merged[k] = v;
    }
  }
  return merged;
}

/** Return local calendar date/hour/minute in any IANA timezone regardless of host timezone. */
export function localClockParts(date = new Date(), requestedTz = null) {
  const fallbackTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  let tz = requestedTz || fallbackTz;
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    tz = fallbackTz;
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  }
  const map = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = Number.parseInt(map.hour, 10) % 24;
  const minute = Number.parseInt(map.minute, 10);
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  return {
    timeZone: tz,
    dateStr,
    hour,
    minute,
    clock: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    slot: hour < 12 ? 'morning' : 'evening',
  };
}

export function parseHourList(raw, fallback = DEFAULT_ALLOWED_HOURS) {
  const list = String(raw || '')
    .split(/[\s,]+/)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 23);
  return list.length ? [...new Set(list)] : [...fallback];
}

export function parseStateList(raw, fallback = DEFAULT_TARGET_STATES) {
  const s = String(raw || '').trim();
  if (!s) return [...fallback];
  const single = normalizeState(s);
  if (single) return [single];
  const delim = /[,;]/.test(s) ? /[,;]+/ : /\s+/;
  const parsed = s
    .split(delim)
    .map((part) => normalizeState(part.trim()))
    .filter(Boolean);
  return parsed.length ? [...new Set(parsed)] : [...fallback];
}

export function shouldRunInWindow(hour, allowedHours = DEFAULT_ALLOWED_HOURS) {
  return allowedHours.includes(hour);
}

/** Resolve best-effort 2-letter US state from structured fields or ZIP prefix. */
export function detectJobState(job) {
  const direct = normalizeState(job?.location?.state);
  if (direct) return direct;
  const fromZip = stateFromZip(job?.location?.zip);
  if (fromZip) return fromZip;
  return null;
}

/** Classify & score an opportunity for 1099 suitability and GA/SC/NC/DMV target focus. */
export function classifyOpportunity(job, targetStates = DEFAULT_TARGET_STATES) {
  const targetSet = new Set(targetStates);
  const state = detectJobState(job);
  const inTargetState = Boolean(state && targetSet.has(state));
  const isRemote = Boolean(job?.workType === 'remote' || job?.location?.remote);
  const text = `${job?.title || ''}\n${job?.summary || ''}\n${(job?.requirements || []).join(' ')}`;

  let score = 0;
  const signals = [];

  if (inTargetState) {
    score += 35;
    signals.push(`target_state:${state}`);
  } else if (isRemote) {
    score += 12;
    signals.push('remote_us');
  }

  if (job?.kind === 'contract' || job?.kind === 'gig') {
    score += 25;
    signals.push(`kind:${job.kind}`);
  } else if (job?.kind === 'bid') {
    score += 22;
    signals.push('gov_procurement_bid');
  }

  if (CONTRACT_1099_RE.test(text)) {
    score += 22;
    signals.push('1099_field_signal');
  }
  if (/subcontract|set-?aside|lsbrp|small business|cbe\b/i.test(text)) {
    score += 12;
    signals.push('subcontract_or_small_biz');
  }
  if (Array.isArray(job?.skills) && job.skills.length) {
    score += Math.min(15, job.skills.length * 4);
    signals.push(`skills:${job.skills.slice(0, 3).join(',')}`);
  }
  if (job?.pay?.min != null || job?.pay?.max != null) {
    score += 8;
    signals.push('pay_posted');
  }

  const lane =
    job?.kind === 'bid'
      ? 'gov_subcontract'
      : job?.kind === 'contract' || job?.kind === 'gig' || CONTRACT_1099_RE.test(text)
        ? 'direct_1099'
        : isRemote
          ? 'remote_tech'
          : 'ats_field_it';

  return {
    state,
    inTargetState,
    inTargetRegion: inTargetState || (isRemote && score >= 30),
    is1099Lead: lane === 'direct_1099' || lane === 'gov_subcontract',
    score,
    lane,
    signals,
  };
}

/** Build compliant state-by-state Deep-Link Radar URLs & Chrome Clipper intake guidance. */
export function buildRegionalDeepLinkRadar(targetStates = DEFAULT_TARGET_STATES) {
  const byId = new Map(SOURCES.map((s) => [s.id, s]));
  const query = '"1099" OR contractor "field technician" OR "low voltage"';
  const boardSources = ['indeed', 'dice', 'clearancejobs', 'linkedin', 'ziprecruiter']
    .map((id) => byId.get(id))
    .filter(Boolean);

  const states = targetStates.map((st) => {
    const stateName = US_STATES[st] || st;
    const locLabel = st === 'DC' ? 'Washington, DC' : stateName;
    const portals = SOURCES.filter(
      (s) =>
        (s.category === 'state_procurement' || s.category === 'local_procurement') &&
        (s.region === st || (st === 'VA' && s.region === 'Central VA'))
    ).map((s) => ({
      id: s.id,
      name: s.name,
      mode: s.access?.integrationMode,
      url: searchLink(s, { q: 'network cabling', location: locLabel, state: st }) || s.homepage,
    })).filter((p) => Boolean(p.url));

    const searchLinks = boardSources.map((s) => ({
      id: s.id,
      name: s.name,
      url: searchLink(s, { q: query, location: locLabel, state: st }) || s.homepage,
    })).filter((b) => Boolean(b.url));

    return { state: st, stateName, portals, searchLinks };
  });

  const nationalProcurement = ['sam-gov', 'sba-subnet']
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((s) => ({ id: s.id, name: s.name, url: s.searchUrl || s.homepage }));

  const walledPlatforms = ['field-nation', 'workmarket', 'barrister-global-services', 'cloudwork-pro', 'kinettix']
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((s) => ({ id: s.id, name: s.name, url: s.searchUrl || s.homepage, mode: s.access?.integrationMode }));

  return { states, nationalProcurement, walledPlatforms };
}

/** Render human/staff executive Markdown briefing written to `.leta/reports/`. */
export function renderMarkdownReport(report) {
  const { meta, regional, alerts, digest, staffBriefing, sources, topLeads, radar } = report;
  const lines = [
    `# Leta 1099 Pipeline Report — ${meta.clock.dateStr} (${meta.slot.toUpperCase()})`,
    '',
    `- **Run ID:** \`${meta.runId}\``,
    `- **Status:** \`${meta.status}\` · **Mode:** \`${meta.effectiveDryRun ? 'DRY-RUN PREVIEW' : 'LIVE FIRESTORE'}\`${meta.autoPreviewFallback ? ' *(preview fallback: GCP/Emulator creds not configured)*' : ''}`,
    `- **Local Clock:** ${meta.clock.dateStr} ${meta.clock.clock} (${meta.clock.timeZone})`,
    `- **Target States:** ${meta.targetStates.join(', ')}`,
    `- **Ingest Totals:** fetched=${meta.totals.fetched || 0}, valid=${meta.totals.valid || 0}, created=${meta.totals.created || 0}, updated=${meta.totals.updated || 0}, closed=${meta.totals.closed || 0}`,
    `- **Alerts:** ${JSON.stringify(alerts || {})} · **Morning Digest:** ${digest ? `matched=${digest.matchedTechs ?? 0}, emailsSent=${digest.emailsSent ?? 0}, dryRun=${Boolean(digest.dryRun)}` : 'skipped'}`,
    `- **Staff Briefing Email:** ${staffBriefing?.sent ? `sent (${staffBriefing.recipients} recipients)` : staffBriefing?.reason || 'skipped'}`,
    '',
    '## Regional Opportunity Breakdown (GA / SC / NC / DMV)',
    '',
    '| Region | Discovered | 1099 / Contract | Gov Subcontract Bids |',
    '|---|---:|---:|---:|',
  ];

  for (const st of meta.targetStates) {
    const r = regional.byState[st] || { total: 0, direct1099: 0, govBids: 0 };
    lines.push(`| ${st} (${US_STATES[st] || st}) | ${r.total} | ${r.direct1099} | ${r.govBids} |`);
  }
  lines.push(`| Remote / National (Tech Fit) | ${regional.remoteNational.total} | ${regional.remoteNational.direct1099} | ${regional.remoteNational.govBids} |`);
  lines.push(`| Other States (Filtered View) | ${regional.otherStates.total} | ${regional.otherStates.direct1099} | ${regional.otherStates.govBids} |`);
  lines.push('');

  lines.push('## Source Execution Summary', '', '| Source | Status | Fetched | Valid | Created | Closed | Notes |', '|---|---|---:|---:|---:|---:|---|');
  for (const s of Object.values(sources || {})) {
    const note = s.error || s.skipReason || (s.warnings?.[0] || '');
    lines.push(`| \`${s.sourceId}\` | ${s.status} | ${s.fetched || 0} | ${s.valid || 0} | ${s.created || 0} | ${s.closed || 0} | ${String(note).replace(/\|/g, '/').slice(0, 90)} |`);
  }
  lines.push('');

  lines.push('## Top 1099 & Subcontract Leads (Target Region First)', '');
  if (!topLeads.length) {
    lines.push('_No matching regional opportunities were returned in this pass._', '');
  } else {
    topLeads.slice(0, 25).forEach((item, idx) => {
      const loc = formatLocation(item.location) || 'Remote / US';
      const pay = formatPay(item.pay) || 'Confirm rate';
      lines.push(`${idx + 1}. **[${item.title}](${item.externalUrl})** — ${item.poster?.name || item.sourceName} (${item.sourceId})`);
      lines.push(`   - Region: ${loc} · Lane: \`${item.classification.lane}\` · Pay: ${pay} · Score: ${item.classification.score}`);
    });
    lines.push('');
  }

  lines.push('## Compliant Deep-Link Radar & Chrome Clipper Intake (Zero-Scrape Portals)', '');
  for (const entry of radar.states) {
    const portalLinks = entry.portals.map((p) => `[${p.name}](${p.url})`).join(' · ') || 'SAM / SBA federal';
    const boardLinks = entry.searchLinks.map((b) => `[${b.name}](${b.url})`).join(' · ');
    lines.push(`- **${entry.state} (${entry.stateName})** — Portals: ${portalLinks}`);
    lines.push(`  - Chrome Clipper Searches: ${boardLinks}`);
  }
  lines.push('');
  lines.push('### Walled Field Marketplaces (Email Intake + Chrome Clipper Only)');
  for (const wp of radar.walledPlatforms) {
    lines.push(`- [${wp.name}](${wp.url}) (\`${wp.mode}\`) — dispatch techs via phone \`(470) 252-6681\` or \`support@leta.repair\`.`);
  }
  lines.push('');
  return lines.join('\n');
}

export function writeReportArtifacts(outDir, report) {
  mkdirSync(outDir, { recursive: true });
  const md = renderMarkdownReport(report);
  const stamp = `${report.meta.clock.dateStr}-${report.meta.slot}`;
  const jsonLatest = resolve(outDir, 'latest.json');
  const mdLatest = resolve(outDir, 'latest.md');
  const mdArchive = resolve(outDir, `1099-pipeline-${stamp}.md`);
  writeFileSync(jsonLatest, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(mdLatest, md, 'utf8');
  writeFileSync(mdArchive, md, 'utf8');
  return { jsonLatest, mdLatest, mdArchive };
}

export function pruneOldReports(outDir, retentionDays = 30, now = new Date()) {
  if (!existsSync(outDir)) return 0;
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  let removed = 0;
  for (const name of readdirSync(outDir)) {
    const m = /^1099-pipeline-(\d{4}-\d{2}-\d{2})-(?:morning|evening|manual)\.md$/.exec(name);
    if (!m) continue;
    const ts = Date.parse(`${m[1]}T00:00:00Z`);
    if (Number.isFinite(ts) && ts < cutoff) {
      unlinkSync(resolve(outDir, name));
      removed += 1;
    }
  }
  return removed;
}

async function sendStaffBriefing({ resendApiKey, emailFrom, recipients, report, log, fetchImpl = globalThis.fetch }) {
  if (!resendApiKey) return { sent: false, reason: 'RESEND_API_KEY not set' };
  const to = String(recipients || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!to.length) return { sent: false, reason: 'STAFF_BRIEFING_EMAILS not set' };

  const { meta, regional, topLeads, digest } = report;
  const subject = `[Leta 1099 Ops] ${meta.clock.dateStr} ${meta.slot}: ${regional.targetTotal} GA/SC/NC/DMV leads`;
  const listHtml = topLeads
    .slice(0, 12)
    .map(
      (j) =>
        `<li><a href="${escapeHtml(j.externalUrl)}">${escapeHtml(j.title)}</a> — ${escapeHtml(formatLocation(j.location) || 'Remote')} (${escapeHtml(j.classification.lane)}, score ${j.classification.score})</li>`
    )
    .join('');

  try {
    await fetchJson(RESEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${resendApiKey}`,
        'content-type': 'application/json',
        'idempotency-key': `staff-1099-${meta.runId}`,
      },
      body: JSON.stringify({
        from: emailFrom || 'Leta Ops Pipeline <alerts@leta.repair>',
        to,
        subject,
        html:
          `<h2>Leta 1099 Pipeline — ${escapeHtml(meta.clock.dateStr)} (${escapeHtml(meta.slot)})</h2>` +
          `<p>Target region (${escapeHtml(meta.targetStates.join(', '))}): <strong>${regional.targetTotal}</strong> valid opportunities (` +
          `GA: ${regional.byState.GA?.total || 0}, SC: ${regional.byState.SC?.total || 0}, NC: ${regional.byState.NC?.total || 0}, ` +
          `VA: ${regional.byState.VA?.total || 0}, MD: ${regional.byState.MD?.total || 0}, DC: ${regional.byState.DC?.total || 0}).</p>` +
          `<p>Morning Tech Digest: matched ${digest?.matchedTechs ?? 0}, emails sent ${digest?.emailsSent ?? 0}.</p>` +
          `<ul>${listHtml || '<li>No new leads above threshold.</li>'}</ul>`,
        text: renderMarkdownReport(report).slice(0, 6000),
      }),
      timeoutMs: 10_000,
      retries: 1,
      fetchImpl,
    });
    return { sent: true, recipients: to.length };
  } catch (err) {
    log.warn('staff briefing email failed', { error: err.message });
    return { sent: false, reason: err.message };
  }
}

export function parseBootstrapArgs(argv = []) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      fast: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      scheduled: { type: 'boolean', default: false },
      tz: { type: 'string', default: '' },
      hours: { type: 'string', default: '' },
      slot: { type: 'string', default: '' },
      states: { type: 'string', default: '' },
      source: { type: 'string', multiple: true, default: [] },
      'with-digest': { type: 'boolean', default: false },
      'no-digest': { type: 'boolean', default: false },
      'no-seed-boards': { type: 'boolean', default: false },
      'strict-store': { type: 'boolean', default: false },
      'out-dir': { type: 'string', default: '' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  return values;
}

export async function main(argv = process.argv.slice(2), baseEnv = process.env, { now = new Date() } = {}) {
  let args;
  try {
    args = parseBootstrapArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  const env = loadMergedEnv(baseEnv);
  const tz = args.tz || env.LETA_PIPELINE_TZ || null;
  const clock = localClockParts(now, tz);
  const allowedHours = parseHourList(args.hours || env.LETA_PIPELINE_HOURS, DEFAULT_ALLOWED_HOURS);
  const targetStates = parseStateList(args.states || env.LETA_TARGET_STATES, DEFAULT_TARGET_STATES);
  const slot = args.slot || clock.slot;

  // Timezone-agnostic twice-daily gate (used by UTC CI cron; OS launchd/cron also honor local hours).
  if (args.scheduled && !args.force && !shouldRunInWindow(clock.hour, allowedHours)) {
    const skipped = {
      status: 'skipped_outside_window',
      clock,
      allowedHours,
      reason: `local hour ${clock.hour} in ${clock.timeZone} is outside [${allowedHours.join(', ')}]`,
    };
    process.stdout.write(`${JSON.stringify(skipped)}\n`);
    return 0;
  }

  // Regional SAM filtering & verified public ATS board seeds unless explicitly overridden.
  if (!env.SAM_STATES) env.SAM_STATES = targetStates.join(',');
  if (args.fast && !env.SAM_API_KEY && !env.SAM_MODE) env.SAM_MODE = 'api';
  if (!args['no-seed-boards']) {
    for (const [k, v] of Object.entries(DEFAULT_SEED_BOARDS)) {
      if (env[k] === undefined) env[k] = v;
    }
  }

  const config = loadConfig(env);
  const log = createLogger({
    level: env.LOG_LEVEL || config.logLevel,
    base: { service: 'leta-ops', component: 'bootstrap-1099', slot, tz: clock.timeZone },
  });

  const tokenProvider = createTokenProvider(config.auth, { emulatorHost: config.emulatorHost });
  const unconfiguredStore = tokenProvider.name === 'unconfigured' && !config.emulatorHost;
  if (unconfiguredStore && args['strict-store']) {
    log.error('Firestore credentials or FIRESTORE_EMULATOR_HOST required with --strict-store');
    return 3;
  }

  const autoPreviewFallback = unconfiguredStore && !args['dry-run'];
  const effectiveDryRun = Boolean(args['dry-run'] || unconfiguredStore);
  const fs = unconfiguredStore
    ? null
    : new FirestoreClient({
        projectId: config.projectId,
        databaseId: config.databaseId,
        emulatorHost: config.emulatorHost,
        tokenProvider,
      });

  if (autoPreviewFallback) {
    log.warn('Firestore auth/emulator not configured — running in safe dry-run preview mode and saving local reports');
  }

  const discovered = [];
  const only = args.source?.length ? args.source : [];
  if (args.fast && !only.length && !env.SAM_API_KEY) {
    log.info('fast mode without SAM_API_KEY: skipping bulk 241 MB SAM CSV stream (using DC OCP, Montgomery MD, and public ATS)');
  }

  const sources = args.fast && !env.SAM_API_KEY
    ? autoIngestSources().filter((s) => s.id !== 'sam-gov')
    : autoIngestSources();

  const ingestResult = await runIngest({
    fs,
    sources,
    config,
    env,
    log,
    dryRun: effectiveDryRun,
    force: Boolean(args.force || args.scheduled),
    only,
    onValidJobs: (jobs) => {
      for (const job of jobs) discovered.push(job);
    },
    onCreatedJobs: (jobs, { runId }) =>
      processAlerts({ fs, jobs, alerts: config.alerts, publicSiteUrl: config.publicSiteUrl, log, runId }),
  });

  const classified = discovered.map((job) => ({
    ...job,
    classification: classifyOpportunity(job, targetStates),
  }));

  const byState = Object.fromEntries(targetStates.map((st) => [st, { total: 0, direct1099: 0, govBids: 0 }]));
  const remoteNational = { total: 0, direct1099: 0, govBids: 0 };
  const otherStates = { total: 0, direct1099: 0, govBids: 0 };
  let targetTotal = 0;

  for (const item of classified) {
    const c = item.classification;
    const bucket = c.inTargetState
      ? byState[c.state]
      : c.inTargetRegion
        ? remoteNational
        : otherStates;
    bucket.total += 1;
    if (c.lane === 'direct_1099') bucket.direct1099 += 1;
    if (c.lane === 'gov_subcontract') bucket.govBids += 1;
    if (c.inTargetState) targetTotal += 1;
  }

  const topLeads = classified
    .filter((i) => i.classification.inTargetRegion || i.classification.score >= 35)
    .sort((a, b) => {
      if (a.classification.inTargetState !== b.classification.inTargetState) {
        return a.classification.inTargetState ? -1 : 1;
      }
      return b.classification.score - a.classification.score;
    })
    .slice(0, 50)
    .map((i) => ({
      id: i.id,
      sourceId: i.sourceId,
      sourceName: i.sourceName,
      title: i.title,
      externalUrl: i.externalUrl,
      location: i.location,
      pay: i.pay,
      kind: i.kind,
      skills: i.skills,
      poster: i.poster,
      classification: i.classification,
    }));

  const shouldDigest = args['no-digest'] ? false : Boolean(args['with-digest'] || (!effectiveDryRun && slot === 'morning'));
  let digest = null;
  if (shouldDigest && fs) {
    digest = await sendDailyTechDigests({
      fs,
      config: { alerts: config.alerts, publicSiteUrl: config.publicSiteUrl },
      dryRun: effectiveDryRun,
      log,
      now,
    });
  } else if (args['with-digest'] && !fs) {
    digest = { skipped: 'no firestore client' };
  }

  const report = {
    meta: {
      runId: ingestResult.runId,
      status: ingestResult.status,
      slot,
      clock,
      targetStates,
      effectiveDryRun,
      autoPreviewFallback,
      totals: ingestResult.summary?.totals || {},
    },
    regional: { targetTotal, totalDiscovered: classified.length, byState, remoteNational, otherStates },
    alerts: ingestResult.summary?.alerts || null,
    digest,
    staffBriefing: { sent: false, reason: effectiveDryRun ? 'dry-run' : 'pending' },
    sources: ingestResult.summary?.sources || {},
    topLeads,
    radar: buildRegionalDeepLinkRadar(targetStates),
  };

  if (!effectiveDryRun) {
    report.staffBriefing = await sendStaffBriefing({
      resendApiKey: config.alerts?.resendApiKey,
      emailFrom: config.alerts?.emailFrom,
      recipients: env.STAFF_BRIEFING_EMAILS,
      report,
      log,
    });
  }

  const outDir = resolve(ROOT_DIR, args['out-dir'] || '.leta/reports');
  const artifacts = writeReportArtifacts(outDir, report);
  pruneOldReports(outDir, 30, now);

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...report.meta, regional: report.regional, artifacts }, null, 2)}\n`);
  } else {
    log.info('1099 bootstrap finished', {
      status: report.meta.status,
      slot,
      tz: clock.timeZone,
      targetTotal,
      totalDiscovered: classified.length,
      reportMd: artifacts.mdLatest,
    });
  }
  return ingestResult.exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`fatal: ${err.message}\n`);
      process.exitCode = 3;
    }
  );
}
