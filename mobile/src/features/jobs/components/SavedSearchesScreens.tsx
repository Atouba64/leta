import { describeQuery, emptyQuery, US_STATES } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { useSavedSearches, type JobQuery } from '@/data';
import { ensurePushPermission } from '@/features/notifications/public';
import { kv, routes, toPath, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import {
  Badge,
  Button,
  Callout,
  Card,
  confirm,
  EmptyState,
  FormFooter,
  RadioGroup,
  Screen,
  SelectField,
  showToast,
  Skeleton,
  SwitchRow,
  Text,
  TextField,
} from '@/ui';

const STATE_OPTIONS = [
  { value: '', label: 'Any US state' },
  ...Object.entries(US_STATES)
    .map(([code, name]) => ({ value: code, label: `${name} (${code})` }))
    .sort((a, b) => a.label.localeCompare(b.label)),
];

export function SavedSearchesScreen() {
  const session = useSession();
  const saved = useSavedSearches();
  const router = useRouter();
  const { space } = useTheme();

  if (session.status === 'signedOut') {
    return (
      <Screen testID="saved-searches-signed-out">
        <EmptyState
          icon="bell"
          title="Save searches for 1099 alerts"
          body="Sign in to save keywords, skills, and ZIP areas and get notified when new work orders drop."
          action={{ label: 'Sign in', onPress: () => router.push(routes.signIn(toPath(routes.savedSearches()))) }}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="saved-searches-screen">
      <View style={{ gap: space.md }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text variant="bodySmall" tone="soft">
            {saved.quota.limit === Infinity
              ? `${saved.items.length} saved search${saved.items.length === 1 ? '' : 'es'}`
              : `${saved.items.length} of ${saved.quota.limit} searches saved`}
          </Text>
          <Button
            title="New search"
            icon="plus"
            size="sm"
            onPress={() => router.push(routes.savedSearch('new'))}
            testID="saved-searches-new"
          />
        </View>

        {saved.loading ? (
          <Skeleton lines={4} />
        ) : saved.items.length === 0 ? (
          <EmptyState
            icon="bell"
            title="No saved searches yet"
            body="Save your favorite ZIP codes, tools, or 1099 skills so you see matches first."
            action={{ label: 'Create saved search', onPress: () => router.push(routes.savedSearch('new')) }}
          />
        ) : (
          saved.items.map((item) => {
            const q = item.query ?? {};
            const desc = describeQuery(q as never) || 'All open jobs';
            return (
              <Card key={item.id} testID={`saved-search-${item.id}`}>
                <View style={{ gap: space.xs }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text variant="h3" style={{ flex: 1 }}>
                      {item.name || 'Saved search'}
                    </Text>
                    <Badge label={item.channel === 'email' ? 'In-app + Email' : 'In-app'} tone="accent" />
                  </View>
                  <Text variant="bodySmall" tone="soft">
                    {desc}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: space.xxs }}>
                    <Button
                      title="Run search"
                      size="sm"
                      icon="search"
                      onPress={() =>
                        router.push(
                          routes.jobs({
                            q: typeof q.q === 'string' && q.q ? q.q : undefined,
                            state: Array.isArray(q.states) && q.states[0] ? String(q.states[0]) : undefined,
                            skill: Array.isArray(q.skills) && q.skills[0] ? String(q.skills[0]) : undefined,
                            remote: q.remote ? '1' : undefined,
                          })
                        )
                      }
                    />
                    <Button title="Edit" size="sm" variant="secondary" onPress={() => router.push(routes.savedSearch(item.id))} />
                    <Button
                      title="Delete"
                      size="sm"
                      variant="ghost"
                      onPress={async () => {
                        if (
                          await confirm({
                            title: 'Delete saved search?',
                            message: `Remove “${item.name || 'Saved search'}”?`,
                            destructive: true,
                          })
                        ) {
                          await saved.remove(item.id);
                        }
                      }}
                    />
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

export function SavedSearchEditScreen() {
  const { alertId, fromFeed } = useLocalSearchParams<{ alertId: string; fromFeed?: string }>();
  const id = Array.isArray(alertId) ? alertId[0] : alertId;
  const isNew = !id || id === 'new';
  const session = useSession();
  const saved = useSavedSearches();
  const router = useRouter();
  const { space } = useTheme();

  const existing = !isNew ? saved.items.find((a) => a.id === id) : undefined;

  const draftFromFeed = useMemo(() => {
    const f = Array.isArray(fromFeed) ? fromFeed[0] : fromFeed;
    if (f !== '1') return null;
    try {
      return kv.getJSONSync<JobQuery | null>('leta:draftAlertQuery', null);
    } catch {
      return null;
    }
  }, [fromFeed]);

  const initialQ = existing?.query ?? draftFromFeed ?? emptyQuery();
  const [name, setName] = useState(
    existing?.name ?? (typeof initialQ.q === 'string' && initialQ.q ? initialQ.q : '1099 Gigs Alert')
  );
  const [qText, setQText] = useState(typeof initialQ.q === 'string' ? initialQ.q : '');
  const [stateCode, setStateCode] = useState<string | null>(
    Array.isArray(initialQ.states) && initialQ.states[0] ? String(initialQ.states[0]) : null
  );
  const [remote, setRemote] = useState(Boolean(initialQ.remote));
  const [channel, setChannel] = useState<'in_app' | 'email'>(existing?.channel === 'email' ? 'email' : 'in_app');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (session.status === 'signedOut') {
    return (
      <Screen testID="saved-search-edit-signed-out">
        <EmptyState
          icon="bell"
          title="Sign in to save alerts"
          action={{ label: 'Sign in', onPress: () => router.push(routes.signIn(toPath(routes.savedSearches()))) }}
        />
      </Screen>
    );
  }

  const save = async () => {
    const cleanName = name.trim().slice(0, 120);
    if (!cleanName) {
      setErr('Give your saved search a short name.');
      return;
    }
    if (isNew && saved.quota.remaining <= 0) {
      setErr('You have reached the maximum saved searches for your current plan.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const baseQuery = emptyQuery();
      const queryObj: JobQuery = {
        ...baseQuery,
        ...(draftFromFeed ?? {}),
        q: qText.trim(),
        states: stateCode ? [stateCode] : [],
        remote,
      };
      if (isNew) {
        await saved.add({ name: cleanName, query: queryObj, channel, active: true });
      } else {
        await saved.put(id, { name: cleanName, query: queryObj, channel });
      }
      showToast({ message: isNew ? 'Saved search created' : 'Saved search updated', tone: 'success' });
      void ensurePushPermission({ reason: 'job_alert' });
      router.replace(routes.savedSearches());
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="saved-search-edit-screen">
      <View style={{ gap: space.md }}>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <TextField label="Alert name" value={name} onChangeText={setName} maxLength={120} placeholder="e.g. Cat6 & Verifone in VA" testID="alert-name" />
            <TextField
              label="Keywords, tools, or ZIP (optional)"
              value={qText}
              onChangeText={setQText}
              placeholder="e.g. crimper 24541"
              testID="alert-q"
            />
            <SelectField label="State" placeholder="Any US state" value={stateCode} options={STATE_OPTIONS} onChange={(v) => setStateCode(v || null)} testID="alert-state" />
            <SwitchRow label="Remote / hybrid only" value={remote} onValueChange={setRemote} testID="alert-remote" />
            <RadioGroup
              label="How should we alert you?"
              value={channel}
              onChange={setChannel}
              options={[
                { value: 'in_app', label: 'In-app & push notification', description: 'Delivered to your Leta Inbox' },
                { value: 'email', label: 'In-app + daily email digest', description: 'Includes matching opportunities sent by email' },
              ]}
            />
          </View>
        </Card>
        <FormFooter>
          <Button title={isNew ? 'Save search' : 'Save changes'} fullWidth loading={busy} onPress={() => void save()} testID="alert-save" />
        </FormFooter>
      </View>
    </Screen>
  );
}
