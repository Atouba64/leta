/**
 * Per-user stores: saved jobs, tracker, Launchpad progress and saved searches (alerts).
 *
 *   Signed in → live listener on users/{uid}/<name>; writes are setDoc(merge) with serverTimestamp().
 *   Guest     → kv `leta:guest:<name>` (map id → doc with ISO dates). Saved searches are never stored for guests.
 *   Firestore error → mode 'degraded': reads/writes the same kv keys; migrated on the next successful sign-in
 *   (same behaviour as the web's stores.js).
 *
 * Writes resolve as soon as they are applied locally (Firestore queues them offline); they never wait for the
 * server. Quotas are app-side (core limitFor): tracker 10 (Pro unlimited), saved searches 1 (Pro/Bid Desk 25).
 */
import { limitFor } from '@leta/core';
import * as Crypto from 'expo-crypto';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { logError } from '@/lib/crash';
import { AppError, toAppError } from '@/lib/errors';
import {
  collection,
  db,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  writeBatch,
} from '@/lib/firebase';
import { useSession } from '@/lib/session';
import { kv } from '@/lib/storage';
import { showToast } from '@/ui/toast';

import { storeItemFromSnap } from './converters';
import type {
  Entitlements,
  Job,
  LaunchpadProgress,
  LaunchpadStatus,
  SavedJob,
  SavedSearch,
  TrackerCalc,
  TrackerItem,
  TrackerStatus,
} from './models';

export type StoreMode = 'guest' | 'remote' | 'degraded';
export type StoreName = 'savedJobs' | 'tracker' | 'launchpad' | 'alerts';

export interface Quota {
  limit: number;
  used: number;
  remaining: number;
  unlimited: boolean;
}

export interface Store<T extends { id: string }> {
  items: T[];
  byId: Record<string, T>;
  loading: boolean;
  error: AppError | null;
  mode: StoreMode;
  put(id: string, patch: Partial<Omit<T, 'id'>>): Promise<void>;
  add(data: Partial<Omit<T, 'id'>>): Promise<string>;
  remove(id: string): Promise<void>;
}

export type LogJobInput = {
  jobId?: string | null;
  title: string;
  sourceId: string;
  sourceName: string;
  url?: string | null;
  status: TrackerStatus;
  followUpAt?: string | null;
  notes?: string;
  calc?: TrackerCalc;
};
export type LogJobResult = { ok: true; id: string } | { ok: false; reason: 'quota' | 'error'; error?: AppError };

export type SavedJobsStore = Store<SavedJob> & {
  isSaved(jobId: string): boolean;
  toggle(job: Pick<Job, 'id' | 'title' | 'sourceName'>): Promise<'saved' | 'removed'>;
};
export type TrackerStore = Store<TrackerItem> & { quota: Quota; logJob(i: LogJobInput): Promise<LogJobResult> };
export type LaunchpadStore = Store<LaunchpadProgress> & {
  progress(sourceId: string): { stepsDone: number[]; status: LaunchpadStatus; notes: string };
  toggleStep(sourceId: string, idx: number, done: boolean): Promise<void>;
  setStatus(sourceId: string, s: LaunchpadStatus): Promise<void>;
  setNotes(sourceId: string, notes: string): Promise<void>;
};
export type SavedSearchesStore = Store<SavedSearch> & { quota: Quota };

export interface StoresValue {
  savedJobs: SavedJobsStore;
  tracker: TrackerStore;
  launchpad: LaunchpadStore;
  savedSearches: SavedSearchesStore;
}

/* ------------------------------------------------------------------ pure helpers (tested) */

export const GUEST_PREFIX = 'leta:guest:';
export const LAUNCHPAD_RANK: Record<LaunchpadStatus, number> = { not_started: 0, in_progress: 1, blocked: 1, approved: 2 };
type Doc = Record<string, unknown>;
type DocMap = Record<string, Doc>;

const SORT_KEY: Record<StoreName, string> = {
  savedJobs: 'savedAt',
  tracker: 'updatedAt',
  launchpad: 'updatedAt',
  alerts: 'createdAt',
};

function timeOf(v: unknown): number {
  if (typeof v !== 'string') return 0;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/** Drops undefined values (Firestore rejects them). */
export function clean<T extends object>(o: T): T {
  const out: Doc = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as T;
}

export function newId(): string {
  try {
    return Crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  } catch {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function quotaFor(limit: number, used: number): Quota {
  const unlimited = !Number.isFinite(limit);
  return {
    limit: unlimited ? Infinity : limit,
    used,
    remaining: unlimited ? Infinity : Math.max(0, limit - used),
    unlimited,
  };
}

export function sortItems<T extends { id: string }>(name: StoreName, items: T[]): T[] {
  const key = SORT_KEY[name];
  return [...items].sort((a, b) => timeOf((b as Doc)[key]) - timeOf((a as Doc)[key]) || a.id.localeCompare(b.id));
}

/** What logJob does for an input: update the item with the same jobId, add, or refuse (quota). */
export function decideLogJob(
  items: Pick<TrackerItem, 'id' | 'jobId'>[],
  input: Pick<LogJobInput, 'jobId'>,
  quota: Quota
): { action: 'update'; id: string } | { action: 'add' } | { action: 'quota' } {
  if (input.jobId) {
    const existing = items.find((i) => i.jobId === input.jobId);
    if (existing) return { action: 'update', id: existing.id };
  }
  if (quota.remaining <= 0) return { action: 'quota' };
  return { action: 'add' };
}

/** Guest + remote Launchpad merge: union of steps, higher-ranked status, local notes win. */
export function mergeLaunchpad(local: Doc, remote: Doc | undefined): Doc {
  if (!remote) return local;
  const steps = new Set<number>([
    ...((remote.stepsDone as number[] | undefined) ?? []),
    ...((local.stepsDone as number[] | undefined) ?? []),
  ]);
  const ls = (local.status as LaunchpadStatus) ?? 'not_started';
  const rs = (remote.status as LaunchpadStatus) ?? 'not_started';
  const status = (LAUNCHPAD_RANK[ls] ?? 0) >= (LAUNCHPAD_RANK[rs] ?? 0) ? ls : rs;
  const notes = (typeof local.notes === 'string' && local.notes) || (typeof remote.notes === 'string' ? remote.notes : '');
  return { ...remote, ...local, stepsDone: [...steps].sort((a, b) => a - b), status, notes };
}

export interface MigrationPlan {
  savedJobs: [string, Doc][];
  tracker: [string, Doc][];
  launchpad: [string, Doc][];
  /** tracker items that stay on the device (over quota) */
  trackerKept: DocMap;
  moved: number;
  leftBehind: number;
}

/** Plans the one-time guest → account migration. Tracker items move only up to the remaining quota. */
export function planGuestMigration(input: {
  local: { savedJobs: DocMap; tracker: DocMap; launchpad: DocMap };
  remoteLaunchpad: DocMap;
  remoteTrackerCount: number;
  trackerLimit: number;
}): MigrationPlan {
  const savedJobs = Object.entries(input.local.savedJobs);
  const launchpad = Object.entries(input.local.launchpad).map(
    ([id, d]) => [id, mergeLaunchpad({ ...d, sourceId: d.sourceId ?? id }, input.remoteLaunchpad[id])] as [string, Doc]
  );
  const room = Number.isFinite(input.trackerLimit)
    ? Math.max(0, input.trackerLimit - input.remoteTrackerCount)
    : Number.POSITIVE_INFINITY;
  const trackerAll = Object.entries(input.local.tracker).sort(
    ([, a], [, b]) => timeOf(b.updatedAt ?? b.createdAt) - timeOf(a.updatedAt ?? a.createdAt)
  );
  const tracker = trackerAll.slice(0, room === Number.POSITIVE_INFINITY ? trackerAll.length : room);
  const trackerKept = Object.fromEntries(trackerAll.slice(tracker.length));
  return {
    savedJobs,
    tracker,
    launchpad,
    trackerKept,
    moved: savedJobs.length + tracker.length + launchpad.length,
    leftBehind: trackerAll.length - tracker.length,
  };
}

/* ------------------------------------------------------------------ kv (guest / degraded) */

async function readLocal(name: StoreName): Promise<DocMap> {
  const v = await kv.getJSON<DocMap>(GUEST_PREFIX + name, {}).catch(() => ({}) as DocMap);
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

async function writeLocal(name: StoreName, map: DocMap): Promise<void> {
  if (!Object.keys(map).length) await kv.remove(GUEST_PREFIX + name);
  else await kv.setJSON(GUEST_PREFIX + name, map);
}

function toFirestore(d: Doc): Doc {
  const out: Doc = clean({ ...d });
  delete out.id;
  for (const k of ['savedAt', 'createdAt', 'updatedAt']) {
    if (typeof out[k] === 'string') {
      const t = new Date(out[k] as string);
      out[k] = Number.isNaN(t.getTime()) ? serverTimestamp() : t;
    }
  }
  if (!out.updatedAt) out.updatedAt = serverTimestamp();
  return out;
}

/* ------------------------------------------------------------------ live collection hook */

interface CollState<T> {
  items: T[];
  loading: boolean;
  error: AppError | null;
  mode: StoreMode;
}

function fireAndLog(p: Promise<unknown>, context: string, onError?: (e: AppError) => void) {
  p.catch((e: unknown) => {
    const err = toAppError(e);
    logError(err, context);
    onError?.(err);
  });
}

const NO_ITEMS: never[] = [];

function useUserCollection<T extends { id: string }>(
  name: StoreName,
  uid: string | null,
  sessionLoading: boolean,
  opts: { guest: boolean }
): Store<T> {
  // Which data source is current: null while the session settles, 'guest', or 'u:<uid>'. State is tagged
  // with the source it came from, so switching sources shows `loading` without a synchronous setState.
  const source = sessionLoading ? null : uid ? `u:${uid}` : 'guest';
  const [state, setState] = useState<(CollState<T> & { source: string }) | null>(null);
  const ctx = useRef<{ uid: string | null; mode: StoreMode; source: string | null }>({ uid: null, mode: 'guest', source: null });

  const loadLocal = useCallback(
    async (forSource: string, mode: StoreMode, error: AppError | null = null) => {
      const map = opts.guest ? await readLocal(name) : {};
      if (ctx.current.source !== forSource) return;
      const items = sortItems(
        name,
        Object.entries(map).map(([id, d]) => ({ ...d, id }) as unknown as T)
      );
      setState({ source: forSource, items, loading: false, error, mode });
    },
    [name, opts.guest]
  );

  useEffect(() => {
    if (source === null) return;
    if (!uid) {
      ctx.current = { uid: null, mode: 'guest', source };
      void loadLocal(source, 'guest');
      return;
    }
    ctx.current = { uid, mode: 'remote', source };
    const unsub = onSnapshot(
      collection(db, 'users', uid, name),
      (snap) => {
        if (ctx.current.source !== source) return;
        ctx.current.mode = 'remote';
        const items = sortItems(
          name,
          snap.docs.map((d) => storeItemFromSnap<T>(d))
        );
        setState({ source, items, loading: false, error: null, mode: 'remote' });
      },
      (err: unknown) => {
        if (ctx.current.source !== source) return;
        const e = toAppError(err);
        logError(e, `stores.${name}.listen`);
        ctx.current.mode = 'degraded';
        void loadLocal(source, 'degraded', e);
      }
    );
    return () => unsub();
  }, [source, uid, name, loadLocal]);

  const put = useCallback(
    async (id: string, patch: Partial<Omit<T, 'id'>>) => {
      const { uid: u, mode, source: src } = ctx.current;
      if (mode === 'remote' && u) {
        const data = clean({ ...(patch as Doc), updatedAt: serverTimestamp() });
        fireAndLog(setDoc(doc(db, 'users', u, name, id), data, { merge: true }), `stores.${name}.put`);
        return;
      }
      if (!opts.guest) throw new AppError('unauthenticated', 'Sign in to save this.');
      const map = await readLocal(name);
      map[id] = clean({ ...(map[id] ?? {}), ...(patch as Doc), updatedAt: new Date().toISOString() });
      await writeLocal(name, map);
      if (src) await loadLocal(src, mode);
    },
    [name, opts.guest, loadLocal]
  );

  const add = useCallback(
    async (data: Partial<Omit<T, 'id'>>): Promise<string> => {
      const d = data as Doc;
      const { uid: u, mode, source: src } = ctx.current;
      const id =
        name === 'launchpad' && typeof d.sourceId === 'string'
          ? d.sourceId
          : name === 'savedJobs' && typeof d.jobId === 'string'
            ? d.jobId
            : newId();
      if (mode === 'remote' && u) {
        const stamps: Doc =
          name === 'savedJobs'
            ? { savedAt: serverTimestamp() }
            : name === 'launchpad'
              ? { updatedAt: serverTimestamp() }
              : { createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
        fireAndLog(setDoc(doc(db, 'users', u, name, id), clean({ ...d, ...stamps })), `stores.${name}.add`);
        return id;
      }
      if (!opts.guest) throw new AppError('unauthenticated', 'Sign in to save this.');
      const now = new Date().toISOString();
      const stamps: Doc =
        name === 'savedJobs' ? { savedAt: now } : name === 'launchpad' ? { updatedAt: now } : { createdAt: now, updatedAt: now };
      const map = await readLocal(name);
      map[id] = clean({ ...d, ...stamps });
      await writeLocal(name, map);
      if (src) await loadLocal(src, mode);
      return id;
    },
    [name, opts.guest, loadLocal]
  );

  const remove = useCallback(
    async (id: string) => {
      const { uid: u, mode, source: src } = ctx.current;
      if (mode === 'remote' && u) {
        fireAndLog(deleteDoc(doc(db, 'users', u, name, id)), `stores.${name}.remove`);
        return;
      }
      const map = await readLocal(name);
      delete map[id];
      await writeLocal(name, map);
      if (src) await loadLocal(src, mode);
    },
    [name, loadLocal]
  );

  const current: CollState<T> =
    source !== null && state?.source === source
      ? state
      : { items: NO_ITEMS as T[], loading: true, error: null, mode: uid ? 'remote' : 'guest' };

  return useMemo(() => {
    const byId: Record<string, T> = {};
    for (const it of current.items) byId[it.id] = it;
    return { items: current.items, loading: current.loading, error: current.error, mode: current.mode, byId, put, add, remove };
  }, [current.items, current.loading, current.error, current.mode, put, add, remove]);
}

/* ------------------------------------------------------------------ guest migration */

async function migrateGuestData(uid: string, entitlements: Entitlements | null): Promise<{ moved: number; leftBehind: number }> {
  const local = {
    savedJobs: await readLocal('savedJobs'),
    tracker: await readLocal('tracker'),
    launchpad: await readLocal('launchpad'),
  };
  if (!Object.keys(local.savedJobs).length && !Object.keys(local.tracker).length && !Object.keys(local.launchpad).length) {
    return { moved: 0, leftBehind: 0 };
  }
  let remoteLaunchpad: DocMap = {};
  if (Object.keys(local.launchpad).length) {
    const snap = await getDocs(collection(db, 'users', uid, 'launchpad'));
    remoteLaunchpad = Object.fromEntries(snap.docs.map((d) => [d.id, d.data() as Doc]));
  }
  let remoteTrackerCount = 0;
  if (Object.keys(local.tracker).length) {
    const snap = await getDocs(collection(db, 'users', uid, 'tracker'));
    remoteTrackerCount = snap.size;
  }
  const plan = planGuestMigration({
    local,
    remoteLaunchpad,
    remoteTrackerCount,
    trackerLimit: limitFor(entitlements, 'trackerItems'),
  });
  const commit = async (name: StoreName, entries: [string, Doc][], keep: DocMap) => {
    if (!entries.length) {
      if (!Object.keys(keep).length) await writeLocal(name, {});
      return;
    }
    const batch = writeBatch(db);
    for (const [id, d] of entries) batch.set(doc(db, 'users', uid, name, id), toFirestore(d), { merge: true });
    // The write is durable in Firestore's local queue once committed; offline it may not ack for a while.
    const result = await Promise.race([
      batch.commit().then(() => 'ok' as const),
      new Promise<'queued'>((r) => setTimeout(() => r('queued'), 10_000)),
    ]);
    if (result === 'queued') logError(new Error('guest migration queued offline'), `stores.migrate.${name}`);
    await writeLocal(name, keep);
  };
  await commit('savedJobs', plan.savedJobs, {});
  await commit('launchpad', plan.launchpad, {});
  await commit('tracker', plan.tracker, plan.trackerKept);
  return { moved: plan.moved, leftBehind: plan.leftBehind };
}

/* ------------------------------------------------------------------ provider */

const INERT_STORE: Store<{ id: string }> = {
  items: [],
  byId: {},
  loading: false,
  error: null,
  mode: 'guest',
  put: async () => undefined,
  add: async () => '',
  remove: async () => undefined,
};
const INERT_QUOTA = quotaFor(0, 0);

function inertStores(): StoresValue {
  return {
    savedJobs: { ...(INERT_STORE as Store<SavedJob>), isSaved: () => false, toggle: async () => 'saved' },
    tracker: { ...(INERT_STORE as Store<TrackerItem>), quota: quotaFor(10, 0), logJob: async () => ({ ok: true, id: '' }) },
    launchpad: {
      ...(INERT_STORE as Store<LaunchpadProgress>),
      progress: () => ({ stepsDone: [], status: 'not_started', notes: '' }),
      toggleStep: async () => undefined,
      setStatus: async () => undefined,
      setNotes: async () => undefined,
    },
    savedSearches: { ...(INERT_STORE as Store<SavedSearch>), quota: INERT_QUOTA },
  };
}

const StoresContext = createContext<StoresValue>(inertStores());

export type StoresOverrides = {
  [K in keyof StoresValue]?: Partial<StoresValue[K]>;
};

/** Pass `value` (tests) to inject stores; missing members are inert defaults. */
export function StoresProvider({ children, value }: { children: ReactNode; value?: StoresOverrides }) {
  if (value !== undefined) return <StaticStores value={value}>{children}</StaticStores>;
  return <LiveStores>{children}</LiveStores>;
}

function StaticStores({ value, children }: { value: StoresOverrides; children: ReactNode }) {
  const v = useMemo<StoresValue>(() => {
    const base = inertStores();
    return {
      savedJobs: { ...base.savedJobs, ...value.savedJobs },
      tracker: { ...base.tracker, ...value.tracker },
      launchpad: { ...base.launchpad, ...value.launchpad },
      savedSearches: { ...base.savedSearches, ...value.savedSearches },
    };
  }, [value]);
  return <StoresContext.Provider value={v}>{children}</StoresContext.Provider>;
}

function LiveStores({ children }: { children: ReactNode }) {
  const session = useSession();
  const sessionLoading = session.status === 'loading';
  const signedIn = session.status === 'signedIn' ? session : null;
  const sessionUid = signedIn?.uid ?? null;
  const entitlements = signedIn?.entitlements ?? null;

  // Migrate guest data before attaching the account's listeners (once per sign-in).
  const [migratedUid, setMigratedUid] = useState<string | null>(null);
  const migrating = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionUid || migratedUid === sessionUid || migrating.current === sessionUid) return;
    migrating.current = sessionUid;
    void migrateGuestData(sessionUid, entitlements)
      .then(({ moved, leftBehind }) => {
        if (moved > 0) {
          const extra = leftBehind > 0 ? ` ${leftBehind} tracker item${leftBehind === 1 ? '' : 's'} stayed on this device because your tracker is full.` : '';
          showToast({ message: `Moved ${moved} item${moved === 1 ? '' : 's'} to your account.${extra}`, tone: 'success' });
        }
      })
      .catch((e: unknown) => logError(e, 'stores.migrate'))
      .finally(() => {
        migrating.current = null;
        setMigratedUid(sessionUid);
      });
  }, [sessionUid, migratedUid, entitlements]);

  const uid = sessionUid && migratedUid === sessionUid ? sessionUid : null;
  const loading = sessionLoading || (!!sessionUid && migratedUid !== sessionUid);

  const savedJobsBase = useUserCollection<SavedJob>('savedJobs', uid, loading, { guest: true });
  const trackerBase = useUserCollection<TrackerItem>('tracker', uid, loading, { guest: true });
  const launchpadBase = useUserCollection<LaunchpadProgress>('launchpad', uid, loading, { guest: true });
  const alertsBase = useUserCollection<SavedSearch>('alerts', uid, loading, { guest: false });

  const savedJobs = useMemo<SavedJobsStore>(() => {
    const isSaved = (jobId: string) => !!savedJobsBase.byId[jobId] || savedJobsBase.items.some((i) => i.jobId === jobId);
    return {
      ...savedJobsBase,
      isSaved,
      toggle: async (job) => {
        const existing = savedJobsBase.byId[job.id] ?? savedJobsBase.items.find((i) => i.jobId === job.id);
        if (existing) {
          await savedJobsBase.remove(existing.id);
          return 'removed';
        }
        await savedJobsBase.add({ jobId: job.id, title: job.title, sourceName: job.sourceName || 'Leta' });
        return 'saved';
      },
    };
  }, [savedJobsBase]);

  const tracker = useMemo<TrackerStore>(() => {
    const quota = quotaFor(limitFor(entitlements, 'trackerItems'), trackerBase.items.length);
    return {
      ...trackerBase,
      quota,
      logJob: async (i) => {
        try {
          const decision = decideLogJob(trackerBase.items, i, quota);
          if (decision.action === 'quota') return { ok: false, reason: 'quota' };
          const patch = clean({
            jobId: i.jobId ?? undefined,
            title: i.title,
            sourceId: i.sourceId,
            sourceName: i.sourceName,
            url: i.url ?? undefined,
            status: i.status,
            followUpAt: i.followUpAt ?? undefined,
            notes: i.notes,
            calc: i.calc,
          });
          if (decision.action === 'update') {
            await trackerBase.put(decision.id, patch);
            return { ok: true, id: decision.id };
          }
          const id = await trackerBase.add({ ...patch, notes: patch.notes ?? '' });
          return { ok: true, id };
        } catch (e) {
          const error = toAppError(e);
          logError(error, 'stores.tracker.logJob');
          return { ok: false, reason: 'error', error };
        }
      },
    };
  }, [trackerBase, entitlements]);

  const launchpad = useMemo<LaunchpadStore>(() => {
    const progress = (sourceId: string) => {
      const p = launchpadBase.byId[sourceId];
      return {
        stepsDone: Array.isArray(p?.stepsDone) ? p.stepsDone : [],
        status: (p?.status as LaunchpadStatus) || 'not_started',
        notes: typeof p?.notes === 'string' ? p.notes : '',
      };
    };
    return {
      ...launchpadBase,
      progress,
      toggleStep: async (sourceId, idx, done) => {
        const p = progress(sourceId);
        const set = new Set(p.stepsDone);
        if (done) set.add(idx);
        else set.delete(idx);
        const stepsDone = [...set].sort((a, b) => a - b);
        const status: LaunchpadStatus = p.status === 'not_started' && stepsDone.length ? 'in_progress' : p.status;
        await launchpadBase.put(sourceId, { sourceId, stepsDone, status });
      },
      setStatus: async (sourceId, s) => {
        await launchpadBase.put(sourceId, { sourceId, status: s });
      },
      setNotes: async (sourceId, notes) => {
        await launchpadBase.put(sourceId, { sourceId, notes: notes.slice(0, 2000) });
      },
    };
  }, [launchpadBase]);

  const savedSearches = useMemo<SavedSearchesStore>(() => {
    const quota = quotaFor(limitFor(entitlements, 'savedSearches'), alertsBase.items.length);
    const guestOrDegraded = !uid;
    return {
      ...alertsBase,
      items: guestOrDegraded ? [] : alertsBase.items,
      byId: guestOrDegraded ? {} : alertsBase.byId,
      quota,
      add: async (data) => {
        if (!sessionUid) throw new AppError('unauthenticated', 'Sign in to save searches.');
        if (alertsBase.mode === 'degraded') throw alertsBase.error ?? new AppError('unavailable', 'Saved searches are unavailable right now.');
        return alertsBase.add(data);
      },
    };
  }, [alertsBase, entitlements, uid, sessionUid]);

  const value = useMemo<StoresValue>(
    () => ({ savedJobs, tracker, launchpad, savedSearches }),
    [savedJobs, tracker, launchpad, savedSearches]
  );
  return <StoresContext.Provider value={value}>{children}</StoresContext.Provider>;
}

export function useSavedJobs(): SavedJobsStore {
  return useContext(StoresContext).savedJobs;
}
export function useTracker(): TrackerStore {
  return useContext(StoresContext).tracker;
}
export function useLaunchpad(): LaunchpadStore {
  return useContext(StoresContext).launchpad;
}
/** Signed-in only: guests get no items and add() throws AppError('unauthenticated'). */
export function useSavedSearches(): SavedSearchesStore {
  return useContext(StoresContext).savedSearches;
}
