/**
 * Per-user stores: saved jobs, application tracker, Launchpad progress and saved searches.
 *
 *   Guests      → localStorage (this browser only)
 *   Signed in   → Firestore users/{uid}/{savedJobs|tracker|launchpad|alerts}
 *
 * On sign-in any guest data is migrated once into Firestore and then cleared locally.
 * If Firestore refuses (rules not deployed, offline), the store falls back to local data so
 * the UI keeps working; the next successful sign-in migrates it.
 *
 *   import { savedJobs, tracker, launchpad, alerts } from '/assets/js/stores.js';
 *   tracker.subscribe((items) => render(items));
 *   await tracker.add({ title, sourceId, status: 'interested' });
 */
import { limitFor } from './core/index.js';
import { getFirebase, onSession } from './session.js';

const LS_PREFIX = 'leta:guest:';
const TIMESTAMP_KEYS = ['savedAt', 'createdAt', 'updatedAt'];

function readLocal(name) {
  try {
    const raw = localStorage.getItem(LS_PREFIX + name);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocal(name, obj) {
  try {
    if (!obj || !Object.keys(obj).length) localStorage.removeItem(LS_PREFIX + name);
    else localStorage.setItem(LS_PREFIX + name, JSON.stringify(obj));
  } catch {
    /* storage full / private mode */
  }
}

function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function timeOf(v) {
  if (!v) return 0;
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** Drop undefined values (Firestore rejects them). */
function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (v !== undefined) out[k] = v;
  return out;
}

class Store {
  constructor(name, { sortKey = 'updatedAt' } = {}) {
    this.name = name;
    this.sortKey = sortKey;
    this.items = new Map();
    this.listeners = new Set();
    this.mode = 'local'; // 'local' | 'remote'
    this.degraded = false; // signed in but Firestore unavailable → local fallback
    this.uid = null;
    this.loaded = false;
    this.unsub = null;
    this.fb = null;
    this.readyWaiters = [];
    this.attachLocal();
  }

  /** Sorted newest first by sortKey. */
  list() {
    return [...this.items.values()].sort((a, b) => timeOf(b[this.sortKey]) - timeOf(a[this.sortKey]));
  }

  get(id) {
    return this.items.get(id) || null;
  }

  has(id) {
    return this.items.has(id);
  }

  get size() {
    return this.items.size;
  }

  get signedIn() {
    return this.mode === 'remote';
  }

  /** Resolves once the first load (local or remote) is complete. */
  ready() {
    if (this.loaded) return Promise.resolve(this.list());
    return new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  subscribe(cb) {
    this.listeners.add(cb);
    if (this.loaded) queueMicrotask(() => this.listeners.has(cb) && cb(this.list(), this));
    return () => this.listeners.delete(cb);
  }

  emit() {
    this.loaded = true;
    const list = this.list();
    this.readyWaiters.splice(0).forEach((r) => r(list));
    for (const cb of [...this.listeners]) {
      try {
        cb(list, this);
      } catch (err) {
        console.error(`[stores:${this.name}] listener failed`, err);
      }
    }
  }

  detach() {
    if (this.unsub) this.unsub();
    this.unsub = null;
  }

  attachLocal({ degraded = false } = {}) {
    this.detach();
    this.mode = 'local';
    this.degraded = degraded;
    const data = readLocal(this.name);
    this.items = new Map(Object.entries(data).map(([id, v]) => [id, { ...v, id }]));
    this.emit();
  }

  /** Re-read localStorage (another tab changed it). */
  syncFromStorage() {
    if (this.mode !== 'local') return;
    const data = readLocal(this.name);
    this.items = new Map(Object.entries(data).map(([id, v]) => [id, { ...v, id }]));
    this.emit();
  }

  attachRemote(fb, uid) {
    this.detach();
    this.fb = fb;
    this.uid = uid;
    this.mode = 'remote';
    this.degraded = false;
    this.loaded = false;
    try {
      this.unsub = fb.onSnapshot(
        fb.collection(fb.db, 'users', uid, this.name),
        (snap) => {
          this.items = new Map(snap.docs.map((d) => [d.id, { ...d.data({ serverTimestamps: 'estimate' }), id: d.id }]));
          this.emit();
        },
        (err) => {
          console.warn(`[stores:${this.name}] Firestore unavailable — using this browser's storage`, err?.code || err);
          this.attachLocal({ degraded: true });
        },
      );
    } catch (err) {
      console.warn(`[stores:${this.name}] snapshot failed`, err);
      this.attachLocal({ degraded: true });
    }
  }

  ref(id) {
    return this.fb.doc(this.fb.db, 'users', this.uid, this.name, id);
  }

  /** Create or merge-update a document. */
  async put(id, data) {
    const key = String(id);
    const existing = this.items.get(key);
    if (this.mode === 'remote') {
      const payload = clean({ ...data, updatedAt: this.fb.serverTimestamp() });
      if (!existing && !('createdAt' in payload) && this.name !== 'savedJobs' && this.name !== 'launchpad') payload.createdAt = this.fb.serverTimestamp();
      delete payload.id;
      await this.fb.setDoc(this.ref(key), payload, { merge: true });
      return key;
    }
    const now = new Date().toISOString();
    const next = clean({ ...(existing || {}), ...data, id: key, updatedAt: now });
    if (!existing && !next.createdAt && this.name !== 'savedJobs' && this.name !== 'launchpad') next.createdAt = now;
    const all = readLocal(this.name);
    const { id: _omit, ...stored } = next;
    all[key] = stored;
    writeLocal(this.name, all);
    this.items.set(key, next);
    this.emit();
    return key;
  }

  /** Add with a generated id. Returns the id. */
  async add(data) {
    const id = this.mode === 'remote' ? this.fb.doc(this.fb.collection(this.fb.db, 'users', this.uid, this.name)).id : newId();
    return this.put(id, data);
  }

  async remove(id) {
    const key = String(id);
    if (this.mode === 'remote') {
      await this.fb.deleteDoc(this.ref(key));
      return;
    }
    const all = readLocal(this.name);
    delete all[key];
    writeLocal(this.name, all);
    this.items.delete(key);
    this.emit();
  }
}

export const savedJobs = new Store('savedJobs', { sortKey: 'savedAt' });
export const tracker = new Store('tracker', { sortKey: 'updatedAt' });
export const launchpad = new Store('launchpad', { sortKey: 'updatedAt' });
export const alerts = new Store('alerts', { sortKey: 'createdAt' });
export const stores = { savedJobs, tracker, launchpad, alerts };

const LAUNCHPAD_RANK = { not_started: 0, in_progress: 1, blocked: 1, approved: 2 };

function toFirestore(fb, value) {
  const out = clean({ ...value });
  delete out.id;
  for (const k of TIMESTAMP_KEYS) {
    if (typeof out[k] === 'string') {
      const d = new Date(out[k]);
      out[k] = Number.isNaN(d.getTime()) ? fb.serverTimestamp() : d;
    }
  }
  if (!out.updatedAt) out.updatedAt = fb.serverTimestamp();
  return out;
}

/** Copy guest data into the signed-in user's Firestore subcollections, then clear it locally. */
async function migrateGuestData(fb, uid) {
  const pending = Object.keys(stores).filter((name) => Object.keys(readLocal(name)).length);
  if (!pending.length) return 0;
  let moved = 0;
  for (const name of pending) {
    const local = readLocal(name);
    let remote = {};
    if (name === 'launchpad') {
      try {
        const snap = await fb.getDocs(fb.collection(fb.db, 'users', uid, name));
        remote = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
      } catch {
        remote = {};
      }
    }
    const batch = fb.writeBatch(fb.db);
    for (const [id, value] of Object.entries(local)) {
      let data = value;
      if (name === 'launchpad' && remote[id]) {
        const r = remote[id];
        const stepsDone = [...new Set([...(r.stepsDone || []), ...(value.stepsDone || [])])].sort((a, b) => a - b);
        const status = (LAUNCHPAD_RANK[value.status] ?? 0) >= (LAUNCHPAD_RANK[r.status] ?? 0) ? value.status : r.status;
        data = { ...r, ...value, stepsDone, status, notes: value.notes || r.notes || '' };
      }
      batch.set(fb.doc(fb.db, 'users', uid, name, id), toFirestore(fb, data), { merge: true });
      moved += 1;
    }
    await batch.commit();
    writeLocal(name, {});
  }
  return moved;
}

let lastUid;
onSession(async (session) => {
  const uid = session.user?.uid || null;
  if (uid === lastUid) return;
  lastUid = uid;
  if (!uid) {
    Object.values(stores).forEach((s) => s.attachLocal());
    return;
  }
  let fb;
  try {
    fb = await getFirebase();
  } catch {
    Object.values(stores).forEach((s) => s.attachLocal({ degraded: true }));
    return;
  }
  try {
    const moved = await migrateGuestData(fb, uid);
    if (moved) window.dispatchEvent(new CustomEvent('leta:guest-data-migrated', { detail: { count: moved } }));
  } catch (err) {
    console.warn('[stores] guest data migration deferred', err?.code || err);
  }
  if (uid !== lastUid) return;
  Object.values(stores).forEach((s) => s.attachRemote(fb, uid));
});

window.addEventListener('storage', (e) => {
  if (!e.key || !e.key.startsWith(LS_PREFIX)) return;
  const store = stores[e.key.slice(LS_PREFIX.length)];
  if (store) store.syncFromStorage();
});

/* ---------- helpers used by several pages ---------- */

/** Saved-job toggle. Returns the new saved state. */
export async function toggleSavedJob(job) {
  if (savedJobs.has(job.id)) {
    await savedJobs.remove(job.id);
    return false;
  }
  await savedJobs.put(job.id, { jobId: job.id, title: job.title, sourceName: job.sourceName || 'Leta', savedAt: savedJobs.signedIn ? savedJobs.fb.serverTimestamp() : new Date().toISOString() });
  return true;
}

/** How many more tracker items the user may add ({ limit, used, remaining }). */
export function trackerQuota(entitlements) {
  const limit = limitFor(entitlements, 'trackerItems');
  const used = tracker.size;
  return { limit, used, remaining: Math.max(0, limit - used) };
}

export function alertQuota(entitlements) {
  const limit = limitFor(entitlements, 'savedSearches');
  const used = alerts.size;
  return { limit, used, remaining: Math.max(0, limit - used) };
}

export const TRACKER_STATUSES = [
  { id: 'interested', label: 'Interested' },
  { id: 'registering', label: 'Registering' },
  { id: 'applied', label: 'Applied' },
  { id: 'interviewing', label: 'Interviewing' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'withdrawn', label: 'Withdrawn' },
];

export const LAUNCHPAD_STATUSES = [
  { id: 'not_started', label: 'Not started' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'approved', label: 'Approved' },
  { id: 'blocked', label: 'Blocked' },
];

/** Launchpad progress for a source: { stepsDone:[], status, notes } (defaults when missing). */
export function launchpadProgress(sourceId) {
  const p = launchpad.get(sourceId);
  return { sourceId, stepsDone: Array.isArray(p?.stepsDone) ? p.stepsDone : [], status: p?.status || 'not_started', notes: p?.notes || '' };
}

/** Toggle one onboarding step; auto-promotes status not_started → in_progress. */
export async function toggleLaunchpadStep(sourceId, index, done) {
  const p = launchpadProgress(sourceId);
  const set = new Set(p.stepsDone);
  if (done) set.add(index);
  else set.delete(index);
  const stepsDone = [...set].sort((a, b) => a - b);
  const status = p.status === 'not_started' && stepsDone.length ? 'in_progress' : p.status;
  await launchpad.put(sourceId, { sourceId, stepsDone, status, notes: p.notes });
}

export async function setLaunchpadStatus(sourceId, status) {
  const p = launchpadProgress(sourceId);
  await launchpad.put(sourceId, { sourceId, stepsDone: p.stepsDone, status, notes: p.notes });
}
