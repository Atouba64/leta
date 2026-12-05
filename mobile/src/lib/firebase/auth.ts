/**
 * Firebase Auth helpers (email + password only). Errors keep their `auth/*` codes; show them with
 * friendlyError(err, { context: 'auth' }) from @/lib/errors.
 */
import {
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  getAuth,
  getIdTokenResult as fbGetIdTokenResult,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from '@react-native-firebase/auth';
import type { Auth, IdTokenResult, User } from '@react-native-firebase/auth';

import { AppError } from '../errors';
import './index'; // initialisation (emulator connection) must run before the first Auth call

export type AuthUser = User;
export type { IdTokenResult };

export function authInstance(): Auth {
  return getAuth();
}

export function currentUser(): User | null {
  return getAuth().currentUser;
}

/** Subscribes to sign-in/sign-out. Returns the unsubscribe function. */
export function onAuthChanged(cb: (user: User | null) => void): () => void {
  return onAuthStateChanged(getAuth(), cb);
}

function requireUser(): User {
  const u = currentUser();
  if (!u) throw new AppError('unauthenticated', 'Please sign in to continue.');
  return u;
}

export async function signIn(email: string, pw: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(getAuth(), email.trim(), pw);
  return cred.user;
}

export async function signUp(email: string, pw: string): Promise<User> {
  const cred = await createUserWithEmailAndPassword(getAuth(), email.trim(), pw);
  return cred.user;
}

/** Firebase sign-out only. App code should call signOut() from @/lib/session (hooks, cache wipe). */
export function signOutRaw(): Promise<void> {
  return signOut(getAuth());
}

export async function updateDisplayName(name: string): Promise<void> {
  await updateProfile(requireUser(), { displayName: name.trim() });
}

/** Sends the verification email (no continue URL). */
export async function sendVerification(): Promise<void> {
  await sendEmailVerification(requireUser());
}

export function sendPasswordReset(email: string): Promise<void> {
  return sendPasswordResetEmail(getAuth(), email.trim());
}

/** Re-authenticates the current user with their password (required before account deletion). */
export async function reauthenticate(password: string): Promise<void> {
  const u = requireUser();
  if (!u.email) throw new AppError('auth/missing-email', 'Enter your email address.');
  const cred = EmailAuthProvider.credential(u.email, password);
  await reauthenticateWithCredential(u, cred);
}

/** Reloads the user record (e.g. after email verification) and returns the fresh user. */
export async function reloadUser(): Promise<User | null> {
  const u = currentUser();
  if (u) await reload(u);
  return currentUser();
}

/** ID token claims; `force` refreshes from the server (picks up new custom claims). Null when signed out. */
export async function getIdTokenResult(force = false): Promise<IdTokenResult | null> {
  const u = currentUser();
  if (!u) return null;
  return fbGetIdTokenResult(u, force);
}
