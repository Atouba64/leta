import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';
import { AuthGate } from '@/lib/session';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function ClientLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <AuthGate role="customer">
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="index" options={{ title: 'My jobs' }} />
        <Stack.Screen name="new" options={{ title: 'Post job' }} />
        <Stack.Screen name="[jobId]" options={{ title: 'Job' }} />
        <Stack.Screen name="edit/[jobId]" options={{ title: 'Edit job' }} />
        <Stack.Screen name="import" options={{ title: 'Import' }} />
      </Stack>
    </AuthGate>
  );
}
