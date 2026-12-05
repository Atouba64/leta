/**
 * Design tokens, copied from website/assets/css/leta.css (light :root and the dark block).
 * The design-system unit verifies contrast and extends these; names are frozen.
 */
import type { TextStyle, ViewStyle } from 'react-native';

export type Scheme = 'light' | 'dark';

export interface Palette {
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  overlay: string;
  text: string;
  textSoft: string;
  textMuted: string;
  textInverse: string;
  border: string;
  borderStrong: string;
  borderInput: string;
  accent: string;
  accentHover: string;
  accentText: string;
  accentSurface: string;
  accentSurfaceStrong: string;
  accentBorder: string;
  primary: string;
  primaryHover: string;
  primaryActive: string;
  onPrimary: string;
  success: string;
  successSurface: string;
  successBorder: string;
  warning: string;
  warningSurface: string;
  warningBorder: string;
  danger: string;
  dangerSolid: string;
  dangerSolidHover: string;
  dangerSurface: string;
  dangerBorder: string;
  info: string;
  infoSurface: string;
  infoBorder: string;
  focus: string;
}

export const palettes: Record<Scheme, Palette> = {
  light: {
    bg: '#f5f7fb',
    surface: '#ffffff',
    surface2: '#eef3f9',
    surface3: '#e6edf7',
    overlay: 'rgba(15, 23, 42, 0.5)',
    text: '#0f172a',
    textSoft: '#475569',
    textMuted: '#5b6b80',
    textInverse: '#ffffff',
    border: '#e2e8f0',
    borderStrong: '#cbd5e1',
    borderInput: '#8794a8',
    accent: '#2563eb',
    accentHover: '#1d4ed8',
    accentText: '#1d4ed8',
    accentSurface: '#eff6ff',
    accentSurfaceStrong: '#dbeafe',
    accentBorder: '#bfdbfe',
    primary: '#2563eb',
    primaryHover: '#1d4ed8',
    primaryActive: '#1e40af',
    onPrimary: '#ffffff',
    success: '#15803d',
    successSurface: '#f0fdf4',
    successBorder: '#bbf7d0',
    warning: '#92400e',
    warningSurface: '#fffbeb',
    warningBorder: '#fde68a',
    danger: '#b91c1c',
    dangerSolid: '#dc2626',
    dangerSolidHover: '#b91c1c',
    dangerSurface: '#fef2f2',
    dangerBorder: '#fecaca',
    info: '#0369a1',
    infoSurface: '#f0f9ff',
    infoBorder: '#bae6fd',
    focus: '#2563eb',
  },
  dark: {
    bg: '#0b1020',
    surface: '#121a2e',
    surface2: '#0e1528',
    surface3: '#1b2642',
    overlay: 'rgba(2, 6, 23, 0.66)',
    text: '#f1f5f9',
    textSoft: '#cbd5e1',
    textMuted: '#9aa8bc',
    textInverse: '#0b1020',
    border: '#233049',
    borderStrong: '#31405f',
    borderInput: '#64748b',
    accent: '#60a5fa',
    accentHover: '#93c5fd',
    accentText: '#93c5fd',
    accentSurface: 'rgba(37, 99, 235, 0.16)',
    accentSurfaceStrong: 'rgba(59, 130, 246, 0.26)',
    accentBorder: 'rgba(96, 165, 250, 0.38)',
    primary: '#2563eb',
    primaryHover: '#1d4ed8',
    primaryActive: '#1e40af',
    onPrimary: '#ffffff',
    success: '#4ade80',
    successSurface: 'rgba(34, 197, 94, 0.12)',
    successBorder: 'rgba(74, 222, 128, 0.3)',
    warning: '#fbbf24',
    warningSurface: 'rgba(245, 158, 11, 0.12)',
    warningBorder: 'rgba(251, 191, 36, 0.3)',
    danger: '#f87171',
    dangerSolid: '#dc2626',
    dangerSolidHover: '#b91c1c',
    dangerSurface: 'rgba(239, 68, 68, 0.12)',
    dangerBorder: 'rgba(248, 113, 113, 0.32)',
    info: '#38bdf8',
    infoSurface: 'rgba(14, 165, 233, 0.12)',
    infoBorder: 'rgba(56, 189, 248, 0.3)',
    focus: '#60a5fa',
  },
};

export const fonts = {
  regular: 'PlusJakartaSans-Regular',
  medium: 'PlusJakartaSans-Medium',
  semiBold: 'PlusJakartaSans-SemiBold',
  bold: 'PlusJakartaSans-Bold',
  extraBold: 'PlusJakartaSans-ExtraBold',
} as const;

export type TypeVariant = 'display' | 'h1' | 'h2' | 'h3' | 'body' | 'bodySmall' | 'caption' | 'label';

/** Mobile type scale. On Android the weight comes from the family name, never fontWeight. */
export const type: Record<TypeVariant, TextStyle> = {
  display: { fontFamily: fonts.extraBold, fontSize: 30, lineHeight: 36 },
  h1: { fontFamily: fonts.extraBold, fontSize: 24, lineHeight: 30 },
  h2: { fontFamily: fonts.bold, fontSize: 20, lineHeight: 26 },
  h3: { fontFamily: fonts.bold, fontSize: 17, lineHeight: 22 },
  body: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 24 },
  bodySmall: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16 },
  label: { fontFamily: fonts.semiBold, fontSize: 13, lineHeight: 18 },
};

/** 4 pt grid: space[0]=4 … space[8]=48. Named aliases for readability. */
export const space = Object.assign([4, 8, 12, 16, 20, 24, 32, 40, 48] as const, {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
  huge: 48,
});

export const radius = { xs: 6, sm: 10, md: 14, lg: 20, xl: 28, pill: 999 } as const;

export type ElevationLevel = 'xs' | 'sm' | 'md' | 'lg';
export const elevation: Record<ElevationLevel, ViewStyle> = {
  xs: { elevation: 1, shadowColor: '#0f172a', shadowOpacity: 0.06, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
  sm: { elevation: 2, shadowColor: '#0f172a', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  md: { elevation: 4, shadowColor: '#0f172a', shadowOpacity: 0.12, shadowRadius: 24, shadowOffset: { width: 0, height: 8 } },
  lg: { elevation: 8, shadowColor: '#0f172a', shadowOpacity: 0.2, shadowRadius: 44, shadowOffset: { width: 0, height: 18 } },
};

export const motion = { fast: 120, base: 200, slow: 360 } as const;
export type Motion = { fast: number; base: number; slow: number };

export type CategoryGroup = 'leta' | 'marketplaces' | 'staffing' | 'government';
export interface CategoryColor {
  text: string;
  bg: string;
  border: string;
  dot: string;
}

export const categoryColors: Record<Scheme, Record<CategoryGroup, CategoryColor>> = {
  light: {
    leta: { text: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe', dot: '#2563eb' },
    marketplaces: { text: '#0f766e', bg: '#f0fdfa', border: '#99f6e4', dot: '#0d9488' },
    staffing: { text: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe', dot: '#7c3aed' },
    government: { text: '#92400e', bg: '#fffbeb', border: '#fde68a', dot: '#b45309' },
  },
  dark: {
    leta: { text: '#93c5fd', bg: 'rgba(37, 99, 235, 0.18)', border: 'rgba(96, 165, 250, 0.38)', dot: '#60a5fa' },
    marketplaces: { text: '#5eead4', bg: 'rgba(13, 148, 136, 0.18)', border: 'rgba(45, 212, 191, 0.34)', dot: '#2dd4bf' },
    staffing: { text: '#c4b5fd', bg: 'rgba(124, 58, 237, 0.2)', border: 'rgba(167, 139, 250, 0.36)', dot: '#a78bfa' },
    government: { text: '#fcd34d', bg: 'rgba(180, 83, 9, 0.2)', border: 'rgba(251, 191, 36, 0.34)', dot: '#fbbf24' },
  },
};
