/**
 * Shared pieces for the per-tab Stacks: the inbox bell (signed-in only) and themed header options.
 */
import { useRouter } from 'expo-router';
import { useMemo } from 'react';

import { useUnreadCount } from '@/data/notifications';
import { routes } from '@/lib/routes';
import { useSession } from '@/lib/session';
import { useTheme } from '@/theme';
import { IconButton } from '@/ui';

export function InboxBell() {
  const session = useSession();
  const unread = useUnreadCount();
  const router = useRouter();
  if (session.status !== 'signedIn') return null;
  return (
    <IconButton
      icon="bell"
      badge={unread}
      accessibilityLabel={unread > 0 ? `Inbox, ${unread} unread` : 'Inbox'}
      onPress={() => router.push(routes.inbox())}
      testID="inbox-bell"
    />
  );
}

/** screenOptions for a tab's Stack: themed header + inbox bell on the right. */
export function useTabStackOptions() {
  const { colors, type } = useTheme();
  return useMemo(
    () => ({
      headerStyle: { backgroundColor: colors.surface },
      headerTintColor: colors.text,
      headerTitleStyle: { fontFamily: type.h3.fontFamily, fontSize: type.h3.fontSize, color: colors.text },
      headerShadowVisible: false,
      contentStyle: { backgroundColor: colors.bg },
      headerBackButtonDisplayMode: 'minimal' as const,
      headerRight: () => <InboxBell />,
    }),
    [colors, type]
  );
}
