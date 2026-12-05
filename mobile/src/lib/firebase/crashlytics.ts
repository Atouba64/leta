/**
 * Thin Crashlytics wrapper for src/lib/crash.ts (keeps @react-native-firebase imports inside lib/firebase).
 * Every call is best-effort and never throws.
 */
import {
  getCrashlytics,
  log as fbLog,
  recordError as fbRecordError,
  setCrashlyticsCollectionEnabled,
  setUserId,
} from '@react-native-firebase/crashlytics';

function safe(fn: () => unknown) {
  try {
    const r = fn();
    if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(() => undefined);
  } catch {
    // Crash reporting must never crash the app.
  }
}

export const crashlytics = {
  setCollectionEnabled(enabled: boolean) {
    safe(() => setCrashlyticsCollectionEnabled(getCrashlytics(), enabled));
  },
  recordError(error: Error, name?: string) {
    safe(() => fbRecordError(getCrashlytics(), error, name));
  },
  log(message: string) {
    safe(() => fbLog(getCrashlytics(), message));
  },
  setUserId(uid: string) {
    safe(() => setUserId(getCrashlytics(), uid));
  },
};
