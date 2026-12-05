/**
 * Crash reporting (Crashlytics). Collection is on only in production builds and only while the user's
 * preference (kv `leta:crash:enabled`, default on) isn't '0'. Crashlytics gets the uid only: never emails,
 * free text or job details.
 */
import { APP_VARIANT } from './env';
import { crashlytics } from './firebase/crashlytics';
import { kv } from './storage';

export const CRASH_PREF_KEY = 'leta:crash:enabled';

let collecting = false;

function prefEnabled(): boolean {
  try {
    return kv.getStringSync(CRASH_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Call once at startup (root layout). */
export function initCrash(): void {
  collecting = APP_VARIANT === 'production' && prefEnabled();
  crashlytics.setCollectionEnabled(collecting);
}

function asError(err: unknown): Error {
  if (err instanceof Error) return err;
  const e = new Error(typeof err === 'string' ? err : 'Non-Error thrown');
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string') e.name = code;
  return e;
}

/**
 * Records a non-fatal error. `context` is a short static label such as 'jobsFeed.refresh' — never user data.
 */
export function logError(err: unknown, context: string): void {
  if (__DEV__) console.warn(`[${context}]`, err);
  if (!collecting) return;
  crashlytics.log(context);
  crashlytics.recordError(asError(err), context);
}

export function setCrashUser(uid: string | null): void {
  crashlytics.setUserId(uid ?? '');
}

/** Settings toggle ("Share crash reports"). Takes effect immediately in production builds. */
export function setCrashReportingEnabled(enabled: boolean): void {
  try {
    kv.setStringSync(CRASH_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage failure; collection state below still follows the toggle for this session
  }
  collecting = APP_VARIANT === 'production' && enabled;
  crashlytics.setCollectionEnabled(collecting);
}

export function isCrashReportingEnabled(): boolean {
  return prefEnabled();
}
