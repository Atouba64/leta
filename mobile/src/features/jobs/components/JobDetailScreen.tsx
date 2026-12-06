import { formatLocation, formatPay, getSource, JOB_KIND_LABELS, skillLabel } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import {
  APPLICATION_STATUS_LABELS,
  readSourceMeta,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_RAW,
  useSavedJobs,
  useTechApplications,
  useTracker,
  type Job,
} from '@/data';
import { callPhone, formatDate, openExternal, relativeTime, routes, shareJob, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Badge, Button, Callout, Card, Chip, EmptyState, KeyValueRow, Screen, Section, showToast, Skeleton, Text } from '@/ui';

import { useResolvedJob } from './useResolvedJob';

const KIND_LABELS: Record<string, string> = JOB_KIND_LABELS;

function applyModeLabel(mode: Job['applyMode']): string {
  switch (mode) {
    case 'leta':
      return 'Apply in Leta';
    case 'external_guided':
      return 'Guided apply';
    default:
      return 'Partner platform';
  }
}

export function JobDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const session = useSession();
  const savedJobs = useSavedJobs();
  const tracker = useTracker();
  const apps = useTechApplications();
  const { space } = useTheme();

  const { job, loading: loadingOne } = useResolvedJob(jobId);
  if (loadingOne) {
    return (
      <Screen testID="job-detail-loading">
        <View style={{ gap: space.md }}>
          <Skeleton lines={2} height={22} />
          <Skeleton lines={4} />
          <Skeleton lines={5} />
        </View>
      </Screen>
    );
  }

  if (!job) {
    return (
      <Screen testID="job-detail-missing">
        <EmptyState
          icon="briefcase"
          title="Opportunity unavailable"
          body="This listing may have been filled or closed."
          action={{ label: 'Browse open jobs', onPress: () => router.replace(routes.jobs()) }}
        />
      </Screen>
    );
  }

  const isSaved = savedJobs.isSaved(job.id);
  const isTech = session.status === 'signedIn' && session.role === 'field_tech';
  const trackerHref = (itemId: string) => (isTech ? routes.trackerItem(itemId) : routes.jobsTrackerItem(itemId));
  const isTechOrGuest = session.status !== 'signedIn' || session.role === 'field_tech';
  const myApp = session.status === 'signedIn' ? apps.data.find((a) => a.jobId === job.id && a.status !== 'withdrawn') : undefined;
  const existingTracked = tracker.items.find((t) => t.jobId === job.id);
  const srcRaw = getSource(job.sourceId);
  const srcMeta = srcRaw ? readSourceMeta(srcRaw) : null;

  const toggleSave = async () => {
    const res = await savedJobs.toggle(job);
    showToast({ message: res === 'saved' ? 'Saved for later' : 'Removed from saved', tone: 'success' });
  };

  const trackQuick = async () => {
    const res = await tracker.logJob({
      jobId: job.id,
      title: job.title,
      sourceId: job.sourceId,
      sourceName: job.sourceName || 'Leta',
      url: job.externalUrl,
      status: 'interested',
      notes: job.payText || formatPay(job.pay) || '',
    });
    if (res.ok) {
      showToast({
        message: 'Saved to your Application Tracker',
        tone: 'success',
        action: { label: 'Open', onPress: () => router.push(trackerHref(res.id)) },
      });
    } else if (res.reason === 'quota') {
      showToast({ message: 'Your tracker has reached its free limit. Remove an older item first.', tone: 'warning' });
    } else {
      showToast({ message: res.error ? friendlyError(res.error) : 'Could not save to tracker', tone: 'danger' });
    }
  };

  const renderPrimaryCta = () => {
    if (myApp) {
      return (
        <Button
          title={`Applied · ${APPLICATION_STATUS_LABELS[myApp.status]} (View)`}
          icon="check-circle"
          variant="secondary"
          fullWidth
          onPress={() => router.push(routes.application(myApp.id))}
          testID="job-view-application"
        />
      );
    }
    if (!isTechOrGuest) {
      return (
        <Callout
          tone="info"
          body="You’re signed in with a hiring account. Switch to a technician account to apply for gigs."
        />
      );
    }
    if (job.applyMode === 'leta') {
      return (
        <Button
          title="Apply in Leta"
          icon="zap"
          fullWidth
          onPress={() => router.push(routes.jobApply(job.id))}
          testID="job-apply-leta"
        />
      );
    }
    if (job.applyMode === 'external_guided') {
      return (
        <View style={{ gap: space.xs }}>
          <Button
            title="Start guided apply"
            icon="route"
            fullWidth
            onPress={() => router.push(routes.jobGuided(job.id))}
            testID="job-guided-apply"
          />
          {job.externalUrl ? (
            <Button
              title={`Open directly on ${job.sourceName || 'source'}`}
              icon="external"
              variant="secondary"
              fullWidth
              onPress={() => void openExternal(job.externalUrl)}
              testID="job-open-external"
            />
          ) : null}
        </View>
      );
    }
    return (
      <View style={{ gap: space.xs }}>
        {job.externalUrl ? (
          <Button
            title={`Open on ${job.sourceName || 'platform'}`}
            icon="external"
            fullWidth
            onPress={() => void openExternal(job.externalUrl)}
            testID="job-open-external"
          />
        ) : null}
        <Button
          title="Open Guided Apply checklist"
          icon="route"
          variant="secondary"
          fullWidth
          onPress={() => router.push(routes.jobGuided(job.id))}
          testID="job-guided-apply"
        />
      </View>
    );
  };

  return (
    <Screen footer={renderPrimaryCta()} testID="job-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <View style={styles.badgeRow}>
            <Badge label={applyModeLabel(job.applyMode)} tone={job.applyMode === 'leta' ? 'accent' : 'neutral'} />
            <Badge label={KIND_LABELS[job.kind] ?? job.kind} />
            {job.featured ? <Badge label="Featured" tone="info" /> : null}
          </View>
          <Text variant="h1">{job.title}</Text>
          <Text variant="bodySmall" tone="soft">
            {job.poster?.name || job.sourceName || 'Leta'} · Posted {relativeTime(job.postedAt)}
          </Text>
        </View>

        <Card>
          <KeyValueRow label="Pay" value={formatPay(job.pay) || job.payText || 'See listing'} />
          <KeyValueRow label="Location" value={formatLocation(job.location) || 'United States'} />
          {job.location?.zip ? <KeyValueRow label="ZIP" value={job.location.zip} /> : null}
          <KeyValueRow label="Work setup" value={job.workType} />
          {job.schedule?.estHours ? <KeyValueRow label="Est. hours" value={`${job.schedule.estHours} hrs`} /> : null}
          {job.schedule?.startDate ? <KeyValueRow label="Target start" value={formatDate(job.schedule.startDate)} /> : null}
          {job.expiresAt ? <KeyValueRow label="Closes" value={formatDate(job.expiresAt)} /> : null}
        </Card>

        <View style={styles.actionsRow}>
          <Button
            title={isSaved ? 'Saved' : 'Save'}
            icon={isSaved ? 'bookmark-filled' : 'bookmark'}
            variant="secondary"
            size="sm"
            onPress={() => void toggleSave()}
            testID="job-toggle-save"
          />
          <Button
            title="Check profit"
            icon="calculator"
            variant="secondary"
            size="sm"
            onPress={() => router.push(routes.calculator({ source: job.sourceId }))}
            testID="job-open-calc"
          />
          <Button
            title="Counter-offer"
            icon="trend"
            variant="secondary"
            size="sm"
            onPress={() => router.push(routes.jobNegotiate(job.id))}
            testID="job-open-negotiate"
          />
          <Button
            title={existingTracked ? 'Tracked' : 'Track'}
            icon="clipboard"
            variant="secondary"
            size="sm"
            onPress={() => (existingTracked ? router.push(trackerHref(existingTracked.id)) : void trackQuick())}
            testID="job-track"
          />
          {session.status === 'signedIn' && session.role === 'field_tech' ? (
            <Button
              title="Field Prep"
              icon="wrench"
              variant="secondary"
              size="sm"
              onPress={() =>
                router.push(
                  routes.workField(existingTracked?.id || job.id, {
                    title: job.title,
                    sourceName: job.sourceName || 'Leta',
                  })
                )
              }
              testID="job-open-field"
            />
          ) : null}
          <Button title="Share" icon="share" variant="secondary" size="sm" onPress={() => void shareJob(job)} testID="job-share" />
        </View>

        {job.skills.length > 0 ? (
          <Section title="Skills">
            <View style={styles.badgeRow}>
              {job.skills.map((sk) => (
                <Chip key={sk} label={skillLabel(sk)} onPress={() => router.push(routes.jobs({ skill: sk }))} />
              ))}
            </View>
          </Section>
        ) : null}

        {job.requirements.length > 0 ? (
          <Section title="Requirements">
            <Card>
              <View style={{ gap: space.xs }}>
                {job.requirements.map((req, idx) => (
                  <Text key={`${idx}-${req}`} variant="bodySmall">
                    • {req}
                  </Text>
                ))}
              </View>
            </Card>
          </Section>
        ) : null}

        {job.description || job.summary ? (
          <Section title="Scope & details">
            <Card>
              <Text variant="body">{job.description || job.summary}</Text>
            </Card>
          </Section>
        ) : null}

        {srcMeta?.feeNote ? (
          <Callout tone="neutral" title={`${job.sourceName || srcMeta.name} fee note`} body={srcMeta.feeNote} />
        ) : null}

        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="h3">Questions about this 1099 ticket?</Text>
            <Text variant="bodySmall" tone="soft">
              Call or text the Leta dispatch desk directly at {SUPPORT_PHONE_DISPLAY}.
            </Text>
            <Button
              title={`Call ${SUPPORT_PHONE_DISPLAY}`}
              icon="phone"
              variant="secondary"
              size="sm"
              onPress={() => void callPhone(SUPPORT_PHONE_RAW)}
            />
          </View>
        </Card>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
