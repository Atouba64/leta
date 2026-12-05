/**
 * Saved-search alerts — runs after ingest, best effort, only for jobs CREATED in this run.
 *
 *   1. collection-group query  alerts  where active == true      (reads = #active alerts)
 *      users/{uid}/alerts/{alertId}: { active, name, query: { q, skills[], kinds[], … }, email?: bool }
 *   2. matchJob(job, alert.query) from packages/core/src/filters.js
 *   3. batchGet entitlements/{uid} (plan == 'pro' gets alerts) and users/{uid} (email)
 *   4. write users/{uid}/notifications/{runId}-{alertId}   (one digest per alert per run)
 *      and update the alert's lastNotifiedAt / lastMatchCount
 *   5. if RESEND_API_KEY is set: one digest email per user per run via the Resend API
 *      (Idempotency-Key = runId-uid, so a retried run never double-sends)
 *
 * Firebase "Trigger Email" (a Firebase Extension) is deliberately NOT used: Extensions shut
 * down on 2027-03-31 (docs/research/infrastructure-costs-2026-12.md §3.4).
 *
 * Index note: the collection-group equality query needs a COLLECTION_GROUP single-field
 * index on alerts.active (firestore.indexes.json → fieldOverrides).
 */
import { escapeHtml, formatLocation, formatPay, isListable, matchJob } from '../core.js';
import { fetchText } from '../util/http.js';

export const RESEND_URL = 'https://api.resend.com/emails';
const MAX_JOBS_PER_DIGEST = 10;

function uidFromAlertPath(path) {
  // users/{uid}/alerts/{alertId}
  const parts = String(path).split('/');
  return parts.length === 4 && parts[0] === 'users' && parts[2] === 'alerts' ? parts[1] : null;
}

function jobCard(job, siteUrl) {
  return {
    id: job.id,
    title: job.title,
    sourceName: job.sourceName,
    location: formatLocation(job.location),
    pay: formatPay(job.pay),
    kind: job.kind,
    url: `${siteUrl}/jobs.html#job=${encodeURIComponent(job.id)}`, // jobs board routes #job=<id>
  };
}

export function renderDigestEmail({ alerts, siteUrl, manageUrl }) {
  const total = alerts.reduce((n, a) => n + a.jobs.length, 0);
  const subject = alerts.length === 1
    ? `${total} new job${total === 1 ? '' : 's'} for “${alerts[0].name}”`
    : `${total} new jobs match your Leta alerts`;
  const textParts = [];
  const htmlParts = [];
  for (const a of alerts) {
    textParts.push(`${a.name}\n${'-'.repeat(Math.min(60, a.name.length || 1))}`);
    htmlParts.push(`<h2 style="font:600 16px system-ui,sans-serif;margin:24px 0 8px">${escapeHtml(a.name)}</h2><ul style="padding-left:18px;margin:0">`);
    for (const j of a.jobs) {
      textParts.push(`• ${j.title} — ${j.location} — ${j.pay} (${j.sourceName})\n  ${j.url}`);
      htmlParts.push(`<li style="margin:0 0 10px;font:14px/1.4 system-ui,sans-serif"><a href="${escapeHtml(j.url)}">${escapeHtml(j.title)}</a><br><span style="color:#555">${escapeHtml(j.location)} · ${escapeHtml(j.pay)} · ${escapeHtml(j.sourceName)}</span></li>`);
    }
    htmlParts.push('</ul>');
    if (a.more > 0) {
      textParts.push(`…and ${a.more} more on leta.repair`);
      htmlParts.push(`<p style="font:14px system-ui,sans-serif">…and ${a.more} more on leta.repair</p>`);
    }
    textParts.push('');
  }
  const footerText = `You get this because you saved a search on Leta. Manage alerts: ${manageUrl}\nLeta · Lynchburg, VA`;
  const footerHtml = `<p style="font:12px system-ui,sans-serif;color:#777;margin-top:32px">You get this because you saved a search on Leta. <a href="${escapeHtml(manageUrl)}">Manage alerts</a><br>Leta · Lynchburg, VA</p>`;
  return {
    subject,
    text: `${textParts.join('\n')}\n${footerText}`,
    html: `<!doctype html><html><body style="margin:0;padding:24px;background:#fff">${htmlParts.join('')}${footerHtml}</body></html>`,
  };
}

export async function sendResendEmail({ apiKey, from, to, subject, text, html, idempotencyKey, fetchImpl = globalThis.fetch }) {
  const res = await fetchText(RESEND_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
    timeoutMs: 10_000,
    retries: 1,
    fetchImpl,
  });
  try {
    return JSON.parse(res.text)?.id || null;
  } catch {
    return null;
  }
}

/**
 * @param {object} opts
 * @param {import('../firestore/client.js').FirestoreClient} opts.fs
 * @param {object[]} opts.newJobs   jobs created in this run
 * @param {string} opts.runId
 * @param {object} opts.config      loadConfig().alerts + publicSiteUrl
 */
export async function processAlerts({ fs, newJobs, runId, config, log, now = () => new Date(), fetchImpl = globalThis.fetch, match = matchJob }) {
  const a = config.alerts;
  if (!a.enabled) return { skipped: 'disabled' };
  const listable = newJobs.filter((j) => isListable(j, now()));
  if (!listable.length) return { skipped: 'no_listable_jobs' };

  const alertDocs = await fs.runQuery({ collectionId: 'alerts', allDescendants: true, where: [['active', '==', true]], maxDocs: a.maxAlertDocs });
  const byUid = new Map(); // uid → [{ alertId, path, name, matches[] }]
  for (const doc of alertDocs) {
    const uid = uidFromAlertPath(doc.path);
    if (!uid) continue;
    const query = doc.data.query && typeof doc.data.query === 'object' ? doc.data.query : doc.data;
    let matches;
    try {
      matches = listable.filter((j) => match(j, query));
    } catch (err) {
      log.warn('alert query failed to evaluate', { alertPath: doc.path, error: err.message });
      continue;
    }
    if (!matches.length) continue;
    if (!byUid.has(uid)) byUid.set(uid, []);
    // data-model.md: channel 'in_app' (default) | 'email'. In-app notifications are always written.
    byUid.get(uid).push({ alertId: doc.id, path: doc.path, name: String(doc.data.name || 'Saved search').slice(0, 80), email: doc.data.channel === 'email', matches });
  }
  const result = { alertsScanned: alertDocs.length, usersMatched: byUid.size, notifications: 0, emails: 0, notPro: 0, capped: 0 };
  if (!byUid.size) return result;

  const uids = [...byUid.keys()];
  const [ents, users] = await Promise.all([
    fs.batchGet(uids.map((u) => `entitlements/${u}`)),
    fs.batchGet(uids.map((u) => `users/${u}`), { mask: ['email', 'displayName'] }),
  ]);

  const nowIso = now().toISOString();
  const siteUrl = config.publicSiteUrl;
  const manageUrl = a.manageUrl || `${siteUrl}/app/tech/#alerts`;
  const writes = [];
  const emails = [];
  for (const uid of uids) {
    if (ents.get(`entitlements/${uid}`)?.data?.plan !== 'pro') {
      result.notPro += 1;
      continue;
    }
    const digest = [];
    for (const al of byUid.get(uid)) {
      if (result.notifications >= a.maxNotificationsPerRun) {
        result.capped += 1;
        continue;
      }
      const cards = al.matches.slice(0, MAX_JOBS_PER_DIGEST).map((j) => jobCard(j, siteUrl));
      const n = al.matches.length;
      const first = al.matches[0];
      // Shape per docs/platform/data-model.md ({ type, title, body, jobId?, url?, read, createdAt })
      // plus alert-specific extras. `url` is site-relative (the portal only follows local links).
      writes.push(fs.setWrite(`users/${uid}/notifications/${runId}-${al.alertId}`, {
        type: 'job_alert',
        title: n === 1 ? `New job for “${al.name}”` : `${n} new jobs for “${al.name}”`,
        body: al.matches.slice(0, 3).map((j) => j.title).join(' · ').slice(0, 300),
        jobId: n === 1 ? first.id : null,
        url: n === 1 ? `/jobs.html#job=${encodeURIComponent(first.id)}` : '/jobs.html',
        alertId: al.alertId,
        alertName: al.name,
        count: n,
        jobIds: al.matches.slice(0, 50).map((j) => j.id),
        jobs: cards,
        read: false,
        createdAt: nowIso,
        runId,
      }));
      writes.push(fs.setWrite(al.path, { lastNotifiedAt: nowIso, lastMatchCount: al.matches.length }, { merge: true }));
      result.notifications += 1;
      if (al.email) digest.push({ name: al.name, jobs: cards, more: Math.max(0, al.matches.length - cards.length) });
    }
    const to = users.get(`users/${uid}`)?.data?.email;
    if (digest.length && to && a.resendApiKey) emails.push({ uid, to, digest });
  }

  if (writes.length) {
    const { errors } = await fs.commitChunked(writes);
    if (errors.length) log.warn('some alert notifications failed to write', { error: errors[0].message });
  }

  for (const e of emails.slice(0, a.maxEmailsPerRun)) {
    try {
      const { subject, text, html } = renderDigestEmail({ alerts: e.digest, siteUrl, manageUrl });
      await sendResendEmail({ apiKey: a.resendApiKey, from: a.emailFrom, to: e.to, subject, text, html, idempotencyKey: `${runId}-${e.uid}`, fetchImpl });
      result.emails += 1;
    } catch (err) {
      log.warn('alert email failed', { error: err.message });
    }
  }
  if (emails.length > a.maxEmailsPerRun) result.capped += emails.length - a.maxEmailsPerRun;
  if (!a.resendApiKey) result.email = 'disabled (RESEND_API_KEY not set)';
  return result;
}
