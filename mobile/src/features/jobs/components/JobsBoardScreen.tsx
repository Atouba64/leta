import { FlashList } from '@shopify/flash-list';
import {
  adaptiveSearchJobs,
  emptyQuery,
  explainSearchQuery,
  recommendedJobsForProfile,
  skillLabel,
  US_STATES,
} from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AccountNotices } from '@/components/AccountNotices';
import { SUPPORT_PHONE_DISPLAY, SUPPORT_PHONE_RAW, useJobsFeed, useSavedJobs, useSavedSearches, useTracker } from '@/data';
import type { Job, JobQuery } from '@/data';
import { callPhone, kv, routes, toPath, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Badge, Button, Callout, Card, Chip, EmptyState, ErrorState, Icon, OfflineBanner, Text, TextField } from '@/ui';

import { JobCard, JobCardSkeleton } from './JobCard';

type SearchParams = {
  q?: string;
  state?: string;
  skill?: string;
  kind?: string;
  remote?: string;
  min?: string;
  apply?: string;
  sort?: string;
  group?: string;
  source?: string;
};

function strParam(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

const STATES_MAP: Record<string, string> = US_STATES;

const REGIONAL_CORRIDOR_STATES = ['GA', 'SC', 'NC', 'VA', 'MD', 'DC'];

export function JobsBoardScreen() {
  const params = useLocalSearchParams<SearchParams>();
  const router = useRouter();
  const feed = useJobsFeed();
  const session = useSession();
  const savedSearches = useSavedSearches();
  const savedJobs = useSavedJobs();
  const tracker = useTracker();
  const { colors, radius, space } = useTheme();

  const paramQ = strParam(params.q);
  const [searchDraft, setSearchDraft] = useState<{ param: string; value: string } | null>(null);
  const searchText = searchDraft?.param === paramQ ? searchDraft.value : paramQ;
  const setSearchText = (value: string) => setSearchDraft({ param: paramQ, value });

  const urlState = strParam(params.state).toUpperCase();
  const urlSkill = strParam(params.skill);
  const urlKind = strParam(params.kind);
  const urlRemote = strParam(params.remote) === '1' || strParam(params.remote) === 'true';
  const urlMinHourly = Number(strParam(params.min)) || null;
  const urlApplyMode = strParam(params.apply);
  const urlSort = strParam(params.sort) || 'relevance';
  const urlGroup = strParam(params.group);
  const urlSourceId = strParam(params.source);

  const [quickLetaOnly, setQuickLetaOnly] = useState(false);
  const [quick1099Only, setQuick1099Only] = useState(false);
  const [quickBidsOnly, setQuickBidsOnly] = useState(false);
  const [quickRemote, setQuickRemote] = useState(false);
  const [quickMyState, setQuickMyState] = useState(false);
  const [quickRegional, setQuickRegional] = useState(false);
  const [quickSavedOnly, setQuickSavedOnly] = useState(false);

  const userProfile = session.status === 'signedIn' ? session.profile : null;
  const homeState = userProfile?.state ? String(userProfile.state).toUpperCase() : null;
  const role = session.status === 'signedIn' ? session.role : null;
  const canUsePersonalLists = session.status !== 'signedIn' || role === 'field_tech';

  const effectiveQuery = useMemo(() => {
    const base = emptyQuery();
    const states = urlState
      ? [urlState]
      : quickMyState && homeState
        ? [homeState]
        : quickRegional
          ? REGIONAL_CORRIDOR_STATES
          : [];
    const kinds = urlKind
      ? [urlKind]
      : quick1099Only && quickBidsOnly
        ? ['gig', 'contract', 'bid']
        : quick1099Only
          ? ['gig', 'contract']
          : quickBidsOnly
            ? ['bid']
            : [];
    const applyModes = urlApplyMode ? [urlApplyMode] : quickLetaOnly ? ['leta'] : [];
    return {
      ...base,
      q: searchText,
      states,
      skills: urlSkill ? [urlSkill] : [],
      kinds,
      groups: urlGroup ? [urlGroup] : [],
      sourceIds: urlSourceId ? [urlSourceId] : [],
      applyModes,
      remote: urlRemote || quickRemote,
      minHourly: urlMinHourly,
      sort: urlSort,
    };
  }, [
    searchText,
    urlState,
    urlSkill,
    urlKind,
    urlGroup,
    urlSourceId,
    urlApplyMode,
    urlRemote,
    urlMinHourly,
    urlSort,
    quickMyState,
    homeState,
    quickRegional,
    quick1099Only,
    quickBidsOnly,
    quickLetaOnly,
    quickRemote,
  ]);

  const hasFilters = Boolean(
    urlState ||
      urlSkill ||
      urlKind ||
      urlGroup ||
      urlSourceId ||
      urlApplyMode ||
      urlRemote ||
      urlMinHourly ||
      quickLetaOnly ||
      quick1099Only ||
      quickBidsOnly ||
      quickRemote ||
      quickMyState ||
      quickRegional ||
      quickSavedOnly ||
      searchText.trim()
  );

  const filterBadgeCount = [urlState, urlSkill, urlKind, urlGroup, urlSourceId, urlApplyMode, urlRemote, urlMinHourly].filter(Boolean).length;

  const baseFeedJobs = useMemo(
    () => (quickSavedOnly ? feed.jobs.filter((j) => savedJobs.isSaved(j.id)) : feed.jobs),
    [feed.jobs, quickSavedOnly, savedJobs]
  );

  const searchOutcome = useMemo(
    () => adaptiveSearchJobs(baseFeedJobs, effectiveQuery),
    [baseFeedJobs, effectiveQuery]
  );

  const insight = useMemo(() => explainSearchQuery(searchText), [searchText]);

  const recommended = useMemo(() => {
    if (hasFilters || !feed.jobs.length) return [];
    const prof = userProfile ?? { skills: [], state: null, zip: null };
    return recommendedJobsForProfile(feed.jobs, prof, { limit: 4 });
  }, [hasFilters, feed.jobs, userProfile]);

  const clearAll = () => {
    setSearchText('');
    setQuickLetaOnly(false);
    setQuick1099Only(false);
    setQuickBidsOnly(false);
    setQuickRemote(false);
    setQuickMyState(false);
    setQuickRegional(false);
    setQuickSavedOnly(false);
    router.replace(routes.jobs());
  };

  const openFilters = () => {
    router.push({
      pathname: '/jobs/filters',
      params: {
        q: searchText,
        state: urlState,
        skill: urlSkill,
        kind: urlKind,
        remote: urlRemote ? '1' : '',
        min: urlMinHourly ? String(urlMinHourly) : '',
        apply: urlApplyMode,
        sort: urlSort,
      },
    });
  };

  const saveThisSearch = () => {
    const draft: JobQuery = {
      q: effectiveQuery.q,
      skills: effectiveQuery.skills,
      kinds: effectiveQuery.kinds,
      categories: effectiveQuery.categories,
      groups: effectiveQuery.groups,
      states: effectiveQuery.states,
      remote: effectiveQuery.remote,
      minHourly: effectiveQuery.minHourly,
      sourceIds: effectiveQuery.sourceIds,
      applyModes: effectiveQuery.applyModes,
    };
    kv.setJSONSync('leta:draftAlertQuery', draft);
    if (session.status !== 'signedIn') {
      router.push(routes.signIn(toPath(routes.jobs({ q: searchText.trim() || undefined }))));
      return;
    }
    router.push(routes.savedSearch('new', { fromFeed: '1' }));
  };

  const renderHeader = () => (
    <View style={{ gap: space.sm, paddingBottom: space.sm }}>
      <AccountNotices />

      {session.status === 'signedOut' ? (
        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="h3">1099 Field IT & Tech Dispatch</Text>
            <Text variant="bodySmall" tone="soft">
              Apply directly in Leta or launch partner work orders. Sign up in 30 seconds to get daily gig matches by phone & email.
            </Text>
            <View style={styles.rowWrap}>
              <Button
                title="Join as 1099 tech"
                size="sm"
                onPress={() => router.push(routes.signUp('field_tech', '/jobs'))}
                testID="jobs-guest-signup"
              />
              <Button
                title="Sign in"
                size="sm"
                variant="secondary"
                onPress={() => router.push(routes.signIn('/jobs'))}
                testID="jobs-guest-signin"
              />
            </View>
          </View>
        </Card>
      ) : null}

      <View style={styles.searchRow}>
        <View style={{ flex: 1 }}>
          <TextField
            label="Search 1099 gigs, skills, tools, or ZIP"
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Try: cat6, crimper, 24541, verifone, smart hands…"
            returnKeyType="search"
            autoCorrect={false}
            testID="jobs-search-input"
          />
        </View>
        {searchText ? (
          <Pressable
            onPress={() => setSearchText('')}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            style={[styles.clearBtn, { borderColor: colors.borderInput, borderRadius: radius.sm, backgroundColor: colors.surface }]}
            testID="jobs-search-clear"
          >
            <Icon name="x" size={18} color={colors.text} />
          </Pressable>
        ) : null}
      </View>

      {searchText.trim().length >= 2 && insight.hints.length > 0 ? (
        <View style={styles.rowWrap}>
          {insight.hints.slice(0, 4).map((h: string) => (
            <Badge key={h} label={`Matching: ${h}`} tone="accent" />
          ))}
        </View>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
        <Chip
          label="1099 Gigs"
          selected={quick1099Only || urlKind === 'gig'}
          onPress={() => setQuick1099Only((v) => !v)}
          testID="chip-1099"
        />
        <Chip
          label="Gov Bids"
          selected={quickBidsOnly || urlKind === 'bid'}
          onPress={() => setQuickBidsOnly((v) => !v)}
          testID="chip-bids"
        />
        <Chip
          label="Remote"
          selected={quickRemote || urlRemote}
          onPress={() => setQuickRemote((v) => !v)}
          testID="chip-remote"
        />
        {homeState ? (
          <Chip
            label={`Near ${STATES_MAP[homeState] ? homeState : homeState}`}
            selected={quickMyState || urlState === homeState}
            onPress={() => setQuickMyState((v) => !v)}
            testID="chip-my-state"
          />
        ) : (
          <Chip
            label="SE & DMV"
            selected={quickRegional}
            onPress={() => setQuickRegional((v) => !v)}
            testID="chip-regional"
          />
        )}
        <Chip
          label="Apply in Leta"
          selected={quickLetaOnly || urlApplyMode === 'leta'}
          onPress={() => setQuickLetaOnly((v) => !v)}
          testID="chip-apply-leta"
        />
        {canUsePersonalLists ? (
          <Chip
            label={`Saved (${savedJobs.items.length})`}
            selected={quickSavedOnly}
            onPress={() => setQuickSavedOnly((v) => !v)}
            testID="chip-saved"
          />
        ) : null}
        <Chip
          label={filterBadgeCount ? `Filters (${filterBadgeCount})` : 'Filters'}
          selected={filterBadgeCount > 0}
          onPress={openFilters}
          testID="chip-all-filters"
        />
        {hasFilters ? <Chip label="Reset" onPress={clearAll} testID="chip-reset" /> : null}
      </ScrollView>

      <View style={styles.summaryBlock}>
        <Text variant="bodySmall" tone="soft" testID="jobs-count">
          {feed.status === 'loading' && !feed.jobs.length
            ? 'Loading 1099 opportunities…'
            : `${searchOutcome.jobs.length} ${searchOutcome.jobs.length === 1 ? 'opportunity' : 'opportunities'}${urlSkill ? ` · ${skillLabel(urlSkill)}` : ''}${feed.usingPublicFallback ? ' · Live public & gov feeds' : ''}`}
        </Text>
        <View style={styles.rowWrap}>
          {canUsePersonalLists ? (
            <Button
              title={savedJobs.items.length ? `Saved (${savedJobs.items.length})` : 'Saved'}
              variant="ghost"
              size="sm"
              onPress={() => router.push(role === 'field_tech' ? routes.savedJobs() : routes.jobsSaved())}
              testID="jobs-saved-link"
            />
          ) : null}
          {canUsePersonalLists ? (
            <Button
              title={tracker.items.length ? `Tracker (${tracker.items.length})` : 'Tracker'}
              variant="ghost"
              size="sm"
              onPress={() => router.push(role === 'field_tech' ? routes.tracker() : routes.jobsTracker())}
              testID="jobs-tracker-link"
            />
          ) : null}
          <Button
            title={session.status === 'signedIn' ? `Save search (${savedSearches.items.length})` : 'Save search'}
            variant="ghost"
            size="sm"
            icon="bell"
            onPress={saveThisSearch}
            testID="jobs-save-search"
          />
          {role === 'field_tech' ? (
            <Button
              title="Alerts"
              variant="ghost"
              size="sm"
              onPress={() => router.push(routes.savedSearches())}
              testID="jobs-saved-searches-link"
            />
          ) : null}
        </View>
      </View>

      {searchOutcome.mode !== 'exact' && searchOutcome.jobs.length > 0 ? (
        <Callout
          tone="info"
          title={searchOutcome.mode === 'adaptive' ? 'Broadened search to keep results relevant' : 'Related 1099 opportunities'}
          body={`No exact all-word match for “${searchText.trim()}”, so we matched your tools, skills, or ZIP region.`}
          action={{ label: 'Reset filters', onPress: clearAll }}
        />
      ) : null}

      {recommended.length > 0 && !hasFilters ? (
        <View style={{ gap: space.xs }}>
          <View style={styles.summaryRow}>
            <Text variant="label" tone="accent">
              RECOMMENDED FOR YOU
            </Text>
            <Button
              title="Edit skills"
              variant="ghost"
              size="sm"
              onPress={() => router.push(session.status === 'signedIn' ? routes.profile() : routes.signUp('field_tech', '/jobs'))}
            />
          </View>
          {recommended.map((rec: Job) => (
            <JobCard
              key={`rec-${rec.id}`}
              job={rec}
              onPress={() => router.push(routes.job(rec.id))}
              testID={`rec-job-${rec.id}`}
            />
          ))}
          <Text variant="label" tone="soft" style={{ marginTop: space.xs }}>
            ALL OPEN WORK ({searchOutcome.jobs.length})
          </Text>
        </View>
      ) : null}
    </View>
  );

  const renderFooter = () => (
    <View style={{ paddingTop: space.md, paddingBottom: space.xl }}>
      <Card>
        <View style={{ gap: space.xs }}>
          <Text variant="h3">Want urgent local 1099 dispatches by phone?</Text>
          <Text variant="bodySmall" tone="soft">
            Add your phone number and skills in Profile, or call Leta Dispatch directly at {SUPPORT_PHONE_DISPLAY}.
          </Text>
          <View style={styles.rowWrap}>
            <Button
              title={`Call ${SUPPORT_PHONE_DISPLAY}`}
              size="sm"
              icon="phone"
              variant="secondary"
              onPress={() => void callPhone(SUPPORT_PHONE_RAW)}
            />
            <Button
              title="Open Launchpad"
              size="sm"
              icon="rocket"
              variant="ghost"
              onPress={() => router.push(routes.launchpad())}
            />
          </View>
        </View>
      </Card>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]} testID="jobs-board-screen">
      <OfflineBanner />
      {feed.status === 'loading' && !feed.jobs.length ? (
        <View style={{ padding: space.md, gap: space.sm }}>
          {renderHeader()}
          <JobCardSkeleton />
          <JobCardSkeleton />
          <JobCardSkeleton />
        </View>
      ) : feed.status === 'error' && !feed.jobs.length ? (
        <View style={{ padding: space.md }}>
          <ErrorState
            title="Couldn’t load jobs"
            message={feed.error ? friendlyError(feed.error) : 'Check your connection and try again.'}
            onRetry={() => void feed.refresh()}
          />
        </View>
      ) : (
        <FlashList
          data={searchOutcome.jobs as Job[]}
          keyExtractor={(item: Job) => item.id}
          renderItem={({ item }: { item: Job }) => (
            <View style={{ marginBottom: space.sm }}>
              <JobCard
                job={item}
                onPress={() => router.push(routes.job(item.id))}
                testID={`job-card-${item.id}`}
              />
            </View>
          )}
          ListHeaderComponent={renderHeader()}
          ListFooterComponent={searchOutcome.jobs.length > 0 ? renderFooter() : null}
          ListEmptyComponent={
            <EmptyState
              icon="search"
              title="No matching gigs right now"
              body="Try clearing a filter or searching by ZIP code, state, or tool name (like cat6, toast, or verifone)."
              action={{ label: 'Show all jobs', onPress: clearAll, testID: 'jobs-empty-reset' }}
            />
          }
          contentContainerStyle={{ padding: space.md }}
          refreshing={feed.refreshing}
          onRefresh={() => void feed.refresh()}
          keyboardShouldPersistTaps="handled"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  searchRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  clearBtn: { width: 48, height: 48, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  summaryBlock: { gap: 4 },
  summaryRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
});
