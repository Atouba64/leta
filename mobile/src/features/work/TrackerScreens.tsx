import { SOURCES } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { TRACKER_IN_PLAY, TRACKER_STATUSES, useTracker, type TrackerStatus } from '@/data';
import { daysUntilYmd, formatDate, formatMoney, openExternal, relativeTime, routes, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Badge, Button, Callout, Card, Chip, confirm, DateField, EmptyState, FormFooter, Screen, SelectField, showToast, Skeleton, Text, TextField } from '@/ui';

const STATUS_OPTIONS = TRACKER_STATUSES.map((s) => ({ value: s.id, label: s.label }));

export function TrackerListScreen() {
  const { filter: initialFilter } = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState<string>(Array.isArray(initialFilter) ? (initialFilter[0] ?? 'active') : (initialFilter ?? 'active'));
  const tracker = useTracker();
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const isTech = session.status === 'signedIn' && session.role === 'field_tech';
  const toTrackerItem = (id: string, params?: Parameters<typeof routes.trackerItem>[1]) =>
    isTech ? routes.trackerItem(id, params) : routes.jobsTrackerItem(id, params);

  const filtered = useMemo(() => {
    const items = tracker.items;
    if (filter === 'all') return items;
    if (filter === 'due') {
      return items.filter((t) => {
        if (!TRACKER_IN_PLAY.includes((t.status || 'interested') as (typeof TRACKER_IN_PLAY)[number])) return false;
        const d = daysUntilYmd(t.followUpAt);
        return Number.isFinite(d) && d <= 0;
      });
    }
    if (filter === 'active') {
      return items.filter((t) => TRACKER_IN_PLAY.includes((t.status || 'interested') as (typeof TRACKER_IN_PLAY)[number]));
    }
    return items.filter((t) => (t.status || 'interested') === filter);
  }, [tracker.items, filter]);

  const filterChips = [
    { id: 'active', label: 'In play' },
    { id: 'due', label: 'Due' },
    ...TRACKER_STATUSES.filter((s) => !TRACKER_IN_PLAY.includes(s.id)),
    { id: 'all', label: 'All' },
  ];

  return (
    <Screen testID="tracker-list-screen">
      <View style={{ gap: space.md }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text variant="bodySmall" tone="soft">
            {tracker.quota.limit === Infinity
              ? `${tracker.items.length} tracked item${tracker.items.length === 1 ? '' : 's'}`
              : `${tracker.items.length} of ${tracker.quota.limit} slots used`}
          </Text>
          <Button
            title="Add ticket"
            icon="plus"
            size="sm"
            onPress={() => router.push(toTrackerItem('new'))}
            testID="tracker-add-btn"
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {filterChips.map((c) => (
            <Chip key={c.id} label={c.label} selected={filter === c.id} onPress={() => setFilter(c.id)} />
          ))}
        </ScrollView>

        {tracker.loading ? (
          <Skeleton lines={4} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="clipboard"
            title={tracker.items.length ? 'Nothing matches this filter' : 'Your Application Tracker is empty'}
            body="Log work orders from Leta, Field Nation, WorkMarket, Barrister emails, or the Profit Calculator."
              action={{
                label: tracker.items.length ? 'Show all' : 'Track a job',
                onPress: () => (tracker.items.length ? setFilter('all') : router.push(toTrackerItem('new'))),
              }}
          />
        ) : (
          filtered.map((item) => {
            const statusLabel = TRACKER_STATUSES.find((s) => s.id === (item.status || 'interested'))?.label ?? 'Interested';
            const dueDays = daysUntilYmd(item.followUpAt);
            const isDue = TRACKER_IN_PLAY.includes((item.status || 'interested') as (typeof TRACKER_IN_PLAY)[number]) && Number.isFinite(dueDays) && dueDays <= 0;
            return (
              <Card key={item.id} onPress={() => router.push(toTrackerItem(item.id))} testID={`tracker-item-${item.id}`}>
                <View style={{ gap: space.xs }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <Text variant="h3" style={{ flex: 1 }}>
                      {item.title || 'Untitled ticket'}
                    </Text>
                    <Badge label={statusLabel} tone={item.status === 'won' ? 'success' : item.status === 'lost' ? 'danger' : 'accent'} />
                  </View>
                  <Text variant="bodySmall" tone="soft">
                    {item.sourceName || 'Direct'} · updated {relativeTime(item.updatedAt ?? item.createdAt)}
                  </Text>
                  <View style={styles.badgeRow}>
                    {isDue ? <Badge label="Follow-up due" tone="warning" /> : null}
                    {item.followUpAt && !isDue ? <Badge label={`Follow up ${formatDate(item.followUpAt)}`} /> : null}
                    {item.calc?.effectiveHourly != null ? (
                      <Badge
                        label={`${formatMoney(item.calc.effectiveHourly)}/hr eff (${item.calc.verdict})`}
                        tone={item.calc.verdict === 'take' ? 'success' : item.calc.verdict === 'pass' ? 'danger' : 'warning'}
                      />
                    ) : null}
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

export function TrackerEditScreen() {
  const params = useLocalSearchParams<{ itemId: string; title?: string; jobId?: string; sourceId?: string; url?: string }>();
  const rawId = Array.isArray(params.itemId) ? params.itemId[0] : params.itemId;
  const isNew = !rawId || rawId === 'new';
  const tracker = useTracker();
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const isTech = session.status === 'signedIn' && session.role === 'field_tech';
  const toTrackerList = () => (isTech ? routes.tracker() : routes.jobsTracker());

  const existing = !isNew ? tracker.items.find((t) => t.id === rawId) : undefined;
  const paramStr = (v?: string) => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));

  const [title, setTitle] = useState(existing?.title ?? paramStr(params.title));
  const [sourceName, setSourceName] = useState(
    existing?.sourceName ?? (paramStr(params.sourceId) ? SOURCES.find((s) => s.id === paramStr(params.sourceId))?.name ?? paramStr(params.sourceId) : 'Direct client')
  );
  const [status, setStatus] = useState<TrackerStatus>((existing?.status as TrackerStatus) ?? 'interested');
  const [url, setUrl] = useState(existing?.url ?? paramStr(params.url));
  const [followUpAt, setFollowUpAt] = useState<string | null>(existing?.followUpAt ?? null);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async () => {
    const cleanTitle = title.trim().slice(0, 200);
    if (!cleanTitle) {
      setErr('Enter a job title.');
      return;
    }
    const cleanUrl = url.trim();
    if (cleanUrl && !cleanUrl.startsWith('https://')) {
      setErr('External link must start with https:// (or leave blank).');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const known = SOURCES.find((s) => s.name.toLowerCase() === sourceName.trim().toLowerCase());
      if (isNew) {
        const res = await tracker.logJob({
          jobId: paramStr(params.jobId) || existing?.jobId || null,
          title: cleanTitle,
          sourceId: known?.id || paramStr(params.sourceId) || 'direct',
          sourceName: known?.name || sourceName.trim() || 'Direct client',
          url: cleanUrl || null,
          status,
          followUpAt,
          notes: notes.trim().slice(0, 2000),
        });
        if (!res.ok) {
          setErr(res.reason === 'quota' ? 'Tracker limit reached. Delete an older item first.' : res.error ? friendlyError(res.error) : 'Could not save.');
          return;
        }
      } else {
        await tracker.put(rawId, {
          title: cleanTitle,
          sourceId: known?.id || existing?.sourceId || 'direct',
          sourceName: known?.name || sourceName.trim() || 'Direct client',
          url: cleanUrl || null,
          status,
          followUpAt,
          notes: notes.trim().slice(0, 2000),
        });
      }
      showToast({ message: isNew ? 'Added to tracker' : 'Tracker updated', tone: 'success' });
      router.replace(toTrackerList());
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (isNew) return;
    const ok = await confirm({
      title: 'Delete tracked item?',
      message: `Remove “${existing?.title || 'this item'}” from your tracker?`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    await tracker.remove(rawId);
    showToast({ message: 'Removed from tracker' });
    router.replace(toTrackerList());
  };

  return (
    <Screen testID="tracker-edit-screen">
      <View style={{ gap: space.md }}>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <TextField label="Title" value={title} onChangeText={setTitle} maxLength={200} placeholder="Cat6 drop + WAP mount" testID="tracker-title" />
            <TextField label="Platform or client" value={sourceName} onChangeText={setSourceName} maxLength={120} placeholder="Field Nation / Leta / Direct" testID="tracker-source" />
            <SelectField label="Status" value={status} options={STATUS_OPTIONS} onChange={setStatus} testID="tracker-status" />
            <TextField label="Listing link (optional)" value={url} onChangeText={setUrl} keyboardType="url" autoCapitalize="none" placeholder="https://" testID="tracker-url" />
            {url.trim().startsWith('https://') ? (
              <Button title="Open listing" variant="ghost" size="sm" icon="external" onPress={() => void openExternal(url.trim())} />
            ) : null}
            <DateField label="Follow-up reminder" value={followUpAt} onChange={setFollowUpAt} clearable testID="tracker-followup" />
            <TextField label="Notes (optional)" value={notes} onChangeText={setNotes} multiline maxLength={2000} placeholder="Point of contact, rate agreed, required tools…" testID="tracker-notes" />
          </View>
        </Card>
        <FormFooter>
          <Button title={isNew ? 'Save to tracker' : 'Save changes'} fullWidth loading={busy} onPress={() => void save()} testID="tracker-save" />
          {!isNew && isTech ? (
            <Button
              title="Open Pre-Site & On-Site Field Workspace"
              variant="secondary"
              icon="wrench"
              fullWidth
              onPress={() =>
                router.push(
                  routes.workField(rawId, {
                    title: title.trim() || existing?.title || 'Field Ticket',
                    sourceName: sourceName.trim() || existing?.sourceName || 'Direct',
                  })
                )
              }
              testID="tracker-open-field"
            />
          ) : null}
          {!isNew && isTech ? (
            <Button
              title="After-Job Closeout & Invoice"
              variant="secondary"
              icon="file"
              fullWidth
              onPress={() => router.push(routes.workCloseout(rawId))}
              testID="tracker-open-closeout"
            />
          ) : null}
          {!isNew ? <Button title="Delete tracked item" variant="danger" fullWidth onPress={() => void remove()} testID="tracker-delete" /> : null}
        </FormFooter>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
