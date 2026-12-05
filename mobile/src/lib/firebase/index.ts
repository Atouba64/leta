/**
 * The ONLY entry point to Firebase for app code (ESLint blocks @react-native-firebase/* elsewhere).
 *
 * Initialises once, at import:
 *  1. If kv `leta:wipeFirestoreCache` is '1' (set by sign-out), clearPersistence() runs before first use.
 *  2. Firestore settings: on-disk persistence, 50 MB cache.
 *  3. FIREBASE_TARGET 'emulator': auth/firestore/functions connect to the local emulator suite
 *     (10.0.2.2 on Android, 127.0.0.1 on iOS; ports 9765 / 8765 / 5765).
 *  4. Otherwise App Check (Play Integrity / App Attest in production, debug provider in development).
 *
 * Reads/writes re-exported below wait for step 1 transparently (they are cheap pass-throughs afterwards).
 */
import { Platform } from 'react-native';
import { getApp } from '@react-native-firebase/app';
import { initializeAppCheck, ReactNativeFirebaseAppCheckProvider } from '@react-native-firebase/app-check';
import { connectAuthEmulator, getAuth } from '@react-native-firebase/auth';
import {
  addDoc as _addDoc,
  clearPersistence,
  connectFirestoreEmulator,
  deleteDoc as _deleteDoc,
  getDoc as _getDoc,
  getDocs as _getDocs,
  getDocsFromCache as _getDocsFromCache,
  getDocsFromServer as _getDocsFromServer,
  getFirestore,
  initializeFirestore,
  onSnapshot as _onSnapshot,
  runTransaction as _runTransaction,
  setDoc as _setDoc,
  updateDoc as _updateDoc,
} from '@react-native-firebase/firestore';
import type {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query as FsQuery,
  QueryDocumentSnapshot,
  QuerySnapshot,
} from '@react-native-firebase/firestore';
import { connectFunctionsEmulator, getFunctions } from '@react-native-firebase/functions';
import type { Functions } from '@react-native-firebase/functions';

import { APP_VARIANT, FIREBASE_TARGET } from '../env';
import { kv } from '../storage';

export const FUNCTIONS_REGION = 'us-east1';
export const EMULATOR_HOST = Platform.OS === 'android' ? '10.0.2.2' : '127.0.0.1';
export const EMULATOR_PORTS = { auth: 9765, firestore: 8765, functions: 5765 } as const;
export const WIPE_FIRESTORE_CACHE_KEY = 'leta:wipeFirestoreCache';
const CACHE_SIZE_BYTES = 50 * 1024 * 1024;

function warn(what: string, e: unknown) {
  if (__DEV__) console.warn(`[firebase] ${what}`, e);
}

function initFirestore(): Firestore {
  try {
    return initializeFirestore(getApp(), { persistence: true, cacheSizeBytes: CACHE_SIZE_BYTES });
  } catch (e) {
    // Already initialised (fast refresh) — settings can't change after first use.
    warn('initializeFirestore', e);
    return getFirestore();
  }
}

/** The Firestore instance. */
export const db: Firestore = initFirestore();

let functionsSingleton: Functions | null = null;
/** Cloud Functions in us-east1 (emulator-connected when FIREBASE_TARGET is 'emulator'). */
export function functionsInstance(): Functions {
  if (!functionsSingleton) {
    functionsSingleton = getFunctions(getApp(), FUNCTIONS_REGION);
    if (FIREBASE_TARGET === 'emulator') {
      try {
        connectFunctionsEmulator(functionsSingleton, EMULATOR_HOST, EMULATOR_PORTS.functions);
      } catch (e) {
        warn('connectFunctionsEmulator', e);
      }
    }
  }
  return functionsSingleton;
}

if (FIREBASE_TARGET === 'emulator') {
  try {
    connectAuthEmulator(getAuth(), `http://${EMULATOR_HOST}:${EMULATOR_PORTS.auth}`);
  } catch (e) {
    warn('connectAuthEmulator', e);
  }
  try {
    connectFirestoreEmulator(db, EMULATOR_HOST, EMULATOR_PORTS.firestore);
  } catch (e) {
    warn('connectFirestoreEmulator', e);
  }
  functionsInstance();
} else {
  try {
    const provider = new ReactNativeFirebaseAppCheckProvider();
    const debugToken = process.env.EXPO_PUBLIC_APPCHECK_DEBUG_TOKEN || undefined;
    const production = APP_VARIANT === 'production';
    provider.configure({
      android: production ? { provider: 'playIntegrity' } : { provider: 'debug', debugToken },
      apple: production ? { provider: 'appAttestWithDeviceCheckFallback' } : { provider: 'debug', debugToken },
    });
    initializeAppCheck(getApp(), { provider, isTokenAutoRefreshEnabled: true });
  } catch (e) {
    warn('initializeAppCheck', e);
  }
}

/* ------------------------------------------------------------------ cache wipe gate */

let ready = true;
/** Resolves once the post-sign-out cache wipe (if any) has finished. */
export const firestoreReady: Promise<void> = (() => {
  let flag: string | null = null;
  try {
    flag = kv.getStringSync(WIPE_FIRESTORE_CACHE_KEY);
  } catch (e) {
    warn('read wipe flag', e);
  }
  if (flag !== '1') return Promise.resolve();
  ready = false;
  return clearPersistence(db)
    .catch((e: unknown) => warn('clearPersistence', e))
    .then(() => kv.remove(WIPE_FIRESTORE_CACHE_KEY))
    .catch((e: unknown) => warn('remove wipe flag', e))
    .finally(() => {
      ready = true;
    });
})();

type AnyFn = (...args: any[]) => any;
function gated<F extends AnyFn>(fn: F): F {
  return ((...args: Parameters<F>) => (ready ? fn(...args) : firestoreReady.then(() => fn(...args)))) as F;
}
function gatedListener<F extends AnyFn>(fn: F): F {
  return ((...args: Parameters<F>) => {
    if (ready) return fn(...args);
    let unsub: (() => void) | null = null;
    let cancelled = false;
    void firestoreReady.then(() => {
      if (!cancelled) unsub = fn(...args);
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }) as F;
}

export const getDoc = gated(_getDoc);
export const getDocs = gated(_getDocs);
export const getDocsFromCache = gated(_getDocsFromCache);
export const getDocsFromServer = gated(_getDocsFromServer);
export const setDoc = gated(_setDoc);
export const updateDoc = gated(_updateDoc);
export const addDoc = gated(_addDoc);
export const deleteDoc = gated(_deleteDoc);
export const runTransaction = gated(_runTransaction);
export const onSnapshot = gatedListener(_onSnapshot);

export { getApp };
export {
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  deleteField,
  doc,
  increment,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  Timestamp,
  where,
  writeBatch,
} from '@react-native-firebase/firestore';

export type DocRef<T extends DocumentData = DocumentData> = DocumentReference<T, T>;
export type Query<T extends DocumentData = DocumentData> = FsQuery<T, T>;
export type DocSnap<T extends DocumentData = DocumentData> = DocumentSnapshot<T, T>;
export type QueryDocSnap<T extends DocumentData = DocumentData> = QueryDocumentSnapshot<T, T>;
export type QuerySnap<T extends DocumentData = DocumentData> = QuerySnapshot<T, T>;
export type { DocumentData };
