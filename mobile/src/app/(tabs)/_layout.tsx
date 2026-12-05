/**
 * Bottom tabs. Visibility by role (src/components/tabs.ts, ARCHITECTURE.md §5); hidden tabs use href: null.
 * The unread badge lives on the header bell, never on a tab.
 */
import { Tabs } from 'expo-router/js-tabs';

import { TAB_META, TAB_ORDER, visibleTabs } from '@/components/tabs';
import { useSession } from '@/lib/session';
import { useTheme } from '@/theme';
import { Icon } from '@/ui';

export default function TabsLayout() {
  const session = useSession();
  const { colors, type } = useTheme();
  const role = session.status === 'signedIn' && session.supported ? session.role : null;
  const visible = visibleTabs(role);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarLabelStyle: { fontFamily: type.caption.fontFamily, fontSize: 12 },
      }}
    >
      {TAB_ORDER.map((name) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title: TAB_META[name].title,
            href: visible.has(name) ? undefined : null,
            tabBarButtonTestID: `tab-${name}`,
            tabBarAccessibilityLabel: TAB_META[name].title,
            tabBarIcon: ({ color, size }) => (
              <Icon name={TAB_META[name].icon} color={typeof color === 'string' ? color : undefined} size={size} />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}
