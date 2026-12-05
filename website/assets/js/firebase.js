/**
 * Single Firebase initialisation for every Leta web page (SDK 13.4.0, ES modules from gstatic).
 *
 *   import { auth, db, callable, collection, query, where } from '/assets/js/firebase.js';
 *
 * The SDK functions pages need are re-exported here so the whole site stays on one SDK
 * version. Prefer `getFirebase()` from session.js on public pages: it loads this module
 * lazily so a blocked CDN never breaks the jobs board, Launchpad or calculator.
 */
import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js';
import { APP_CONFIG } from './app-config.js';

export const app = getApps()[0] || initializeApp(APP_CONFIG.firebase);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, APP_CONFIG.functionsRegion);

/**
 * Callable Cloud Function → async (data) => result data.
 * Errors are Firebase HttpsErrors (`err.code` like 'functions/permission-denied').
 */
export function callable(name) {
  const fn = httpsCallable(functions, name);
  return async (data = {}) => (await fn(data)).data;
}

export {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
  GoogleAuthProvider,
  signInWithPopup,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';

export {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  deleteField,
  writeBatch,
  Timestamp,
  getCountFromServer,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
