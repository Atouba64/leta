import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';

import { useTheme } from '@/theme';

type FeatherName = ComponentProps<typeof Feather>['name'];
type MciName = ComponentProps<typeof MaterialCommunityIcons>['name'];
type Glyph = { set: 'feather'; name: FeatherName } | { set: 'mci'; name: MciName };

const f = (name: FeatherName): Glyph => ({ set: 'feather', name });
const m = (name: MciName): Glyph => ({ set: 'mci', name });

/** Leta icon names (website icon sprite names) → vector glyphs. Extend freely; never rename. */
const GLYPHS = {
  briefcase: f('briefcase'),
  clipboard: f('clipboard'),
  compass: f('compass'),
  calculator: m('calculator-variant'),
  users: f('users'),
  user: f('user'),
  search: f('search'),
  filter: f('filter'),
  bookmark: f('bookmark'),
  'bookmark-filled': m('bookmark'),
  share: f('share-2'),
  external: f('external-link'),
  bell: f('bell'),
  plus: f('plus'),
  minus: f('minus'),
  trash: f('trash-2'),
  edit: f('edit-2'),
  copy: f('copy'),
  check: f('check'),
  'check-circle': f('check-circle'),
  x: f('x'),
  'chevron-right': f('chevron-right'),
  'chevron-left': f('chevron-left'),
  'chevron-down': f('chevron-down'),
  'arrow-right': f('arrow-right'),
  'arrow-left': f('arrow-left'),
  info: f('info'),
  alert: f('alert-triangle'),
  'wifi-off': f('wifi-off'),
  clock: f('clock'),
  pin: f('map-pin'),
  dollar: f('dollar-sign'),
  calendar: f('calendar'),
  settings: f('settings'),
  mail: f('mail'),
  phone: f('phone'),
  message: f('message-square'),
  refresh: f('refresh-cw'),
  more: f('more-vertical'),
  flag: f('flag'),
  inbox: f('inbox'),
  eye: f('eye'),
  'eye-off': f('eye-off'),
  'log-out': f('log-out'),
  home: f('home'),
  list: f('list'),
  sliders: f('sliders'),
  star: f('star'),
  globe: f('globe'),
  link: f('link'),
  lock: f('lock'),
  shield: f('shield'),
  file: f('file-text'),
  zap: f('zap'),
  target: f('target'),
  menu: f('menu'),
  sun: f('sun'),
  moon: f('moon'),
  monitor: f('monitor'),
  upload: f('upload'),
  download: f('download'),
  layers: f('layers'),
  trend: f('trending-up'),
  wrench: f('tool'),
  headset: f('headphones'),
  building: m('office-building-outline'),
  landmark: m('bank-outline'),
  rocket: m('rocket-launch-outline'),
  sparkles: m('creation'),
  route: m('map-marker-path'),
  receipt: m('receipt'),
} satisfies Record<string, Glyph>;

export type IconName = keyof typeof GLYPHS;

export const ICON_NAMES = Object.keys(GLYPHS) as IconName[];

export interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
}

/** Decorative by default (hidden from accessibility); label the control that contains it. */
export function Icon({ name, size = 20, color }: IconProps) {
  const { colors } = useTheme();
  const g: Glyph = GLYPHS[name] ?? GLYPHS.info;
  const c = color ?? colors.text;
  const a11y = { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const };
  return g.set === 'feather' ? (
    <Feather name={g.name} size={size} color={c} {...a11y} />
  ) : (
    <MaterialCommunityIcons name={g.name} size={size} color={c} {...a11y} />
  );
}
