/**
 * Offline-first, per-user Technician Field Operations store:
 *  - Pre-site dispatch readiness checklists & offline site notes
 *  - Live shift timer & IVR check-in/out audit stamps
 *  - Out-of-scope approval logs, hardware serial/MAC logs & photo deliverable gates
 *  - Closeout pack generator & customer sign-off
 *  - Invoice / Net-terms payment ledger
 *  - Business mileage (IRS rate via @leta/core) & expense ledger
 *  - Owned toolkit, test equipment & compliance credentials (W-9, COI, MVR/BG)
 *
 * Scoped under `leta:user:ops:<uid>` when signed in (cleared on sign-out via clearUserKeys)
 * or `leta:guest:ops` while signed out.
 */
import { CALCULATOR_DEFAULTS } from '@leta/core';
import { useCallback, useSyncExternalStore } from 'react';

import { dateToYmd } from '@/lib/format';
import { useSession } from '@/lib/session';
import { kv } from '@/lib/storage';

export interface CheckDef {
  id: string;
  label: string;
  detail: string;
}

export const PRE_SITE_CHECKS: readonly CheckDef[] = [
  { id: 'address_dock', label: 'Site address, store # & dock/parking confirmed', detail: 'Verified street entrance, suite #, and visitor parking rules.' },
  { id: 'poc_ivr', label: 'Site POC phone & IVR check-in bridge saved', detail: 'Know exact IVR code / check-in line before walking in.' },
  { id: 'parts_confirmed', label: 'Hardware / parts tracking confirmed arrived', detail: 'Carrier delivered on-site or parts picked up at depot.' },
  { id: 'docs_offline', label: 'Scope PDF, floor plan & IPs saved offline', detail: 'Screenshots/notes ready for zero-signal IDF closets.' },
  { id: 'tools_packed', label: 'Required ladder, tester, cables & PPE packed', detail: 'Verified Cat6/crimper/Fluke/console cable & vest/shoes.' },
  { id: 'nte_checkin', label: 'Hard-stop NTE cap & arrival window confirmed', detail: 'Understand check-in grace period and OTE approval rules.' },
];

export const DELIVERABLE_CHECKS: readonly CheckDef[] = [
  { id: 'before_photo', label: 'Before-work photo captured', detail: 'Existing rack, POS counter, or damaged gear condition.' },
  { id: 'install_dressing', label: 'After photo — clean cabling / rack dressing', detail: 'Velcro/labels/ports visible in wide & close-up shots.' },
  { id: 'serial_sticker', label: 'Installed & removed Serial / MAC photos', detail: 'Readable barcode + asset tag stickers matched to log.' },
  { id: 'speed_test', label: 'Link light / speed test / test call proof', detail: 'Verified online & confirmed working with NOC/remote support.' },
  { id: 'signed_wo', label: 'Customer sign-off name & signed WO captured', detail: 'Manager printed name + signature / closeout reference ID.' },
];

export interface GearItem {
  id: string;
  label: string;
  category: 'cabling' | 'network' | 'access' | 'pos' | 'ppe';
}

export const TOOLKIT_GEAR_ITEMS: readonly GearItem[] = [
  { id: 'crimper_punch', label: 'RJ45 Crimper + 110/66 Punchdown Tool', category: 'cabling' },
  { id: 'cable_tester', label: 'Fluke / Klein Cable Verifier or Certifier', category: 'cabling' },
  { id: 'tone_probe', label: 'Tone & Probe + Butt Set', category: 'cabling' },
  { id: 'glow_rods', label: 'Fish Tape, Glow Rods & Drill Kit', category: 'cabling' },
  { id: 'laptop_console', label: 'Laptop + USB-Serial Console + Hotspot', category: 'network' },
  { id: 'multimeter', label: 'Digital Multimeter + Non-Contact Voltage', category: 'network' },
  { id: 'pos_kit', label: 'POS / Pin-Pad Security Bit Set + Patch Cords', category: 'pos' },
  { id: 'ladder_6_8', label: '6ft / 8ft Fiberglass Ladder (Type IA)', category: 'access' },
  { id: 'ladder_12', label: '10ft–12ft Ladder / Scissor Lift Cert', category: 'access' },
  { id: 'ppe_kit', label: 'Safety Vest, Hard Hat & Steel-Toe Boots', category: 'ppe' },
];

export interface ScopeChangeEntry {
  id: string;
  summary: string;
  approvedBy: string;
  extraHours: number;
  extraPay: number;
  createdAt: string;
}

export interface SerialLogEntry {
  id: string;
  itemType: string;
  oldSerial: string;
  newSerial: string;
  macOrAsset: string;
  locationPort: string;
}

export interface ExpenseEntry {
  id: string;
  label: string;
  amount: number;
  reimbursable: boolean;
  category: 'materials' | 'parking_tolls' | 'shipping' | 'tools' | 'other';
  date: string;
}

export interface FieldTimerState {
  running: boolean;
  startedAtMs: number | null;
  accumulatedMs: number;
  clockInAt: string | null;
  clockOutAt: string | null;
  ivrCheckInRef: string;
  ivrCheckOutRef: string;
  hourlyRate: number;
}

export interface FieldJobWorkspace {
  itemId: string;
  title: string;
  sourceName: string;
  woNumber: string;
  siteAddress: string;
  pocName: string;
  pocPhone: string;
  ivrPhone: string;
  partsTracking: string;
  gateOrAccessNotes: string;
  preChecks: string[];
  timer: FieldTimerState;
  scopeChanges: ScopeChangeEntry[];
  serialLogs: SerialLogEntry[];
  expenses: ExpenseEntry[];
  deliverablesDone: string[];
  closeout: {
    techSummary: string;
    signOffName: string;
    signOffTitle: string;
    closedAt: string | null;
  };
  updatedAt: string;
}

export interface ToolkitState {
  gear: string[];
  compliance: {
    w9Ready: boolean;
    coiCoverage: string;
    coiExpiry: string;
    autoInsReady: boolean;
    backgroundCheckDate: string;
    drugScreenDate: string;
    einOrLlc: string;
  };
}

export type InvoiceStatus = 'draft' | 'submitted' | 'approved' | 'paid' | 'overdue' | 'disputed';

export interface InvoiceRecord {
  id: string;
  invoiceNo: string;
  itemId?: string | null;
  clientName: string;
  jobTitle: string;
  amount: number;
  reimbursableExpenses: number;
  termsDays: number;
  submittedAt: string;
  dueAt: string;
  status: InvoiceStatus;
  paidAt?: string | null;
  notes: string;
}

export interface MileageEntry {
  id: string;
  date: string;
  title: string;
  roundTripMiles: number;
  otherExpense: number;
  expenseNote: string;
}

export interface CustomerReadinessState {
  dispatchBriefReady: boolean;
  coiRequiredReady: boolean;
  netTermsReady: boolean;
  netTermsLabel: string;
  corridorStates: string;
  escalationPoc: string;
  updatedAt: string | null;
}

export interface TechOpsState {
  workspaces: Record<string, FieldJobWorkspace>;
  toolkit: ToolkitState;
  invoices: InvoiceRecord[];
  mileage: MileageEntry[];
  customerReadiness: CustomerReadinessState;
}

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  paid: 'Paid',
  overdue: 'Overdue',
  disputed: 'Disputed',
};

const EMPTY_TOOLKIT: ToolkitState = {
  gear: [],
  compliance: {
    w9Ready: false,
    coiCoverage: '$1M GL',
    coiExpiry: '',
    autoInsReady: false,
    backgroundCheckDate: '',
    drugScreenDate: '',
    einOrLlc: '',
  },
};

const EMPTY_CUSTOMER_READINESS: CustomerReadinessState = {
  dispatchBriefReady: false,
  coiRequiredReady: false,
  netTermsReady: false,
  netTermsLabel: 'Net 15',
  corridorStates: 'GA, SC, NC, VA, MD, DC',
  escalationPoc: '',
  updatedAt: null,
};

const EMPTY_STATE: TechOpsState = {
  workspaces: {},
  toolkit: EMPTY_TOOLKIT,
  invoices: [],
  mileage: [],
  customerReadiness: EMPTY_CUSTOMER_READINESS,
};

export function makeDefaultWorkspace(itemId: string, seed?: Partial<Pick<FieldJobWorkspace, 'title' | 'sourceName' | 'woNumber' | 'siteAddress' | 'pocPhone'>>): FieldJobWorkspace {
  return {
    itemId,
    title: seed?.title || 'Field Work Order',
    sourceName: seed?.sourceName || 'Direct / Partner',
    woNumber: seed?.woNumber || '',
    siteAddress: seed?.siteAddress || '',
    pocName: '',
    pocPhone: seed?.pocPhone || '',
    ivrPhone: '',
    partsTracking: '',
    gateOrAccessNotes: '',
    preChecks: [],
    timer: {
      running: false,
      startedAtMs: null,
      accumulatedMs: 0,
      clockInAt: null,
      clockOutAt: null,
      ivrCheckInRef: '',
      ivrCheckOutRef: '',
      hourlyRate: 50,
    },
    scopeChanges: [],
    serialLogs: [],
    expenses: [],
    deliverablesDone: [],
    closeout: {
      techSummary: '',
      signOffName: '',
      signOffTitle: '',
      closedAt: null,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function addDaysYmd(baseYmd: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseYmd.trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0) : new Date();
  d.setDate(d.getDate() + Math.max(0, Math.round(days)));
  return dateToYmd(d) || baseYmd;
}

export function elapsedMsForTimer(t: FieldTimerState, nowMs = Date.now()): number {
  const active = t.running && t.startedAtMs != null ? Math.max(0, nowMs - t.startedAtMs) : 0;
  return Math.max(0, t.accumulatedMs + active);
}

export function formatDurationHms(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

export function uidKey(uid: string | null | undefined): string {
  return uid ? `leta:user:ops:${uid}` : 'leta:guest:ops';
}

const listeners = new Map<string, Set<() => void>>();
const snapshotCache = new Map<string, { raw: string | null; parsed: TechOpsState }>();

function notifyKey(storageKey: string) {
  const set = listeners.get(storageKey);
  if (set) {
    for (const cb of set) cb();
  }
}

function readOpsState(storageKey: string): TechOpsState {
  try {
    const rawStr = kv.getStringSync(storageKey);
    const cached = snapshotCache.get(storageKey);
    if (cached && cached.raw === rawStr) return cached.parsed;
    const raw = rawStr ? (JSON.parse(rawStr) as Partial<TechOpsState>) : null;
    const normalized: TechOpsState =
      !raw || typeof raw !== 'object'
        ? EMPTY_STATE
        : {
            workspaces: raw.workspaces && typeof raw.workspaces === 'object' ? raw.workspaces : {},
            toolkit: raw.toolkit
              ? {
                  gear: Array.isArray(raw.toolkit.gear) ? raw.toolkit.gear : [],
                  compliance: { ...EMPTY_TOOLKIT.compliance, ...(raw.toolkit.compliance ?? {}) },
                }
              : EMPTY_TOOLKIT,
            invoices: Array.isArray(raw.invoices) ? raw.invoices : [],
            mileage: Array.isArray(raw.mileage) ? raw.mileage : [],
            customerReadiness:
              raw.customerReadiness && typeof raw.customerReadiness === 'object'
                ? { ...EMPTY_CUSTOMER_READINESS, ...raw.customerReadiness }
                : EMPTY_CUSTOMER_READINESS,
          };
    snapshotCache.set(storageKey, { raw: rawStr, parsed: normalized });
    return normalized;
  } catch {
    return EMPTY_STATE;
  }
}

function writeOpsState(storageKey: string, next: TechOpsState) {
  const rawStr = JSON.stringify(next);
  snapshotCache.set(storageKey, { raw: rawStr, parsed: next });
  kv.setStringSync(storageKey, rawStr);
  notifyKey(storageKey);
}

export function makeOpsId(prefix = 'op'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function useTechOps() {
  const session = useSession();
  const uid = session.status === 'signedIn' ? session.uid : null;
  const storageKey = uidKey(uid);

  const subscribe = useCallback(
    (onChange: () => void) => {
      let set = listeners.get(storageKey);
      if (!set) {
        set = new Set();
        listeners.set(storageKey, set);
      }
      set.add(onChange);
      return () => {
        set?.delete(onChange);
      };
    },
    [storageKey]
  );

  const state = useSyncExternalStore(
    subscribe,
    () => readOpsState(storageKey),
    () => EMPTY_STATE
  );

  const update = useCallback(
    (updater: (prev: TechOpsState) => TechOpsState) => {
      const curr = readOpsState(storageKey);
      const next = updater(curr);
      writeOpsState(storageKey, next);
    },
    [storageKey]
  );

  const getWorkspace = useCallback(
    (itemId: string, seed?: Partial<Pick<FieldJobWorkspace, 'title' | 'sourceName' | 'woNumber' | 'siteAddress' | 'pocPhone'>>): FieldJobWorkspace => {
      const found = state.workspaces[itemId];
      if (found) return found;
      return makeDefaultWorkspace(itemId, seed);
    },
    [state.workspaces]
  );

  const saveWorkspace = useCallback(
    (itemId: string, patchOrNext: Partial<FieldJobWorkspace> | ((curr: FieldJobWorkspace) => FieldJobWorkspace)) => {
      update((prev) => {
        const curr = prev.workspaces[itemId] ?? makeDefaultWorkspace(itemId);
        const updated =
          typeof patchOrNext === 'function'
            ? patchOrNext(curr)
            : { ...curr, ...patchOrNext };
        return {
          ...prev,
          workspaces: {
            ...prev.workspaces,
            [itemId]: { ...updated, itemId, updatedAt: new Date().toISOString() },
          },
        };
      });
    },
    [update]
  );

  const toggleGear = useCallback(
    (gearId: string, owned: boolean) => {
      update((prev) => {
        const nextSet = new Set(prev.toolkit.gear);
        if (owned) nextSet.add(gearId);
        else nextSet.delete(gearId);
        return { ...prev, toolkit: { ...prev.toolkit, gear: [...nextSet] } };
      });
    },
    [update]
  );

  const updateCompliance = useCallback(
    (patch: Partial<ToolkitState['compliance']>) => {
      update((prev) => ({
        ...prev,
        toolkit: { ...prev.toolkit, compliance: { ...prev.toolkit.compliance, ...patch } },
      }));
    },
    [update]
  );

  const saveInvoice = useCallback(
    (inv: InvoiceRecord) => {
      update((prev) => {
        const idx = prev.invoices.findIndex((x) => x.id === inv.id);
        const nextList = idx >= 0 ? prev.invoices.map((x) => (x.id === inv.id ? inv : x)) : [inv, ...prev.invoices];
        return { ...prev, invoices: nextList };
      });
    },
    [update]
  );

  const removeInvoice = useCallback(
    (id: string) => {
      update((prev) => ({ ...prev, invoices: prev.invoices.filter((x) => x.id !== id) }));
    },
    [update]
  );

  const addMileage = useCallback(
    (entry: MileageEntry) => {
      update((prev) => ({ ...prev, mileage: [entry, ...prev.mileage] }));
    },
    [update]
  );

  const removeMileage = useCallback(
    (id: string) => {
      update((prev) => ({ ...prev, mileage: prev.mileage.filter((x) => x.id !== id) }));
    },
    [update]
  );

  const updateCustomerReadiness = useCallback(
    (patch: Partial<CustomerReadinessState>) => {
      update((prev) => ({
        ...prev,
        customerReadiness: {
          ...prev.customerReadiness,
          ...patch,
          updatedAt: new Date().toISOString(),
        },
      }));
    },
    [update]
  );

  const mileageDeductionTotal = state.mileage.reduce(
    (sum, m) => sum + m.roundTripMiles * CALCULATOR_DEFAULTS.mileageRate + m.otherExpense,
    0
  );

  return {
    ...state,
    mileageDeductionTotal,
    getWorkspace,
    saveWorkspace,
    toggleGear,
    updateCompliance,
    updateCustomerReadiness,
    saveInvoice,
    removeInvoice,
    addMileage,
    removeMileage,
  };
}
