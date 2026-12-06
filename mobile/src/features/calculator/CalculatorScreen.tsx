import { CALCULATOR_DEFAULTS, calculateProfit, getSource, parseTicketText } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { readSourceMeta, useTracker } from '@/data';
import { formatHourly, formatMoney, routes } from '@/lib';
import { useTheme } from '@/theme';
import { Button, Callout, Card, KeyValueRow, RadioGroup, Screen, Section, showToast, SwitchRow, Text, TextField } from '@/ui';

const PAY_TYPES = [
  { value: 'fixed', label: 'Flat / fixed ticket ($)' },
  { value: 'hourly', label: 'Hourly ($/hr)' },
  { value: 'blended', label: 'Blended (base + after hours)' },
] as const;

export function CalculatorScreen() {
  const { source: sourceParam } = useLocalSearchParams<{ source?: string }>();
  const sourceId = Array.isArray(sourceParam) ? sourceParam[0] : sourceParam;
  const srcRaw = sourceId ? getSource(sourceId) : null;
  const srcMeta = srcRaw ? readSourceMeta(srcRaw) : null;
  const tracker = useTracker();
  const router = useRouter();
  const { space } = useTheme();

  const [rawText, setRawText] = useState('');
  const [title, setTitle] = useState('');
  const [payType, setPayType] = useState<'fixed' | 'hourly' | 'blended'>('fixed');
  const [amount, setAmount] = useState('150');
  const [baseAmount, setBaseAmount] = useState('100');
  const [baseHours, setBaseHours] = useState('2');
  const [hourlyAfter, setHourlyAfter] = useState('45');
  const [estHours, setEstHours] = useState('2');
  const [miles, setMiles] = useState(String(CALCULATOR_DEFAULTS.travelMilesOneWay));
  const [mins, setMins] = useState(String(CALCULATOR_DEFAULTS.travelMinutesOneWay));
  const [roundTrip, setRoundTrip] = useState(true);
  const [feePct, setFeePct] = useState(() => (srcMeta?.providerFeePct != null ? String(srcMeta.providerFeePct) : '10'));
  const [expenses, setExpenses] = useState('0');
  const [taxPct, setTaxPct] = useState(String(CALCULATOR_DEFAULTS.taxRatePct));
  const [targetHourly, setTargetHourly] = useState(String(CALCULATOR_DEFAULTS.targetHourly));
  const [saving, setSaving] = useState(false);

  const applyPaste = () => {
    const t = rawText.trim();
    if (!t) return;
    const parsed = parseTicketText(t);
    if (parsed.title) setTitle(parsed.title);
    if (parsed.payType === 'hourly' || parsed.payType === 'fixed' || parsed.payType === 'blended') {
      setPayType(parsed.payType);
    }
    if (parsed.amount != null) setAmount(String(parsed.amount));
    if (parsed.blended) {
      if (parsed.blended.baseAmount != null) setBaseAmount(String(parsed.blended.baseAmount));
      if (parsed.blended.baseHours != null) setBaseHours(String(parsed.blended.baseHours));
      if (parsed.blended.hourlyAfter != null) setHourlyAfter(String(parsed.blended.hourlyAfter));
    }
    if (parsed.estHours != null) setEstHours(String(parsed.estHours));
    if (parsed.travelMilesOneWay != null) setMiles(String(parsed.travelMilesOneWay));
    if (parsed.sourceId) {
      const s = getSource(parsed.sourceId);
      const m = s ? readSourceMeta(s) : null;
      if (m?.providerFeePct != null) setFeePct(String(m.providerFeePct));
    }
    showToast({ message: 'Ticket parsed — check numbers below', tone: 'success' });
  };

  const result = useMemo(
    () =>
      calculateProfit({
        payType,
        amount: Number(amount) || 0,
        blended: {
          baseAmount: Number(baseAmount) || 0,
          baseHours: Number(baseHours) || 0,
          hourlyAfter: Number(hourlyAfter) || 0,
        },
        estHours: Number(estHours) || 0,
        travelMilesOneWay: Number(miles) || 0,
        travelMinutesOneWay: Number(mins) || 0,
        roundTrip,
        platformFeePct: Number(feePct) || 0,
        expenses: { other: Number(expenses) || 0 },
        taxRatePct: Number(taxPct) || 0,
        targetHourly: Number(targetHourly) || 35,
      }),
    [payType, amount, baseAmount, baseHours, hourlyAfter, estHours, miles, mins, roundTrip, feePct, expenses, taxPct, targetHourly]
  );

  const saveToTracker = async () => {
    setSaving(true);
    try {
      const res = await tracker.logJob({
        title: title.trim() || 'Calculated 1099 ticket',
        sourceId: sourceId || 'direct',
        sourceName: srcMeta?.name || 'Calculator',
        status: result.verdict === 'pass' ? 'lost' : 'interested',
        calc: {
          payType,
          gross: result.gross,
          netAfterTax: result.netAfterTax,
          effectiveHourly: result.effectiveHourly,
          verdict: result.verdict,
          counterOffer: result.counterOffer,
          hours: result.hours,
          miles: result.miles,
          platformFeePct: Number(feePct) || 0,
          targetHourly: Number(targetHourly) || 35,
        },
        notes: `Verdict: ${result.verdict}. Counter offer: ${formatMoney(result.counterOffer?.gross)}`,
      });
      if (res.ok) {
        showToast({ message: 'Saved to Application Tracker', tone: 'success' });
        router.push(routes.trackerItem(res.id));
      } else {
        showToast({ message: res.reason === 'quota' ? 'Tracker limit reached.' : 'Could not save.', tone: 'warning' });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen testID="calculator-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Paste-a-Ticket Calculator</Text>
          <Text tone="soft">
            Know your true 1099 take-home pay after platform fees, IRS vehicle mileage (${CALCULATOR_DEFAULTS.mileageRate}/mi), and tax set-aside.
          </Text>
        </View>

        <Callout
          tone={result.verdict === 'take' ? 'success' : result.verdict === 'pass' ? 'danger' : 'warning'}
          title={`${result.verdict.toUpperCase()} · ${formatHourly(result.effectiveHourly)} effective`}
          body={`Take-home after tax: ${formatMoney(result.netAfterTax)} (${result.hours.total} total hrs). ${result.verdictReason}`}
          action={{ label: saving ? 'Saving…' : 'Save to Tracker', onPress: () => void saveToTracker(), testID: 'calc-save-tracker' }}
        />

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button
            title="Build counter-offer"
            icon="trend"
            size="sm"
            variant="secondary"
            onPress={() =>
              router.push(
                routes.calculatorNegotiate({
                  title: title.trim() || undefined,
                  source: sourceId,
                  payType,
                  amount: payType === 'blended' ? baseAmount : amount,
                  estHours,
                  feePct,
                })
              )
            }
            testID="calc-open-negotiate"
          />
          <Button
            title="1099 Rate Card"
            icon="list"
            size="sm"
            variant="secondary"
            onPress={() => router.push(routes.calculatorRateCard())}
            testID="calc-open-rates"
          />
        </View>

        <Section title="Quick fill from pasted ticket or email">
          <Card>
            <View style={{ gap: space.sm }}>
              <TextField
                label="Paste work order text or email (optional)"
                value={rawText}
                onChangeText={setRawText}
                multiline
                placeholder="Replace 2 Verifone POS terminals — $150 flat, Danville VA, 2 hours, 25 miles…"
                testID="calc-paste"
              />
              <Button title="Auto-fill from text" variant="secondary" icon="zap" onPress={applyPaste} testID="calc-parse-btn" />
            </View>
          </Card>
        </Section>

        <Section title="Pay & schedule">
          <Card>
            <View style={{ gap: space.md }}>
              <TextField label="Ticket label (optional)" value={title} onChangeText={setTitle} placeholder="e.g. POS swap Danville VA" />
              <RadioGroup value={payType} options={[...PAY_TYPES]} onChange={setPayType} />
              {payType === 'blended' ? (
                <View style={{ gap: space.sm }}>
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="Base $" value={baseAmount} onChangeText={setBaseAmount} keyboardType="decimal-pad" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Base hrs" value={baseHours} onChangeText={setBaseHours} keyboardType="decimal-pad" />
                    </View>
                  </View>
                  <TextField label="Additional $/hr" value={hourlyAfter} onChangeText={setHourlyAfter} keyboardType="decimal-pad" />
                </View>
              ) : (
                <TextField label={payType === 'hourly' ? 'Hourly rate ($/hr)' : 'Flat amount ($)'} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" testID="calc-amount" />
              )}
              <TextField label="Estimated onsite hours" value={estHours} onChangeText={setEstHours} keyboardType="decimal-pad" />
            </View>
          </Card>
        </Section>

        <Section title="Driving, fees & taxes">
          <Card>
            <View style={{ gap: space.md }}>
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="One-way miles" value={miles} onChangeText={setMiles} keyboardType="decimal-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="One-way mins" value={mins} onChangeText={setMins} keyboardType="number-pad" />
                </View>
              </View>
              <SwitchRow label="Round trip mileage & drive time" value={roundTrip} onValueChange={setRoundTrip} />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="Platform fee (%)" value={feePct} onChangeText={setFeePct} keyboardType="decimal-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="Expenses ($)" value={expenses} onChangeText={setExpenses} keyboardType="decimal-pad" />
                </View>
              </View>
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="Tax set-aside (%)" value={taxPct} onChangeText={setTaxPct} keyboardType="decimal-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="Target ($/hr)" value={targetHourly} onChangeText={setTargetHourly} keyboardType="decimal-pad" />
                </View>
              </View>
            </View>
          </Card>
        </Section>

        <Section title="Breakdown">
          <Card>
            <KeyValueRow label="Gross payout" value={formatMoney(result.gross)} />
            <KeyValueRow label="Platform fee" value={formatMoney(-result.platformFee)} />
            <KeyValueRow label={`Vehicle cost (${result.miles} mi)`} value={formatMoney(-result.vehicleCost)} />
            <KeyValueRow label="Expenses" value={formatMoney(-result.otherExpenses)} />
            <KeyValueRow label="Net before tax" value={formatMoney(result.netBeforeTax)} />
            <KeyValueRow label="Tax set-aside" value={formatMoney(-result.taxSetAside)} />
            <KeyValueRow label="Net take-home" value={formatMoney(result.netAfterTax)} />
            <KeyValueRow label="Suggested counter-offer" value={formatMoney(result.counterOffer.gross)} />
            <KeyValueRow label="Break-even gross" value={formatMoney(result.breakEvenGross)} />
          </Card>
        </Section>

        {result.warnings.length > 0 ? <Callout tone="warning" title="Heads up" body={result.warnings.join('\n')} /> : null}
      </View>
    </Screen>
  );
}
