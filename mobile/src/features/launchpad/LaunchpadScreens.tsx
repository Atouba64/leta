import {
  buildAccountChecklist,
  getSource,
  launchpadHeroCopy,
  launchpadSources,
  prioritizeLaunchpadSources,
} from '@leta/core';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import {
  LAUNCHPAD_STATUSES,
  readSourceMeta,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_RAW,
  useClientApplications,
  useClientJobs,
  useLaunchpad,
  useSavedSearches,
  useTechOps,
  useTracker,
  type LaunchpadStatus,
} from '@/data';
import { callPhone, openExternal, routes, useSession } from '@/lib';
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
  SegmentedControl,
  showToast,
  SwitchRow,
  Text,
  TextField,
} from '@/ui';

type AudienceFilter = 'all' | 'technician' | 'business';

function resolveMobileHref(mobileRoute: string | undefined): Href {
  switch (mobileRoute) {
    case 'profile':
      return routes.profile();
    case 'readiness':
      return routes.launchpadReadiness();
    case 'jobs':
      return routes.jobs();
    case 'clientNew':
      return routes.clientEdit('new');
    case 'clientImport':
      return routes.clientImport();
    case 'applicants':
      return routes.applicants();
    default:
      return routes.launchpad();
  }
}

function ChecklistCard({
  title,
  subtitle,
  doneCount,
  totalCount,
  items,
  footerAction,
  testID,
}: {
  title: string;
  subtitle: string;
  doneCount: number;
  totalCount: number;
  items: { id: string; title: string; detail: string; done: boolean; actionLabel: string; mobileRoute?: string }[];
  footerAction?: { label: string; onPress: () => void; testID?: string };
  testID?: string;
}) {
  const router = useRouter();
  const { space } = useTheme();
  const ratio = totalCount > 0 ? doneCount / totalCount : 0;

  return (
    <Card testID={testID}>
      <View style={{ gap: space.sm }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <Text variant="h3" style={{ flex: 1 }}>
            {title}
          </Text>
          <Badge label={`${doneCount}/${totalCount} ready`} tone={doneCount === totalCount ? 'success' : 'accent'} />
        </View>
        <Text variant="bodySmall" tone="soft">
          {subtitle}
        </Text>
        <ProgressBar value={ratio} accessibilityLabel={title} />
        <View style={{ gap: space.xs }}>
          {items.map((item) => (
            <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodySmall" style={{ fontWeight: '600' }}>
                  {item.done ? '✓ ' : '○ '}
                  {item.title}
                </Text>
                <Text variant="caption" tone="muted">
                  {item.detail}
                </Text>
              </View>
              {item.done ? (
                <Badge label="Done" tone="success" />
              ) : (
                <Button
                  title={item.actionLabel}
                  size="sm"
                  variant="secondary"
                  onPress={() => router.push(resolveMobileHref(item.mobileRoute))}
                />
              )}
            </View>
          ))}
        </View>
        {footerAction ? (
          <Button
            title={footerAction.label}
            variant="secondary"
            icon="shield"
            onPress={footerAction.onPress}
            testID={footerAction.testID}
          />
        ) : null}
      </View>
    </Card>
  );
}

/** Mounted ONLY for signed-in technicians so client Firestore hooks never run here. */
function TechAccountPanel({
  launchpadStarted,
  launchpadApproved,
}: {
  launchpadStarted: number;
  launchpadApproved: number;
}) {
  const session = useSession();
  const tracker = useTracker();
  const savedSearches = useSavedSearches();
  const ops = useTechOps();
  const router = useRouter();
  const c = ops.toolkit.compliance;

  const readyCount = [
    c.w9Ready,
    c.autoInsReady,
    Boolean(c.coiExpiry.trim()),
    Boolean(c.backgroundCheckDate.trim()),
    ops.toolkit.gear.length >= 3,
  ].filter(Boolean).length;

  const checklist = useMemo(
    () =>
      buildAccountChecklist({
        role: 'field_tech',
        profile: session.status === 'signedIn' ? session.profile : null,
        entitlements: session.status === 'signedIn' ? session.entitlements : null,
        stats: {
          launchpadStarted,
          launchpadApproved,
          trackerCount: tracker.items.length,
          alertsCount: savedSearches.items.length,
        },
        techOpsSummary: { readyCount },
      }),
    [session, launchpadStarted, launchpadApproved, tracker.items.length, savedSearches.items.length, readyCount]
  );

  return (
    <ChecklistCard
      title={checklist.title}
      subtitle={`${checklist.subtitle} · W-9 / COI / Gear score ${readyCount}/5`}
      doneCount={checklist.doneCount}
      totalCount={checklist.totalCount}
      items={checklist.items}
      footerAction={{
        label: 'Compliance & gear readiness',
        onPress: () => router.push(routes.launchpadReadiness()),
        testID: 'lp-open-readiness',
      }}
      testID="lp-tech-checklist"
    />
  );
}

/** Mounted ONLY for signed-in customers (`role === 'customer'`). */
function CustomerAccountPanel({
  launchpadStarted,
  launchpadApproved,
}: {
  launchpadStarted: number;
  launchpadApproved: number;
}) {
  const session = useSession();
  const clientJobs = useClientJobs();
  const clientApps = useClientApplications();
  const router = useRouter();
  const { space } = useTheme();

  const checklist = useMemo(
    () =>
      buildAccountChecklist({
        role: 'customer',
        profile: session.status === 'signedIn' ? session.profile : null,
        entitlements: session.status === 'signedIn' ? session.entitlements : null,
        stats: {
          clientJobsCount: clientJobs.data.length,
          importedJobsCount: clientJobs.data.filter((j) => Boolean(j.import)).length,
          clientAppsCount: clientApps.data.length,
          launchpadStarted,
          launchpadApproved,
        },
      }),
    [session, clientJobs.data, clientApps.data, launchpadStarted, launchpadApproved]
  );

  return (
    <View style={{ gap: space.sm }}>
      <ChecklistCard
        title={checklist.title}
        subtitle={`${checklist.subtitle} · ${clientJobs.data.length} job${clientJobs.data.length === 1 ? '' : 's'} · ${clientApps.data.length} applicant${clientApps.data.length === 1 ? '' : 's'}`}
        doneCount={checklist.doneCount}
        totalCount={checklist.totalCount}
        items={checklist.items}
        footerAction={{
          label: 'Hiring & vendor readiness',
          onPress: () => router.push(routes.launchpadReadiness()),
          testID: 'lp-open-readiness',
        }}
        testID="lp-customer-checklist"
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button title="Post a work order" icon="plus" onPress={() => router.push(routes.clientEdit('new'))} testID="lp-customer-post" />
        <Button title="Import ticket" variant="secondary" icon="clipboard" onPress={() => router.push(routes.clientImport())} testID="lp-customer-import" />
      </View>
    </View>
  );
}

/** Balanced dual panel for signed-out guests (50/50 Tech & Customer paths). */
function GuestBalancedPanel({ onPickAudience }: { onPickAudience: (aud: AudienceFilter) => void }) {
  const router = useRouter();
  const { space } = useTheme();
  const preview = useMemo(() => buildAccountChecklist({ role: null }).balancedPreview, []);
  if (!preview) return null;

  return (
    <View style={{ gap: space.sm }} testID="lp-guest-balanced">
      <Card>
        <View style={{ gap: space.xs }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Badge label="1099 Technicians" tone="info" />
            <Button title="Tech guides" size="sm" variant="ghost" onPress={() => onPickAudience('technician')} testID="lp-guest-pick-tech" />
          </View>
          <Text variant="h3">{preview.tech.title}</Text>
          <Text variant="bodySmall" tone="soft">
            {preview.tech.summary}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
            <Button
              title="Sign up as Tech"
              size="sm"
              variant="secondary"
              onPress={() => router.push(routes.signUp('field_tech', '/launchpad'))}
              testID="lp-guest-signup-tech"
            />
            <Button
              title="Compliance readiness"
              size="sm"
              variant="ghost"
              onPress={() => router.push(routes.launchpadReadiness())}
              testID="lp-open-readiness"
            />
          </View>
        </View>
      </Card>

      <Card>
        <View style={{ gap: space.xs }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Badge label="Customers & Hiring Teams" tone="accent" />
            <Button title="Business portals" size="sm" variant="ghost" onPress={() => onPickAudience('business')} testID="lp-guest-pick-biz" />
          </View>
          <Text variant="h3">{preview.customer.title}</Text>
          <Text variant="bodySmall" tone="soft">
            {preview.customer.summary}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
            <Button
              title="Sign up as Customer"
              size="sm"
              onPress={() => router.push(routes.signUp('customer', '/launchpad'))}
              testID="lp-guest-signup-customer"
            />
            <Button
              title="Sign in to sync"
              size="sm"
              variant="ghost"
              onPress={() => router.push(routes.signIn('/launchpad'))}
              testID="lp-guest-signin"
            />
          </View>
        </View>
      </Card>
    </View>
  );
}

export function LaunchpadListScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const initialTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  const session = useSession();
  const launchpad = useLaunchpad();
  const router = useRouter();
  const { space } = useTheme();

  const role = session.status === 'signedIn' ? session.role : null;
  const profile = session.status === 'signedIn' ? session.profile : null;
  const tabOverride: AudienceFilter | null =
    initialTab === 'technician' || initialTab === 'business' || initialTab === 'all' ? initialTab : null;

  const [pickedAudience, setPickedAudience] = useState<AudienceFilter | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | LaunchpadStatus>('all');
  const [search, setSearch] = useState('');

  const roleDefault: AudienceFilter = role === 'field_tech' ? 'technician' : role === 'customer' ? 'business' : 'all';
  const audience: AudienceFilter = pickedAudience ?? tabOverride ?? roleDefault;
  const chooseAudience = (next: AudienceFilter) => setPickedAudience(next);

  const hero = useMemo(() => launchpadHeroCopy({ role, profile }), [role, profile]);

  const rankedAll = useMemo(() => {
    const raw = launchpadSources({ audience: audience === 'all' ? undefined : audience });
    return prioritizeLaunchpadSources(raw, {
      role,
      state: profile?.state ?? null,
      skills: profile?.skills ?? [],
    }).map((entry) => ({
      entry,
      meta: readSourceMeta(entry.source),
      id: entry.source.id,
    }));
  }, [audience, role, profile?.state, profile?.skills]);

  const stats = useMemo(() => {
    let started = 0;
    let approved = 0;
    for (const item of rankedAll) {
      const p = launchpad.progress(item.id);
      if (p.status === 'approved') approved += 1;
      if (p.status !== 'not_started' || p.stepsDone.length > 0) started += 1;
    }
    return { started, approved };
  }, [rankedAll, launchpad]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rankedAll.filter(({ id, meta, entry }) => {
      if (statusFilter !== 'all') {
        const p = launchpad.progress(id);
        const eff: LaunchpadStatus = p.status === 'not_started' && p.stepsDone.length > 0 ? 'in_progress' : p.status;
        if (eff !== statusFilter) return false;
      }
      if (!q) return true;
      return `${meta.name} ${meta.summary || ''} ${meta.category} ${entry.matchReason || ''} ${meta.region || ''}`
        .toLowerCase()
        .includes(q);
    });
  }, [rankedAll, search, statusFilter, launchpad]);

  return (
    <Screen testID="launchpad-list-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Badge
              label={role === 'customer' ? 'Customer account' : role === 'field_tech' ? '1099 Tech account' : 'Guest balanced view'}
              tone={role === 'customer' ? 'accent' : role === 'field_tech' ? 'info' : 'neutral'}
            />
            {profile?.state ? <Badge label={`${profile.state} priority`} tone="neutral" /> : null}
          </View>
          <Text variant="h1">{hero.title}</Text>
          <Text tone="soft">{hero.subtitle}</Text>
        </View>

        {role === 'field_tech' ? (
          <TechAccountPanel launchpadStarted={stats.started} launchpadApproved={stats.approved} />
        ) : role === 'customer' ? (
          <CustomerAccountPanel launchpadStarted={stats.started} launchpadApproved={stats.approved} />
        ) : (
          <GuestBalancedPanel onPickAudience={chooseAudience} />
        )}

        <TextField
          label="Search platforms & buyer portals"
          value={search}
          onChangeText={setSearch}
          placeholder="Field Nation, WorkMarket, SAM.gov, eVA, GPR, SCBO, eVP…"
          testID="launchpad-search"
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          <Chip label="All (Balanced)" selected={audience === 'all'} onPress={() => chooseAudience('all')} />
          <Chip label="1099 Technicians" selected={audience === 'technician'} onPress={() => chooseAudience('technician')} />
          <Chip label="Customers & Businesses" selected={audience === 'business'} onPress={() => chooseAudience('business')} />
        </ScrollView>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          <Chip label="Any status" selected={statusFilter === 'all'} onPress={() => setStatusFilter('all')} />
          {LAUNCHPAD_STATUSES.map((st) => (
            <Chip
              key={st.id}
              label={st.label}
              selected={statusFilter === st.id}
              onPress={() => setStatusFilter(statusFilter === st.id ? 'all' : st.id)}
            />
          ))}
        </ScrollView>

        <Card>
          <View style={{ gap: space.xs }}>
            <KeyValueRow label="Platforms started" value={`${stats.started} of ${rankedAll.length}`} />
            <KeyValueRow label="Approved" value={`${stats.approved}`} />
            <ProgressBar value={rankedAll.length ? stats.approved / rankedAll.length : 0} accessibilityLabel="Launchpad approvals" />
          </View>
        </Card>

        {filtered.length === 0 ? (
          <EmptyState
            icon="compass"
            title="No platforms match"
            action={{
              label: 'Reset filters',
              onPress: () => {
                setSearch('');
                setStatusFilter('all');
                chooseAudience('all');
              },
            }}
          />
        ) : (
          filtered.map(({ id, meta, entry }) => {
            const p = launchpad.progress(id);
            const totalSteps = meta.steps.length || 1;
            const doneCount = p.stepsDone.filter((i) => i < meta.steps.length).length;
            const ratio = Math.min(1, doneCount / totalSteps);
            const effStatus: LaunchpadStatus = p.status === 'not_started' && doneCount > 0 ? 'in_progress' : p.status;
            const nextStep =
              effStatus !== 'approved' && (effStatus !== 'not_started' || doneCount > 0)
                ? meta.stepDetails.find((_, idx) => !p.stepsDone.includes(idx))?.title ?? null
                : null;
            const stLabel = LAUNCHPAD_STATUSES.find((s) => s.id === effStatus)?.label ?? 'Not started';
            const tone =
              effStatus === 'approved' ? 'success' : effStatus === 'blocked' ? 'danger' : effStatus === 'in_progress' ? 'accent' : 'neutral';
            return (
              <Card key={id} onPress={() => router.push(routes.launchpadSource(id))} testID={`lp-${id}`}>
                <View style={{ gap: space.xs }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text variant="h3" style={{ flex: 1 }}>
                      {meta.name}
                    </Text>
                    <Badge label={stLabel} tone={tone} />
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {entry.regionMatch && entry.matchReason ? <Badge label={entry.matchReason} tone="accent" /> : null}
                    {entry.dcOnlyWarning ? <Badge label="DC-based only" tone="warning" /> : null}
                    {!entry.regionMatch && !entry.dcOnlyWarning && entry.matchReason ? (
                      <Badge label={entry.matchReason} tone="neutral" />
                    ) : null}
                  </View>
                  {meta.summary ? (
                    <Text variant="bodySmall" tone="soft" numberOfLines={2}>
                      {meta.summary}
                    </Text>
                  ) : null}
                  {nextStep ? (
                    <Text variant="caption" tone="default" numberOfLines={1}>
                      Next: {nextStep}
                    </Text>
                  ) : null}
                  <Text variant="caption" tone="muted">
                    {doneCount}/{meta.steps.length} steps{meta.feeNote ? ` · ${meta.feeNote}` : ''}
                  </Text>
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
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const p = id ? launchpad.progress(id) : { stepsDone: [] as number[], status: 'not_started' as LaunchpadStatus, notes: '' };
  const [draftNotes, setDraftNotes] = useState<{ id: string; text: string } | null>(null);
  const notes = id && draftNotes && draftNotes.id === id ? draftNotes.text : p.notes;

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

  const role = session.status === 'signedIn' ? session.role : null;
  const userState = session.status === 'signedIn' ? session.profile?.state : null;
  const regionMatch = Boolean(userState && meta.region && (meta.region === userState || (userState === 'VA' && meta.region === 'Central VA')));
  const isCustomer = role === 'customer';

  return (
    <Screen testID="launchpad-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {meta.audience ? (
              <Badge label={meta.audience === 'both' ? 'Techs & businesses' : meta.audience === 'business' ? 'Businesses' : '1099 Techs'} />
            ) : null}
            {regionMatch && userState ? <Badge label={`Matches ${userState}`} tone="accent" /> : null}
          </View>
          <Text variant="h1">{meta.name}</Text>
          {meta.summary ? <Text tone="soft">{meta.summary}</Text> : null}
        </View>

        {meta.feeNote || meta.paymentTerms || meta.typicalApprovalTime ? (
          <Card>
            <View style={{ gap: space.sm }}>
              {[
                { label: 'Fees', value: meta.feeNote },
                { label: 'Payment terms', value: meta.paymentTerms },
                { label: 'Approval time', value: meta.typicalApprovalTime },
              ]
                .filter((row): row is { label: string; value: string } => Boolean(row.value))
                .map((row) => (
                  <View key={row.label} style={{ gap: 2 }}>
                    <Text variant="caption" tone="muted">
                      {row.label}
                    </Text>
                    <Text variant="bodySmall">{row.value}</Text>
                  </View>
                ))}
            </View>
          </Card>
        ) : null}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {meta.signupUrl ? (
            <Button title="Open onboarding / sign up" icon="external" onPress={() => void openExternal(meta.signupUrl)} testID="lp-open-signup" />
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
          {isCustomer ? (
            <Button
              title="Post a work order on Leta"
              icon="plus"
              variant="secondary"
              onPress={() => router.push(routes.clientEdit('new'))}
              testID="lp-detail-customer-post"
            />
          ) : (
            <Button
              title="Estimate ticket profit"
              icon="calculator"
              variant="secondary"
              onPress={() => router.push(routes.calculator({ source: id }))}
              testID="lp-detail-calc"
            />
          )}
        </View>

        <Section title="Your approval status">
          <Card>
            <View style={{ gap: space.xs }}>
              <RadioGroup
                value={p.status}
                options={LAUNCHPAD_STATUSES.map((s) => ({ value: s.id, label: s.label }))}
                onChange={(st) => void launchpad.setStatus(id, st)}
              />
              <Text variant="caption" tone="muted">
                {session.status === 'signedIn'
                  ? 'Saved to your Leta account.'
                  : 'Saved on this device — sign in anytime to sync everywhere.'}
              </Text>
            </View>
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

        {meta.requirements.length ? (
          <Section title="Requirements">
            <Card>
              <View style={{ gap: space.xs }}>
                {meta.requirements.map((req) => (
                  <Text key={req} variant="bodySmall" tone="soft">
                    • {req}
                  </Text>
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
                onChangeText={(txt) => setDraftNotes({ id, text: txt })}
                multiline
                maxLength={2000}
              />
              <Button
                title="Save note"
                size="sm"
                variant="secondary"
                onPress={async () => {
                  await launchpad.setNotes(id, notes);
                  setDraftNotes(null);
                  showToast({ message: 'Notes saved', tone: 'success' });
                }}
              />
            </View>
          </Card>
        </Section>

        {meta.tosNotes ? <Callout tone="info" title={`Leta never logs into ${meta.name} for you`} body={meta.tosNotes} /> : null}
      </View>
    </Screen>
  );
}

function TechReadinessBody() {
  const ops = useTechOps();
  const router = useRouter();
  const { space } = useTheme();
  const c = ops.toolkit.compliance;

  const [coiCoverage, setCoiCoverage] = useState(c.coiCoverage);
  const [coiExpiry, setCoiExpiry] = useState(c.coiExpiry);
  const [bgDate, setBgDate] = useState(c.backgroundCheckDate);
  const [drugDate, setDrugDate] = useState(c.drugScreenDate);
  const [einOrLlc, setEinOrLlc] = useState(c.einOrLlc);

  const score = [c.w9Ready, c.autoInsReady, Boolean(coiExpiry.trim()), Boolean(bgDate.trim()), ops.toolkit.gear.length >= 3].filter(
    Boolean
  ).length;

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
    <View style={{ gap: space.md }}>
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
          <Button
            title="Open Toolkit & Gear Locker"
            variant="secondary"
            icon="wrench"
            onPress={() => router.push(routes.accountToolkit())}
            testID="ready-open-toolkit"
          />
        </View>
      </Card>
    </View>
  );
}

function SignedInCustomerReadinessPanel() {
  const session = useSession();
  const jobs = useClientJobs();
  const apps = useClientApplications();
  const launchpad = useLaunchpad();
  const started = launchpad.items.filter((i) => i.status !== 'not_started' || i.stepsDone.length > 0).length;
  const approved = launchpad.items.filter((i) => i.status === 'approved').length;

  const checklist = useMemo(
    () =>
      buildAccountChecklist({
        role: 'customer',
        profile: session.status === 'signedIn' ? session.profile : null,
        entitlements: session.status === 'signedIn' ? session.entitlements : null,
        stats: {
          clientJobsCount: jobs.data.length,
          importedJobsCount: jobs.data.filter((j) => Boolean(j.import)).length,
          clientAppsCount: apps.data.length,
          launchpadStarted: started,
          launchpadApproved: approved,
        },
      }),
    [session, jobs.data, apps.data, started, approved]
  );

  return (
    <ChecklistCard
      title={checklist.title}
      subtitle={checklist.subtitle}
      doneCount={checklist.doneCount}
      totalCount={checklist.totalCount}
      items={checklist.items}
      testID="ready-customer-card"
    />
  );
}

function CustomerReadinessBody({ signedIn }: { signedIn: boolean }) {
  const ops = useTechOps();
  const router = useRouter();
  const { space } = useTheme();
  const cr = ops.customerReadiness;
  const preview = useMemo(() => buildAccountChecklist({ role: 'customer' }), []);

  const [netTermsDraft, setNetTermsDraft] = useState<string | null>(null);
  const [corridorDraft, setCorridorDraft] = useState<string | null>(null);
  const [pocDraft, setPocDraft] = useState<string | null>(null);

  const netTermsLabel = netTermsDraft ?? cr.netTermsLabel;
  const corridorStates = corridorDraft ?? cr.corridorStates;
  const escalationPoc = pocDraft ?? cr.escalationPoc;
  const dispatchScore = [cr.dispatchBriefReady, cr.coiRequiredReady, cr.netTermsReady].filter(Boolean).length;

  const saveCustomerDispatch = () => {
    ops.updateCustomerReadiness({
      netTermsLabel: netTermsLabel.trim() || 'Net 15',
      corridorStates: corridorStates.trim() || 'GA, SC, NC, VA, MD, DC',
      escalationPoc: escalationPoc.trim(),
    });
    setNetTermsDraft(null);
    setCorridorDraft(null);
    setPocDraft(null);
    showToast({ message: 'Customer dispatch preferences saved', tone: 'success' });
  };

  return (
    <View style={{ gap: space.md }} testID="ready-customer-body">
      {signedIn ? (
        <SignedInCustomerReadinessPanel />
      ) : (
        <ChecklistCard
          title="Hiring & Dispatch Setup Preview"
          subtitle="Create a free Customer account to track live jobs, applicants, and state vendor portals."
          doneCount={0}
          totalCount={preview.totalCount}
          items={preview.items}
          testID="ready-customer-preview"
        />
      )}

      <Section title="Dispatch standards & vendor policy">
        <Card>
          <View style={{ gap: space.sm }}>
            <KeyValueRow label="Dispatch standards ready" value={`${dispatchScore} / 3`} />
            <ProgressBar value={dispatchScore / 3} accessibilityLabel="Customer dispatch readiness" />
            <SwitchRow
              label="Site brief, POC & NTE scope standardized"
              description="Work orders include site address, entry POC/IVR check-in, and clear NTE caps."
              value={cr.dispatchBriefReady}
              onValueChange={(v) => ops.updateCustomerReadiness({ dispatchBriefReady: v })}
              testID="cust-ready-brief"
            />
            <SwitchRow
              label="Subcontractor W-9 / COI intake ready"
              description="Require $1M GL COI & W-9 on file when dispatching or subcontracting commercial bids."
              value={cr.coiRequiredReady}
              onValueChange={(v) => ops.updateCustomerReadiness({ coiRequiredReady: v })}
              testID="cust-ready-coi"
            />
            <SwitchRow
              label="Contractor payout terms confirmed"
              description="Approve invoice review SLA and Net payment terms so 1099 techs bid faster."
              value={cr.netTermsReady}
              onValueChange={(v) => ops.updateCustomerReadiness({ netTermsReady: v })}
              testID="cust-ready-terms"
            />
            <TextField
              label="Preferred payout schedule"
              value={netTermsLabel}
              onChangeText={setNetTermsDraft}
              placeholder="e.g. Net 15 or Weekly Friday"
            />
            <TextField
              label="Target dispatch corridor"
              value={corridorStates}
              onChangeText={setCorridorDraft}
              placeholder="e.g. GA, SC, NC, VA, MD, DC"
            />
            <TextField
              label="On-call dispatch escalation contact"
              value={escalationPoc}
              onChangeText={setPocDraft}
              placeholder="NOC / ops phone or email"
            />
            <Button title="Save customer readiness" onPress={saveCustomerDispatch} testID="cust-ready-save" />
          </View>
        </Card>
      </Section>

      <Section title="Quick customer actions">
        <Card>
          <View style={{ gap: space.sm }}>
            <Button
              title={signedIn ? 'Post a work order now' : 'Create free Customer account'}
              icon="plus"
              onPress={() => router.push(signedIn ? routes.clientEdit('new') : routes.signUp('customer', '/client/new'))}
              testID="ready-customer-primary"
            />
            {signedIn ? (
              <Button
                title="Import email / CSV work orders"
                variant="secondary"
                icon="clipboard"
                onPress={() => router.push(routes.clientImport())}
              />
            ) : null}
            <Button
              title={`Managed dispatch: ${SUPPORT_PHONE_DISPLAY}`}
              variant="ghost"
              icon="phone"
              onPress={() => void callPhone(SUPPORT_PHONE_RAW)}
            />
          </View>
        </Card>
      </Section>
    </View>
  );
}

export function LaunchpadReadinessScreen() {
  const session = useSession();
  const { space } = useTheme();
  const role = session.status === 'signedIn' ? session.role : null;
  const [guestTrack, setGuestTrack] = useState<'technician' | 'customer'>('technician');

  const activeTrack = role === 'customer' ? 'customer' : role === 'field_tech' ? 'technician' : guestTrack;

  return (
    <Screen testID="launchpad-readiness-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">{activeTrack === 'customer' ? 'Customer Hiring Readiness' : 'Marketplace Readiness'}</Text>
          <Text tone="soft">
            {activeTrack === 'customer'
              ? 'Confirm your company identity, service state, and first work order so vetted techs can respond fast.'
              : 'Track your W-9, General Liability COI, screenings, and toolkit so buyers approve your profile faster.'}
          </Text>
        </View>

        {!role ? (
          <SegmentedControl
            value={guestTrack}
            options={[
              { value: 'technician', label: '1099 Technician' },
              { value: 'customer', label: 'Hiring Customer' },
            ]}
            onChange={(v) => setGuestTrack(v as 'technician' | 'customer')}
          />
        ) : null}

        {activeTrack === 'customer' ? <CustomerReadinessBody signedIn={role === 'customer'} /> : <TechReadinessBody />}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
});
