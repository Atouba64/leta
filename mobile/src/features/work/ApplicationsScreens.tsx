import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { APPLICATION_STATUS_LABELS, updateApplication, useApplicationDoc, useTechApplications } from '@/data';
import { callPhone, formatMoney, mailTo, relativeTime, routes } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Badge, Button, Callout, Card, Chip, confirm, EmptyState, ErrorState, KeyValueRow, Screen, showToast, Skeleton, Text } from '@/ui';

const APP_FILTERS = [
  { id: 'active', label: 'Active' },
  { id: 'hired', label: 'Hired' },
  { id: 'closed', label: 'Closed' },
  { id: 'all', label: 'All' },
];

export function TechApplicationsScreen() {
  const { filter: initialFilter } = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState(Array.isArray(initialFilter) ? (initialFilter[0] ?? 'active') : (initialFilter ?? 'active'));
  const apps = useTechApplications();
  const router = useRouter();
  const { space } = useTheme();

  const filtered = useMemo(() => {
    if (filter === 'active') return apps.data.filter((a) => ['submitted', 'shortlisted', 'hired'].includes(a.status));
    if (filter === 'hired') return apps.data.filter((a) => a.status === 'hired');
    if (filter === 'closed') return apps.data.filter((a) => ['declined', 'withdrawn'].includes(a.status));
    return apps.data;
  }, [apps.data, filter]);

  return (
    <Screen testID="tech-apps-screen">
      <View style={{ gap: space.md }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {APP_FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} />
          ))}
        </ScrollView>

        {apps.loading && !apps.data.length ? (
          <Skeleton lines={4} />
        ) : apps.error && !apps.data.length ? (
          <ErrorState message={friendlyError(apps.error)} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="briefcase"
            title={apps.data.length ? 'No applications here' : 'No Leta applications yet'}
            body="Browse 1099 gigs marked Apply in Leta and submit your rate and availability."
            action={{ label: 'Find Leta gigs', onPress: () => router.push(routes.jobs({ apply: 'leta' })) }}
          />
        ) : (
          filtered.map((app) => (
            <Card key={app.id} onPress={() => router.push(routes.application(app.id))} testID={`app-card-${app.id}`}>
              <View style={{ gap: space.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <Text variant="h3" style={{ flex: 1 }}>
                    {app.jobTitle || 'Leta Gig'}
                  </Text>
                  <Badge
                    label={APPLICATION_STATUS_LABELS[app.status]}
                    tone={app.status === 'hired' ? 'success' : app.status === 'shortlisted' ? 'accent' : app.status === 'declined' ? 'danger' : 'neutral'}
                  />
                </View>
                <Text variant="bodySmall" tone="soft">
                  {app.availability || 'Submitted'} · {app.rate != null ? formatMoney(app.rate) : 'Posted rate'} · {relativeTime(app.createdAt)}
                </Text>
              </View>
            </Card>
          ))
        )}
      </View>
    </Screen>
  );
}

export function TechApplicationDetailScreen() {
  const { applicationId } = useLocalSearchParams<{ applicationId: string }>();
  const id = Array.isArray(applicationId) ? applicationId[0] : applicationId;
  const docState = useApplicationDoc(id);
  const router = useRouter();
  const { space } = useTheme();
  const [busy, setBusy] = useState(false);

  if (docState.loading) {
    return (
      <Screen testID="tech-app-detail-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (docState.error) {
    return (
      <Screen testID="tech-app-detail-error">
        <ErrorState message={friendlyError(docState.error)} />
      </Screen>
    );
  }

  const app = docState.data;
  if (!app) {
    return (
      <Screen testID="tech-app-detail-missing">
        <EmptyState
          icon="briefcase"
          title="Application not found"
          action={{ label: 'Back to applications', onPress: () => router.replace(routes.applications()) }}
        />
      </Screen>
    );
  }

  const canWithdraw = app.status === 'submitted' || app.status === 'shortlisted';
  const clientContact = app.contact?.client;

  const withdraw = async () => {
    const ok = await confirm({
      title: 'Withdraw application?',
      message: `Cancel your application for “${app.jobTitle}”?`,
      confirmLabel: 'Withdraw',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await updateApplication({ applicationId: app.id, status: 'withdrawn' });
      showToast({ message: 'Application withdrawn' });
    } catch (e) {
      showToast({ message: friendlyError(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="tech-app-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <Badge
            label={APPLICATION_STATUS_LABELS[app.status]}
            tone={app.status === 'hired' ? 'success' : app.status === 'shortlisted' ? 'accent' : app.status === 'declined' ? 'danger' : 'neutral'}
          />
          <Text variant="h1">{app.jobTitle}</Text>
          <Text variant="bodySmall" tone="soft">
            Submitted {relativeTime(app.createdAt)}
          </Text>
        </View>

        {app.status === 'hired' && clientContact ? (
          <Callout
            tone="success"
            title="You’re hired! Client contact unlocked"
            body={`${clientContact.name || 'Client'}${clientContact.phone ? ` · ${clientContact.phone}` : ''}${clientContact.email ? ` · ${clientContact.email}` : ''}`}
            action={
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {clientContact.phone ? (
                  <Button title="Call" size="sm" icon="phone" onPress={() => void callPhone(clientContact.phone)} />
                ) : null}
                {clientContact.email ? (
                  <Button
                    title="Email"
                    size="sm"
                    variant="secondary"
                    icon="mail"
                    onPress={() => void mailTo(clientContact.email, `Re: ${app.jobTitle}`)}
                  />
                ) : null}
              </View>
            }
          />
        ) : null}

        <Card>
          <KeyValueRow label="Availability" value={app.availability || '—'} />
          <KeyValueRow label="Proposed rate" value={app.rate != null ? formatMoney(app.rate) : 'Posted rate'} />
          {app.note ? <KeyValueRow label="Your note" value={app.note} /> : null}
        </Card>

        {app.jobId ? (
          <Button title="View original job posting" variant="secondary" onPress={() => router.push(routes.job(app.jobId))} />
        ) : null}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button
            title="Pre-site & field workspace"
            icon="wrench"
            variant={app.status === 'hired' ? 'primary' : 'secondary'}
            onPress={() =>
              router.push(
                routes.workField(app.jobId || app.id, {
                  title: app.jobTitle || 'Field Dispatch',
                  sourceName: 'Leta',
                })
              )
            }
            testID="app-open-field"
          />
          <Button
            title="Closeout pack"
            icon="file"
            variant="secondary"
            onPress={() => router.push(routes.workCloseout(app.jobId || app.id))}
            testID="app-open-closeout"
          />
        </View>

        {canWithdraw ? (
          <Button title="Withdraw application" variant="danger" loading={busy} onPress={() => void withdraw()} testID="app-withdraw" />
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
});
