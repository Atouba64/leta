import * as SystemUI from 'expo-system-ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, useColorScheme } from 'react-native';

import { kv } from '@/lib/storage';

import {
  categoryColors,
  elevation,
  motion,
  palettes,
  radius,
  space,
  type,
  type CategoryColor,
  type CategoryGroup,
  type ElevationLevel,
  type Motion,
  type Palette,
  type Scheme,
  type TypeVariant,
} from './tokens';

export type ThemePreference = 'system' | 'light' | 'dark';
export const THEME_PREF_KEY = 'leta:theme';

export interface Theme {
  scheme: Scheme;
  colors: Palette;
  type: Record<TypeVariant, import('react-native').TextStyle>;
  space: typeof space;
  radius: typeof radius;
  elevation: Record<ElevationLevel, import('react-native').ViewStyle>;
  motion: Motion;
  categoryColors: Record<CategoryGroup, CategoryColor>;
}

export function buildTheme(scheme: Scheme, reduceMotion = false): Theme {
  return {
    scheme,
    colors: palettes[scheme],
    type,
    space,
    radius,
    elevation,
    motion: reduceMotion ? { fast: 0, base: 0, slow: 0 } : { ...motion },
    categoryColors: categoryColors[scheme],
  };
}

type PrefValue = [ThemePreference, (p: ThemePreference) => void];

const ThemeContext = createContext<Theme>(buildTheme('light'));
const PrefContext = createContext<PrefValue>(['system', () => undefined]);

function readPref(): ThemePreference {
  try {
    const v = kv.getStringSync(THEME_PREF_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** `scheme` (tests) pins the color scheme. */
export function ThemeProvider({ children, scheme: forced }: { children: ReactNode; scheme?: Scheme }) {
  const system = useColorScheme();
  const [pref, setPrefState] = useState<ThemePreference>(() => (forced ? 'system' : readPref()));
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((v) => alive && setReduceMotion(!!v))
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setReduceMotion(!!v));
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);

  const setPref = useCallback((p: ThemePreference) => {
    setPrefState(p);
    kv.setString(THEME_PREF_KEY, p).catch(() => undefined);
  }, []);

  const scheme: Scheme = forced ?? (pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref);
  const theme = useMemo(() => buildTheme(scheme, reduceMotion), [scheme, reduceMotion]);
  const prefValue = useMemo<PrefValue>(() => [pref, setPref], [pref, setPref]);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync?.(theme.colors.bg)?.catch(() => undefined);
  }, [theme.colors.bg]);

  return (
    <PrefContext.Provider value={prefValue}>
      <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
    </PrefContext.Provider>
  );
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

/** [preference, setPreference]; stored in kv `leta:theme`. */
export function useThemePreference(): PrefValue {
  return useContext(PrefContext);
}
