/**
 * Job card (seed — the jobs unit owns and polishes it; keep the props stable).
 */
import { formatLocation, formatPay } from '@leta/core';
import { StyleSheet, View } from 'react-native';

import type { Job } from '@/data/models';
import { useSavedJobs } from '@/data/stores';
import { useTheme } from '@/theme';
import { Card, IconButton, Skeleton, Text } from '@/ui';

export interface JobCardProps {
  job: Job;
  onPress?: () => void;
  compact?: boolean;
  showSave?: boolean;
  testID?: string;
}

export function JobCard({ job, onPress, compact = false, showSave = true, testID }: JobCardProps) {
  const { space } = useTheme();
  const saved = useSavedJobs();
  const isSaved = saved.isSaved(job.id);
  const location = formatLocation(job.location);
  const pay = formatPay(job.pay);
  return (
    <Card onPress={onPress} accessibilityLabel={`${job.title}, ${job.sourceName}, ${location}, ${pay}`} testID={testID}>
      <View style={[styles.row, { gap: space.xs }]}>
        <View style={[styles.flex, { gap: 2 }]}>
          <Text variant="h3" numberOfLines={compact ? 1 : 2}>
            {job.title}
          </Text>
          <Text variant="bodySmall" tone="soft" numberOfLines={1}>
            {job.sourceName}
          </Text>
          <Text variant="bodySmall" tone="muted" numberOfLines={1}>
            {location}
          </Text>
          {!compact ? (
            <Text variant="label" tone="accent">
              {pay}
            </Text>
          ) : null}
        </View>
        {showSave ? (
          <IconButton
            icon={isSaved ? 'bookmark-filled' : 'bookmark'}
            accessibilityLabel={isSaved ? `Remove ${job.title} from saved jobs` : `Save ${job.title}`}
            onPress={() => void saved.toggle(job)}
            testID={testID ? `${testID}-save` : undefined}
          />
        ) : null}
      </View>
    </Card>
  );
}

export function JobCardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <Card>
      <Skeleton lines={compact ? 2 : 4} />
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  flex: { flex: 1 },
});
