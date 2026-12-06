/**
 * Public jobs feed: jobs where status=='open' && visibility=='public', orderBy postedAt desc, limit 300,
 * then core isListable. Cache first; the server only when online and (older than 15 min or the cache is
 * empty); refresh() at most once per 30 s; refresh on foreground when stale. No sample jobs, ever.
 */
import { isListable } from '@leta/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { logError } from '@/lib/crash';
import { AppError, toAppError } from '@/lib/errors';
import {
  collection,
  db,
  doc,
  getDoc,
  getDocsFromCache,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  where,
  type QuerySnap,
} from '@/lib/firebase';
import { useNetwork } from '@/lib/net';
import { kv } from '@/lib/storage';

import { jobFromSnap } from './converters';
import type { Job } from './models';
import { fetchPublicJobsFallback, readCachedPublicJobsFallback } from './publicJobsFallback';

export const FEED_LAST_FETCH_KEY = 'leta:feed:lastFetchAt';
export const FEED_STALE_MS = 15 * 60 * 1000;
export const FEED_MIN_REFRESH_MS = 30 * 1000;
export const FEED_QUERY_TIMEOUT_MS = 12_000;
export const FEED_LIMIT = 300;

export interface FeedValue {
  jobs: Job[];
  status: 'loading' | 'ready' | 'error';
  error: AppError | null;
  fromCache: boolean;
  usingPublicFallback?: boolean;
  lastUpdated: Date | null;
  refreshing: boolean;
  refresh(): Promise<void>;
}

export function feedQuery() {
  return query(
    collection(db, 'jobs'),
    where('status', '==', 'open'),
    where('visibility', '==', 'public'),
    orderBy('postedAt', 'desc'),
    limit(FEED_LIMIT)
  );
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new AppError('deadline-exceeded', `${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/** Snapshot → listable jobs (exported for tests). */
export function jobsFromSnapshot(snap: Pick<QuerySnap, 'docs'>, now: Date = new Date()): Job[] {
  const out: Job[] = [];
  for (const d of snap.docs) {
    try {
      const job = jobFromSnap(d);
      if (isListable(job, now)) out.push(job);
    } catch (e) {
      logError(e, 'jobsFeed.map');
    }
  }
  return out;
}

let latestJobs: Map<string, Job> = new Map();

/** A job by id: from the loaded feed first, then jobs/{id}. Not found or not readable → null. */
export async function getJob(id: string): Promise<Job | null> {
  const cached = latestJobs.get(id);
  if (cached) return cached;
  const cachedPublic = await readCachedPublicJobsFallback();
  const publicHit = cachedPublic.jobs.find((j) => j.id === id);
  if (publicHit) return publicHit;
  try {
    const snap = await getDoc(doc(db, 'jobs', id));
    return snap.exists() ? jobFromSnap(snap) : null;
  } catch (e) {
    const err = toAppError(e);
    if (err.code === 'permission-denied' || err.code === 'not-found') return null;
    throw err;
  }
}

const EMPTY: FeedValue = {
  jobs: [],
  status: 'loading',
  error: null,
  fromCache: false,
  usingPublicFallback: false,
  lastUpdated: null,
  refreshing: false,
  refresh: async () => undefined,
};

const FeedContext = createContext<FeedValue>(EMPTY);

/** Pass `value` (tests) to inject feed state without Firestore. */
export function JobsFeedProvider({ children, value }: { children: ReactNode; value?: Partial<FeedValue> }) {
  if (value !== undefined) return <StaticFeed value={value}>{children}</StaticFeed>;
  return <LiveFeed>{children}</LiveFeed>;
}

function StaticFeed({ value, children }: { value: Partial<FeedValue>; children: ReactNode }) {
  const v = useMemo<FeedValue>(() => ({ ...EMPTY, status: 'ready', ...value }), [value]);
  return <FeedContext.Provider value={v}>{children}</FeedContext.Provider>;
}

function LiveFeed({ children }: { children: ReactNode }) {
  const { isConnected } = useNetwork();
  const [state, setState] = useState<Omit<FeedValue, 'refresh'>>({
    jobs: [],
    status: 'loading',
    error: null,
    fromCache: false,
    usingPublicFallback: false,
    lastUpdated: null,
    refreshing: false,
  });
  const lastServerFetch = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const onlineRef = useRef(isConnected);
  useEffect(() => {
    onlineRef.current = isConnected;
  }, [isConnected]);
  const countRef = useRef(0);
  const initDone = useRef(false);

  const fetchServer = useCallback(async (): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const run = (async () => {
      setState((s) => ({ ...s, refreshing: true }));
      try {
        const snap = await withTimeout(getDocsFromServer(feedQuery()), FEED_QUERY_TIMEOUT_MS, 'Jobs feed');
        let jobs = jobsFromSnapshot(snap);
        let usingPublicFallback = false;
        let fromCache = false;
        if (jobs.length === 0) {
          const publicJobs = await fetchPublicJobsFallback();
          if (publicJobs.length > 0) {
            jobs = publicJobs;
            usingPublicFallback = true;
          } else {
            const cachedPublic = await readCachedPublicJobsFallback();
            if (cachedPublic.jobs.length > 0) {
              jobs = cachedPublic.jobs;
              usingPublicFallback = true;
              fromCache = true;
            }
          }
        }
        const now = Date.now();
        lastServerFetch.current = now;
        countRef.current = jobs.length;
        latestJobs = new Map(jobs.map((j) => [j.id, j]));
        await kv.setString(FEED_LAST_FETCH_KEY, String(now)).catch(() => undefined);
        setState({ jobs, status: 'ready', error: null, fromCache, usingPublicFallback, lastUpdated: new Date(now), refreshing: false });
      } catch (e) {
        const err = toAppError(e);
        if (err.code !== 'unavailable' && err.code !== 'deadline-exceeded') logError(err, 'jobsFeed.server');
        // Keep public boards browsable when Firestore server read fails or times out (e.g. guest offline/App Check).
        const publicJobs = onlineRef.current ? await fetchPublicJobsFallback().catch(() => []) : [];
        const fallbackJobs = publicJobs.length > 0 ? publicJobs : (await readCachedPublicJobsFallback()).jobs;
        if (fallbackJobs.length > 0) {
          const now = Date.now();
          lastServerFetch.current = now;
          countRef.current = fallbackJobs.length;
          latestJobs = new Map(fallbackJobs.map((j) => [j.id, j]));
          setState({
            jobs: fallbackJobs,
            status: 'ready',
            error: null,
            fromCache: publicJobs.length === 0,
            usingPublicFallback: true,
            lastUpdated: new Date(now),
            refreshing: false,
          });
        } else {
          setState((s) => ({
            ...s,
            status: s.jobs.length || s.status === 'ready' ? 'ready' : 'error',
            error: err,
            refreshing: false,
          }));
        }
      } finally {
        inFlight.current = null;
      }
    })();
    inFlight.current = run;
    return run;
  }, []);

  const isStale = useCallback(async (): Promise<boolean> => {
    const raw = await kv.getString(FEED_LAST_FETCH_KEY).catch(() => null);
    const at = raw ? Number(raw) : 0;
    return !at || Date.now() - at > FEED_STALE_MS;
  }, []);

  // 1) cache first, 2) server when online and stale/empty.
  useEffect(() => {
    let alive = true;
    void (async () => {
      let cachedCount = 0;
      try {
        const snap = await withTimeout(getDocsFromCache(feedQuery()), FEED_QUERY_TIMEOUT_MS, 'Jobs cache');
        const jobs = jobsFromSnapshot(snap);
        cachedCount = jobs.length;
        if (alive && jobs.length) {
          const raw = await kv.getString(FEED_LAST_FETCH_KEY).catch(() => null);
          countRef.current = jobs.length;
          latestJobs = new Map(jobs.map((j) => [j.id, j]));
          setState({
            jobs,
            status: 'ready',
            error: null,
            fromCache: true,
            usingPublicFallback: false,
            lastUpdated: raw ? new Date(Number(raw)) : null,
            refreshing: false,
          });
        }
      } catch {
        // No cache yet (first launch) — fall through to public cache / server.
      }
      if (!alive) return;
      if (cachedCount === 0) {
        const cachedPublic = await readCachedPublicJobsFallback();
        if (alive && cachedPublic.jobs.length > 0) {
          cachedCount = cachedPublic.jobs.length;
          countRef.current = cachedPublic.jobs.length;
          latestJobs = new Map(cachedPublic.jobs.map((j) => [j.id, j]));
          setState({
            jobs: cachedPublic.jobs,
            status: 'ready',
            error: null,
            fromCache: true,
            usingPublicFallback: true,
            lastUpdated: cachedPublic.fetchedAt ? new Date(cachedPublic.fetchedAt) : null,
            refreshing: false,
          });
        }
      }
      if (!alive) return;
      if (onlineRef.current && (cachedCount === 0 || (await isStale()))) {
        await fetchServer();
      } else if (cachedCount === 0) {
        setState((s) => ({
          ...s,
          status: 'error',
          error: new AppError('unavailable', 'You’re offline. Jobs will load when you’re back online.'),
        }));
      }
      initDone.current = true;
    })();
    return () => {
      alive = false;
    };
  }, [fetchServer, isStale]);

  // Reconnect with nothing loaded → try the server.
  useEffect(() => {
    if (initDone.current && isConnected && countRef.current === 0 && !inFlight.current && lastServerFetch.current === 0) {
      void fetchServer();
    }
  }, [isConnected, fetchServer]);

  // Foreground → refresh when stale.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active' || !onlineRef.current) return;
      void isStale().then((stale) => {
        if (stale) void fetchServer();
      });
    });
    return () => sub.remove();
  }, [fetchServer, isStale]);

  const refresh = useCallback(async () => {
    if (Date.now() - lastServerFetch.current < FEED_MIN_REFRESH_MS) return;
    await fetchServer();
  }, [fetchServer]);

  const value = useMemo<FeedValue>(() => ({ ...state, refresh }), [state, refresh]);
  return <FeedContext.Provider value={value}>{children}</FeedContext.Provider>;
}

export function useJobsFeed(): FeedValue {
  return useContext(FeedContext);
}
