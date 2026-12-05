/**
 * Live Firestore hooks. Listeners include metadata changes (so `fromCache` is accurate), unsubscribe on
 * unmount or when the path/key changes, and map errors through toAppError.
 *
 * State is tagged with the path/key it belongs to, so a change of path shows `loading` immediately without
 * a synchronous setState in the effect (React Compiler friendly).
 */
import { useEffect, useEffectEvent, useState } from 'react';

import { AppError, toAppError } from '@/lib/errors';
import { db, doc, onSnapshot, type DocSnap, type Query, type QueryDocSnap } from '@/lib/firebase';

export type Loadable<T> = { data: T; loading: boolean; error: AppError | null; fromCache: boolean };

type Tagged<T> = Loadable<T> & { tag: string };

/**
 * Listens to one document by path ('applications/abc'). `data` is null when the doc doesn't exist.
 * Pass null to idle (e.g. signed out).
 */
export function useDocument<T>(path: string | null, map: (snap: DocSnap) => T): Loadable<T | null> {
  const [state, setState] = useState<Tagged<T | null> | null>(null);
  const mapSnap = useEffectEvent((snap: DocSnap) => map(snap));

  useEffect(() => {
    if (!path) return;
    const tag = path;
    let ref;
    try {
      ref = doc(db, path);
    } catch (e) {
      // Report asynchronously (an invalid path is a programming error, but don't crash the screen).
      void Promise.resolve().then(() => setState({ tag, data: null, loading: false, error: toAppError(e), fromCache: false }));
      return;
    }
    const unsub = onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (snap: DocSnap) => {
        try {
          setState({ tag, data: snap.exists() ? mapSnap(snap) : null, loading: false, error: null, fromCache: snap.metadata.fromCache });
        } catch (e) {
          setState({ tag, data: null, loading: false, error: toAppError(e), fromCache: snap.metadata.fromCache });
        }
      },
      (err: unknown) =>
        setState((s) => ({
          tag,
          data: s?.tag === tag ? s.data : null,
          loading: false,
          error: toAppError(err),
          fromCache: s?.tag === tag ? s.fromCache : false,
        }))
    );
    return () => unsub();
  }, [path]);

  if (!path) return { data: null, loading: false, error: null, fromCache: false };
  if (!state || state.tag !== path) return { data: null, loading: true, error: null, fromCache: false };
  return { data: state.data, loading: state.loading, error: state.error, fromCache: state.fromCache };
}

/**
 * Listens to a query. `key` must change whenever the query changes (queries can't be compared), e.g.
 * `apps:${uid}:${filter}`. Pass a null query to idle.
 */
export function useCollection<T>(q: Query | null, map: (snap: QueryDocSnap) => T, key: string): Loadable<T[]> {
  const [state, setState] = useState<Tagged<T[]> | null>(null);
  const active = q != null;
  const currentQuery = useEffectEvent(() => q);
  const mapSnap = useEffectEvent((snap: QueryDocSnap) => map(snap));

  useEffect(() => {
    const query = currentQuery();
    if (!active || !query) return;
    const tag = key;
    const unsub = onSnapshot(
      query,
      { includeMetadataChanges: true },
      (snap) => {
        try {
          setState({ tag, data: snap.docs.map((d) => mapSnap(d)), loading: false, error: null, fromCache: snap.metadata.fromCache });
        } catch (e) {
          setState({ tag, data: [], loading: false, error: toAppError(e), fromCache: snap.metadata.fromCache });
        }
      },
      (err: unknown) =>
        setState((s) => ({
          tag,
          data: s?.tag === tag ? s.data : [],
          loading: false,
          error: toAppError(err),
          fromCache: s?.tag === tag ? s.fromCache : false,
        }))
    );
    return () => unsub();
  }, [key, active]);

  if (!active) return { data: EMPTY, loading: false, error: null, fromCache: false };
  if (!state || state.tag !== key) return { data: EMPTY, loading: true, error: null, fromCache: false };
  return { data: state.data, loading: state.loading, error: state.error, fromCache: state.fromCache };
}

const EMPTY: never[] = [];
