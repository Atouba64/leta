import { Stack } from 'expo-router';

import { useTabStackOptions } from '@/components/TabStack';

/** Deep links land on a detail screen with the tab's index underneath (so Back works). */
export const unstable_settings = { initialRouteName: 'index' };

export default function JobsLayout() {
  const screenOptions = useTabStackOptions();
  return (
    <Stack screenOptions={screenOptions}>
      <Stack.Screen name="index" options={{ title: 'Jobs' }} />
      <Stack.Screen name="filters" options={{ title: 'Filters', presentation: 'modal' }} />
      <Stack.Screen name="[id]/index" options={{ title: 'Job' }} />
      <Stack.Screen name="[id]/apply" options={{ title: 'Apply' }} />
      <Stack.Screen name="[id]/guided" options={{ title: 'Guided apply' }} />
      <Stack.Screen name="[id]/negotiate" options={{ title: 'Negotiate rate' }} />
      <Stack.Screen name="saved-searches/index" options={{ title: 'Saved searches' }} />
      <Stack.Screen name="saved-searches/[alertId]" options={{ title: 'Saved search' }} />
      <Stack.Screen name="saved" options={{ title: 'Saved jobs' }} />
      <Stack.Screen name="tracker/index" options={{ title: 'Application Tracker' }} />
      <Stack.Screen name="tracker/[itemId]" options={{ title: 'Tracker' }} />
    </Stack>
  );
}
