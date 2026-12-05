/**
 * App constants and the remote config (`config/mobile`, public read, written by an Admin script).
 *
 * MobileConfigProvider reads config/mobile once at launch (getDoc), caches it in kv `leta:config:mobile`
 * for 6 h, and falls back to the cache (or defaults) when offline or on permission-denied.
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { db, doc, getDoc } from './firebase';
import { kv } from './storage';
import { APP_BUILD } from './env';

export { APP_BUILD, APP_VARIANT, APP_VERSION, FIREBASE_TARGET } from './env';
export type { AppVariant, FirebaseTarget } from './env';

export const SUPPORT_EMAIL = 'support@leta.repair';
export const TERMS_VERSION = '2026-12';
export const DEFAULT_ANDROID_STORE_URL = 'https://play.google.com/store/apps/details?id=repair.leta.app';

/** Nav-free legal/help pages (never link to pages with the site's Pricing nav). */
export const LEGAL_URLS = {
  privacy: 'https://leta.repair/app-legal/privacy.html',
  terms: 'https://leta.repair/app-legal/terms.html',
  help: 'https://leta.repair/app-legal/help.html',
  deleteAccount: 'https://leta.repair/delete-account.html',
  sources: 'https://leta.repair/app-legal/help.html#sources',
  staffConsole: 'https://leta.repair/staff/',
  web: 'https://leta.repair/',
} as const;

export interface PlatformConfig {
  minBuild?: number;
  latestBuild?: number;
  storeUrl?: string;
}

export interface MobileConfig {
  android?: PlatformConfig;
  ios?: PlatformConfig;
  maintenance?: { active?: boolean; message?: string | null };
  /** Remote flag values; see src/lib/flags.tsx (only `built` flags can be turned on). */
  features?: Partial<Record<string, boolean>>;
  supportUrl?: string;
  deleteAccountUrl?: string;
  updatedAt?: string | null;
}

export interface MobileConfigValue {
  config: MobileConfig | null;
  updateRequired: boolean;
  updateAvailable: boolean;
  maintenance: { active: boolean; message: string | null };
}

export const CONFIG_CACHE_KEY = 'leta:config:mobile';
export const CONFIG_TTL_MS = 6 * 60 * 60 * 1000;

type Cached = { at: number; data: MobileConfig };

/** Pure: derives update/maintenance state for the given build and platform. */
export function deriveMobileConfig(
  config: MobileConfig | null,
  build: number = APP_BUILD,
  platform: 'android' | 'ios' = Platform.OS === 'ios' ? 'ios' : 'android'
): MobileConfigValue {
  const p = config?.[platform];
  const min = Number(p?.minBuild ?? 0);
  const latest = Number(p?.latestBuild ?? 0);
  return {
    config,
    updateRequired: build > 0 && Number.isFinite(min) && min > build,
    updateAvailable: build > 0 && Number.isFinite(latest) && latest > build,
    maintenance: {
      active: config?.maintenance?.active === true,
      message: typeof config?.maintenance?.message === 'string' ? config.maintenance.message : null,
    },
  };
}

function sanitize(raw: unknown): MobileConfig {
  const d = (raw ?? {}) as Record<string, unknown>;
  const out: MobileConfig = {};
  for (const key of ['android', 'ios'] as const) {
    const p = d[key] as Record<string, unknown> | undefined;
    if (p && typeof p === 'object') {
      out[key] = {
        minBuild: typeof p.minBuild === 'number' ? p.minBuild : undefined,
        latestBuild: typeof p.latestBuild === 'number' ? p.latestBuild : undefined,
        storeUrl: typeof p.storeUrl === 'string' ? p.storeUrl : undefined,
      };
    }
  }
  const m = d.maintenance as Record<string, unknown> | undefined;
  if (m && typeof m === 'object') {
    out.maintenance = { active: m.active === true, message: typeof m.message === 'string' ? m.message : null };
  }
  const f = d.features as Record<string, unknown> | undefined;
  if (f && typeof f === 'object') {
    out.features = Object.fromEntries(Object.entries(f).filter(([, v]) => typeof v === 'boolean')) as Record<
      string,
      boolean
    >;
  }
  if (typeof d.supportUrl === 'string') out.supportUrl = d.supportUrl;
  if (typeof d.deleteAccountUrl === 'string') out.deleteAccountUrl = d.deleteAccountUrl;
  return out;
}

/** Loads config/mobile: fresh cache → server → stale cache → null. Never throws. */
export async function loadMobileConfig(now: number = Date.now()): Promise<MobileConfig | null> {
  let cached: Cached | null = null;
  try {
    cached = await kv.getJSON<Cached | null>(CONFIG_CACHE_KEY, null);
  } catch {
    cached = null;
  }
  if (cached && now - cached.at < CONFIG_TTL_MS) return cached.data;
  try {
    const snap = await getDoc(doc(db, 'config', 'mobile'));
    if (snap.exists()) {
      const data = sanitize(snap.data());
      await kv.setJSON(CONFIG_CACHE_KEY, { at: now, data } satisfies Cached).catch(() => undefined);
      return data;
    }
    return cached?.data ?? null;
  } catch {
    // permission-denied (rule not deployed yet), offline, ... → cache or defaults.
    return cached?.data ?? null;
  }
}

const MobileConfigContext = createContext<MobileConfigValue>(deriveMobileConfig(null));

/** Provides useMobileConfig(). Pass `value` (tests) to skip Firestore entirely. */
export function MobileConfigProvider({
  children,
  value,
}: {
  children: ReactNode;
  value?: Partial<MobileConfig> | null;
}) {
  const [config, setConfig] = useState<MobileConfig | null>(value ?? null);
  const injected = value !== undefined;
  useEffect(() => {
    if (injected) return;
    let alive = true;
    void loadMobileConfig().then((c) => {
      if (alive) setConfig(c);
    });
    return () => {
      alive = false;
    };
  }, [injected]);
  const effective = injected ? (value ?? null) : config;
  const derived = useMemo(() => deriveMobileConfig(effective), [effective]);
  return <MobileConfigContext.Provider value={derived}>{children}</MobileConfigContext.Provider>;
}

export function useMobileConfig(): MobileConfigValue {
  return useContext(MobileConfigContext);
}
