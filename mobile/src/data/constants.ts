import type { ApplicationStatus, JobStatus, LaunchpadStatus, TrackerStatus } from './models';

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

export type SupportCategory = 'job' | 'billing' | 'account' | 'technical' | 'compliance' | 'other';
export const SUPPORT_CATEGORIES: readonly { id: SupportCategory; label: string }[] = [
  { id: 'job', label: 'A job post or applicant' },
  { id: 'billing', label: 'Billing' },
  { id: 'account', label: 'My account' },
  { id: 'technical', label: 'Something isn’t working' },
  { id: 'compliance', label: 'Report or takedown' },
  { id: 'other', label: 'Something else' },
];
