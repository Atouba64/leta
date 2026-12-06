import { getSource } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { readSourceMeta } from '@/data';
import { NegotiationBuilder } from '@/features/calculator/public';
import { routes } from '@/lib';
import { useTheme } from '@/theme';
import { EmptyState, Screen, Skeleton, Text } from '@/ui';

import { useResolvedJob } from './useResolvedJob';

export function JobNegotiateScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const { space } = useTheme();
  const { job, loading } = useResolvedJob(jobId);

  if (loading) {
    return (
      <Screen testID="job-negotiate-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (!job) {
    return (
      <Screen testID="job-negotiate-missing">
        <EmptyState
          icon="trend"
          title="Job unavailable"
          action={{ label: 'Back to jobs', onPress: () => router.replace(routes.jobs()) }}
        />
      </Screen>
    );
  }

  const srcRaw = getSource(job.sourceId);
  const srcMeta = srcRaw ? readSourceMeta(srcRaw) : null;
  const payType = job.pay?.period === 'job' ? 'fixed' : 'hourly';

  return (
    <Screen testID="job-negotiate-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Negotiate Rate</Text>
          <Text tone="soft">Build a profitable counter-offer with trip fees, after-hours rates, and buyer scripts.</Text>
        </View>
        <NegotiationBuilder
          seed={{
            jobId: job.id,
            title: job.title,
            sourceId: job.sourceId,
            payType,
            amount: job.pay?.min ?? undefined,
            estHours: job.schedule?.estHours ?? 2,
            feePct: srcMeta?.providerFeePct ?? 10,
          }}
        />
      </View>
    </Screen>
  );
}
