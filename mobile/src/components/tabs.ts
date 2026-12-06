/** Tab metadata and role visibility (ARCHITECTURE.md §5). Used by src/app/(tabs)/_layout.tsx. */
import type { IconName } from '@/ui';

export type TabName = 'jobs' | 'work' | 'launchpad' | 'calculator' | 'client' | 'applicants' | 'account';

export const TAB_ORDER: readonly TabName[] = ['jobs', 'work', 'launchpad', 'calculator', 'client', 'applicants', 'account'];

export const TAB_META: Record<TabName, { title: string; icon: IconName }> = {
  jobs: { title: 'Jobs', icon: 'briefcase' },
  work: { title: 'My work', icon: 'clipboard' },
  launchpad: { title: 'Launchpad', icon: 'compass' },
  calculator: { title: 'Calculator', icon: 'calculator' },
  client: { title: 'My jobs', icon: 'briefcase' },
  applicants: { title: 'Applicants', icon: 'users' },
  account: { title: 'Account', icon: 'user' },
};

/** Tabs shown for a (supported) role; null = guest, unknown or unsupported role. */
export function visibleTabs(role: string | null): ReadonlySet<TabName> {
  if (role === 'customer') return new Set<TabName>(['client', 'applicants', 'launchpad', 'account']);
  if (role === 'field_tech') return new Set<TabName>(['jobs', 'work', 'launchpad', 'calculator', 'account']);
  return new Set<TabName>(['jobs', 'launchpad', 'calculator', 'account']);
}
