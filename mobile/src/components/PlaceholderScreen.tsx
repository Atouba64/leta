/**
 * Temporary screen for routes a unit hasn't built yet. It must never ship: scripts/ci/check-no-placeholders.mjs
 * fails release builds while any route still renders it.
 *
 * On /jobs it also shows the live feed count and the session status (the scaffold's native gate looks for
 * "Feed: N jobs").
 */
import { usePathname } from 'expo-router';
import { View } from 'react-native';

import { useJobsFeed } from '@/data/jobsFeed';
import { useSession } from '@/lib/session';
import { useTheme } from '@/theme';
import { Screen, Text } from '@/ui';

export function PlaceholderScreen({ title }: { title: string }) {
  const pathname = usePathname();
  const isJobs = pathname === '/jobs' || pathname === '/';
  return (
    <Screen testID="placeholder-screen">
      <Text variant="h1">{title}</Text>
      <Text tone="muted">Not built yet</Text>
      {isJobs ? <GateInfo /> : null}
    </Screen>
  );
}

function GateInfo() {
  const feed = useJobsFeed();
  const session = useSession();
  const { space } = useTheme();
  const sessionLabel =
    session.status === 'signedIn' ? `signed in (${session.role ?? 'no role'})` : session.status === 'signedOut' ? 'signed out' : 'loading';
  const feedLabel =
    feed.status === 'loading'
      ? 'Feed: loading…'
      : feed.status === 'error'
        ? `Feed: error (${feed.error?.code ?? 'unknown'})`
        : `Feed: ${feed.jobs.length} job${feed.jobs.length === 1 ? '' : 's'} (fromCache ${feed.fromCache ? 'yes' : 'no'})`;
  return (
    <View style={{ marginTop: space.md, gap: space.xs }}>
      <Text variant="h2" testID="gate-feed">
        {feedLabel}
      </Text>
      <Text testID="gate-session">Session: {sessionLabel}</Text>
      {feed.jobs.slice(0, 5).map((j) => (
        <Text key={j.id} variant="bodySmall" tone="soft">
          • {j.title}
        </Text>
      ))}
    </View>
  );
}
