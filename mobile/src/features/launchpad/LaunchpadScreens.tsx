import { getSource, launchpadSources } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { LAUNCHPAD_STATUSES, readSourceMeta, useLaunchpad, useTechOps, type LaunchpadStatus } from '@/data';
import { openExternal, routes } from '@/lib';
import { useTheme } from '@/theme';
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Chip,
  EmptyState,
  KeyValueRow,
  ProgressBar,
  RadioGroup,
  Screen,
  Section,
  showToast,
  SwitchRow,
  Text,
  TextField,
} from '@/ui';

export function LaunchpadListScreen() {
  const router = useRouter();
  const launchpad = useLaunchpad();
  const { space } = useTheme();
  const [audience, setAudience] = useState<'all' | 'technician' | 'business'>('all');
  const [search, setSearch] = useState('');

  const allSources = useMemo(
    () =>
      launchpadSources({ audience: audience === 'all' ? undefined : audience }).map((s) => ({
        raw: s,
        meta: readSourceMeta(s),
        id: s.id,
      })),
    [audience]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allSources;
    return allSources.filter(({ meta }) => `${meta.name} ${meta.summary || ''} ${meta.category}`.toLowerCase().includes(q));
  }, [allSources, search]);

  return (
    <Screen testID="launchpad-list-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Platform Launchpad</Text>
          <Text tone="soft">
            Get approved on 1099 marketplaces and procurement portals step by step — Field Nation, WorkMarket, Barrister, SAM.gov & more.
          </Text>
        </View>

        <TextField
          label="Search platforms"
          value={search}
          onChangeText={setSearch}
          placeholder="Field Nation, WorkMarket, Barrister, SAM.gov…"
          testID="launchpad-search"
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          <Chip label="All platforms" selected={audience === 'all'} onPress={() => setAudience('all')} />
          <Chip label="1099 Technicians" selected={audience === 'technician'} onPress={() => setAudience('technician')} />
          <Chip label="Service Companies" selected={audience === 'business'} onPress={() => setAudience('business')} />
        </ScrollView>

        <Callout
          tone="info"
          title="Before you apply on marketplaces"
          body="Confirm your W-9, $1M GL COI, background/drug check, and owned test gear first so approvals go through fast."
          action={{ label: 'Compliance readiness', onPress: () => router.push(routes.launchpadReadiness()), testID: 'lp-open-readiness' }}
        />

        {filtered.length === 0 ? (
          <EmptyState
            icon="compass"
            title="No platforms match"
            action={{
              label: 'Reset',
              onPress: () => {
                setSearch('');
                setAudience('all');
              },
            }}
          />
        ) : (
          filtered.map(({ id, meta }) => {
            const p = launchpad.progress(id);
            const totalSteps = meta.steps.length || 1;
            const ratio = Math.min(1, p.stepsDone.length / totalSteps);
            const stLabel = LAUNCHPAD_STATUSES.find((s) => s.id === p.status)?.label ?? 'Not started';
            const tone = p.status === 'approved' ? 'success' : p.status === 'blocked' ? 'danger' : p.status === 'in_progress' ? 'accent' : 'neutral';
            return (
              <Card key={id} onPress={() => router.push(routes.launchpadSource(id))} testID={`lp-${id}`}>
                <View style={{ gap: space.xs }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text variant="h3" style={{ flex: 1 }}>
                      {meta.name}
                    </Text>
                    <Badge label={stLabel} tone={tone} />
                  </View>
                  {meta.summary ? (
                    <Text variant="bodySmall" tone="soft" numberOfLines={2}>
                      {meta.summary}
                    </Text>
                  ) : null}
                  {meta.feeNote ? (
                    <Text variant="caption" tone="muted">
                      {meta.feeNote}
                    </Text>
                  ) : null}
                  <ProgressBar value={ratio} accessibilityLabel={`${meta.name} progress`} />
                </View>
              </Card>
            );
          })
        )}
      </View>
    </Screen>
  );
}

export function LaunchpadDetailScreen() {
  const { sourceId } = useLocalSearchParams<{ sourceId: string }>();
  const id = Array.isArray(sourceId) ? sourceId[0] : sourceId;
  const raw = id ? getSource(id) : null;
  const meta = raw ? readSourceMeta(raw) : null;
  const launchpad = useLaunchpad();
  const router = useRouter();
  const { space } = useTheme();
  const p = id ? launchpad.progress(id) : { stepsDone: [] as number[], status: 'not_started' as LaunchpadStatus, notes: '' };
  const [notes, setNotes] = useState(p.notes);

  if (!raw || !meta || !id) {
    return (
      <Screen testID="launchpad-detail-missing">
        <EmptyState
          icon="compass"
          title="Platform not found"
          action={{ label: 'Back to Launchpad', onPress: () => router.replace(routes.launchpad()) }}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="launchpad-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <Text variant="h1">{meta.name}</Text>
          {meta.summary ? <Text tone="soft">{meta.summary}</Text> : null}
        </View>

        {meta.feeNote ? <Callout tone="info" title="Fee & economics note" body={meta.feeNote} /> : null}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {meta.signupUrl ? (
            <Button
              title="Open onboarding / sign up"
              icon="external"
              onPress={() => void openExternal(meta.signupUrl)}
              testID="lp-open-signup"
            />
          ) : null}
          {meta.searchUrl ? (
            <Button
              title="Browse their board"
              icon="search"
              variant="secondary"
              onPress={() => void openExternal(meta.searchUrl)}
              testID="lp-open-search"
            />
          ) : null}
        </View>

        <Section title="Your approval status">
          <Card>
            <RadioGroup
              value={p.status}
              options={LAUNCHPAD_STATUSES.map((s) => ({ value: s.id, label: s.label }))}
              onChange={(st) => void launchpad.setStatus(id, st)}
            />
          </Card>
        </Section>

        {meta.stepDetails.length ? (
          <Section title="Onboarding checklist">
            <Card>
              <View style={{ gap: space.sm }}>
                {meta.stepDetails.map((st, idx) => (
                  <View key={`${idx}-${st.title}`} style={{ gap: 4 }}>
                    <Checkbox
                      label={st.title}
                      checked={p.stepsDone.includes(idx)}
                      onChange={(done) => void launchpad.toggleStep(id, idx, done)}
                    />
                    {st.detail ? (
                      <Text variant="bodySmall" tone="soft" style={{ paddingLeft: 32 }}>
                        {st.detail}
                      </Text>
                    ) : null}
                    {st.url ? (
                      <View style={{ paddingLeft: 32 }}>
                        <Button
                          title="Open resource"
                          size="sm"
                          variant="ghost"
                          icon="external"
                          onPress={() => void openExternal(st.url)}
                        />
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            </Card>
          </Section>
        ) : null}

        <Section title="Notes">
          <Card>
            <View style={{ gap: space.sm }}>
              <TextField
                label="Account ID, liaison contact, COI expiry…"
                value={notes}
                onChangeText={setNotes}
                multiline
                maxLength={2000}
              />
              <Button title="Save note" size="sm" variant="secondary" onPress={() => void launchpad.setNotes(id, notes)} />
            </View>
          </Card>
        </Section>
      </View>
    </Screen>
  );
}

export function LaunchpadReadinessScreen() {
  const ops = useTechOps();
  const router = useRouter();
  const { space } = useTheme();
  const c = ops.toolkit.compliance;

  const [coiCoverage, setCoiCoverage] = useState(c.coiCoverage);
  const [coiExpiry, setCoiExpiry] = useState(c.coiExpiry);
  const [bgDate, setBgDate] = useState(c.backgroundCheckDate);
  const [drugDate, setDrugDate] = useState(c.drugScreenDate);
  const [einOrLlc, setEinOrLlc] = useState(c.einOrLlc);

  const score = [c.w9Ready, c.autoInsReady, Boolean(coiExpiry.trim()), Boolean(bgDate.trim()), ops.toolkit.gear.length >= 3].filter(Boolean).length;

  const saveDocs = () => {
    ops.updateCompliance({
      coiCoverage: coiCoverage.trim() || '$1M GL',
      coiExpiry: coiExpiry.trim(),
      backgroundCheckDate: bgDate.trim(),
      drugScreenDate: drugDate.trim(),
      einOrLlc: einOrLlc.trim(),
    });
    showToast({ message: 'Compliance readiness saved', tone: 'success' });
  };

  return (
    <Screen testID="launchpad-readiness-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Marketplace Readiness</Text>
          <Text tone="soft">
            Track your W-9, General Liability COI, screenings, and toolkit so buyers approve your profile faster.
          </Text>
        </View>

        <Card>
          <View style={{ gap: space.xs }}>
            <KeyValueRow label="Readiness checks complete" value={`${score} / 5`} />
            <ProgressBar value={score / 5} accessibilityLabel="Readiness progress" />
          </View>
        </Card>

        <Section title="Tax, insurance & screenings">
          <Card>
            <View style={{ gap: space.sm }}>
              <SwitchRow
                label="IRS Form W-9 ready"
                description="Signed W-9 PDF ready for Field Nation, WorkMarket, Barrister, or direct clients."
                value={c.w9Ready}
                onValueChange={(v) => ops.updateCompliance({ w9Ready: v })}
                testID="ready-w9"
              />
              <SwitchRow
                label="Commercial / personal auto insurance active"
                description="Required by Field Nation & enterprise MSP contracts."
                value={c.autoInsReady}
                onValueChange={(v) => ops.updateCompliance({ autoInsReady: v })}
                testID="ready-auto"
              />
              <TextField label="Business entity / EIN (or Sole Prop)" value={einOrLlc} onChangeText={setEinOrLlc} placeholder="e.g. Leta Field Tech LLC / EIN" />
              <TextField label="GL COI coverage amount" value={coiCoverage} onChangeText={setCoiCoverage} placeholder="$1M each occurrence / $2M aggregate" />
              <TextField label="GL COI expiration date" value={coiExpiry} onChangeText={setCoiExpiry} placeholder="YYYY-MM-DD" />
              <TextField label="Last background check date" value={bgDate} onChangeText={setBgDate} placeholder="YYYY-MM-DD" />
              <TextField label="Last drug screen date" value={drugDate} onChangeText={setDrugDate} placeholder="YYYY-MM-DD" />
              <Button title="Save compliance details" onPress={saveDocs} testID="ready-save" />
            </View>
          </Card>
        </Section>

        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="h3">Field Tools & Test Gear ({ops.toolkit.gear.length} tracked)</Text>
            <Text variant="bodySmall" tone="soft">
              Check off your ladders, Fluke tester, crimpers, console cables, and PPE to match higher-paying tickets.
            </Text>
            <Button title="Open Toolkit & Gear Locker" variant="secondary" icon="wrench" onPress={() => router.push(routes.accountToolkit())} testID="ready-open-toolkit" />
          </View>
        </Card>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
});
