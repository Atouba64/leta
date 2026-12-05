import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';
import { AuthGate } from '@/lib/session';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function WorkLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <AuthGate role="field_tech">
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="index" options={{ title: 'My work' }} />
        <Stack.Screen name="tracker/index" options={{ title: 'Tracker' }} />
        <Stack.Screen name="tracker/[itemId]" options={{ title: 'Tracker' }} />
        <Stack.Screen name="applications/index" options={{ title: 'Applications' }} />
        <Stack.Screen name="applications/[applicationId]" options={{ title: 'Application' }} />
        <Stack.Screen name="saved" options={{ title: 'Saved jobs' }} />
      </Stack>
    </AuthGate>
  );
}
