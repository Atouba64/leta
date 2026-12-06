import { recommendedJobsForProfile } from '@leta/core';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

import { AccountNotices } from '@/components/AccountNotices';
import {
  APPLICATION_STATUS_LABELS,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_RAW,
  TRACKER_IN_PLAY,
  useJobsFeed,
  useLaunchpad,
  useSavedJobs,
  useTechApplications,
  useTechOps,
  useTracker,
} from '@/data';
import { JobCard } from '@/features/jobs/public';
import { callPhone, daysUntilYmd, formatDate, formatMoney, routes, useSignedIn } from '@/lib';
import { useTheme } from '@/theme';
import { Badge, Button, Card, EmptyState, ListItem, Screen, Section, StatTile, Text } from '@/ui';

export function WorkOverviewScreen() {
  const session = useSignedIn();
  const router = useRouter();
  const feed = useJobsFeed();
  const tracker = useTracker();
  const apps = useTechApplications();
  const saved = useSavedJobs();
  const launchpad = useLaunchpad();
  const ops = useTechOps();
  const { space } = useTheme();

  const dueTracker = useMemo(
    () =>
      tracker.items.filter((t) => {
        if (!TRACKER_IN_PLAY.includes((t.status || 'interested') as (typeof TRACKER_IN_PLAY)[number])) return false;
        const d = daysUntilYmd(t.followUpAt);
        return Number.isFinite(d) && d <= 0;
      }),
    [tracker.items]
  );

  const activeApps = useMemo(
    () => apps.data.filter((a) => a.status === 'submitted' || a.status === 'shortlisted' || a.status === 'hired'),
    [apps.data]
  );

  const approvedLaunchpad = useMemo(
    () => launchpad.items.filter((i) => i.status === 'approved').length,
    [launchpad.items]
  );
  const inProgressLaunchpad = useMemo(
    () => launchpad.items.filter((i) => i.status === 'in_progress' || (i.status === 'not_started' && i.stepsDone.length > 0)).length,
    [launchpad.items]
  );

  const recommended = useMemo(
    () => recommendedJobsForProfile(feed.jobs, session.profile ?? {}, { limit: 3 }),
    [feed.jobs, session.profile]
  );

  return (
    <Screen refreshing={feed.refreshing} onRefresh={() => void feed.refresh()} testID="work-overview-screen">
      <View style={{ gap: space.md }}>
        <AccountNotices />

        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Hi {session.displayName?.split(' ')[0] || 'Tech'}</Text>
          <Text tone="soft">Your 1099 applications, follow-ups, and matched dispatches in one place.</Text>
        </View>

        <View style={styles.statsRow}>
          <StatTile
            label="Applications"
            value={activeApps.length}
            onPress={() => router.push(routes.applications())}
            testID="stat-apps"
          />
          <StatTile
            label="Tracker"
            value={tracker.items.length}
            onPress={() => router.push(routes.tracker())}
            testID="stat-tracker"
          />
          <StatTile
            label="Saved"
            value={saved.items.length}
            onPress={() => router.push(routes.savedJobs())}
            testID="stat-saved"
          />
        </View>

        <Section title="Quick workspaces">
          <Card>
            <ListItem
              title="Application Tracker"
              subtitle={dueTracker.length ? `${dueTracker.length} follow-up due` : `${tracker.items.length} tracked opportunities`}
              chevron
              onPress={() => router.push(routes.tracker())}
            />
            <ListItem
              title="Leta Applications"
              subtitle={`${activeApps.length} active · track shortlist & hires`}
              chevron
              onPress={() => router.push(routes.applications())}
            />
            <ListItem
              title="Saved Jobs"
              subtitle={`${saved.items.length} bookmarked`}
              chevron
              onPress={() => router.push(routes.savedJobs())}
            />
            <ListItem
              title="Partner Launchpad"
              subtitle={`${approvedLaunchpad} approved${inProgressLaunchpad ? ` · ${inProgressLaunchpad} in progress` : ''} · checklists & W-9/COI readiness`}
              chevron
              onPress={() => router.push(routes.launchpad())}
            />
          </Card>
        </Section>

        <Section title="Before, during & after the job">
          <Card>
            <ListItem
              title="Pre-Site & On-Site Field Workspace"
              subtitle="Dispatch checklist, shift timer, IVR log, scope changes & serials"
              chevron
              onPress={() => router.push(routes.workField('active-dispatch', { title: 'Current Field Dispatch' }))}
              testID="work-open-field"
            />
            <ListItem
              title="After-Job Closeout Pack"
              subtitle="Sign-off report generator, deliverables & client email"
              chevron
              onPress={() => router.push(routes.workCloseout('active-dispatch'))}
              testID="work-open-closeout"
            />
            <ListItem
              title="Invoices & Net-15/30 Payouts"
              subtitle={`${ops.invoices.filter((i) => i.status !== 'paid').length} unpaid · track due dates & reminders`}
              chevron
              onPress={() => router.push(routes.workInvoices())}
              testID="work-open-invoices"
            />
            <ListItem
              title="Mileage & 1099 Tax Log"
              subtitle={`${formatMoney(ops.mileageDeductionTotal)} tracked deductions`}
              chevron
              onPress={() => router.push(routes.workExpenses())}
              testID="work-open-expenses"
            />
            <ListItem
              title="Toolkit & Compliance Locker"
              subtitle={`${ops.toolkit.gear.length} tools verified · W-9 & COI`}
              chevron
              onPress={() => router.push(routes.workToolkit())}
              testID="work-open-toolkit"
            />
            <ListItem
              title="Counter-Offer & Rate Card"
              subtitle="Build counter bids & copy negotiation scripts"
              chevron
              onPress={() => router.push(routes.calculatorNegotiate())}
              testID="work-open-negotiate"
            />
          </Card>
        </Section>

        {dueTracker.length > 0 ? (
          <Section title="Follow-ups due">
            <Card>
              <View style={{ gap: space.xs }}>
                {dueTracker.slice(0, 3).map((t) => (
                  <ListItem
                    key={t.id}
                    title={t.title || 'Tracked ticket'}
                    subtitle={`${t.sourceName || 'External'} · Due ${t.followUpAt ? formatDate(t.followUpAt) : 'today'}`}
                    right={<Badge label="Due" tone="warning" />}
                    onPress={() => router.push(routes.trackerItem(t.id))}
                  />
                ))}
              </View>
            </Card>
          </Section>
        ) : null}

        {activeApps.length > 0 ? (
          <Section title="Recent applications">
            <Card>
              {activeApps.slice(0, 3).map((a) => (
                <ListItem
                  key={a.id}
                  title={a.jobTitle || 'Leta Gig'}
                  subtitle={a.availability || 'Submitted'}
                  right={
                    <Badge
                      label={APPLICATION_STATUS_LABELS[a.status]}
                      tone={a.status === 'hired' ? 'success' : a.status === 'shortlisted' ? 'accent' : 'neutral'}
                    />
                  }
                  chevron
                  onPress={() => router.push(routes.application(a.id))}
                />
              ))}
            </Card>
          </Section>
        ) : null}

        <Section title="Recommended 1099 gigs">
          {recommended.length > 0 ? (
            <View style={{ gap: space.sm }}>
              {recommended.map((job) => (
                <JobCard key={job.id} job={job} />
              ))}
              <Button title="Browse all open work" variant="secondary" onPress={() => router.push(routes.jobs())} />
            </View>
          ) : (
            <EmptyState
              icon="briefcase"
              title="Personalize your feed"
              body="Add your skills, phone number, and home ZIP in Profile to match local 1099 work orders."
              action={{ label: 'Update profile', onPress: () => router.push(routes.profile()) }}
            />
          )}
        </Section>

        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="h3">Need dispatch help or want direct ticket offers?</Text>
            <Text variant="bodySmall" tone="soft">
              Call or text Leta’s dispatch team directly at {SUPPORT_PHONE_DISPLAY}.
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
  statsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
