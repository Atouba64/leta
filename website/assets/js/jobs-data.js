/**
 * Public jobs feed.
 *
 * Query (docs/platform/data-model.md, index `status ASC, visibility ASC, postedAt DESC`):
 *   jobs where status == 'open' && visibility == 'public' orderBy postedAt desc limit 300
 *
 * When the feed is empty or unreachable and APP_CONFIG.useSampleJobsWhenEmpty is on, labeled
 * sample listings are returned instead with `sample: true` — callers MUST show a visible notice.
 */
import { APP_CONFIG } from './app-config.js';
import { isListable } from './core/index.js';
import { sampleJobs } from './sample-jobs.js';
import { getFirebase } from './session.js';

const FEED_LIMIT = 300;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { code: 'deadline-exceeded' })), ms)),
  ]);
}

function iso(v) {
  if (!v) return v ?? null;
  if (typeof v.toDate === 'function') return v.toDate().toISOString();
  return v;
}

/** Firestore doc → plain job (Timestamps → ISO strings so core helpers work). */
export function jobFromDoc(snap) {
  const data = snap.data({ serverTimestamps: 'estimate' }) || {};
  const job = { ...data, id: snap.id };
  for (const k of ['postedAt', 'expiresAt', 'featuredUntil', 'createdAt', 'updatedAt']) if (k in job) job[k] = iso(job[k]);
  if (job.schedule) job.schedule = { ...job.schedule, startDate: iso(job.schedule.startDate), endDate: iso(job.schedule.endDate) };
  if (job.moderation?.at) job.moderation = { ...job.moderation, at: iso(job.moderation.at) };
  return job;
}

let feedPromise = null;

/**
 * @returns {Promise<{ jobs: object[], sample: boolean, error: Error|null }>}
 */
export function loadJobs({ force = false } = {}) {
  if (feedPromise && !force) return feedPromise;
  feedPromise = (async () => {
    try {
      const fb = await withTimeout(getFirebase(), 8000, 'Firebase SDK');
      const q = fb.query(
        fb.collection(fb.db, 'jobs'),
        fb.where('status', '==', 'open'),
        fb.where('visibility', '==', 'public'),
        fb.orderBy('postedAt', 'desc'),
        fb.limit(FEED_LIMIT),
      );
      const snap = await withTimeout(fb.getDocs(q), 12000, 'Jobs query');
      const jobs = snap.docs.map(jobFromDoc).filter((j) => isListable(j));
      if (jobs.length || !APP_CONFIG.useSampleJobsWhenEmpty) return { jobs, sample: false, error: null };
      return { jobs: sampleJobs(), sample: true, error: null };
    } catch (error) {
      console.warn('[jobs] live feed unavailable', error?.code || error);
      if (APP_CONFIG.useSampleJobsWhenEmpty) return { jobs: sampleJobs(), sample: true, error };
      return { jobs: [], sample: false, error };
    }
  })();
  return feedPromise;
}

/** Find a job by id: current feed first, then a direct read (e.g. shared link to an older job). */
export async function getJob(id) {
  if (!id) return null;
  const feed = await loadJobs();
  const hit = feed.jobs.find((j) => j.id === id) || sampleJobs().find((j) => j.id === id);
  if (hit) return hit;
  try {
    const fb = await getFirebase();
    const snap = await withTimeout(fb.getDoc(fb.doc(fb.db, 'jobs', id)), 8000, 'Job read');
    return snap.exists() ? jobFromDoc(snap) : null;
  } catch {
    return null;
  }
}
