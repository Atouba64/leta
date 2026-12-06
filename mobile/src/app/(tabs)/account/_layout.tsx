import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function AccountLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: 'Account' }} />
      <Stack.Screen name="profile" options={{ title: 'Profile' }} />
      <Stack.Screen name="plan" options={{ title: 'Plan' }} />
      <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
      <Stack.Screen name="appearance" options={{ title: 'Appearance' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      <Stack.Screen name="toolkit" options={{ title: 'Toolkit & readiness' }} />
      <Stack.Screen name="about" options={{ title: 'About' }} />
      <Stack.Screen name="support/index" options={{ title: 'Support' }} />
      <Stack.Screen name="support/new" options={{ title: 'Support' }} />
      <Stack.Screen name="support/[ticketId]" options={{ title: 'Support' }} />
    </Stack>
  );
}
