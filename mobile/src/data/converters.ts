/**
 * Firestore snapshot → typed model converters. Timestamps become ISO strings (except notification
 * createdAt, a Date). Missing fields get safe defaults so screens never crash on old documents.
 */
import { toDate } from '@/lib/format';

import type {
  AppNotification,
  Application,
  ApplicationStatus,
  Entitlements,
  ISO,
  Job,
  NotificationCategory,
  SupportMessage,
  SupportTicket,
  UserProfile,
} from './models';

type Data = Record<string, unknown>;
/** Minimal snapshot shape (a Firestore DocumentSnapshot, or a plain object in tests). */
export interface SnapLike {
  id: string;
  data: (options?: { serverTimestamps?: 'estimate' | 'previous' | 'none' }) => Data | undefined;
}

function read(snap: SnapLike): Data {
  return (snap.data({ serverTimestamps: 'estimate' }) ?? {}) as Data;
}

function isTimestampLike(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (typeof o.toDate === 'function') return true;
  const keys = Object.keys(o);
  return typeof o.seconds === 'number' && typeof o.nanoseconds === 'number' && keys.length === 2;
}

/**
 * Timestamp / Date / millis → ISO string. Strings are returned unchanged (they are already ISO or
 * date-only 'YYYY-MM-DD' values that must not shift by timezone). Anything else → null.
 */
export function toIso(v: unknown): ISO | null {
  if (v == null || v === '') return null;
  if (typeof v === 'string') return v;
  const d = toDate(v);
  return d ? d.toISOString() : null;
}

/** Deep-converts every Timestamp-like value to an ISO string. */
export function normalizeDates<T>(value: T): T {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString() as unknown as T;
  if (isTimestampLike(value)) return toIso(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => normalizeDates(v)) as unknown as T;
  if (typeof value === 'object') {
    const out: Data = {};
    for (const [k, v] of Object.entries(value as Data)) out[k] = normalizeDates(v);
    return out as T;
  }
  return value;
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean => v === true;
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const obj = (v: unknown): Data => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {});

export function jobFromData(id: string, raw: Data): Job {
  const d = raw;
  const loc = obj(d.location);
  const pay = obj(d.pay);
  const schedule = obj(d.schedule);
  const poster = obj(d.poster);
  const job: Job = {
    id,
    sourceId: str(d.sourceId),
    sourceName: str(d.sourceName),
    sourceCategory: str(d.sourceCategory),
    externalId: strOrNull(d.externalId),
    externalUrl: strOrNull(d.externalUrl),
    title: str(d.title, 'Untitled job'),
    summary: str(d.summary),
    description: str(d.description),
    kind: (['gig', 'contract', 'bid', 'job'].includes(str(d.kind)) ? d.kind : 'gig') as Job['kind'],
    workType: (['onsite', 'remote', 'hybrid'].includes(str(d.workType)) ? d.workType : 'onsite') as Job['workType'],
    skills: strArr(d.skills),
    location: {
      city: strOrNull(loc.city),
      state: strOrNull(loc.state),
      zip: strOrNull(loc.zip),
      country: typeof loc.country === 'string' ? loc.country : undefined,
      lat: num(loc.lat),
      lng: num(loc.lng),
      remote: bool(loc.remote),
      label: strOrNull(loc.label),
    },
    pay: {
      type: typeof pay.type === 'string' ? pay.type : undefined,
      min: num(pay.min),
      max: num(pay.max),
      currency: typeof pay.currency === 'string' ? pay.currency : undefined,
      period: typeof pay.period === 'string' ? pay.period : undefined,
      text: strOrNull(pay.text),
    },
    payText: strOrNull(d.payText),
    schedule: {
      startDate: toIso(schedule.startDate),
      endDate: toIso(schedule.endDate),
      durationLabel: strOrNull(schedule.durationLabel),
      estHours: num(schedule.estHours),
    },
    postedAt: toIso(d.postedAt) ?? new Date(0).toISOString(),
    expiresAt: toIso(d.expiresAt),
    applyMode: (['leta', 'external_direct', 'external_guided'].includes(str(d.applyMode))
      ? d.applyMode
      : 'external_direct') as Job['applyMode'],
    applySteps: Array.isArray(d.applySteps)
      ? d.applySteps.map((s) => {
          const o = obj(s);
          return { title: str(o.title), detail: str(o.detail), url: strOrNull(o.url) };
        })
      : [],
    requirements: strArr(d.requirements),
    poster: { name: strOrNull(poster.name), type: str(poster.type, 'unknown') },
    status: (str(d.status) || 'open') as Job['status'],
    visibility: d.visibility === 'private' ? 'private' : 'public',
    featured: bool(d.featured),
    featuredUntil: toIso(d.featuredUntil),
  };
  if (d.identifiers && typeof d.identifiers === 'object') {
    const ids = obj(d.identifiers);
    job.identifiers = {
      solicitationNumber: strOrNull(ids.solicitationNumber),
      naics: strArr(ids.naics),
      psc: strOrNull(ids.psc),
    };
  }
  if (d.boostPendingDays !== undefined) job.boostPendingDays = num(d.boostPendingDays);
  if (typeof d.clientId === 'string') job.clientId = d.clientId;
  if (typeof d.applicantCount === 'number') job.applicantCount = d.applicantCount;
  if (d.moderation && typeof d.moderation === 'object') {
    const m = obj(d.moderation);
    job.moderation = { reason: typeof m.reason === 'string' ? m.reason : undefined, at: toIso(m.at) };
  }
  if (d.import && typeof d.import === 'object') {
    const im = obj(d.import);
    job.import = { label: strOrNull(im.label), originalExternalId: strOrNull(im.originalExternalId), originalUrl: strOrNull(im.originalUrl) };
  }
  if (d.createdAt !== undefined) job.createdAt = toIso(d.createdAt);
  if (d.updatedAt !== undefined) job.updatedAt = toIso(d.updatedAt);
  return job;
}

export function jobFromSnap(snap: SnapLike): Job {
  return jobFromData(snap.id, read(snap));
}

const APPLICATION_STATUSES: ApplicationStatus[] = ['submitted', 'shortlisted', 'hired', 'declined', 'withdrawn'];

export function applicationFromSnap(snap: SnapLike): Application {
  const d = read(snap);
  const contact = d.contact && typeof d.contact === 'object' ? (normalizeDates(d.contact) as Application['contact']) : undefined;
  const app: Application = {
    id: snap.id,
    jobId: str(d.jobId),
    jobTitle: str(d.jobTitle),
    techId: str(d.techId),
    techName: str(d.techName, 'Technician'),
    techSkills: strArr(d.techSkills),
    techState: strOrNull(d.techState),
    techCity: strOrNull(d.techCity),
    techCertifications: strArr(d.techCertifications),
    techVerified: bool(d.techVerified),
    techPro: bool(d.techPro),
    clientId: str(d.clientId),
    note: str(d.note),
    rate: num(d.rate),
    availability: str(d.availability),
    status: (APPLICATION_STATUSES.includes(d.status as ApplicationStatus) ? d.status : 'submitted') as ApplicationStatus,
    history: Array.isArray(d.history)
      ? d.history.map((h) => {
          const o = obj(h);
          return { status: str(o.status), by: str(o.by), at: toIso(o.at) };
        })
      : [],
    createdAt: toIso(d.createdAt),
    updatedAt: toIso(d.updatedAt),
  };
  if (contact) app.contact = contact;
  return app;
}

/** Accepts createdAt as a Firestore Timestamp or as an ISO string (legacy aggregator docs). */
export function notificationFromSnap(snap: SnapLike): AppNotification {
  const d = read(snap);
  const n: AppNotification = {
    id: snap.id,
    type: str(d.type, 'general'),
    title: str(d.title),
    body: str(d.body),
    jobId: strOrNull(d.jobId),
    url: strOrNull(d.url),
    read: bool(d.read),
    createdAt: toDate(d.createdAt),
  };
  if (d.route !== undefined) n.route = strOrNull(d.route);
  if (d.category !== undefined) n.category = (strOrNull(d.category) as NotificationCategory | null) ?? null;
  if (d.applicationId !== undefined) n.applicationId = strOrNull(d.applicationId);
  if (d.supportTicketId !== undefined) n.supportTicketId = strOrNull(d.supportTicketId);
  if (typeof d.alertId === 'string') n.alertId = d.alertId;
  if (typeof d.alertName === 'string') n.alertName = d.alertName;
  if (typeof d.count === 'number') n.count = d.count;
  if (Array.isArray(d.jobIds)) n.jobIds = strArr(d.jobIds);
  if (Array.isArray(d.jobs)) {
    n.jobs = d.jobs.map((j) => {
      const o = obj(j);
      const out: NonNullable<AppNotification['jobs']>[number] = { id: str(o.id), title: str(o.title) };
      for (const k of ['sourceName', 'location', 'pay', 'kind', 'url'] as const) if (typeof o[k] === 'string') out[k] = o[k] as string;
      return out;
    });
  }
  return n;
}

export function supportTicketFromSnap(snap: SnapLike): SupportTicket {
  const d = read(snap);
  return {
    id: snap.id,
    requesterId: str(d.requesterId),
    requesterRole: str(d.requesterRole),
    requesterEmail: strOrNull(d.requesterEmail),
    subject: str(d.subject),
    body: str(d.body),
    category: str(d.category, 'other'),
    jobId: strOrNull(d.jobId),
    status: str(d.status, 'open'),
    priority: str(d.priority, 'normal'),
    createdAt: toIso(d.createdAt),
    updatedAt: toIso(d.updatedAt),
  };
}

export function supportMessageFromSnap(snap: SnapLike): SupportMessage {
  const d = read(snap);
  return {
    id: snap.id,
    senderId: str(d.senderId),
    senderRole: str(d.senderRole),
    body: str(d.body),
    createdAt: toIso(d.createdAt),
  };
}

/** Generic user-store doc (savedJobs, tracker, launchpad, alerts): { id, ...data } with ISO dates. */
export function storeItemFromSnap<T extends { id: string }>(snap: SnapLike): T {
  return { ...normalizeDates(read(snap)), id: snap.id } as unknown as T;
}

export function profileFromData(raw: Data | undefined | null): UserProfile | null {
  if (!raw) return null;
  return normalizeDates(raw) as UserProfile;
}

export function entitlementsFromData(raw: Data | undefined | null): Entitlements | null {
  if (!raw) return null;
  return normalizeDates(raw) as Entitlements;
}
