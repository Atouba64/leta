import { useRouter } from 'expo-router';
import { View } from 'react-native';

import { useJobsFeed, useSavedJobs } from '@/data';
import { JobCard } from '@/features/jobs/public';
import { relativeTime, routes } from '@/lib';
import { useTheme } from '@/theme';
import { Button, Card, EmptyState, Screen, Skeleton, Text } from '@/ui';

export function SavedJobsScreen() {
  const saved = useSavedJobs();
  const feed = useJobsFeed();
  const router = useRouter();
  const { space } = useTheme();

  return (
    <Screen testID="saved-jobs-screen">
      <View style={{ gap: space.md }}>
        {saved.loading ? (
          <Skeleton lines={4} />
        ) : saved.items.length === 0 ? (
          <EmptyState
            icon="bookmark"
            title="No saved jobs yet"
            body="Tap the bookmark icon on any gig to keep it handy offline or compare pay rates."
            action={{ label: 'Browse 1099 gigs', onPress: () => router.push(routes.jobs()) }}
          />
        ) : (
          saved.items.map((item) => {
            const live = feed.jobs.find((j) => j.id === item.jobId);
            if (live) {
              return (
                <JobCard
                  key={item.id}
                  job={live}
                  onPress={() => router.push(routes.job(live.id))}
                  testID={`saved-job-${live.id}`}
                />
              );
            }
            return (
              <Card key={item.id} testID={`saved-archived-${item.id}`}>
                <View style={{ gap: space.xs }}>
                  <Text variant="h3">{item.title || 'Saved listing'}</Text>
                  <Text variant="bodySmall" tone="soft">
                    {item.sourceName || 'External'} · Saved {relativeTime(item.savedAt)} (listing no longer open)
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                    <Button
                      title="Find similar"
                      size="sm"
                      variant="secondary"
                      icon="search"
                      onPress={() => router.push(routes.jobs({ q: item.title }))}
                    />
                    <Button title="Remove" size="sm" variant="ghost" onPress={() => void saved.remove(item.id)} />
                  </View>
                </View>
              </Card>
            );
          })
        )}
      </View>
    </Screen>
  );
}
