import { CALCULATOR_DEFAULTS, calculateProfit, formatPay, getSource } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { useLaunchpad, useTracker, readSourceMeta } from '@/data';
import { formatHourly, formatMoney, openExternal, routes, useSession } from '@/lib';
import { useTheme } from '@/theme';
import { Button, Callout, Card, Checkbox, DateField, EmptyState, Screen, showToast, Skeleton, Stepper, Text, TextField } from '@/ui';

import { useResolvedJob } from './useResolvedJob';

const STEPS = ['Platform ready', 'Pay sanity check', 'Apply externally', 'Log in Tracker'];

export function JobGuidedApplyScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = Array.isArray(id) ? id[0] : id;
  const router = useRouter();
  const launchpad = useLaunchpad();
  const tracker = useTracker();
  const session = useSession();
  const { space } = useTheme();
  const isTech = session.status === 'signedIn' && session.role === 'field_tech';

  const { job, loading } = useResolvedJob(jobId);
  const [step, setStep] = useState(0);
  const [miles, setMiles] = useState('15');
  const [mins, setMins] = useState('25');
  const [followUpAt, setFollowUpAt] = useState<string | null>(null);
  const [savingTrack, setSavingTrack] = useState(false);

  const srcMeta = useMemo(() => {
    const srcRaw = job ? getSource(job.sourceId) : null;
    return srcRaw ? readSourceMeta(srcRaw) : null;
  }, [job]);

  const lpProgress = job ? launchpad.progress(job.sourceId) : { stepsDone: [] as number[], status: 'not_started' as const, notes: '' };
  const payType = job?.pay?.period === 'job' ? 'fixed' : 'hourly';
  const feePct = srcMeta?.providerFeePct ?? 0;

  const calc = useMemo(() => {
    if (!job) return null;
    const amount = job.pay?.min ?? 45;
    const estHours = job.schedule?.estHours ?? 2;
    return calculateProfit({
      payType,
      amount,
      estHours,
      travelMilesOneWay: Number(miles) || 0,
      travelMinutesOneWay: Number(mins) || 0,
      platformFeePct: feePct,
    });
  }, [job, payType, feePct, miles, mins]);

  if (loading) {
    return (
      <Screen testID="guided-apply-loading">
        <Skeleton lines={5} />
      </Screen>
    );
  }

  if (!job) {
    return (
      <Screen testID="guided-apply-missing">
        <EmptyState icon="route" title="Job not available" action={{ label: 'Back to jobs', onPress: () => router.replace(routes.jobs()) }} />
      </Screen>
    );
  }

  const logTracked = async () => {
    setSavingTrack(true);
    try {
      const res = await tracker.logJob({
        jobId: job.id,
        title: job.title,
        sourceId: job.sourceId,
        sourceName: job.sourceName || srcMeta?.name || 'External',
        url: job.externalUrl,
        status: 'applied',
        followUpAt,
        notes: formatPay(job.pay) || '',
        calc: calc
          ? {
              payType,
              gross: calc.gross,
              netAfterTax: calc.netAfterTax,
              effectiveHourly: calc.effectiveHourly,
              verdict: calc.verdict,
              counterOffer: calc.counterOffer,
              hours: calc.hours,
              miles: calc.miles,
              platformFeePct: feePct,
              targetHourly: CALCULATOR_DEFAULTS.targetHourly,
            }
          : undefined,
      });
      if (res.ok) {
        showToast({ message: 'Logged in your Application Tracker!', tone: 'success' });
        router.replace(isTech ? routes.trackerItem(res.id) : routes.jobsTrackerItem(res.id));
      } else {
        showToast({ message: res.reason === 'quota' ? 'Tracker limit reached.' : 'Could not save to tracker.', tone: 'warning' });
      }
    } finally {
      setSavingTrack(false);
    }
  };

  return (
    <Screen testID="guided-apply-screen">
      <View style={{ gap: space.md }}>
        <Text variant="h2">{job.title}</Text>
        <Stepper steps={STEPS} current={step} />

        {step === 0 ? (
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="h3">{srcMeta?.name || job.sourceName || 'Partner platform'} readiness</Text>
              <Text variant="bodySmall" tone="soft">
                Make sure your provider profile on this partner portal is approved before applying so you win work faster.
              </Text>
              {srcMeta?.stepDetails.length ? (
                srcMeta.stepDetails.map((st, idx) => (
                  <View key={`${idx}-${st.title}`} style={{ gap: 4 }}>
                    <Checkbox
                      label={st.title}
                      checked={lpProgress.stepsDone.includes(idx)}
                      onChange={(checked) => void launchpad.toggleStep(job.sourceId, idx, checked)}
                    />
                    {st.detail ? (
                      <Text variant="bodySmall" tone="soft" style={{ paddingLeft: 32 }}>
                        {st.detail}
                      </Text>
                    ) : null}
                  </View>
                ))
              ) : (
                <Text variant="bodySmall" tone="muted">
                  No special onboarding steps recorded for this platform.
                </Text>
              )}
              {srcMeta?.signupUrl ? (
                <Button
                  title={`Open ${srcMeta.name} onboarding`}
                  variant="secondary"
                  icon="external"
                  onPress={() => void openExternal(srcMeta.signupUrl)}
                />
              ) : null}
              <Button title="Next: Check real profit" onPress={() => setStep(1)} testID="guided-next-1" />
            </View>
          </Card>
        ) : null}

        {step === 1 && calc ? (
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="h3">Take-home sanity check</Text>
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="One-way miles" value={miles} onChangeText={setMiles} keyboardType="number-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="One-way minutes" value={mins} onChangeText={setMins} keyboardType="number-pad" />
                </View>
              </View>
              <Callout
                tone={calc.verdict === 'take' ? 'success' : calc.verdict === 'pass' ? 'danger' : 'warning'}
                title={`${calc.verdict.toUpperCase()} · ${formatHourly(calc.effectiveHourly)} effective`}
                body={`Net after platform fee, vehicle mileage & 25% tax set-aside: ${formatMoney(calc.netAfterTax)}. ${calc.verdictReason}`}
                action={
                  calc.verdict !== 'take'
                    ? { label: 'Build counter-offer', onPress: () => router.push(routes.jobNegotiate(job.id)), testID: 'guided-negotiate' }
                    : undefined
                }
              />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button title="Back" variant="ghost" onPress={() => setStep(0)} />
                <View style={{ flex: 1 }}>
                  <Button title="Next: Open listing" fullWidth onPress={() => setStep(2)} testID="guided-next-2" />
                </View>
              </View>
            </View>
          </Card>
        ) : null}

        {step === 2 ? (
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="h3">Submit directly on {job.sourceName || 'platform'}</Text>
              <Text variant="bodySmall" tone="soft">
                Open the partner ticket in your browser, submit your offer or counter-offer{calc?.counterOffer?.gross ? ` (~${formatMoney(calc.counterOffer.gross)})` : ''}, then come back here to track it.
              </Text>
              {job.externalUrl ? (
                <Button
                  title={`Open on ${job.sourceName || 'website'}`}
                  icon="external"
                  onPress={() => void openExternal(job.externalUrl)}
                  testID="guided-open-url"
                />
              ) : null}
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button title="Back" variant="ghost" onPress={() => setStep(1)} />
                <View style={{ flex: 1 }}>
                  <Button title="Next: Log in tracker" fullWidth onPress={() => setStep(3)} testID="guided-next-3" />
                </View>
              </View>
            </View>
          </Card>
        ) : null}

        {step === 3 ? (
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="h3">Save to Application Tracker</Text>
              <DateField label="Follow-up reminder date" value={followUpAt} onChange={setFollowUpAt} minimumDate={new Date()} clearable />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button title="Back" variant="ghost" onPress={() => setStep(2)} />
                <View style={{ flex: 1 }}>
                  <Button title="Save as Applied" loading={savingTrack} fullWidth onPress={() => void logTracked()} testID="guided-save-tracker" />
                </View>
              </View>
            </View>
          </Card>
        ) : null}
      </View>
    </Screen>
  );
}
