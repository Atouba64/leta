import { formatLocation, formatPay, importJson, importText, JOB_KIND_LABELS, JOB_KINDS, SKILLS, US_STATES } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { AccountNotices } from '@/components/AccountNotices';
import {
  clientJobAction,
  clientSaveJobs,
  JOB_STATUS_LABELS,
  useClientApplications,
  useClientJobDoc,
  useClientJobs,
  type ClientJobPayload,
  type JobKind,
  type WorkType,
} from '@/data';
import { ensurePushPermission } from '@/features/notifications/public';
import { formatDate, relativeTime, routes, useSignedIn } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import {
  Badge,
  Button,
  Callout,
  Card,
  Chip,
  confirm,
  DateField,
  EmptyState,
  ErrorState,
  FormFooter,
  KeyValueRow,
  RadioGroup,
  Screen,
  Section,
  SelectField,
  showToast,
  Skeleton,
  SwitchRow,
  TagInput,
  Text,
  TextField,
} from '@/ui';

const KIND_LABELS: Record<string, string> = JOB_KIND_LABELS;

const CLIENT_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'pending_review', label: 'In review' },
  { id: 'draft', label: 'Drafts' },
  { id: 'closed', label: 'Closed' },
  { id: 'rejected', label: 'Needs changes' },
];

const STATE_OPTIONS = Object.entries(US_STATES)
  .map(([code, name]) => ({ value: code, label: `${name} (${code})` }))
  .sort((a, b) => a.label.localeCompare(b.label));

function statusTone(status: string) {
  if (status === 'open') return 'success';
  if (status === 'pending_review') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'neutral';
}

/* ------------------------------------------------------------------ My Jobs */

export function ClientJobsScreen() {
  const { filter: initialFilter } = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState(Array.isArray(initialFilter) ? (initialFilter[0] ?? 'all') : (initialFilter ?? 'all'));
  const jobs = useClientJobs();
  const router = useRouter();
  const { space } = useTheme();

  const filtered = useMemo(() => {
    if (filter === 'all') return jobs.data;
    return jobs.data.filter((j) => j.status === filter);
  }, [jobs.data, filter]);

  return (
    <Screen testID="client-jobs-screen">
      <View style={{ gap: space.md }}>
        <AccountNotices />

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button title="Post a gig" icon="plus" onPress={() => router.push(routes.clientEdit('new'))} testID="client-post-btn" />
          <Button
            title="Import email / WO"
            icon="upload"
            variant="secondary"
            onPress={() => router.push(routes.clientImport())}
            testID="client-import-btn"
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
          {CLIENT_FILTERS.map((f) => (
            <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} />
          ))}
        </ScrollView>

        {jobs.loading && !jobs.data.length ? (
          <Skeleton lines={4} />
        ) : jobs.error && !jobs.data.length ? (
          <ErrorState message={friendlyError(jobs.error)} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="briefcase"
            title={jobs.data.length ? 'No jobs with this status' : 'No posted jobs yet'}
            body="Post a work order directly on Leta or paste a ticket email to get applicants from our technician network."
            action={{ label: 'Post your first gig', onPress: () => router.push(routes.clientEdit('new')) }}
          />
        ) : (
          filtered.map((job) => (
            <Card key={job.id} onPress={() => router.push(routes.clientJob(job.id))} testID={`client-job-${job.id}`}>
              <View style={{ gap: space.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <Text variant="h3" style={{ flex: 1 }}>
                    {job.title}
                  </Text>
                  <Badge label={JOB_STATUS_LABELS[job.status] ?? job.status} tone={statusTone(job.status)} />
                </View>
                <Text variant="bodySmall" tone="soft">
                  {formatLocation(job.location) || 'Remote / US'} · {formatPay(job.pay) || 'Rate TBD'}
                </Text>
                <Text variant="caption" tone="muted">
                  {job.applicantCount ?? 0} applicant{(job.applicantCount ?? 0) === 1 ? '' : 's'} · Updated{' '}
                  {relativeTime(job.updatedAt ?? job.postedAt)}
                </Text>
              </View>
            </Card>
          ))
        )}

        <Card onPress={() => router.push(routes.launchpad('business'))} testID="client-open-launchpad">
          <View style={{ gap: space.xxs }}>
            <Text variant="h3">Hiring &amp; Vendor Launchpad</Text>
            <Text variant="bodySmall" tone="soft">
              Check off company dispatch readiness and register on SAM.gov, state eProcurement, and buyer portals.
            </Text>
          </View>
        </Card>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Client Job Detail */

export function ClientJobDetailScreen() {
  const { jobId } = useLocalSearchParams<{ jobId: string }>();
  const id = Array.isArray(jobId) ? jobId[0] : jobId;
  const docState = useClientJobDoc(id);
  const apps = useClientApplications(id);
  const router = useRouter();
  const { space } = useTheme();
  const [busy, setBusy] = useState(false);

  if (docState.loading) {
    return (
      <Screen testID="client-job-detail-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (docState.error) {
    return (
      <Screen testID="client-job-detail-error">
        <ErrorState message={friendlyError(docState.error)} />
      </Screen>
    );
  }

  const job = docState.data;
  if (!job) {
    return (
      <Screen testID="client-job-detail-missing">
        <EmptyState icon="briefcase" title="Job not found" action={{ label: 'Back to My jobs', onPress: () => router.replace(routes.clientJobs()) }} />
      </Screen>
    );
  }

  const runAction = async (action: 'publish' | 'close' | 'reopen' | 'delete') => {
    if (action === 'delete' || action === 'close') {
      const ok = await confirm({
        title: action === 'delete' ? 'Delete job post?' : 'Close this job post?',
        message: action === 'delete' ? 'This removes the job post permanently.' : 'Closing hides it from open job search. You can reopen it later.',
        confirmLabel: action === 'delete' ? 'Delete' : 'Close',
        destructive: action === 'delete',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await clientJobAction({ id: job.id, action });
      if (action === 'delete') {
        showToast({ message: 'Job deleted' });
        router.replace(routes.clientJobs());
      } else {
        showToast({ message: action === 'publish' ? 'Submitted for review' : `Job ${action === 'close' ? 'closed' : 'reopened'}`, tone: 'success' });
      }
    } catch (e) {
      showToast({ message: friendlyError(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="client-job-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <Badge label={JOB_STATUS_LABELS[job.status] ?? job.status} tone={statusTone(job.status)} />
          <Text variant="h1">{job.title}</Text>
          <Text variant="bodySmall" tone="soft">
            {KIND_LABELS[job.kind] ?? job.kind} · {job.workType} · {apps.data.length} applicant{apps.data.length === 1 ? '' : 's'}
          </Text>
        </View>

        {job.status === 'rejected' && job.moderation?.reason ? (
          <Callout tone="danger" title="Needs changes before publishing" body={job.moderation.reason} />
        ) : null}

        <Card>
          <KeyValueRow label="Location" value={formatLocation(job.location) || 'Remote / US'} />
          <KeyValueRow label="Pay" value={formatPay(job.pay) || job.payText || 'Not specified'} />
          {job.schedule?.estHours ? <KeyValueRow label="Est. hours" value={`${job.schedule.estHours} hrs`} /> : null}
          {job.schedule?.startDate ? <KeyValueRow label="Start date" value={formatDate(job.schedule.startDate)} /> : null}
          {job.expiresAt ? <KeyValueRow label="Closes" value={formatDate(job.expiresAt)} /> : null}
        </Card>

        {job.description || job.summary ? (
          <Card>
            <Text variant="body">{job.description || job.summary}</Text>
          </Card>
        ) : null}

        <View style={{ gap: space.xs }}>
          <Button
            title={`View applicants (${apps.data.length})`}
            icon="users"
            fullWidth
            onPress={() => router.push(routes.applicants({ jobId: job.id }))}
            testID="client-job-applicants"
          />
          <Button
            title="Edit post"
            icon="edit"
            variant="secondary"
            fullWidth
            onPress={() => router.push(routes.clientEdit(job.id))}
            testID="client-job-edit"
          />
          {job.status === 'draft' || job.status === 'rejected' ? (
            <Button title="Submit for Leta review" fullWidth loading={busy} onPress={() => void runAction('publish')} testID="client-job-publish" />
          ) : null}
          {job.status === 'open' || job.status === 'pending_review' ? (
            <Button title="Close job" variant="secondary" fullWidth loading={busy} onPress={() => void runAction('close')} testID="client-job-close" />
          ) : null}
          {job.status === 'closed' ? (
            <Button title="Reopen job" variant="secondary" fullWidth loading={busy} onPress={() => void runAction('reopen')} testID="client-job-reopen" />
          ) : null}
          <Button title="Delete job" variant="danger" fullWidth loading={busy} onPress={() => void runAction('delete')} testID="client-job-delete" />
        </View>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Client Create / Edit Job */

export function ClientEditJobScreen() {
  const { jobId } = useLocalSearchParams<{ jobId: string }>();
  const id = Array.isArray(jobId) ? jobId[0] : jobId;
  const isNew = !id || id === 'new';
  const session = useSignedIn();
  const docState = useClientJobDoc(isNew ? null : id);
  const router = useRouter();
  const { space } = useTheme();

  const existing = !isNew ? docState.data : null;

  const [title, setTitle] = useState(() => existing?.title ?? '');
  const [summary, setSummary] = useState(() => existing?.summary ?? '');
  const [description, setDescription] = useState(() => existing?.description ?? '');
  const [kind, setKind] = useState<JobKind>(() => existing?.kind ?? 'gig');
  const [workType, setWorkType] = useState<WorkType>(() => existing?.workType ?? 'onsite');
  const [company, setCompany] = useState(() => existing?.poster?.name ?? session.profile?.companyName ?? session.displayName ?? '');
  const [city, setCity] = useState(() => existing?.location?.city ?? '');
  const [stateCode, setStateCode] = useState<string | null>(() => existing?.location?.state ?? session.profile?.state ?? null);
  const [zip, setZip] = useState(() => existing?.location?.zip ?? '');
  const [remote, setRemote] = useState(() => Boolean(existing?.location?.remote));
  const [payPeriod, setPayPeriod] = useState<'hour' | 'job' | 'day'>(() =>
    existing?.pay?.period === 'job' ? 'job' : existing?.pay?.period === 'day' ? 'day' : 'hour'
  );
  const [payMin, setPayMin] = useState(() => (existing?.pay?.min != null ? String(existing.pay.min) : ''));
  const [payMax, setPayMax] = useState(() => (existing?.pay?.max != null ? String(existing.pay.max) : ''));
  const [estHours, setEstHours] = useState(() => (existing?.schedule?.estHours != null ? String(existing.schedule.estHours) : ''));
  const [startDate, setStartDate] = useState<string | null>(() => existing?.schedule?.startDate ?? null);
  const [expiresAt, setExpiresAt] = useState<string | null>(() => existing?.expiresAt ?? null);
  const [skills, setSkills] = useState<string[]>(() => existing?.skills ?? []);
  const [requirements, setRequirements] = useState<string[]>(() => existing?.requirements ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!isNew && docState.loading) {
    return (
      <Screen testID="client-edit-loading">
        <Skeleton lines={6} />
      </Screen>
    );
  }

  const toggleSkill = (skId: string) => {
    setSkills((prev) => (prev.includes(skId) ? prev.filter((x) => x !== skId) : [...prev, skId]));
  };

  const submit = async (publish: boolean) => {
    const cleanTitle = title.trim();
    if (cleanTitle.length < 4) {
      setErr('Enter a descriptive job title (at least 4 characters).');
      return;
    }
    const cleanZip = zip.trim();
    if (cleanZip && !/^\d{5}$/.test(cleanZip)) {
      setErr('Enter a 5-digit ZIP code or leave blank.');
      return;
    }
    const minN = payMin.trim() ? Number(payMin.trim()) : null;
    const maxN = payMax.trim() ? Number(payMax.trim()) : null;
    if (minN != null && (!Number.isFinite(minN) || minN < 0)) {
      setErr('Enter a valid minimum pay rate.');
      return;
    }
    if (maxN != null && (!Number.isFinite(maxN) || (minN != null && maxN < minN))) {
      setErr('Maximum pay must be >= minimum pay.');
      return;
    }
    const hrs = estHours.trim() ? Number(estHours.trim()) : null;
    if (hrs != null && (!Number.isFinite(hrs) || hrs <= 0)) {
      setErr('Estimated hours must be positive.');
      return;
    }

    const payload: ClientJobPayload = {
      ...(isNew ? {} : { id }),
      title: cleanTitle,
      summary: summary.trim() || undefined,
      description: description.trim() || summary.trim() || undefined,
      kind,
      workType,
      skills,
      location: {
        city: city.trim() || null,
        state: stateCode || null,
        zip: cleanZip || null,
        remote: remote || workType === 'remote',
      },
      pay: minN != null ? { min: minN, max: maxN, period: payPeriod, currency: 'USD' } : undefined,
      schedule: {
        startDate,
        endDate: null,
        durationLabel: hrs ? `${hrs} hrs est.` : null,
        estHours: hrs,
      },
      expiresAt,
      requirements,
      poster: {
        name: company.trim() || session.displayName || 'Direct Client',
        type: 'client',
      },
    };

    setBusy(true);
    setErr(null);
    try {
      const res = await clientSaveJobs({ jobs: [payload], publish });
      const savedId = res.saved[0]?.id ?? id;
      showToast({ message: publish ? 'Submitted to Leta for quick review!' : 'Draft saved', tone: 'success' });
      void ensurePushPermission({ reason: 'client_job' });
      router.replace(savedId ? routes.clientJob(savedId) : routes.clientJobs());
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="client-edit-screen">
      <View style={{ gap: space.md }}>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <TextField label="Job title" value={title} onChangeText={setTitle} placeholder="e.g. Replace 2 Verifone POS terminals" testID="edit-job-title" />
            <TextField label="Company / site poster name" value={company} onChangeText={setCompany} placeholder="Acme Retail IT" />
            <RadioGroup
              label="Engagement type"
              value={kind}
              onChange={(v) => setKind(v as JobKind)}
              options={JOB_KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] ?? k }))}
            />
            <RadioGroup
              label="Work location type"
              value={workType}
              onChange={(v) => setWorkType(v as WorkType)}
              options={[
                { value: 'onsite', label: 'Onsite dispatch' },
                { value: 'hybrid', label: 'Hybrid' },
                { value: 'remote', label: 'Remote' },
              ]}
            />
            <TextField label="Summary (optional)" value={summary} onChangeText={setSummary} placeholder="Short summary shown on job cards" />
            <TextField label="Full scope of work (optional)" value={description} onChangeText={setDescription} multiline placeholder="Detailed tasks, deliverables, deliverables contact process…" />
          </View>
        </Card>

        <Card>
          <View style={{ gap: space.md }}>
            <Text variant="h3">Location & schedule</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="City (optional)" value={city} onChangeText={setCity} placeholder="Atlanta" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="ZIP code (optional)" value={zip} onChangeText={setZip} keyboardType="number-pad" maxLength={5} placeholder="30301" />
              </View>
            </View>
            <SelectField label="State" placeholder="Select state" value={stateCode} options={STATE_OPTIONS} onChange={setStateCode} />
            <SwitchRow label="Remote-eligible" value={remote} onValueChange={setRemote} />
            <TextField label="Estimated onsite hours (optional)" value={estHours} onChangeText={setEstHours} keyboardType="decimal-pad" placeholder="2" />
            <DateField label="Target start date" value={startDate} onChange={setStartDate} clearable />
            <DateField label="Listing expires on" value={expiresAt} onChange={setExpiresAt} clearable />
          </View>
        </Card>

        <Card>
          <View style={{ gap: space.md }}>
            <Text variant="h3">Pay & requirements</Text>
            <RadioGroup
              label="Pay structure"
              value={payPeriod}
              onChange={setPayPeriod}
              options={[
                { value: 'hour', label: 'Hourly ($/hr)' },
                { value: 'job', label: 'Flat / fixed ticket ($)' },
                { value: 'day', label: 'Day rate ($/day)' },
              ]}
            />
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Min pay ($ optional)" value={payMin} onChangeText={setPayMin} keyboardType="decimal-pad" placeholder="55" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Max pay ($ optional)" value={payMax} onChangeText={setPayMax} keyboardType="decimal-pad" placeholder="75" />
              </View>
            </View>
            <View style={{ gap: space.xs }}>
              <Text variant="label">Required skills</Text>
              <View style={styles.chipWrap}>
                {SKILLS.map((sk) => (
                  <Chip key={sk.id} label={sk.label} selected={skills.includes(sk.id)} onPress={() => toggleSkill(sk.id)} />
                ))}
              </View>
            </View>
            <TagInput label="Tools / certs required" values={requirements} onChange={setRequirements} maxItems={12} maxLength={80} />
          </View>
        </Card>

        <FormFooter>
          <Button title="Submit to Leta" fullWidth loading={busy} onPress={() => void submit(true)} testID="edit-job-submit" />
          <Button title="Save as draft" variant="secondary" fullWidth disabled={busy} onPress={() => void submit(false)} testID="edit-job-draft" />
        </FormFooter>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Client Import */

type DraftJob = {
  id?: string;
  title: string;
  summary?: string;
  description?: string;
  kind?: string;
  workType?: string;
  skills?: string[];
  location?: { city?: string | null; state?: string | null; zip?: string | null; remote?: boolean };
  pay?: { min?: number | null; max?: number | null; period?: string | null };
  schedule?: { startDate?: string | null; endDate?: string | null; durationLabel?: string | null; estHours?: number | null };
  expiresAt?: string | null;
  requirements?: string[];
  poster?: { name?: string | null };
};

export function ClientImportScreen() {
  const session = useSignedIn();
  const router = useRouter();
  const { space } = useTheme();
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const parsed = useMemo(() => {
    const t = raw.trim();
    if (!t) return { drafts: [] as DraftJob[], errors: [] as { row: number; reason: string }[] };
    const ctx = { clientId: session.uid } as unknown as { clientId?: null };
    if (t.startsWith('{') || t.startsWith('[')) return importJson(t, ctx) as unknown as { drafts: DraftJob[]; errors: { row: number; reason: string }[] };
    return importText(t, ctx) as unknown as { drafts: DraftJob[]; errors: { row: number; reason: string }[] };
  }, [raw, session.uid]);

  const saveDrafts = async (publish: boolean) => {
    if (!parsed.drafts.length) {
      setErr('Paste a work order email or JSON first.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const payloads: ClientJobPayload[] = parsed.drafts.map((d) => ({
        title: d.title,
        summary: d.summary || undefined,
        description: d.description || undefined,
        kind: (['gig', 'contract', 'bid', 'job'].includes(d.kind ?? '') ? d.kind : 'gig') as JobKind,
        workType: (['onsite', 'remote', 'hybrid'].includes(d.workType ?? '') ? d.workType : 'onsite') as WorkType,
        skills: d.skills ?? [],
        location: {
          city: d.location?.city ?? null,
          state: d.location?.state ?? null,
          zip: d.location?.zip ?? null,
          remote: Boolean(d.location?.remote),
        },
        pay:
          d.pay?.min != null
            ? {
                min: d.pay.min,
                max: d.pay.max ?? null,
                period: d.pay.period === 'job' ? 'job' : d.pay.period === 'day' ? 'day' : 'hour',
                currency: 'USD',
              }
            : undefined,
        schedule: {
          startDate: d.schedule?.startDate ?? null,
          endDate: d.schedule?.endDate ?? null,
          durationLabel: d.schedule?.durationLabel ?? null,
          estHours: d.schedule?.estHours ?? null,
        },
        expiresAt: d.expiresAt ?? null,
        requirements: d.requirements ?? [],
        poster: { name: d.poster?.name || session.profile?.companyName || session.displayName || 'Client', type: 'client' },
      }));
      await clientSaveJobs({ jobs: payloads, publish });
      showToast({
        message: publish ? `${payloads.length} job submitted for Leta review` : `${payloads.length} draft saved`,
        tone: 'success',
      });
      router.replace(routes.clientJobs());
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="client-import-screen">
      <View style={{ gap: space.md }}>
        <Text variant="h1">Import work order text or JSON</Text>
        <Text tone="soft">
          Paste a work order email, partner scope note, or Schema.org JobPosting JSON. We extract title, skills, pay, and location into Leta drafts.
        </Text>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <TextField
            label="Paste work order text or JSON"
            value={raw}
            onChangeText={setRaw}
            multiline
            placeholder="Low-voltage Cat6 drop in Danville, VA 24541. $180 flat, est 3 hours. Bring crimper and laptop."
            testID="client-import-input"
          />
        </Card>

        {parsed.drafts.length > 0 ? (
          <Section title={`Preview (${parsed.drafts.length})`}>
            {parsed.drafts.map((d, idx) => (
              <Card key={`${idx}-${d.id ?? d.title}`}>
                <View style={{ gap: space.xxs }}>
                  <Text variant="h3">{d.title}</Text>
                  <Text variant="bodySmall" tone="soft">
                    {formatLocation(d.location) || 'Remote / US'} · {formatPay(d.pay) || 'Rate TBD'}
                  </Text>
                </View>
              </Card>
            ))}
          </Section>
        ) : null}

        <FormFooter>
          <Button
            title="Submit to Leta review"
            fullWidth
            loading={busy}
            disabled={!parsed.drafts.length}
            onPress={() => void saveDrafts(true)}
            testID="client-import-publish"
          />
          <Button
            title="Save as drafts"
            variant="secondary"
            fullWidth
            disabled={busy || !parsed.drafts.length}
            onPress={() => void saveDrafts(false)}
            testID="client-import-draft"
          />
        </FormFooter>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipsRow: { flexDirection: 'row', gap: 8, paddingVertical: 2 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
