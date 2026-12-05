/**
 * Live Firestore hooks. Listeners include metadata changes (so `fromCache` is accurate), unsubscribe on
 * unmount or when the path/key changes, and map errors through toAppError.
 */
import { useEffect, useRef, useState } from 'react';

import { AppError, toAppError } from '@/lib/errors';
import { db, doc, onSnapshot, type DocSnap, type Query, type QueryDocSnap } from '@/lib/firebase';

export type Loadable<T> = { data: T; loading: boolean; error: AppError | null; fromCache: boolean };

/**
 * Listens to one document by path ('applications/abc'). `data` is null when the doc doesn't exist.
 * Pass null to idle (e.g. signed out).
 */
export function useDocument<T>(path: string | null, map: (snap: DocSnap) => T): Loadable<T | null> {
  const mapRef = useRef(map);
  mapRef.current = map;
  const [state, setState] = useState<Loadable<T | null>>({ data: null, loading: !!path, error: null, fromCache: false });

  useEffect(() => {
    if (!path) {
      setState({ data: null, loading: false, error: null, fromCache: false });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    let ref;
    try {
      ref = doc(db, path);
    } catch (e) {
      setState({ data: null, loading: false, error: toAppError(e), fromCache: false });
      return;
    }
    const unsub = onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (snap: DocSnap) => {
        try {
          setState({
            data: snap.exists() ? mapRef.current(snap) : null,
            loading: false,
            error: null,
            fromCache: snap.metadata.fromCache,
          });
        } catch (e) {
          setState({ data: null, loading: false, error: toAppError(e), fromCache: snap.metadata.fromCache });
        }
      },
      (err: unknown) => setState((s) => ({ ...s, loading: false, error: toAppError(err) }))
    );
    return () => unsub();
  }, [path]);

  return state;
}

/**
 * Listens to a query. `key` must change whenever the query changes (queries can't be compared), e.g.
 * `apps:${uid}:${filter}`. Pass a null query to idle.
 */
export function useCollection<T>(q: Query | null, map: (snap: QueryDocSnap) => T, key: string): Loadable<T[]> {
  const mapRef = useRef(map);
  mapRef.current = map;
  const qRef = useRef(q);
  qRef.current = q;
  const active = q != null;
  const [state, setState] = useState<Loadable<T[]>>({ data: [], loading: active, error: null, fromCache: false });

  useEffect(() => {
    const query = qRef.current;
    if (!query) {
      setState({ data: [], loading: false, error: null, fromCache: false });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    const unsub = onSnapshot(
      query,
      { includeMetadataChanges: true },
      (snap) => {
        try {
          setState({
            data: snap.docs.map((d) => mapRef.current(d)),
            loading: false,
            error: null,
            fromCache: snap.metadata.fromCache,
          });
        } catch (e) {
          setState({ data: [], loading: false, error: toAppError(e), fromCache: snap.metadata.fromCache });
        }
      },
      (err: unknown) => setState((s) => ({ ...s, loading: false, error: toAppError(err) }))
    );
    return () => unsub();
  }, [key, active]);

  return state;
}
