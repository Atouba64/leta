import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  DELIVERABLE_CHECKS,
  elapsedMsForTimer,
  formatDurationHms,
  makeDefaultWorkspace,
  makeOpsId,
  PRE_SITE_CHECKS,
  TOOLKIT_GEAR_ITEMS,
  useTechOps,
  useTracker,
  type ExpenseEntry,
} from '@/data';
import { callPhone, copyToClipboard, formatDate, formatMoney, routes, textPhone } from '@/lib';
import { useTheme } from '@/theme';
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Chip,
  KeyValueRow,
  ProgressBar,
  Screen,
  Section,
  SegmentedControl,
  showToast,
  SwitchRow,
  Text,
  TextField,
} from '@/ui';

type FieldTab = 'before' | 'during' | 'deliverables';

export function FieldExecutionScreen() {
  const params = useLocalSearchParams<{ itemId: string; title?: string; sourceName?: string; woNumber?: string }>();
  const rawId = Array.isArray(params.itemId) ? (params.itemId[0] ?? 'ad-hoc') : (params.itemId || 'ad-hoc');
  const seedTitle = Array.isArray(params.title) ? params.title[0] : params.title;
  const seedSource = Array.isArray(params.sourceName) ? params.sourceName[0] : params.sourceName;
  const seedWo = Array.isArray(params.woNumber) ? params.woNumber[0] : params.woNumber;

  const ops = useTechOps();
  const tracker = useTracker();
  const router = useRouter();
  const { space } = useTheme();

  const trackedItem = tracker.items.find((t) => t.id === rawId || t.jobId === rawId);
  const ws = useMemo(
    () =>
      ops.getWorkspace(rawId, {
        title: seedTitle || trackedItem?.title || 'Field Work Order',
        sourceName: seedSource || trackedItem?.sourceName || 'Direct / Partner',
        woNumber: seedWo || '',
      }),
    [ops, rawId, seedTitle, trackedItem?.title, seedSource, trackedItem?.sourceName, seedWo]
  );

  const [tab, setTab] = useState<FieldTab>('before');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Editable dispatch notes synced from ws
  const [woNumber, setWoNumber] = useState(ws.woNumber);
  const [siteAddress, setSiteAddress] = useState(ws.siteAddress);
  const [pocName, setPocName] = useState(ws.pocName);
  const [pocPhone, setPocPhone] = useState(ws.pocPhone);
  const [ivrPhone, setIvrPhone] = useState(ws.ivrPhone);
  const [partsTracking, setPartsTracking] = useState(ws.partsTracking);
  const [gateNotes, setGateNotes] = useState(ws.gateOrAccessNotes);
  const [hourlyRate, setHourlyRate] = useState(String(ws.timer.hourlyRate || 50));
  const [ivrInRef, setIvrInRef] = useState(ws.timer.ivrCheckInRef);
  const [ivrOutRef, setIvrOutRef] = useState(ws.timer.ivrCheckOutRef);

  // Quick-add forms
  const [scopeSummary, setScopeSummary] = useState('');
  const [scopeApprover, setScopeApprover] = useState('');
  const [scopeHours, setScopeHours] = useState('1');
  const [scopePay, setScopePay] = useState('55');

  const [serialType, setSerialType] = useState('');
  const [oldSerial, setOldSerial] = useState('');
  const [newSerial, setNewSerial] = useState('');
  const [macAsset, setMacAsset] = useState('');
  const [portLoc, setPortLoc] = useState('');

  const [expLabel, setExpLabel] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expCategory, setExpCategory] = useState<ExpenseEntry['category']>('materials');
  const [expReimb, setExpReimb] = useState(true);

  useEffect(() => {
    if (!ws.timer.running) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ws.timer.running]);

  const patchWs = (patch: Partial<typeof ws>) => {
    ops.saveWorkspace(rawId, (curr) => ({
      ...(curr.itemId ? curr : makeDefaultWorkspace(rawId, { title: ws.title, sourceName: ws.sourceName })),
      ...patch,
    }));
  };

  const saveDispatchDetails = () => {
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      woNumber: woNumber.trim(),
      siteAddress: siteAddress.trim(),
      pocName: pocName.trim(),
      pocPhone: pocPhone.trim(),
      ivrPhone: ivrPhone.trim(),
      partsTracking: partsTracking.trim(),
      gateOrAccessNotes: gateNotes.trim(),
    });
    showToast({ message: 'Site dispatch info saved offline', tone: 'success' });
  };

  const togglePreCheck = (checkId: string, done: boolean) => {
    const next = done ? [...new Set([...ws.preChecks, checkId])] : ws.preChecks.filter((c) => c !== checkId);
    patchWs({ preChecks: next, title: ws.title, sourceName: ws.sourceName });
  };

  const toggleDeliverable = (checkId: string, done: boolean) => {
    const next = done ? [...new Set([...ws.deliverablesDone, checkId])] : ws.deliverablesDone.filter((c) => c !== checkId);
    patchWs({ deliverablesDone: next, title: ws.title, sourceName: ws.sourceName });
  };

  const clockIn = () => {
    const now = Date.now();
    const rateNum = Number(hourlyRate) || 50;
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      timer: {
        ...ws.timer,
        running: true,
        startedAtMs: now,
        clockInAt: ws.timer.clockInAt ?? new Date(now).toISOString(),
        hourlyRate: rateNum,
        ivrCheckInRef: ivrInRef.trim(),
      },
    });
    showToast({ message: 'Shift timer started', tone: 'success' });
  };

  const pauseTimer = () => {
    const now = Date.now();
    const total = elapsedMsForTimer(ws.timer, now);
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      timer: {
        ...ws.timer,
        running: false,
        startedAtMs: null,
        accumulatedMs: total,
        hourlyRate: Number(hourlyRate) || ws.timer.hourlyRate || 50,
      },
    });
  };

  const clockOut = () => {
    const now = Date.now();
    const total = elapsedMsForTimer(ws.timer, now);
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      timer: {
        ...ws.timer,
        running: false,
        startedAtMs: null,
        accumulatedMs: total,
        clockOutAt: new Date(now).toISOString(),
        ivrCheckInRef: ivrInRef.trim(),
        ivrCheckOutRef: ivrOutRef.trim(),
        hourlyRate: Number(hourlyRate) || ws.timer.hourlyRate || 50,
      },
    });
    showToast({ message: 'Clocked out — proceed to Closeout Pack when ready', tone: 'success' });
  };

  const addScopeChange = () => {
    if (!scopeSummary.trim()) {
      showToast({ message: 'Describe the added scope request first', tone: 'warning' });
      return;
    }
    const entry = {
      id: makeOpsId('sc'),
      summary: scopeSummary.trim(),
      approvedBy: scopeApprover.trim() || 'Pending buyer approval',
      extraHours: Number(scopeHours) || 0,
      extraPay: Number(scopePay) || 0,
      createdAt: new Date().toISOString(),
    };
    patchWs({ title: ws.title, sourceName: ws.sourceName, scopeChanges: [...ws.scopeChanges, entry] });
    setScopeSummary('');
    setScopeApprover('');
    showToast({ message: 'Scope change logged', tone: 'success' });
  };

  const addSerialLog = () => {
    if (!serialType.trim() && !newSerial.trim() && !oldSerial.trim()) {
      showToast({ message: 'Enter device or serial number', tone: 'warning' });
      return;
    }
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      serialLogs: [
        ...ws.serialLogs,
        {
          id: makeOpsId('sn'),
          itemType: serialType.trim() || 'Hardware',
          oldSerial: oldSerial.trim() || 'N/A',
          newSerial: newSerial.trim() || 'N/A',
          macOrAsset: macAsset.trim(),
          locationPort: portLoc.trim(),
        },
      ],
    });
    setSerialType('');
    setOldSerial('');
    setNewSerial('');
    setMacAsset('');
    setPortLoc('');
    showToast({ message: 'Serial / asset logged', tone: 'success' });
  };

  const addExpense = () => {
    const amt = Number(expAmount);
    if (!expLabel.trim() || !Number.isFinite(amt) || amt <= 0) {
      showToast({ message: 'Enter item and valid dollar amount', tone: 'warning' });
      return;
    }
    patchWs({
      title: ws.title,
      sourceName: ws.sourceName,
      expenses: [
        ...ws.expenses,
        {
          id: makeOpsId('ex'),
          label: expLabel.trim(),
          amount: amt,
          reimbursable: expReimb,
          category: expCategory,
          date: new Date().toISOString().slice(0, 10),
        },
      ],
    });
    setExpLabel('');
    setExpAmount('');
    showToast({ message: 'Expense recorded', tone: 'success' });
  };

  const elapsedMs = elapsedMsForTimer(ws.timer, nowMs);
  const elapsedHours = elapsedMs / 3_600_000;
  const liveLaborPay = Math.round(elapsedHours * (Number(hourlyRate) || ws.timer.hourlyRate || 50) * 100) / 100;
  const scopeApprovalTemplate =
    `SCOPE CHANGE REQUEST (${ws.woNumber || ws.title}): Site POC requested additional work: "${scopeSummary.trim() || '[describe extra drops/hours]'}". Est. extra time: ${scopeHours || '1'} hr(s) (+${formatMoney(Number(scopePay) || 55)}). Please reply YES to approve NTE increase before work proceeds.`;

  const readinessRatio = (ws.preChecks.length + ws.deliverablesDone.length) / (PRE_SITE_CHECKS.length + DELIVERABLE_CHECKS.length);

  return (
    <Screen testID="field-execution-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <View style={styles.badgeRow}>
            <Badge label={ws.sourceName} tone="accent" />
            {ws.timer.running ? <Badge label="Timer Running" tone="success" /> : null}
          </View>
          <Text variant="h1">{ws.title}</Text>
          <ProgressBar value={readinessRatio} accessibilityLabel="Field execution completion" />
        </View>

        <SegmentedControl
          value={tab}
          onChange={(v) => setTab(v as FieldTab)}
          options={[
            { value: 'before', label: `Pre-Site (${ws.preChecks.length}/${PRE_SITE_CHECKS.length})`, testID: 'field-tab-before' },
            { value: 'during', label: 'On-Site Shift', testID: 'field-tab-during' },
            { value: 'deliverables', label: `Proof (${ws.deliverablesDone.length}/${DELIVERABLE_CHECKS.length})`, testID: 'field-tab-proof' },
          ]}
        />

        {tab === 'before' ? (
          <View style={{ gap: space.md }}>
            <Section title="Pre-site dispatch checklist (offline ready)">
              <Card>
                <View style={{ gap: space.sm }}>
                  {PRE_SITE_CHECKS.map((chk) => (
                    <View key={chk.id} style={{ gap: 2 }}>
                      <Checkbox
                        label={chk.label}
                        checked={ws.preChecks.includes(chk.id)}
                        onChange={(done) => togglePreCheck(chk.id, done)}
                        testID={`precheck-${chk.id}`}
                      />
                      <Text variant="caption" tone="muted" style={{ paddingLeft: 32 }}>
                        {chk.detail}
                      </Text>
                    </View>
                  ))}
                </View>
              </Card>
            </Section>

            <Section title="Site contacts, IVR & parts">
              <Card>
                <View style={{ gap: space.sm }}>
                  <TextField label="Work Order # / Ticket ID" value={woNumber} onChangeText={setWoNumber} placeholder="WO-123456 / FN-9876" />
                  <TextField label="Site address & store/suite" value={siteAddress} onChangeText={setSiteAddress} multiline placeholder="123 Main St, Suite B — back receiving door" />
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="Site POC name" value={pocName} onChangeText={setPocName} placeholder="Manager name" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Site POC phone" value={pocPhone} onChangeText={setPocPhone} keyboardType="phone-pad" placeholder="(404) 555-0100" />
                    </View>
                  </View>
                  {pocPhone.trim() ? (
                    <View style={styles.chipWrap}>
                      <Button title="Call POC" size="sm" variant="secondary" icon="phone" onPress={() => void callPhone(pocPhone)} />
                      <Button title="Text POC" size="sm" variant="secondary" icon="message" onPress={() => void textPhone(pocPhone, `Hi ${pocName || ''}, en route for ${woNumber || ws.title}.`)} />
                    </View>
                  ) : null}
                  <TextField label="Check-in IVR / Bridge phone" value={ivrPhone} onChangeText={setIvrPhone} keyboardType="phone-pad" placeholder="(800) 555-0199" />
                  {ivrPhone.trim() ? (
                    <Button title="Dial Check-In IVR" size="sm" variant="secondary" icon="phone" onPress={() => void callPhone(ivrPhone)} />
                  ) : null}
                  <TextField label="Parts / RMA tracking #" value={partsTracking} onChangeText={setPartsTracking} placeholder="UPS 1Z... (confirmed arrived on-site)" />
                  <TextField label="Gate, lockbox & parking notes" value={gateNotes} onChangeText={setGateNotes} multiline placeholder="Park behind loading dock B, call NOC pin #4421…" />
                  <Button title="Save offline site packet" onPress={saveDispatchDetails} testID="field-save-site" />
                </View>
              </Card>
            </Section>
          </View>
        ) : null}

        {tab === 'during' ? (
          <View style={{ gap: space.md }}>
            <Section title="Live shift timer & IVR audit log">
              <Card>
                <View style={{ gap: space.sm }}>
                  <Text variant="display" testID="field-timer-display">
                    {formatDurationHms(elapsedMs)}
                  </Text>
                  <KeyValueRow label="Accrued billable pay" value={formatMoney(liveLaborPay)} />
                  {ws.timer.clockInAt ? <KeyValueRow label="Arrived / Clock-In" value={formatDate(ws.timer.clockInAt)} /> : null}
                  {ws.timer.clockOutAt ? <KeyValueRow label="Clocked Out" value={formatDate(ws.timer.clockOutAt)} /> : null}
                  <TextField label="Rate basis ($/hr)" value={hourlyRate} onChangeText={setHourlyRate} keyboardType="decimal-pad" />
                  <View style={styles.chipWrap}>
                    {!ws.timer.running ? (
                      <Button title={elapsedMs > 0 ? 'Resume shift' : 'Clock in'} icon="clock" onPress={clockIn} testID="field-clock-in" />
                    ) : (
                      <Button title="Pause" variant="secondary" icon="clock" onPress={pauseTimer} testID="field-clock-pause" />
                    )}
                    {ws.timer.running || elapsedMs > 0 ? (
                      <Button title="Clock out" variant="secondary" icon="check-circle" onPress={clockOut} testID="field-clock-out" />
                    ) : null}
                  </View>
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="Check-in conf #" value={ivrInRef} onChangeText={setIvrInRef} placeholder="IVR-102" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Check-out conf #" value={ivrOutRef} onChangeText={setIvrOutRef} placeholder="IVR-998" />
                    </View>
                  </View>
                </View>
              </Card>
            </Section>

            <Section title="Scope change / extra hours protection">
              <Card>
                <View style={{ gap: space.sm }}>
                  <Callout
                    tone="warning"
                    body="Never perform unapproved extra drops or overtime for free. Log approval or copy an approval request below first."
                  />
                  <TextField label="Extra work requested" value={scopeSummary} onChangeText={setScopeSummary} placeholder="e.g. Add 2 Cat6 drops to Back Office AP" />
                  <TextField label="Approved by (Buyer / PM name + ref)" value={scopeApprover} onChangeText={setScopeApprover} placeholder="Sarah @ Buyer NOC #441" />
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="Extra hrs" value={scopeHours} onChangeText={setScopeHours} keyboardType="decimal-pad" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Extra pay ($)" value={scopePay} onChangeText={setScopePay} keyboardType="decimal-pad" />
                    </View>
                  </View>
                  <View style={styles.chipWrap}>
                    <Button title="Log scope approval" size="sm" onPress={addScopeChange} testID="field-add-scope" />
                    <Button title="Copy approval SMS" size="sm" variant="secondary" icon="copy" onPress={() => void copyToClipboard(scopeApprovalTemplate, 'Approval request copied')} />
                  </View>
                  {ws.scopeChanges.map((sc) => (
                    <Card key={sc.id}>
                      <KeyValueRow label={sc.summary} value={`+${formatMoney(sc.extraPay)} (${sc.extraHours}h)`} />
                      <Text variant="caption" tone="muted">Approved by: {sc.approvedBy}</Text>
                    </Card>
                  ))}
                </View>
              </Card>
            </Section>
          </View>
        ) : null}

        {tab === 'deliverables' ? (
          <View style={{ gap: space.md }}>
            <Section title="Before-leaving deliverable gate">
              <Card>
                <View style={{ gap: space.sm }}>
                  {DELIVERABLE_CHECKS.map((chk) => (
                    <View key={chk.id} style={{ gap: 2 }}>
                      <Checkbox
                        label={chk.label}
                        checked={ws.deliverablesDone.includes(chk.id)}
                        onChange={(done) => toggleDeliverable(chk.id, done)}
                        testID={`deliv-${chk.id}`}
                      />
                      <Text variant="caption" tone="muted" style={{ paddingLeft: 32 }}>
                        {chk.detail}
                      </Text>
                    </View>
                  ))}
                </View>
              </Card>
            </Section>

            <Section title="Swapped hardware, serials & MAC log">
              <Card>
                <View style={{ gap: space.sm }}>
                  <TextField label="Equipment / device type" value={serialType} onChangeText={setSerialType} placeholder="Verifone MX915 / Cisco Switch / AP" />
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="Removed / Old S/N" value={oldSerial} onChangeText={setOldSerial} placeholder="OLD-991" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Installed / New S/N" value={newSerial} onChangeText={setNewSerial} placeholder="NEW-224" />
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="MAC / Asset tag" value={macAsset} onChangeText={setMacAsset} placeholder="00:1A:..." />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Lane / Port / IDF" value={portLoc} onChangeText={setPortLoc} placeholder="Register 3 / Port 14" />
                    </View>
                  </View>
                  <Button title="Add serial / MAC record" size="sm" variant="secondary" icon="plus" onPress={addSerialLog} testID="field-add-serial" />
                  {ws.serialLogs.map((sn) => (
                    <Card key={sn.id}>
                      <Text variant="label">{sn.itemType} {sn.locationPort ? `(${sn.locationPort})` : ''}</Text>
                      <Text variant="caption" tone="soft">Old: {sn.oldSerial} {'\u2192'} New: {sn.newSerial} {sn.macOrAsset ? `· ${sn.macOrAsset}` : ''}</Text>
                    </Card>
                  ))}
                </View>
              </Card>
            </Section>

            <Section title="Materials, parking & job expenses">
              <Card>
                <View style={{ gap: space.sm }}>
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <View style={{ flex: 2 }}>
                      <TextField label="Item / receipt" value={expLabel} onChangeText={setExpLabel} placeholder="25ft Cat6 patch / parking" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Amount ($)" value={expAmount} onChangeText={setExpAmount} keyboardType="decimal-pad" placeholder="18.50" />
                    </View>
                  </View>
                  <View style={styles.chipWrap}>
                    {(['materials', 'parking_tolls', 'shipping', 'tools'] as const).map((cat) => (
                      <Chip key={cat} label={cat.replace('_', ' / ')} selected={expCategory === cat} onPress={() => setExpCategory(cat)} />
                    ))}
                  </View>
                  <SwitchRow label="Billable / reimbursable by client" value={expReimb} onValueChange={setExpReimb} />
                  <Button title="Add expense" size="sm" variant="secondary" icon="plus" onPress={addExpense} testID="field-add-expense" />
                  {ws.expenses.map((ex) => (
                    <KeyValueRow key={ex.id} label={`${ex.label} (${ex.reimbursable ? 'Reimbursable' : 'Tax deductible'})`} value={formatMoney(ex.amount)} />
                  ))}
                </View>
              </Card>
            </Section>

            <Button
              title="Finish & Open Closeout Pack"
              icon="file"
              fullWidth
              onPress={() => router.push(routes.workCloseout(rawId))}
              testID="field-goto-closeout"
            />
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

export function ToolkitReadinessScreen() {
  const ops = useTechOps();
  const router = useRouter();
  const { space } = useTheme();
  const ownedCount = ops.toolkit.gear.length;

  return (
    <Screen testID="toolkit-readiness-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Toolkit & Compliance Locker</Text>
          <Text tone="soft">
            Track the field tools, diagnostic testers, PPE, and compliance docs buyers screen for before routing high-paying dispatches.
          </Text>
        </View>

        <Card>
          <View style={{ gap: space.xs }}>
            <KeyValueRow label="Tools verified" value={`${ownedCount} / ${TOOLKIT_GEAR_ITEMS.length}`} />
            <KeyValueRow label="IRS W-9 status" value={ops.toolkit.compliance.w9Ready ? 'Ready' : 'Not marked ready'} />
            <KeyValueRow label="GL COI coverage" value={ops.toolkit.compliance.coiExpiry ? `${ops.toolkit.compliance.coiCoverage} (exp ${ops.toolkit.compliance.coiExpiry})` : ops.toolkit.compliance.coiCoverage} />
            <Button
              title="Edit W-9, COI & screening dates"
              size="sm"
              variant="secondary"
              onPress={() => router.push(routes.launchpadReadiness())}
              testID="toolkit-open-readiness"
            />
          </View>
        </Card>

        <Section title="Owned tools & test equipment">
          <Card>
            <View style={{ gap: space.sm }}>
              {TOOLKIT_GEAR_ITEMS.map((item) => (
                <Checkbox
                  key={item.id}
                  label={item.label}
                  checked={ops.toolkit.gear.includes(item.id)}
                  onChange={(checked) => ops.toggleGear(item.id, checked)}
                  testID={`gear-${item.id}`}
                />
              ))}
            </View>
          </Card>
        </Section>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
