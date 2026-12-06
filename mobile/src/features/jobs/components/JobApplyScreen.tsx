import { formatPay } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { applyToJob, AVAILABILITY_OPTIONS, useTechApplications } from '@/data';
import { ensurePushPermission } from '@/features/notifications/public';
import { routes, toPath, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme } from '@/theme';
import { Button, Callout, Card, EmptyState, FormFooter, Screen, SelectField, showToast, Skeleton, Text, TextField } from '@/ui';

import { useResolvedJob } from './useResolvedJob';

const AVAIL_SELECT = AVAILABILITY_OPTIONS.map((v) => ({ value: v, label: v }));

export function JobApplyScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const session = useSession();
  const apps = useTechApplications();
  const { space } = useTheme();

  const { job, loading: loadingJob } = useResolvedJob(jobId);
  const [availability, setAvailability] = useState<string>(AVAILABILITY_OPTIONS[0]);
  const [rateDraft, setRateDraft] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const rate = rateDraft ?? (job?.pay?.min != null ? String(job.pay.min) : '');
  const setRate = setRateDraft;

  const applyPath = toPath(routes.jobApply(jobId || ''));

  if (session.status === 'signedOut') {
    return (
      <Screen testID="job-apply-signed-out">
        <EmptyState
          icon="user"
          title="Sign in to apply"
          body="Create a free 1099 technician account in 30 seconds to apply directly inside Leta."
          action={{
            label: 'Create tech account',
            onPress: () => router.push(routes.signUp('field_tech', applyPath)),
            testID: 'apply-goto-signup',
          }}
        />
        <Button
          title="Already have an account? Sign in"
          variant="secondary"
          fullWidth
          onPress={() => router.push(routes.signIn(applyPath))}
        />
      </Screen>
    );
  }

  if (session.status === 'signedIn' && session.role && session.role !== 'field_tech') {
    return (
      <Screen testID="job-apply-wrong-role">
        <Callout
          tone="info"
          title="Technician account required"
          body="Only 1099 technician accounts can apply to gigs. Sign in with your tech email to volunteer for this ticket."
        />
      </Screen>
    );
  }

  if (loadingJob) {
    return (
      <Screen testID="job-apply-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (!job) {
    return (
      <Screen testID="job-apply-missing">
        <EmptyState icon="briefcase" title="Job not found" action={{ label: 'Back to jobs', onPress: () => router.replace(routes.jobs()) }} />
      </Screen>
    );
  }

  const existing = apps.data.find((a) => a.jobId === job.id && a.status !== 'withdrawn');
  if (submittedId || existing) {
    const appId = submittedId ?? existing!.id;
    return (
      <Screen testID="job-apply-success">
        <View style={{ gap: space.md }}>
          <Callout
            tone="success"
            title="Application submitted!"
            body={`Leta and the hiring team have received your application for “${job.title}”. Once shortlisted or hired, your phone and email are shared so dispatch can reach you.`}
          />
          <Button title="View my application" fullWidth onPress={() => router.replace(routes.application(appId))} testID="apply-view-app" />
          <Button title="Browse more 1099 gigs" variant="secondary" fullWidth onPress={() => router.replace(routes.jobs())} />
        </View>
      </Screen>
    );
  }

  const phoneMissing = session.status === 'signedIn' && !session.profile?.phone;

  const submit = async () => {
    if (!job) return;
    const cleanRate = rate.trim() ? Number(rate.trim()) : null;
    if (cleanRate != null && (!Number.isFinite(cleanRate) || cleanRate < 0)) {
      setErr('Enter a valid numeric rate or leave it blank.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await applyToJob({
        jobId: job.id,
        availability,
        rate: cleanRate,
        note: note.trim(),
      });
      setSubmittedId(res.applicationId);
      showToast({ message: 'Applied! We’ll keep you updated.', tone: 'success' });
      void ensurePushPermission({ reason: 'application' });
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="job-apply-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <View style={{ gap: space.xxs }}>
            <Text variant="h2">{job.title}</Text>
            <Text variant="bodySmall" tone="soft">
              {job.poster?.name || job.sourceName || 'Leta'} · {formatPay(job.pay) || job.payText || 'Confirm rate'}
            </Text>
          </View>
        </Card>

        {phoneMissing ? (
          <Callout
            tone="warning"
            title="Add your phone number for fast dispatch"
            body="Clients & Leta dispatchers call or text techs quickly once hired. Add your phone number in Profile anytime."
            action={{ label: 'Add phone', onPress: () => router.push(routes.profile()) }}
          />
        ) : null}

        {err ? <Callout tone="danger" body={err} /> : null}

        <Card>
          <View style={{ gap: space.md }}>
            <SelectField label="When can you take this ticket?" value={availability} options={AVAIL_SELECT} onChange={setAvailability} testID="apply-availability" />
            <TextField
              label={`Proposed rate (${job.pay?.period === 'job' ? '$ flat' : '$/hr'}, optional)`}
              value={rate}
              onChangeText={setRate}
              keyboardType="decimal-pad"
              placeholder={job.pay?.min ? String(job.pay.min) : '45'}
              testID="apply-rate"
            />
            <TextField
              label="Short pitch — tools & certs (optional)"
              value={note}
              onChangeText={setNote}
              multiline
              maxLength={1000}
              placeholder="Have Fluke tester, Cat6 crimper, 6ft ladder, Verifone experience. Ready for immediate dispatch."
              testID="apply-note"
            />
          </View>
        </Card>

        <FormFooter>
          <Button title="Submit application" fullWidth loading={busy} onPress={() => void submit()} testID="apply-submit" />
        </FormFooter>
      </View>
    </Screen>
  );
}
