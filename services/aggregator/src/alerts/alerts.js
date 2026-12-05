/**
 * Saved-search alerts — runs after ingest, best effort, only for jobs CREATED in this run.
 *
 *   1. collection-group query  alerts  where active == true      (reads = #active alerts)
 *      users/{uid}/alerts/{alertId}: { active, name, query: { q, skills[], kinds[], … },
 *                                      channel: 'in_app'|'email', createdAt }
 *   2. matchJob(job, alert.query) from packages/core/src/filters.js
 *   3. batchGet entitlements/{uid} for users with a match, and gate with core activePlans/limitFor:
 *      - every plan, free included, gets in-app alerts for its first limitFor(ent, 'savedSearches')
 *        active searches (free 1, Pro / Bid Desk 25), OLDEST first (createdAt asc, missing =
 *        oldest, then doc id). Matching searches beyond the quota are skipped (result.overQuota).
 *        past_due / expired plans get nothing beyond free: activePlans already ignores them.
 *      - at most MAX_NOTIFICATIONS_PER_USER_PER_RUN notifications per user per run and
 *        config.alerts.maxNotificationsPerRun overall (result.capped).
 *   4. write users/{uid}/notifications/{runId}-{alertId} (one digest per alert per run):
 *      { type: 'job_alert', category: 'job_alerts', title, body, jobId, url (web path),
 *        route (app path), alertId, alertName, count, jobIds, jobs, read: false,
 *        createdAt: Date → Firestore timestamp (same type as the Cloud Functions' notify()), runId }
 *      and set the alert's lastNotifiedAt (Date) / lastMatchCount. Push is sent by the
 *      onNotificationCreated Cloud Function when the notification doc is created.
 *   5. email digest (Resend) only for alerts with channel 'email' whose owner's activePlans
 *      include 'pro' or 'bid_desk', and only if RESEND_API_KEY is set. Sent to the Firebase Auth
 *      email (./auth-emails.js), never users/{uid}.email; if that lookup fails no email is sent.
 *      One digest per user per run (Idempotency-Key = runId-uid, so a retried run never
 *      double-sends).
 *
 * Firebase "Trigger Email" (a Firebase Extension) is deliberately NOT used: Extensions shut
 * down on 2027-03-31 (docs/research/infrastructure-costs-2026-12.md §3.4).
 *
 * Index note: the collection-group equality query needs a COLLECTION_GROUP single-field
 * index on alerts.active (firestore.indexes.json → fieldOverrides).
 */
import { activePlans, escapeHtml, formatLocation, formatPay, isListable, limitFor, matchJob } from '../core.js';
import { fetchText } from '../util/http.js';
import { defaultAuthEmailLookup } from './auth-emails.js';

export const RESEND_URL = 'https://api.resend.com/emails';
const MAX_JOBS_PER_DIGEST = 10;
/** Notifications one user can get from a single ingest run (oldest saved searches first). */
export const MAX_NOTIFICATIONS_PER_USER_PER_RUN = 5;
/** Plans whose alerts may also go out as an email digest (channel 'email'). */
export const EMAIL_DIGEST_PLANS = ['pro', 'bid_desk'];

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

/** createdAt of an alert doc → epoch ms for "oldest first"; missing or unparseable = 0 (oldest). */
function createdMillis(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

const oldestFirst = (a, b) => a.createdMs - b.createdMs || (a.alertId < b.alertId ? -1 : a.alertId > b.alertId ? 1 : 0);

/** App route for a job_alert notification (validated by the app's isAllowedAppPath). */
export function alertRoute({ count, jobId, alertId }) {
  return count === 1 && jobId ? `/jobs/${encodeURIComponent(jobId)}` : `/jobs?alert=${encodeURIComponent(alertId)}`;
}

/**
 * @param {object} opts
 * @param {import('../firestore/client.js').FirestoreClient} opts.fs
 * @param {object[]} opts.newJobs   jobs created in this run
 * @param {string} opts.runId
 * @param {object} opts.config      loadConfig().alerts + publicSiteUrl
 * @param {(uids: string[]) => Promise<Map<string, string>>} [opts.lookupAuthEmails]
 *        uid → Firebase Auth email (enabled accounts only); default: Identity Toolkit via fs
 */
export async function processAlerts({ fs, newJobs, runId, config, log, now = () => new Date(), fetchImpl = globalThis.fetch, match = matchJob, lookupAuthEmails = null }) {
  const a = config.alerts;
  if (!a.enabled) return { skipped: 'disabled' };
  const at = now();
  const listable = newJobs.filter((j) => isListable(j, at));
  if (!listable.length) return { skipped: 'no_listable_jobs' };

  const alertDocs = await fs.runQuery({ collectionId: 'alerts', allDescendants: true, where: [['active', '==', true]], maxDocs: a.maxAlertDocs });
  // Every active search of a user counts toward the quota (matched or not), so rank them all.
  const byUid = new Map(); // uid → [{ alertId, path, name, email, createdMs, matches[] }]
  for (const doc of alertDocs) {
    const uid = uidFromAlertPath(doc.path);
    if (!uid) continue;
    const query = doc.data.query && typeof doc.data.query === 'object' ? doc.data.query : doc.data;
    let matches = [];
    try {
      matches = listable.filter((j) => match(j, query));
    } catch (err) {
      log.warn('alert query failed to evaluate', { alertPath: doc.path, error: err.message });
    }
    if (!byUid.has(uid)) byUid.set(uid, []);
    // data-model.md: channel 'in_app' (default) | 'email'. In-app notifications are always written.
    byUid.get(uid).push({
      alertId: doc.id,
      path: doc.path,
      name: String(doc.data.name || 'Saved search').slice(0, 80),
      email: doc.data.channel === 'email',
      createdMs: createdMillis(doc.data.createdAt),
      matches,
    });
  }
  const uids = [...byUid.keys()].filter((uid) => byUid.get(uid).some((al) => al.matches.length));
  const result = { alertsScanned: alertDocs.length, usersMatched: uids.length, notifications: 0, overQuota: 0, capped: 0, emails: 0, emailsCapped: 0 };
  if (!uids.length) return result;

  const ents = await fs.batchGet(uids.map((u) => `entitlements/${u}`));
  const siteUrl = config.publicSiteUrl;
  const manageUrl = a.manageUrl || `${siteUrl}/app/tech/#alerts`;
  const writes = [];
  const digests = []; // [{ uid, digest }] — email candidates, in user order
  for (const uid of uids) {
    const ent = ents.get(`entitlements/${uid}`)?.data || null;
    const quota = limitFor(ent, 'savedSearches');
    const emailPlan = activePlans(ent).some((p) => EMAIL_DIGEST_PLANS.includes(p));
    const ranked = byUid.get(uid).sort(oldestFirst);
    const digest = [];
    let sentToUser = 0;
    ranked.forEach((al, rank) => {
      if (!al.matches.length) return;
      if (rank >= quota) {
        result.overQuota += 1;
        return;
      }
      if (sentToUser >= MAX_NOTIFICATIONS_PER_USER_PER_RUN || result.notifications >= a.maxNotificationsPerRun) {
        result.capped += 1;
        return;
      }
      const cards = al.matches.slice(0, MAX_JOBS_PER_DIGEST).map((j) => jobCard(j, siteUrl));
      const n = al.matches.length;
      const first = al.matches[0];
      const jobId = n === 1 ? first.id : null;
      // Shape per docs/platform/data-model.md ({ type, category, title, body, jobId?, url?, route?,
      // read, createdAt }) plus alert-specific extras. `url` is site-relative (the web portal only
      // follows local links); `route` is the app path. createdAt is a Date so it is stored as a
      // Firestore timestamp, like every notification the Cloud Functions write.
      writes.push(fs.setWrite(`users/${uid}/notifications/${runId}-${al.alertId}`, {
        type: 'job_alert',
        category: 'job_alerts',
        title: n === 1 ? `New job for “${al.name}”` : `${n} new jobs for “${al.name}”`,
        body: al.matches.slice(0, 3).map((j) => j.title).join(' · ').slice(0, 300),
        jobId,
        url: n === 1 ? `/jobs.html#job=${encodeURIComponent(first.id)}` : '/jobs.html',
        route: alertRoute({ count: n, jobId, alertId: al.alertId }),
        alertId: al.alertId,
        alertName: al.name,
        count: n,
        jobIds: al.matches.slice(0, 50).map((j) => j.id),
        jobs: cards,
        read: false,
        createdAt: at,
        runId,
      }));
      writes.push(fs.setWrite(al.path, { lastNotifiedAt: at, lastMatchCount: n }, { merge: true }));
      result.notifications += 1;
      sentToUser += 1;
      if (al.email && emailPlan) digest.push({ name: al.name, jobs: cards, more: Math.max(0, n - cards.length) });
    });
    if (digest.length) digests.push({ uid, digest });
  }

  if (writes.length) {
    const { errors } = await fs.commitChunked(writes);
    if (errors.length) log.warn('some alert notifications failed to write', { error: errors[0].message });
  }

  if (!a.resendApiKey) {
    result.email = 'disabled (RESEND_API_KEY not set)';
    return result;
  }
  if (!digests.length) return result;
  const batch = digests.slice(0, a.maxEmailsPerRun);
  result.emailsCapped = digests.length - batch.length;
  let emailsByUid;
  try {
    emailsByUid = await (lookupAuthEmails || defaultAuthEmailLookup(fs))(batch.map((d) => d.uid));
  } catch (err) {
    // Fail closed: never fall back to users/{uid}.email (owner-editable).
    log.warn('alert emails skipped: Firebase Auth email lookup failed', { error: err.message });
    result.email = 'auth lookup failed';
    return result;
  }
  for (const d of batch) {
    const to = emailsByUid.get(d.uid);
    if (!to) {
      result.noAuthEmail = (result.noAuthEmail || 0) + 1;
      continue;
    }
    try {
      const { subject, text, html } = renderDigestEmail({ alerts: d.digest, siteUrl, manageUrl });
      await sendResendEmail({ apiKey: a.resendApiKey, from: a.emailFrom, to, subject, text, html, idempotencyKey: `${runId}-${d.uid}`, fetchImpl });
      result.emails += 1;
    } catch (err) {
      log.warn('alert email failed', { error: err.message });
    }
  }
  return result;
}
