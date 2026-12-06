import { skillLabel } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { APPLICATION_STATUS_LABELS, updateApplication, useApplicationDoc, useClientApplications } from '@/data';
import { callPhone, formatMoney, mailTo, relativeTime, routes } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Badge, Button, Callout, Card, Chip, confirm, EmptyState, ErrorState, KeyValueRow, Screen, showToast, Skeleton, Text } from '@/ui';

const APPLICANT_FILTERS = [
  { id: 'active', label: 'Active' },
  { id: 'submitted', label: 'New' },
  { id: 'shortlisted', label: 'Shortlisted' },
  { id: 'hired', label: 'Hired' },
  { id: 'declined', label: 'Declined' },
  { id: 'all', label: 'All' },
];

export function ClientApplicantsScreen() {
  const { jobId: jobIdParam, filter: filterParam } = useLocalSearchParams<{ jobId?: string; filter?: string }>();
  const jobId = Array.isArray(jobIdParam) ? jobIdParam[0] : jobIdParam;
  const [filter, setFilter] = useState(Array.isArray(filterParam) ? (filterParam[0] ?? 'active') : (filterParam ?? 'active'));
  const apps = useClientApplications(jobId);
  const router = useRouter();
  const { space } = useTheme();

  const filtered = useMemo(() => {
    if (filter === 'active') return apps.data.filter((a) => ['submitted', 'shortlisted', 'hired'].includes(a.status));
    if (filter === 'all') return apps.data;
    return apps.data.filter((a) => a.status === filter);
  }, [apps.data, filter]);

  return (
    <Screen testID="client-applicants-screen">
      <View style={{ gap: space.md }}>
        {jobId ? (
          <Button
            title="Showing applicants for one job · Show all"
            variant="ghost"
            size="sm"
            onPress={() => router.replace(routes.applicants())}
          />
        ) : null}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {APPLICANT_FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} />
          ))}
        </ScrollView>

        {apps.loading && !apps.data.length ? (
          <Skeleton lines={4} />
        ) : apps.error && !apps.data.length ? (
          <ErrorState message={friendlyError(apps.error)} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="users"
            title={apps.data.length ? 'No applicants match this filter' : 'No applicants yet'}
            body="When verified or signed-up technicians apply to your posted work orders, they appear here."
          />
        ) : (
          filtered.map((app) => (
            <Card key={app.id} onPress={() => router.push(routes.applicant(app.id))} testID={`applicant-card-${app.id}`}>
              <View style={{ gap: space.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Text variant="h3" style={{ flex: 1 }}>
                    {app.techName}
                  </Text>
                  <Badge
                    label={APPLICATION_STATUS_LABELS[app.status]}
                    tone={app.status === 'hired' ? 'success' : app.status === 'shortlisted' ? 'accent' : app.status === 'declined' ? 'danger' : 'neutral'}
                  />
                </View>
                <Text variant="bodySmall" tone="soft">
                  {app.jobTitle} · {app.rate != null ? formatMoney(app.rate) : 'Posted rate'} · {relativeTime(app.createdAt)}
                </Text>
                <View style={styles.chipWrap}>
                  {app.techVerified ? <Badge label="Leta Verified" tone="success" /> : null}
                  {app.techSkills.slice(0, 3).map((sk) => (
                    <Badge key={sk} label={skillLabel(sk)} />
                  ))}
                </View>
              </View>
            </Card>
          ))
        )}
      </View>
    </Screen>
  );
}

export function ClientApplicantDetailScreen() {
  const { applicationId } = useLocalSearchParams<{ applicationId: string }>();
  const id = Array.isArray(applicationId) ? applicationId[0] : applicationId;
  const docState = useApplicationDoc(id);
  const router = useRouter();
  const { space } = useTheme();
  const [busy, setBusy] = useState(false);

  if (docState.loading) {
    return (
      <Screen testID="applicant-detail-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (docState.error) {
    return (
      <Screen testID="applicant-detail-error">
        <ErrorState message={friendlyError(docState.error)} />
      </Screen>
    );
  }

  const app = docState.data;
  if (!app) {
    return (
      <Screen testID="applicant-detail-missing">
        <EmptyState
          icon="users"
          title="Applicant not found"
          action={{ label: 'Back to applicants', onPress: () => router.replace(routes.applicants()) }}
        />
      </Screen>
    );
  }

  const techContact = app.contact?.tech;

  const transition = async (status: 'shortlisted' | 'hired' | 'declined') => {
    if (status !== 'shortlisted') {
      const ok = await confirm({
        title: status === 'hired' ? `Hire ${app.techName}?` : `Decline ${app.techName}?`,
        message:
          status === 'hired'
            ? 'Hiring shares phone and email contact details with both sides and marks the applicant hired.'
            : 'The technician will be notified.',
        confirmLabel: status === 'hired' ? 'Hire' : 'Decline',
        destructive: status === 'declined',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await updateApplication({ applicationId: app.id, status });
      showToast({ message: `Marked ${APPLICATION_STATUS_LABELS[status]}`, tone: 'success' });
    } catch (e) {
      showToast({ message: friendlyError(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="applicant-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <View style={styles.chipWrap}>
            <Badge
              label={APPLICATION_STATUS_LABELS[app.status]}
              tone={app.status === 'hired' ? 'success' : app.status === 'shortlisted' ? 'accent' : app.status === 'declined' ? 'danger' : 'neutral'}
            />
            {app.techVerified ? <Badge label="Leta Verified" tone="success" /> : null}
          </View>
          <Text variant="h1">{app.techName}</Text>
          <Text variant="bodySmall" tone="soft">
            Applied for {app.jobTitle} · {[app.techCity, app.techState].filter(Boolean).join(', ') || 'Location listed in profile'}
          </Text>
        </View>

        {app.status === 'hired' && techContact ? (
          <Callout
            tone="success"
            title="Hired · Direct tech contact unlocked"
            body={`${techContact.phone || ''}${techContact.phone && techContact.email ? ' · ' : ''}${techContact.email || ''}`}
            action={
              <View style={styles.chipWrap}>
                {techContact.phone ? (
                  <Button title="Call tech" size="sm" icon="phone" onPress={() => void callPhone(techContact.phone)} />
                ) : null}
                {techContact.email ? (
                  <Button
                    title="Email tech"
                    size="sm"
                    variant="secondary"
                    icon="mail"
                    onPress={() => void mailTo(techContact.email, `Re: ${app.jobTitle}`)}
                  />
                ) : null}
              </View>
            }
          />
        ) : null}

        <Card>
          <KeyValueRow label="Proposed rate" value={app.rate != null ? formatMoney(app.rate) : 'Posted rate'} />
          <KeyValueRow label="Availability" value={app.availability || '—'} />
          <KeyValueRow label="Skills" value={app.techSkills.map(skillLabel).join(', ') || '—'} />
          <KeyValueRow label="Certifications" value={app.techCertifications.join(', ') || '—'} />
          {app.note ? <KeyValueRow label="Pitch / note" value={app.note} /> : null}
        </Card>

        {app.status === 'submitted' || app.status === 'shortlisted' ? (
          <View style={{ gap: space.xs }}>
            <Button title="Hire technician" loading={busy} fullWidth onPress={() => void transition('hired')} testID="applicant-hire" />
            {app.status === 'submitted' ? (
              <Button title="Shortlist" variant="secondary" loading={busy} fullWidth onPress={() => void transition('shortlisted')} testID="applicant-shortlist" />
            ) : null}
            <Button title="Decline" variant="danger" loading={busy} fullWidth onPress={() => void transition('declined')} testID="applicant-decline" />
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
