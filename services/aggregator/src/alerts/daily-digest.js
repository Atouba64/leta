#!/usr/bin/env node
/**
 * Daily personalized 1099 opportunity digest for signed-up Leta technicians.
 *
 * Unlike saved-search alerts (which require manually created alerts), this job matches open
 * 1099 / Apply-in-Leta gigs against every active field_tech's signup profile (skills, state, ZIP),
 * using @leta/core's recommendedJobsForProfile().
 *
 * Security & privacy:
 *  - Fails closed on Firebase Auth email lookup (never trusts owner-editable users/{uid}.email).
 *  - Skips suspended accounts and techs who turned off notificationPrefs.job_alerts.
 *  - Every email tells the tech 3 ways to take a contract immediately:
 *      1. Apply on leta.repair or the Leta mobile app
 *      2. Reply directly to the email (support@leta.repair)
 *      3. Call/text Leta Dispatch at (470) 252-6681 or chat with Leta's AI/support bot
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createTokenProvider } from '../auth/tokens.js';
import { loadConfig } from '../config.js';
import {
  escapeHtml,
  formatLocation,
  formatPay,
  isListable,
  recommendedJobsForProfile,
  skillLabel,
} from '../core.js';
import { FirestoreClient } from '../firestore/client.js';
import { createLogger, silentLogger } from '../log.js';
import { fetchJson } from '../util/http.js';
import { RESEND_URL } from './alerts.js';
import { defaultAuthEmailLookup } from './auth-emails.js';

export const DEFAULT_SUPPORT_PHONE = '(470) 252-6681';
export const DEFAULT_SUPPORT_EMAIL = 'support@leta.repair';

function safeHttpsBase(raw) {
  return String(raw || 'https://leta.repair').replace(/\/+$/, '');
}

/** Match signed-up field_tech profiles to open opportunities (prioritizing Apply-in-Leta 1099 gigs). */
export async function buildDailyDigests({
  fs,
  jobs = null,
  now = new Date(),
  limitPerTech = 5,
  maxTechs = 1000,
} = {}) {
  const [techDocs, rawJobs] = await Promise.all([
    fs.runQuery({
      collectionId: 'users',
      where: [['role', '==', 'field_tech']],
      maxDocs: maxTechs,
    }),
    jobs
      ? Promise.resolve(jobs)
      : fs
          .runQuery({
            collectionId: 'jobs',
            where: [['status', '==', 'open']],
            maxDocs: 500,
          })
          .then((docs) => docs.map((d) => ({ ...d.data, id: d.id }))),
  ]);

  const openJobs = rawJobs.filter((j) => isListable(j, now));
  const digests = [];

  for (const doc of techDocs) {
    const profile = doc.data || {};
    if (profile.accountStatus === 'suspended') continue;
    if (profile.notificationPrefs?.job_alerts === false) continue;

    const matches = recommendedJobsForProfile(openJobs, profile, { limit: limitPerTech });
    if (!matches.length) continue;

    digests.push({
      uid: doc.id,
      tech: {
        uid: doc.id,
        displayName: profile.displayName || 'Technician',
        state: profile.state || null,
        zip: profile.zip || null,
        skills: Array.isArray(profile.skills) ? profile.skills : [],
      },
      jobs: matches,
    });
  }

  return { techsScanned: techDocs.length, openJobsCount: openJobs.length, digests };
}

/** Render a daily personalized HTML + text email for one technician. */
export function renderDailyDigestEmail({
  tech,
  jobs,
  siteUrl = 'https://leta.repair',
  supportPhone = DEFAULT_SUPPORT_PHONE,
  supportEmail = DEFAULT_SUPPORT_EMAIL,
  runDate = new Date().toISOString().slice(0, 10),
}) {
  const base = safeHttpsBase(siteUrl);
  const firstName = String(tech?.displayName || 'there').trim().split(/\s+/)[0];
  const botUrl = `${base}/contact.html`;
  const manageUrl = `${base}/app/tech/#profile`;
  const subject = `${jobs.length} 1099 gig${jobs.length === 1 ? '' : 's'} matching your Leta profile (${runDate})`;

  const lines = [
    `Hi ${firstName},`,
    '',
    `Here are today's open 1099 opportunities on Leta matching your profile:`,
    '',
  ];

  const cardsHtml = [];
  for (const job of jobs) {
    const url = `${base}/jobs.html#job=${encodeURIComponent(job.id)}`;
    const loc = formatLocation(job.location) || 'Remote / US';
    const pay = formatPay(job.pay) || job.payText || 'Confirm rate';
    const badge = job.applyMode === 'leta' ? 'Apply in Leta' : job.sourceName || 'External';
    const skList = (job.skills || []).slice(0, 3).map(skillLabel).join(', ');

    lines.push(`• ${job.title} [${badge}]`);
    lines.push(`  ${loc} · ${pay}${skList ? ` · ${skList}` : ''}`);
    lines.push(`  Apply / Details: ${url}`);
    lines.push('');

    cardsHtml.push(
      `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff">` +
        `<div style="font-size:15px;font-weight:700"><a href="${escapeHtml(url)}" style="color:#1d4ed8;text-decoration:none">${escapeHtml(job.title)}</a></div>` +
        `<div style="font-size:13px;color:#334155;margin-top:4px"><strong>${escapeHtml(badge)}</strong> · ${escapeHtml(loc)} · ${escapeHtml(pay)}</div>` +
        (skList ? `<div style="font-size:12px;color:#64748b;margin-top:4px">${escapeHtml(skList)}</div>` : '') +
        `</div>`
    );
  }

  lines.push(
    '--- Quick ways to claim a contract ---',
    `1. Tap any link above to apply on ${base} or in the Leta iOS/Android app.`,
    `2. Reply directly to this email (${supportEmail}) with the job title, rate & availability.`,
    `3. Call or text Leta Dispatch at ${supportPhone}, or message our Leta bot: ${botUrl}`,
    '',
    `Update skills or pause daily emails: ${manageUrl}`
  );

  const html =
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;padding:16px;color:#0f172a;background:#f8fafc">` +
    `<h2 style="margin:0 0 8px;font-size:18px">Hi ${escapeHtml(firstName)}, today’s 1099 matches are ready</h2>` +
    `<p style="margin:0 0 16px;color:#475569;font-size:14px">Based on your Leta profile skills and area${tech?.state ? ` (${escapeHtml(tech.state)})` : ''}:</p>` +
    cardsHtml.join('') +
    `<div style="margin-top:16px;padding:12px 14px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;font-size:13px;color:#1e3a8a">` +
    `<strong>Want to claim or ask about a gig fast?</strong><br/>` +
    `Reply to this email, call/text <strong>${escapeHtml(supportPhone)}</strong>, or <a href="${escapeHtml(botUrl)}" style="color:#1d4ed8">message our Leta AI support bot</a>.` +
    `</div>` +
    `<p style="margin:14px 0 0;font-size:12px;color:#64748b"><a href="${escapeHtml(manageUrl)}" style="color:#475569">Update your skills or email preferences</a></p>` +
    `</div>`;

  return { subject, text: lines.join('\n'), html };
}

/** Send daily personalized tech digests (inbox notification + Resend email). */
export async function sendDailyTechDigests({
  fs,
  jobs = null,
  config = {},
  lookupAuthEmails = null,
  fetchImpl = globalThis.fetch,
  dryRun = false,
  limitPerTech = 5,
  now = new Date(),
  log = silentLogger,
} = {}) {
  const d = typeof now === 'function' ? now() : now;
  const runDate = d.toISOString().slice(0, 10);
  const alertsCfg = config.alerts || {};
  const siteUrl = safeHttpsBase(config.publicSiteUrl || 'https://leta.repair');
  const maxEmails = Number.isFinite(alertsCfg.maxEmailsPerRun) ? alertsCfg.maxEmailsPerRun : 200;

  const built = await buildDailyDigests({ fs, jobs, now: d, limitPerTech });
  const batch = built.digests.slice(0, maxEmails);
  const result = {
    runDate,
    techsScanned: built.techsScanned,
    openJobsCount: built.openJobsCount,
    matchedTechs: built.digests.length,
    notificationsWritten: 0,
    emailsSent: 0,
    emailsSkipped: 0,
    dryRun,
    previews: dryRun
      ? batch.slice(0, 10).map((item) => ({
          uid: item.uid,
          name: item.tech.displayName,
          jobCount: item.jobs.length,
          titles: item.jobs.map((j) => j.title),
        }))
      : [],
  };

  if (dryRun || !batch.length) return result;

  // Write in-app Inbox notifications atomically in chunks.
  const at = d.toISOString();
  const writes = batch.map((item) =>
    fs.setWrite(`users/${item.uid}/notifications/digest-${runDate}`, {
      type: 'daily_digest',
      category: 'job_alerts',
      title: `${item.jobs.length} 1099 match${item.jobs.length === 1 ? '' : 'es'} for you today`,
      body: item.jobs.slice(0, 3).map((j) => j.title).join(' · ').slice(0, 300),
      jobId: item.jobs.length === 1 ? item.jobs[0].id : null,
      url: item.jobs.length === 1 ? `/jobs.html#job=${encodeURIComponent(item.jobs[0].id)}` : '/jobs.html',
      route: item.jobs.length === 1 ? `/jobs/${encodeURIComponent(item.jobs[0].id)}` : '/jobs',
      count: item.jobs.length,
      jobIds: item.jobs.map((j) => j.id),
      read: false,
      createdAt: at,
    })
  );
  if (writes.length) {
    const { errors } = await fs.commitChunked(writes);
    result.notificationsWritten = writes.length - errors.length;
    if (errors.length) log.warn('some daily digest notifications failed', { error: errors[0].message });
  }

  if (!alertsCfg.resendApiKey) {
    result.emailStatus = 'disabled (RESEND_API_KEY not set)';
    return result;
  }

  let emailsByUid;
  try {
    emailsByUid = await (lookupAuthEmails || defaultAuthEmailLookup(fs))(batch.map((b) => b.uid));
  } catch (err) {
    log.warn('daily digest emails skipped: Firebase Auth lookup failed', { error: err.message });
    result.emailStatus = 'auth lookup failed';
    return result;
  }

  for (const item of batch) {
    const to = emailsByUid.get(item.uid);
    if (!to) {
      result.emailsSkipped += 1;
      continue;
    }
    try {
      const rendered = renderDailyDigestEmail({ tech: item.tech, jobs: item.jobs, siteUrl, runDate });
      await fetchJson(RESEND_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${alertsCfg.resendApiKey}`,
          'content-type': 'application/json',
          'idempotency-key': `daily-digest-${runDate}-${item.uid}`,
        },
        body: JSON.stringify({
          from: alertsCfg.emailFrom || 'Leta Dispatch <support@leta.repair>',
          reply_to: DEFAULT_SUPPORT_EMAIL,
          to: [to],
          subject: rendered.subject,
          text: rendered.text,
          html: rendered.html,
        }),
        timeoutMs: 10_000,
        retries: 1,
        fetchImpl,
      });
      result.emailsSent += 1;
    } catch (err) {
      log.warn('daily digest email send failed', { uid: item.uid, error: err.message });
      result.emailsSkipped += 1;
    }
  }

  return result;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
    strict: false,
  });
  const config = loadConfig(env);
  const log = createLogger({ level: config.logLevel, base: { service: config.serviceName, component: 'daily-digest' } });
  const tokenProvider = createTokenProvider(config.auth, { emulatorHost: config.emulatorHost });
  const fs = new FirestoreClient({
    projectId: config.projectId,
    databaseId: config.databaseId,
    emulatorHost: config.emulatorHost,
    tokenProvider,
  });

  const summary = await sendDailyTechDigests({
    fs,
    config: { alerts: config.alerts, publicSiteUrl: config.publicSiteUrl },
    dryRun: Boolean(values['dry-run']),
    log,
  });

  if (values.json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  else log.info('daily tech digest finished', summary);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
