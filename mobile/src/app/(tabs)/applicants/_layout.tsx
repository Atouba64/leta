import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';
import { AuthGate } from '@/lib/session';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function ApplicantsLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <AuthGate role="customer">
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="index" options={{ title: 'Applicants' }} />
        <Stack.Screen name="[applicationId]" options={{ title: 'Applicant' }} />
      </Stack>
    </AuthGate>
  );
}
