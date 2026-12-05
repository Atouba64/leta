/**
 * Build-time constants (no imports from the rest of src/lib, so anything may depend on this module).
 * Re-exported by `@/lib/config`; prefer importing them from there.
 */
import * as Application from 'expo-application';
import Constants from 'expo-constants';

type Extra = { variant?: string; firebaseTarget?: string; versionCode?: number };
const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

export type AppVariant = 'development' | 'production';
export type FirebaseTarget = 'emulator' | 'production';

/** 'production' only in store builds (package repair.leta.app). */
export const APP_VARIANT: AppVariant = extra.variant === 'production' ? 'production' : 'development';

/** Where Firebase traffic goes. Inlined from EXPO_PUBLIC_FIREBASE_TARGET at build time. */
export const FIREBASE_TARGET: FirebaseTarget =
  (process.env.EXPO_PUBLIC_FIREBASE_TARGET ?? extra.firebaseTarget) === 'production'
    ? 'production'
    : (process.env.EXPO_PUBLIC_FIREBASE_TARGET ?? extra.firebaseTarget) === 'emulator'
      ? 'emulator'
      : APP_VARIANT === 'production'
        ? 'production'
        : 'emulator';

/** e.g. "1.0.0" (native versionName / CFBundleShortVersionString). */
export const APP_VERSION: string = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '0.0.0';

/** Native build number (Android versionCode, iOS CFBundleVersion); same integer on both platforms. */
export const APP_BUILD: number = (() => {
  const n = Number(Application.nativeBuildVersion);
  if (Number.isFinite(n) && n > 0) return n;
  return typeof extra.versionCode === 'number' ? extra.versionCode : 0;
})();
