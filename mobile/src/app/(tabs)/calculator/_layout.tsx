import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function CalculatorLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: 'Calculator' }} />
      <Stack.Screen name="negotiate" options={{ title: 'Counter-offer builder' }} />
      <Stack.Screen name="rate-card" options={{ title: '1099 Rate Card' }} />
    </Stack>
  );
}
