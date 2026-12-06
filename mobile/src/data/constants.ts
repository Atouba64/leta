import type { AppRole } from '@/lib/session/roles';

import type { ApplicationStatus, JobStatus, LaunchpadStatus, TrackerStatus } from './models';

export const SUPPORTED_ROLES: readonly ('field_tech' | 'customer')[] = ['field_tech', 'customer'];

export const APP_ROLE_LABELS: Record<AppRole, string> = {
  field_tech: '1099 Technician',
  customer: 'Client / Hiring',
  remote_tech: 'Remote Tech (Web)',
  partner_dispatcher: 'Partner Dispatcher (Web)',
  staff: 'Leta Staff (Web)',
  staff_inactive: 'Staff (Inactive)',
};

export const SUPPORT_LEGAL_URLS = {
  privacy: 'https://leta.repair/app-legal/privacy.html',
  terms: 'https://leta.repair/app-legal/terms.html',
  help: 'https://leta.repair/app-legal/help.html',
} as const;

export type SourceStepDetail = {
  title: string;
  detail: string | null;
  url: string | null;
};

export type SourceMeta = {
  name: string;
  category: string;
  region: string | null;
  audience: string | null;
  signupUrl: string | null;
  searchUrl: string | null;
  feeNote: string | null;
  providerFeePct: number | null;
  paymentTerms: string | null;
  typicalApprovalTime: string | null;
  requirements: string[];
  tosNotes: string | null;
  summary: string | null;
  steps: string[];
  stepDetails: SourceStepDetail[];
};

/** Normalizes dynamic core source metadata across JSON-merged and base sources without TS union traps. */
export function readSourceMeta(raw: unknown): SourceMeta {
  const s = (raw ?? {}) as {
    name?: string;
    category?: string;
    region?: string | null;
    fitForLeta?: string | null;
    signupUrl?: string | null;
    searchUrl?: string | null;
    access?: { signupUrl?: string | null; searchUrl?: string | null; tosNotes?: string | null };
    economics?: { feeNote?: string | null; providerFeePct?: number | null };
    onboarding?: {
      audience?: string | null;
      summary?: string | null;
      steps?: unknown[];
      paymentTerms?: string | null;
      typicalApprovalTime?: string | null;
      requirements?: unknown[];
    };
  };
  const rawSteps = Array.isArray(s.onboarding?.steps) ? s.onboarding.steps : [];
  const stepDetails: SourceStepDetail[] = [];
  for (const item of rawSteps) {
    if (typeof item === 'string' && item.trim()) {
      stepDetails.push({ title: item.trim(), detail: null, url: null });
    } else if (item && typeof item === 'object') {
      const rec = item as { title?: unknown; detail?: unknown; url?: unknown };
      const title = typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : '';
      if (!title) continue;
      stepDetails.push({
        title,
        detail: typeof rec.detail === 'string' && rec.detail.trim() ? rec.detail.trim() : null,
        url: typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : null,
      });
    }
  }
  const requirements = Array.isArray(s.onboarding?.requirements)
    ? s.onboarding.requirements.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : [];
  return {
    name: typeof s.name === 'string' ? s.name : 'Platform',
    category: typeof s.category === 'string' ? s.category : '',
    region: typeof s.region === 'string' ? s.region : null,
    audience: typeof s.onboarding?.audience === 'string' ? s.onboarding.audience : null,
    signupUrl: s.access?.signupUrl ?? s.signupUrl ?? null,
    searchUrl: s.access?.searchUrl ?? s.searchUrl ?? null,
    feeNote: s.economics?.feeNote ?? null,
    providerFeePct: typeof s.economics?.providerFeePct === 'number' ? s.economics.providerFeePct : null,
    paymentTerms: typeof s.onboarding?.paymentTerms === 'string' ? s.onboarding.paymentTerms : null,
    typicalApprovalTime: typeof s.onboarding?.typicalApprovalTime === 'string' ? s.onboarding.typicalApprovalTime : null,
    requirements,
    tosNotes: typeof s.access?.tosNotes === 'string' ? s.access.tosNotes : null,
    summary: s.fitForLeta ?? s.onboarding?.summary ?? null,
    steps: stepDetails.map((d) => d.title),
    stepDetails,
  };
}

/** Same ids and labels as the web (website/assets/js/stores.js). */
export const TRACKER_STATUSES: readonly { id: TrackerStatus; label: string }[] = [
  { id: 'interested', label: 'Interested' },
  { id: 'registering', label: 'Registering' },
  { id: 'applied', label: 'Applied' },
  { id: 'interviewing', label: 'Interviewing' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'withdrawn', label: 'Withdrawn' },
];

/** Tracker statuses that are still "in play" (follow-ups and reminders apply). */
export const TRACKER_IN_PLAY: readonly TrackerStatus[] = ['interested', 'registering', 'applied', 'interviewing'];

export const LAUNCHPAD_STATUSES: readonly { id: LaunchpadStatus; label: string }[] = [
  { id: 'not_started', label: 'Not started' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'approved', label: 'Approved' },
  { id: 'blocked', label: 'Blocked' },
];

export const APPLICATION_STATUS_LABELS: Record<ApplicationStatus, string> = {
  submitted: 'Submitted',
  shortlisted: 'Shortlisted',
  hired: 'Hired',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  draft: 'Draft',
  pending_review: 'In review',
  open: 'Open',
  filled: 'Filled',
  closed: 'Closed',
  rejected: 'Needs changes',
};

export const AVAILABILITY_OPTIONS = [
  'As scheduled',
  'Today or tomorrow',
  'This week',
  'Next week',
  'Flexible — let’s discuss',
] as const;

export const RADIUS_OPTIONS = [10, 25, 50, 100, 250] as const;

export const SUPPORT_PHONE_RAW = '+14702526681';
export const SUPPORT_PHONE_DISPLAY = '(470) 252-6681';

export type SupportCategory = 'job' | 'billing' | 'account' | 'technical' | 'compliance' | 'other';
export const SUPPORT_CATEGORIES: readonly { id: SupportCategory; label: string }[] = [
  { id: 'job', label: 'A job post or applicant' },
  { id: 'billing', label: 'Billing' },
  { id: 'account', label: 'My account' },
  { id: 'technical', label: 'Something isn’t working' },
  { id: 'compliance', label: 'Report or takedown' },
  { id: 'other', label: 'Something else' },
];

export const NOTIFICATION_PREF_OPTIONS: readonly {
  key: 'job_alerts' | 'applications' | 'my_jobs' | 'support' | 'account' | 'marketing';
  label: string;
  description: string;
}[] = [
  { key: 'job_alerts', label: 'Daily 1099 job matches & saved searches', description: 'Gigs matching your skills and ZIP code' },
  { key: 'applications', label: 'Applications & hires', description: 'Shortlisted, hired, or applicant updates' },
  { key: 'my_jobs', label: 'Your job posts', description: 'Approval, edits, and expiry alerts' },
  { key: 'support', label: 'Support & dispatch messages', description: 'Replies from the Leta team' },
  { key: 'account', label: 'Account notices', description: 'Verification and security updates' },
  { key: 'marketing', label: 'Tips & platform news', description: 'Occasional product announcements' },
];
