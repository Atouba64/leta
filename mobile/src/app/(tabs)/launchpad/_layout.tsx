import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function LaunchpadLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: 'Launchpad' }} />
      <Stack.Screen name="readiness" options={{ title: 'Readiness & onboarding' }} />
      <Stack.Screen name="[sourceId]" options={{ title: 'Launchpad' }} />
    </Stack>
  );
}
