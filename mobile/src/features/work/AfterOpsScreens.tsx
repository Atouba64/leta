import { CALCULATOR_DEFAULTS } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  addDaysYmd,
  elapsedMsForTimer,
  formatDurationHms,
  INVOICE_STATUS_LABELS,
  makeDefaultWorkspace,
  makeOpsId,
  SUPPORT_PHONE_DISPLAY,
  useTechOps,
  type InvoiceStatus,
} from '@/data';
import { copyToClipboard, dateToYmd, formatDate, formatMoney, mailSupport, routes } from '@/lib';
import { useTheme } from '@/theme';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  KeyValueRow,
  Screen,
  Section,
  SelectField,
  showToast,
  StatTile,
  Text,
  TextField,
} from '@/ui';

export function CloseoutPackScreen() {
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const rawId = Array.isArray(itemId) ? (itemId[0] ?? 'ad-hoc') : (itemId || 'ad-hoc');
  const ops = useTechOps();
  const router = useRouter();
  const { space } = useTheme();

  const ws = ops.workspaces[rawId] ?? makeDefaultWorkspace(rawId);

  const [summary, setSummary] = useState(
    ws.closeout.techSummary || 'Arrived on site, checked in with NOC/POC, completed hardware install/swap, verified link & test transaction, cleaned cabling, obtained sign-off.'
  );
  const [signOffName, setSignOffName] = useState(ws.closeout.signOffName);
  const [signOffTitle, setSignOffTitle] = useState(ws.closeout.signOffTitle || 'Store / Site Manager');
  const [laborTotalStr, setLaborTotalStr] = useState(() => {
    const hrs = elapsedMsForTimer(ws.timer) / 3_600_000;
    const base = Math.max(0, Math.round(hrs * (ws.timer.hourlyRate || 50) * 100) / 100);
    const scopeAdd = ws.scopeChanges.reduce((s, x) => s + (x.extraPay || 0), 0);
    return String(Math.round((base + scopeAdd) * 100) / 100 || 150);
  });

  const reimbTotal = ws.expenses.filter((e) => e.reimbursable).reduce((s, e) => s + e.amount, 0);
  const totalTime = formatDurationHms(elapsedMsForTimer(ws.timer));

  const report = useMemo(() => {
    const lines = [
      `LETA FIELD CLOSEOUT REPORT`,
      `Work Order / Ticket: ${ws.woNumber || ws.itemId} — ${ws.title}`,
      `Platform / Client: ${ws.sourceName}`,
      ws.siteAddress ? `Site: ${ws.siteAddress}` : null,
      `On-Site Duration: ${totalTime}${ws.timer.ivrCheckInRef ? ` | Check-In Ref: ${ws.timer.ivrCheckInRef}` : ''}${ws.timer.ivrCheckOutRef ? ` | Check-Out Ref: ${ws.timer.ivrCheckOutRef}` : ''}`,
      ``,
      `WORK COMPLETED:`,
      summary.trim(),
      ws.scopeChanges.length ? `\nAPPROVED SCOPE CHANGES:\n${ws.scopeChanges.map((sc) => `- ${sc.summary} (+$${sc.extraPay}, Approved by ${sc.approvedBy})`).join('\n')}` : null,
      ws.serialLogs.length ? `\nHARDWARE / SERIAL LOG:\n${ws.serialLogs.map((sn) => `- ${sn.itemType} | Old: ${sn.oldSerial} -> New: ${sn.newSerial}${sn.macOrAsset ? ` | ${sn.macOrAsset}` : ''}${sn.locationPort ? ` (${sn.locationPort})` : ''}`).join('\n')}` : null,
      ws.expenses.filter((e) => e.reimbursable).length
        ? `\nREIMBURSABLE MATERIALS/EXPENSES ($${reimbTotal.toFixed(2)}):\n${ws.expenses
            .filter((e) => e.reimbursable)
            .map((e) => `- ${e.label}: $${e.amount.toFixed(2)}`)
            .join('\n')}`
        : null,
      ``,
      `SITE SIGN-OFF: ${signOffName.trim() || 'On-site contact'} (${signOffTitle.trim() || 'Manager'})`,
      `DELIVERABLES CHECKLIST: ${ws.deliverablesDone.length} verified`,
    ].filter((l) => l !== null);
    return lines.join('\n');
  }, [ws, totalTime, summary, reimbTotal, signOffName, signOffTitle]);

  const saveAndInvoice = () => {
    const nowIso = new Date().toISOString();
    ops.saveWorkspace(rawId, {
      closeout: {
        techSummary: summary.trim(),
        signOffName: signOffName.trim(),
        signOffTitle: signOffTitle.trim(),
        closedAt: nowIso,
      },
    });
    const todayYmd = dateToYmd(new Date()) || nowIso.slice(0, 10);
    const invNo = `INV-${Date.now().toString().slice(-5)}`;
    ops.saveInvoice({
      id: makeOpsId('inv'),
      invoiceNo: invNo,
      itemId: rawId,
      clientName: ws.sourceName || 'Client',
      jobTitle: ws.title,
      amount: Number(laborTotalStr) || 0,
      reimbursableExpenses: reimbTotal,
      termsDays: 15,
      submittedAt: todayYmd,
      dueAt: addDaysYmd(todayYmd, 15),
      status: 'submitted',
      notes: `WO ${ws.woNumber || rawId}. Signed off by ${signOffName.trim() || 'POC'}.`,
    });
    showToast({ message: `Closeout saved & Invoice ${invNo} logged`, tone: 'success' });
    router.push(routes.workInvoices());
  };

  return (
    <Screen testID="closeout-pack-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">After-Job Closeout Pack</Text>
          <Text tone="soft">
            Generate your clean deliverables report, send sign-off to Leta or your client, and push directly to your Invoice Ledger.
          </Text>
        </View>

        <Card>
          <View style={{ gap: space.sm }}>
            <TextField label="Technician completion summary" value={summary} onChangeText={setSummary} multiline testID="closeout-summary" />
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="Sign-off contact name" value={signOffName} onChangeText={setSignOffName} placeholder="Manager name" testID="closeout-signoff" />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="Title" value={signOffTitle} onChangeText={setSignOffTitle} placeholder="Store Manager" />
              </View>
            </View>
            <TextField label="Labor + scope total ($)" value={laborTotalStr} onChangeText={setLaborTotalStr} keyboardType="decimal-pad" />
            <KeyValueRow label="Reimbursable expenses" value={formatMoney(reimbTotal)} />
            <KeyValueRow label="Total invoiceable" value={formatMoney((Number(laborTotalStr) || 0) + reimbTotal)} />
          </View>
        </Card>

        <Section title="Formatted closeout report preview">
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="bodySmall">{report}</Text>
              <View style={styles.chipWrap}>
                <Button title="Copy closeout report" size="sm" icon="copy" onPress={() => void copyToClipboard(report, 'Closeout report copied')} testID="closeout-copy" />
                <Button
                  title="Email to Leta Dispatch"
                  size="sm"
                  variant="secondary"
                  icon="mail"
                  onPress={() => void mailSupport(`Closeout: ${ws.woNumber || ws.title}`, report)}
                  testID="closeout-email"
                />
              </View>
            </View>
          </Card>
        </Section>

        <Button
          title="Mark Closed & Create Net-15 Invoice"
          icon="receipt"
          fullWidth
          onPress={saveAndInvoice}
          testID="closeout-create-invoice"
        />
      </View>
    </Screen>
  );
}

const TERMS_OPTIONS = [
  { value: '0', label: 'Same-day / QuickPay' },
  { value: '7', label: 'Net-7' },
  { value: '15', label: 'Net-15' },
  { value: '30', label: 'Net-30' },
  { value: '45', label: 'Net-45' },
];

export function InvoicesLedgerScreen() {
  const ops = useTechOps();
  const { space } = useTheme();
  const [showAdd, setShowAdd] = useState(false);

  const [invNo, setInvNo] = useState('');
  const [clientName, setClientName] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [amountStr, setAmountStr] = useState('175');
  const [expStr, setExpStr] = useState('0');
  const [termsStr, setTermsStr] = useState('15');

  const todayYmd = dateToYmd(new Date()) || new Date().toISOString().slice(0, 10);

  const totals = useMemo(() => {
    let pending = 0;
    let overdue = 0;
    let paid = 0;
    for (const inv of ops.invoices) {
      const gross = inv.amount + inv.reimbursableExpenses;
      if (inv.status === 'paid') paid += gross;
      else if (inv.status === 'overdue' || (inv.dueAt < todayYmd && inv.status !== 'draft')) overdue += gross;
      else pending += gross;
    }
    return { pending, overdue, paid };
  }, [ops.invoices, todayYmd]);

  const create = () => {
    if (!clientName.trim() || !jobTitle.trim()) {
      showToast({ message: 'Enter client name and job title', tone: 'warning' });
      return;
    }
    const terms = Number(termsStr) || 15;
    ops.saveInvoice({
      id: makeOpsId('inv'),
      invoiceNo: invNo.trim() || `INV-${Date.now().toString().slice(-4)}`,
      clientName: clientName.trim(),
      jobTitle: jobTitle.trim(),
      amount: Number(amountStr) || 0,
      reimbursableExpenses: Number(expStr) || 0,
      termsDays: terms,
      submittedAt: todayYmd,
      dueAt: addDaysYmd(todayYmd, terms),
      status: 'submitted',
      notes: '',
    });
    setClientName('');
    setJobTitle('');
    setShowAdd(false);
    showToast({ message: 'Invoice added to ledger', tone: 'success' });
  };

  return (
    <Screen testID="invoices-ledger-screen">
      <View style={{ gap: space.md }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text variant="h1">Invoices & Payouts</Text>
          <Button title={showAdd ? 'Cancel' : 'New invoice'} icon="plus" size="sm" onPress={() => setShowAdd((s) => !s)} testID="inv-add-toggle" />
        </View>

        <View style={styles.statsRow}>
          <StatTile label="Pending" value={formatMoney(totals.pending)} />
          <StatTile label="Overdue" value={formatMoney(totals.overdue)} />
          <StatTile label="Paid" value={formatMoney(totals.paid)} />
        </View>

        {showAdd ? (
          <Card>
            <View style={{ gap: space.sm }}>
              <TextField label="Invoice #" value={invNo} onChangeText={setInvNo} />
              <TextField label="Client or platform" value={clientName} onChangeText={setClientName} placeholder="Barrister / Field Nation / Acme MSP" testID="inv-client" />
              <TextField label="Work order / ticket" value={jobTitle} onChangeText={setJobTitle} placeholder="POS Terminal Swap — Store 402" testID="inv-title" />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="Labor / Fee ($)" value={amountStr} onChangeText={setAmountStr} keyboardType="decimal-pad" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="Reimbursable ($)" value={expStr} onChangeText={setExpStr} keyboardType="decimal-pad" />
                </View>
              </View>
              <SelectField label="Payment terms" value={termsStr} options={TERMS_OPTIONS} onChange={setTermsStr} />
              <Button title="Save invoice" onPress={create} testID="inv-save" />
            </View>
          </Card>
        ) : null}

        {ops.invoices.length === 0 ? (
          <EmptyState
            icon="receipt"
            title="No invoices logged yet"
            body="Create an invoice after any gig or from a Closeout Pack to monitor Net-15/Net-30 payout dates and chase overdue checks."
          />
        ) : (
          ops.invoices.map((inv) => {
            const isPastDue = inv.status !== 'paid' && inv.dueAt < todayYmd;
            const effectiveStatus: InvoiceStatus = isPastDue && inv.status === 'submitted' ? 'overdue' : inv.status;
            const total = inv.amount + inv.reimbursableExpenses;
            const nudge =
              `Hi ${inv.clientName} Accounts Payable,\n\nChecking on Invoice ${inv.invoiceNo} (${formatMoney(total)}) for "${inv.jobTitle}", submitted ${formatDate(inv.submittedAt)} under Net-${inv.termsDays} terms (due ${formatDate(inv.dueAt)}).\nPlease confirm scheduled payout date or ACH reference. Call/text ${SUPPORT_PHONE_DISPLAY} if anything is needed.\n`;
            return (
              <Card key={inv.id} testID={`inv-card-${inv.id}`}>
                <View style={{ gap: space.xs }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text variant="h3" style={{ flex: 1 }}>{inv.invoiceNo} · {inv.clientName}</Text>
                    <Badge
                      label={INVOICE_STATUS_LABELS[effectiveStatus]}
                      tone={effectiveStatus === 'paid' ? 'success' : effectiveStatus === 'overdue' || effectiveStatus === 'disputed' ? 'danger' : 'accent'}
                    />
                  </View>
                  <Text variant="bodySmall" tone="soft">{inv.jobTitle}</Text>
                  <KeyValueRow label="Amount" value={formatMoney(total)} />
                  <KeyValueRow label={`Due (Net-${inv.termsDays})`} value={formatDate(inv.dueAt)} />
                  <View style={styles.chipWrap}>
                    {inv.status !== 'paid' ? (
                      <Button
                        title="Mark Paid"
                        size="sm"
                        icon="check-circle"
                        onPress={() => ops.saveInvoice({ ...inv, status: 'paid', paidAt: todayYmd })}
                      />
                    ) : null}
                    {inv.status !== 'paid' ? (
                      <Button
                        title="Copy payment nudge"
                        size="sm"
                        variant="secondary"
                        icon="copy"
                        onPress={() => void copyToClipboard(nudge, 'Payment reminder copied')}
                      />
                    ) : null}
                  </View>
                </View>
              </Card>
            );
          })
        )}
      </View>
    </Screen>
  );
}

export function MileageExpensesScreen() {
  const ops = useTechOps();
  const { space } = useTheme();
  const [title, setTitle] = useState('');
  const [milesStr, setMilesStr] = useState('');
  const [otherStr, setOtherStr] = useState('0');
  const [note, setNote] = useState('');

  const addEntry = () => {
    const miles = Number(milesStr);
    const other = Number(otherStr) || 0;
    if (!title.trim() || (!Number.isFinite(miles) || miles < 0)) {
      showToast({ message: 'Enter trip label and valid round-trip miles', tone: 'warning' });
      return;
    }
    ops.addMileage({
      id: makeOpsId('mi'),
      date: dateToYmd(new Date()) || new Date().toISOString().slice(0, 10),
      title: title.trim(),
      roundTripMiles: miles,
      otherExpense: other,
      expenseNote: note.trim(),
    });
    setTitle('');
    setMilesStr('');
    setOtherStr('0');
    setNote('');
    showToast({ message: 'Mileage & expense logged', tone: 'success' });
  };

  const totalMiles = ops.mileage.reduce((s, m) => s + m.roundTripMiles, 0);
  const collectedGross = ops.invoices.filter((i) => i.status === 'paid').reduce((s, i) => s + i.amount, 0);
  const estTaxSetAside = Math.max(0, (collectedGross - ops.mileageDeductionTotal) * 0.25);

  const exportCsv = () => {
    const header = 'date,trip,round_trip_miles,irs_mileage_deduction,other_expense,note';
    const rows = ops.mileage.map(
      (m) => `${m.date},"${m.title.replace(/"/g, '""')}",${m.roundTripMiles},${(m.roundTripMiles * CALCULATOR_DEFAULTS.mileageRate).toFixed(2)},${m.otherExpense.toFixed(2)},"${m.expenseNote.replace(/"/g, '""')}"`
    );
    void copyToClipboard([header, ...rows].join('\n'), '1099 Tax CSV copied to clipboard');
  };

  return (
    <Screen testID="mileage-expenses-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Mileage & 1099 Tax Log</Text>
          <Text tone="soft">
            Tracks IRS business mileage (${CALCULATOR_DEFAULTS.mileageRate}/mi in 2026) and Schedule C deductions so you keep more of every payout.
          </Text>
        </View>

        <Card>
          <KeyValueRow label="Logged round-trip miles" value={`${totalMiles.toFixed(1)} mi`} />
          <KeyValueRow label="Total tax deductions" value={formatMoney(ops.mileageDeductionTotal)} />
          <KeyValueRow label="Paid 1099 gross" value={formatMoney(collectedGross)} />
          <KeyValueRow label="Est. quarterly tax reserve (25% net)" value={formatMoney(estTaxSetAside)} />
        </Card>

        <Section title="Add trip or tool deduction">
          <Card>
            <View style={{ gap: space.sm }}>
              <TextField label="Job / trip description" value={title} onChangeText={setTitle} placeholder="Danville POS dispatch" testID="exp-trip-title" />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <TextField label="Round-trip miles" value={milesStr} onChangeText={setMilesStr} keyboardType="decimal-pad" testID="exp-miles" />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField label="Tools / supply ($)" value={otherStr} onChangeText={setOtherStr} keyboardType="decimal-pad" />
                </View>
              </View>
              <TextField label="Receipt note (optional)" value={note} onChangeText={setNote} placeholder="Keystones / Fluke battery / toll" />
              <Button title="Save deduction" onPress={addEntry} testID="exp-add-btn" />
            </View>
          </Card>
        </Section>

        {ops.mileage.length > 0 ? (
          <Section title="Saved entries">
            <View style={{ gap: space.sm }}>
              <Button title="Copy CPA CSV export" size="sm" variant="secondary" icon="copy" onPress={exportCsv} testID="exp-copy-csv" />
              {ops.mileage.map((m) => (
                <Card key={m.id}>
                  <KeyValueRow
                    label={`${m.date} · ${m.title}`}
                    value={`${m.roundTripMiles} mi (${formatMoney(m.roundTripMiles * CALCULATOR_DEFAULTS.mileageRate + m.otherExpense)})`}
                  />
                  {m.expenseNote ? <Text variant="caption" tone="muted">{m.expenseNote}</Text> : null}
                </Card>
              ))}
            </View>
          </Section>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  statsRow: { flexDirection: 'row', gap: 10 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
