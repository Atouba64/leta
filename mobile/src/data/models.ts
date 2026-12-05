/**
 * Typed data contracts (mirror firestore.rules, functions/ callables and website/assets/js).
 * Dates from Firestore are converted to ISO strings by src/data/converters.ts, except
 * AppNotification.createdAt which is a Date (it arrives as a Timestamp or a legacy ISO string).
 */
import type { AppRole } from '@/lib/session/roles';

export type { AppRole };

export type ISO = string;
export type JobKind = 'gig' | 'contract' | 'bid' | 'job';
export type WorkType = 'onsite' | 'remote' | 'hybrid';
export type JobStatus = 'draft' | 'pending_review' | 'open' | 'filled' | 'closed' | 'rejected';
export type ApplyMode = 'leta' | 'external_direct' | 'external_guided';

export interface Pay {
  type?: string;
  min: number | null;
  max: number | null;
  currency?: string;
  period?: 'hour' | 'job' | 'day' | string;
  text?: string | null;
}

export interface JobLocation {
  city: string | null;
  state: string | null;
  zip: string | null;
  country?: string;
  lat: number | null;
  lng: number | null;
  remote: boolean;
  label?: string | null;
}

export interface Job {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceCategory: string;
  externalId: string | null;
  externalUrl: string | null;
  title: string;
  summary: string;
  description: string;
  kind: JobKind;
  workType: WorkType;
  skills: string[];
  location: JobLocation;
  pay: Pay;
  payText?: string | null;
  schedule: { startDate: ISO | null; endDate: ISO | null; durationLabel: string | null; estHours: number | null };
  postedAt: ISO;
  expiresAt: ISO | null;
  applyMode: ApplyMode;
  applySteps: { title: string; detail: string; url: string | null }[];
  requirements: string[];
  poster: { name: string | null; type: string };
  identifiers?: { solicitationNumber: string | null; naics: string[]; psc: string | null };
  status: JobStatus;
  visibility: 'public' | 'private';
  featured: boolean;
  featuredUntil: ISO | null;
  boostPendingDays?: number | null;
  clientId?: string;
  applicantCount?: number;
  moderation?: { reason?: string; at?: ISO | null };
  import?: { label?: string | null; originalExternalId?: string | null; originalUrl?: string | null };
  createdAt?: ISO | null;
  updatedAt?: ISO | null;
}

export type ApplicationStatus = 'submitted' | 'shortlisted' | 'hired' | 'declined' | 'withdrawn';

export interface ContactCard {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

export interface Application {
  id: string;
  jobId: string;
  jobTitle: string;
  techId: string;
  techName: string;
  techSkills: string[];
  techState: string | null;
  techCity: string | null;
  techCertifications: string[];
  techVerified: boolean;
  techPro: boolean;
  clientId: string;
  note: string;
  rate: number | null;
  availability: string;
  status: ApplicationStatus;
  history: { status: string; by: string; at: ISO | null }[];
  contact?: { tech?: ContactCard; client?: ContactCard };
  createdAt: ISO | null;
  updatedAt: ISO | null;
}

export type TrackerStatus = 'interested' | 'registering' | 'applied' | 'interviewing' | 'won' | 'lost' | 'withdrawn';

export interface TrackerCalc {
  payType: string;
  gross: number;
  netAfterTax: number;
  effectiveHourly: number | null;
  verdict: 'take' | 'negotiate' | 'pass';
  counterOffer: { gross: number; hourly: number | null };
  hours: { onsite: number; travel: number; total: number };
  miles: number;
  platformFeePct: number;
  targetHourly: number;
}

export interface TrackerItem {
  id: string;
  jobId?: string | null;
  title: string;
  sourceId: string;
  sourceName: string;
  url?: string | null;
  status: TrackerStatus;
  notes: string;
  followUpAt?: string | null;
  calc?: TrackerCalc;
  createdAt?: ISO | null;
  updatedAt?: ISO | null;
}

export type LaunchpadStatus = 'not_started' | 'in_progress' | 'approved' | 'blocked';

export interface LaunchpadProgress {
  id: string;
  sourceId: string;
  stepsDone: number[];
  status: LaunchpadStatus;
  notes: string;
  updatedAt?: ISO | null;
}

export interface SavedJob {
  id: string;
  jobId: string;
  title: string;
  sourceName: string;
  savedAt?: ISO | null;
}

export interface JobQuery {
  q: string;
  skills: string[];
  kinds: string[];
  categories: string[];
  groups: string[];
  states: string[];
  remote: boolean;
  minHourly: number | null;
  sourceIds: string[];
  applyModes: string[];
}

export interface SavedSearch {
  id: string;
  name: string;
  query: JobQuery;
  active: boolean;
  channel: 'in_app' | 'email';
  createdAt?: ISO | null;
  updatedAt?: ISO | null;
}

export type NotificationCategory =
  | 'applications'
  | 'my_jobs'
  | 'job_alerts'
  | 'account'
  | 'support'
  | 'offers'
  | 'tickets'
  | 'messages'
  | 'live'
  | 'marketing';

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  jobId: string | null;
  url: string | null;
  route?: string | null;
  category?: NotificationCategory | null;
  applicationId?: string | null;
  supportTicketId?: string | null;
  alertId?: string;
  alertName?: string;
  count?: number;
  jobIds?: string[];
  jobs?: { id: string; title: string; sourceName?: string; location?: string; pay?: string; kind?: string; url?: string }[];
  read: boolean;
  createdAt: Date | null;
}

export interface UserProfile {
  role?: AppRole;
  email?: string;
  displayName?: string;
  companyName?: string | null;
  phone?: string | null;
  state?: string | null;
  city?: string | null;
  zip?: string | null;
  radiusMiles?: number;
  skills?: string[];
  certifications?: string[];
  bio?: string;
  verified?: boolean;
  vetting?: { status?: string };
  accountStatus?: 'active' | 'suspended';
  notificationPrefs?: Partial<Record<NotificationCategory, boolean>>;
  createdAt?: ISO | null;
  updatedAt?: ISO | null;
}

export interface Entitlements {
  plan?: 'free' | 'pro' | 'business' | 'bid_desk';
  status?: string;
  currentPeriodEnd?: ISO | null;
  verified?: boolean;
  addOns?: { plan: string; until?: ISO | null; jobId?: string; pending?: boolean; subscriptionId?: string; status?: string }[];
  subscriptions?: Record<string, { status?: string }>;
}

export interface SupportTicket {
  id: string;
  requesterId: string;
  requesterRole: string;
  requesterEmail: string | null;
  subject: string;
  body: string;
  category: string;
  jobId?: string | null;
  status: string;
  priority: string;
  createdAt: ISO | null;
  updatedAt: ISO | null;
}

export interface SupportMessage {
  id: string;
  senderId: string;
  senderRole: string;
  body: string;
  createdAt: ISO | null;
}

export type ClientJobPayload = {
  id?: string;
  title: string;
  summary?: string;
  description?: string;
  kind: JobKind;
  workType: WorkType;
  skills: string[];
  location: { city: string | null; state: string | null; zip: string | null; remote: boolean };
  pay?: { min: number; max: number | null; period: 'hour' | 'job' | 'day'; currency: 'USD' };
  payText?: string;
  schedule: { startDate: string | null; endDate: string | null; durationLabel: string | null; estHours: number | null };
  expiresAt: string | null;
  requirements: string[];
  poster: { name: string; type: 'client' };
  import?: { label: string | null; originalExternalId: string | null; originalUrl: string | null };
};
