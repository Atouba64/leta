import { CALCULATOR_DEFAULTS, calculateProfit, getSource } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { readSourceMeta, SUPPORT_PHONE_DISPLAY, useTracker } from '@/data';
import { copyToClipboard, formatHourly, formatMoney, mailSupport, routes } from '@/lib';
import { useTheme } from '@/theme';
import { Button, Callout, Card, Chip, KeyValueRow, Screen, Section, showToast, Text, TextField } from '@/ui';

export interface NegotiationSeed {
  jobId?: string;
  title?: string;
  sourceId?: string;
  payType?: 'fixed' | 'hourly' | 'blended';
  amount?: number;
  estHours?: number;
  feePct?: number;
}

const MULTIPLIERS = [
  { label: 'Standard (1.0x)', value: 1 },
  { label: 'Rush / Evening (1.25x)', value: 1.25 },
  { label: 'After-Hours / Wknd (1.5x)', value: 1.5 },
] as const;

export function NegotiationBuilder({ seed }: { seed?: NegotiationSeed }) {
  const router = useRouter();
  const tracker = useTracker();
  const { space } = useTheme();

  const srcMeta = seed?.sourceId ? readSourceMeta(getSource(seed.sourceId)) : null;

  const [title, setTitle] = useState(seed?.title || 'Field IT Dispatch');
  const [offerPayType, setOfferPayType] = useState<'fixed' | 'hourly' | 'blended'>(seed?.payType || 'fixed');
  const [offeredAmount, setOfferedAmount] = useState(String(seed?.amount ?? 120));
  const [estHours, setEstHours] = useState(String(seed?.estHours ?? 2));
  const [roundTripMiles, setRoundTripMiles] = useState('45');
  const [feePct, setFeePct] = useState(String(seed?.feePct ?? srcMeta?.providerFeePct ?? 10));

  const [targetHourly, setTargetHourly] = useState('55');
  const [tripFee, setTripFee] = useState('35');
  const [materials, setMaterials] = useState('0');
  const [rushMultiplier, setRushMultiplier] = useState<number>(1);
  const [minHours, setMinHours] = useState('2');
  const [saving, setSaving] = useState(false);

  const orig = useMemo(() => {
    const milesOneWay = (Number(roundTripMiles) || 0) / 2;
    return calculateProfit({
      payType: offerPayType === 'blended' ? 'hourly' : offerPayType,
      amount: Number(offeredAmount) || 0,
      estHours: Number(estHours) || 2,
      travelMilesOneWay: milesOneWay,
      roundTrip: true,
      platformFeePct: Number(feePct) || 0,
      targetHourly: Number(targetHourly) || 55,
    });
  }, [offerPayType, offeredAmount, estHours, roundTripMiles, feePct, targetHourly]);

  const counterCalc = useMemo(() => {
    const milesOneWay = (Number(roundTripMiles) || 0) / 2;
    const hrs = Math.max(Number(estHours) || 2, Number(minHours) || 1);
    const desiredHourly = (Number(targetHourly) || 55) * rushMultiplier;
    const rawCounterGross = Math.round(
      Math.max(orig.counterOffer.gross, hrs * desiredHourly) + (Number(tripFee) || 0) + (Number(materials) || 0)
    );
    return calculateProfit({
      payType: 'fixed',
      amount: rawCounterGross,
      estHours: hrs,
      travelMilesOneWay: milesOneWay,
      roundTrip: true,
      platformFeePct: Number(feePct) || 0,
      expenses: { other: Number(materials) || 0 },
      targetHourly: Number(targetHourly) || 55,
    });
  }, [orig.counterOffer.gross, roundTripMiles, estHours, minHours, targetHourly, rushMultiplier, tripFee, materials, feePct]);

  const recommendedGross = counterCalc.gross;
  const recommendedHourly = Math.round((recommendedGross / Math.max(1, Number(estHours) || 2)) * 100) / 100;

  const platformScript =
    `Counter-offer for "${title}": ${formatMoney(recommendedGross)} total (${minHours}hr min @ ${formatHourly(recommendedHourly)}` +
    `${Number(tripFee) > 0 ? ` incl. ${formatMoney(Number(tripFee))} mobilization/travel for ${roundTripMiles} mi round-trip` : ''}` +
    `${Number(materials) > 0 ? ` + ${formatMoney(Number(materials))} materials/consumables` : ''}` +
    `${rushMultiplier > 1 ? `, ${rushMultiplier}x off-hours rate` : ''}). Includes Fluke/diagnostic kit and signed deliverable closeout. Dry-run/site-not-ready abort fee 50%. Ready for immediate dispatch.`;

  const emailScript =
    `Hi Team,\n\nI'm available for "${title}". To cover ${roundTripMiles} miles round-trip mobilization, tooling, and deliverables` +
    `${rushMultiplier > 1 ? ' during off-hours' : ''}, my rate is ${formatMoney(recommendedGross)} (${minHours}hr minimum` +
    `${Number(tripFee) > 0 ? `, includes ${formatMoney(Number(tripFee))} trip fee` : ''}). Additional hours at ${formatHourly((Number(targetHourly) || 55) * rushMultiplier)}/hr with prior approval.\n\nReply here or call/text to confirm.\n`;

  const logNegotiation = async () => {
    setSaving(true);
    try {
      const res = await tracker.logJob({
        jobId: seed?.jobId || null,
        title: title.trim() || 'Countered Ticket',
        sourceId: seed?.sourceId || 'direct',
        sourceName: srcMeta?.name || 'Negotiation',
        status: 'interested',
        notes: `Offered: ${formatMoney(orig.gross)}. Counter: ${formatMoney(recommendedGross)} (${formatHourly(counterCalc.effectiveHourly)} net eff).`,
        calc: {
          payType: 'fixed',
          gross: counterCalc.gross,
          netAfterTax: counterCalc.netAfterTax,
          effectiveHourly: counterCalc.effectiveHourly,
          verdict: counterCalc.verdict,
          counterOffer: counterCalc.counterOffer,
          hours: counterCalc.hours,
          miles: counterCalc.miles,
          platformFeePct: Number(feePct) || 0,
          targetHourly: Number(targetHourly) || 55,
        },
      });
      if (res.ok) {
        showToast({ message: 'Counter-offer logged in Tracker', tone: 'success' });
        router.push(routes.trackerItem(res.id));
      } else {
        showToast({ message: res.reason === 'quota' ? 'Tracker limit reached.' : 'Could not log negotiation.', tone: 'warning' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <Callout
        tone={counterCalc.effectiveHourly != null && counterCalc.effectiveHourly >= (Number(targetHourly) || 55) ? 'success' : 'warning'}
        title={`Counter ${formatMoney(recommendedGross)} vs offered ${formatMoney(orig.gross)}`}
        body={`True net after fee/mileage/tax: ${formatMoney(counterCalc.netAfterTax)} (${formatHourly(counterCalc.effectiveHourly)} effective vs ${formatHourly(orig.effectiveHourly)} original).`}
        action={{ label: saving ? 'Saving…' : 'Log in Tracker', onPress: () => void logNegotiation(), testID: 'neg-log-tracker' }}
      />

      <Section title="Ticket baseline">
        <Card>
          <View style={{ gap: space.sm }}>
            <TextField label="Work order / ticket title" value={title} onChangeText={setTitle} />
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Offered ($ or $/hr)" value={offeredAmount} onChangeText={setOfferedAmount} keyboardType="decimal-pad" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Est. onsite hrs" value={estHours} onChangeText={setEstHours} keyboardType="decimal-pad" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <Chip label="Flat $" selected={offerPayType === 'fixed'} onPress={() => setOfferPayType('fixed')} />
              <Chip label="Hourly $/hr" selected={offerPayType === 'hourly'} onPress={() => setOfferPayType('hourly')} />
            </View>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Round-trip miles" value={roundTripMiles} onChangeText={setRoundTripMiles} keyboardType="decimal-pad" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Platform fee (%)" value={feePct} onChangeText={setFeePct} keyboardType="decimal-pad" />
              </View>
            </View>
          </View>
        </Card>
      </Section>

      <Section title="Your counter terms">
        <Card>
          <View style={{ gap: space.sm }}>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Target floor ($/hr)" value={targetHourly} onChangeText={setTargetHourly} keyboardType="decimal-pad" testID="neg-target-hr" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Trip / truck fee ($)" value={tripFee} onChangeText={setTripFee} keyboardType="decimal-pad" testID="neg-trip-fee" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Materials / parking ($)" value={materials} onChangeText={setMaterials} keyboardType="decimal-pad" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Min billable hrs" value={minHours} onChangeText={setMinHours} keyboardType="decimal-pad" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {MULTIPLIERS.map((m) => (
                <Chip key={m.label} label={m.label} selected={rushMultiplier === m.value} onPress={() => setRushMultiplier(m.value)} />
              ))}
            </View>
          </View>
        </Card>
      </Section>

      <Section title="Negotiation math comparison">
        <Card>
          <KeyValueRow label="Original gross -> net" value={`${formatMoney(orig.gross)} -> ${formatMoney(orig.netAfterTax)}`} />
          <KeyValueRow label="Counter gross -> net" value={`${formatMoney(counterCalc.gross)} -> ${formatMoney(counterCalc.netAfterTax)}`} />
          <KeyValueRow label="IRS vehicle deduction" value={`${roundTripMiles} mi (${formatMoney((Number(roundTripMiles) || 0) * CALCULATOR_DEFAULTS.mileageRate)})`} />
          <KeyValueRow label="Extra profit gained" value={formatMoney(counterCalc.netAfterTax - orig.netAfterTax)} />
        </Card>
      </Section>

      <Section title="Ready-to-send negotiation scripts">
        <Card>
          <View style={{ gap: space.sm }}>
            <Text variant="label" tone="soft">FIELD NATION / WORKMARKET COUNTER NOTE</Text>
            <Text variant="bodySmall">{platformScript}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button title="Copy counter script" size="sm" icon="copy" onPress={() => void copyToClipboard(platformScript, 'Counter script copied')} testID="neg-copy-platform" />
              <Button title="Copy email pitch" size="sm" variant="secondary" icon="mail" onPress={() => void copyToClipboard(emailScript, 'Email script copied')} testID="neg-copy-email" />
              <Button title={`Pitch Leta (${SUPPORT_PHONE_DISPLAY})`} size="sm" variant="ghost" icon="phone" onPress={() => void mailSupport(`Counter proposal: ${title}`, emailScript)} />
            </View>
          </View>
        </Card>
      </Section>
    </View>
  );
}

export function NegotiationBuilderScreen() {
  const params = useLocalSearchParams<{
    jobId?: string;
    title?: string;
    source?: string;
    payType?: 'fixed' | 'hourly' | 'blended';
    amount?: string;
    estHours?: string;
    feePct?: string;
  }>();
  const str = (v?: string) => (Array.isArray(v) ? v[0] : v);

  return (
    <Screen testID="negotiation-builder-screen">
      <NegotiationBuilder
        seed={{
          jobId: str(params.jobId),
          title: str(params.title),
          sourceId: str(params.source),
          payType: str(params.payType) as NegotiationSeed['payType'],
          amount: str(params.amount) ? Number(str(params.amount)) : undefined,
          estHours: str(params.estHours) ? Number(str(params.estHours)) : undefined,
          feePct: str(params.feePct) ? Number(str(params.feePct)) : undefined,
        }}
      />
    </Screen>
  );
}

const RATE_BENCHMARKS = [
  { id: 'pos', category: 'POS / Pin-Pad / Kiosk Swap', floor: '$55–$75/hr or $140–$195 flat (2hr min)', note: 'Includes security bits, test transaction, and signature.' },
  { id: 'cabling', category: 'Structured Cabling (Cat6 / Coax / AP)', floor: '$65–$90/hr or $135–$220 per drop', note: 'Plus cable/jacks/lift rental and Fluke verification.' },
  { id: 'smarthands', category: 'Data Center / IDF Smart Hands', floor: '$75–$110/hr (2hr min)', note: 'Requires console laptop, hotspot, and fiber inspection kit.' },
  { id: 'digital', category: 'Digital Signage / TV Mount (Retail)', floor: '$150–$260 first screen + $75/ea addl', note: 'Quote 2nd tech if >55" or over 10ft ladder height.' },
  { id: 'afterhours', category: 'Emergency / Night / Weekend Dispatch', floor: '1.5x base + $50–$95 emergency roll fee', note: 'Always get OTE/rush written approval before departing.' },
  { id: 'dryrun', category: 'Cancellation / Dry-Run / Site Not Ready', floor: '50% of flat or 2hr min billing lock', note: 'Collect onsite manager name + check-in time stamp.' },
] as const;

export function RateCardScreen() {
  const router = useRouter();
  const { space } = useTheme();
  const [filter, setFilter] = useState('');

  const items = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return RATE_BENCHMARKS;
    return RATE_BENCHMARKS.filter((r) => `${r.category} ${r.note}`.toLowerCase().includes(q));
  }, [filter]);

  return (
    <Screen testID="rate-card-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">1099 Rate Benchmarks</Text>
          <Text tone="soft">
            Healthy floor rates factoring self-employment tax (15.3%), platform fees (0–13.9%), and 2026 IRS mileage (${CALCULATOR_DEFAULTS.mileageRate}/mi).
          </Text>
        </View>

        <TextField label="Filter work type" value={filter} onChangeText={setFilter} placeholder="POS, cabling, smart hands, dry-run…" />

        {items.map((item) => (
          <Card key={item.id}>
            <View style={{ gap: space.xs }}>
              <Text variant="h3">{item.category}</Text>
              <Text variant="body" tone="accent">{item.floor}</Text>
              <Text variant="bodySmall" tone="soft">{item.note}</Text>
              <Button
                title="Counter-offer from this tier"
                size="sm"
                variant="secondary"
                icon="calculator"
                onPress={() => router.push(routes.calculatorNegotiate({ title: item.category, payType: 'hourly', amount: '65', estHours: '2' }))}
              />
            </View>
          </Card>
        ))}
      </View>
    </Screen>
  );
}
