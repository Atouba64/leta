/**
 * Leta staff RBAC — permissions are derived from the job title an account is created with.
 *
 * Single source of truth: Cloud Functions compute `perms` from the title and write them to
 * the user's Auth custom claims ({ role: 'staff', staffTitle, perms }). Firestore rules check
 * `request.auth.token.perms`, and the staff console shows only the modules a user can use.
 * Changing a title (staff.manage) re-issues claims; the user's next token refresh picks it up.
 */

export const PERMISSIONS = {
  'dashboard.view': 'See the staff overview',
  'jobs.moderate': 'Approve, edit, reject or close jobs (incl. client posts)',
  'jobs.publish': 'Publish Leta-dispatched jobs',
  'sources.manage': 'Configure aggregation sources and see ingest runs',
  'applications.manage': 'Manage applications on Leta-hosted jobs',
  'techs.vet': 'Review technician applications, credentials and Verified badges',
  'clients.manage': 'Manage client accounts and imports',
  'support.handle': 'Work the support inbox (clients and technicians)',
  'dispatch.manage': 'Run managed-dispatch tickets',
  'billing.view': 'See subscriptions, boosts and payouts',
  'billing.manage': 'Issue refunds/credits and change plans',
  'staff.manage': 'Invite staff, change titles, deactivate accounts',
  'audit.read': 'Read the audit log',
  'compliance.review': 'Review source compliance, takedown requests and disputes',
};

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

/** Titles an account can be created with, and what each title may do. */
export const STAFF_TITLES = {
  founder: {
    label: 'Founder / CEO',
    description: 'Full access, including staff management and billing.',
    perms: ALL_PERMISSIONS,
  },
  ops_manager: {
    label: 'Operations Manager',
    description: 'Runs day-to-day operations across jobs, techs, clients and dispatch.',
    perms: ['dashboard.view', 'jobs.moderate', 'jobs.publish', 'sources.manage', 'applications.manage', 'techs.vet', 'clients.manage', 'support.handle', 'dispatch.manage', 'billing.view', 'audit.read', 'compliance.review'],
  },
  dispatcher: {
    label: 'Dispatcher',
    description: 'Publishes Leta-dispatched jobs, matches techs and runs tickets to close-out.',
    perms: ['dashboard.view', 'jobs.publish', 'applications.manage', 'dispatch.manage', 'support.handle'],
  },
  sourcing_analyst: {
    label: 'Sourcing Analyst',
    description: 'Curates the aggregated feed: sources, moderation, duplicates and compliance.',
    perms: ['dashboard.view', 'jobs.moderate', 'sources.manage', 'compliance.review'],
  },
  tech_success: {
    label: 'Technician Success',
    description: 'Recruits, vets and supports technicians; manages Launchpad guidance.',
    perms: ['dashboard.view', 'techs.vet', 'applications.manage', 'support.handle'],
  },
  customer_success: {
    label: 'Customer Success',
    description: 'Supports clients: job posts, imports, applicants and billing questions.',
    perms: ['dashboard.view', 'clients.manage', 'jobs.moderate', 'support.handle', 'billing.view'],
  },
  remote_support: {
    label: 'Remote Support Specialist',
    description: 'Live help for technicians on active jobs.',
    perms: ['dashboard.view', 'support.handle', 'dispatch.manage'],
  },
  finance: {
    label: 'Finance & Billing',
    description: 'Subscriptions, refunds, payouts and reconciliation.',
    perms: ['dashboard.view', 'billing.view', 'billing.manage', 'audit.read'],
  },
  compliance_qa: {
    label: 'Compliance & QA',
    description: 'Audits sources, disputes, credentials and the audit trail.',
    perms: ['dashboard.view', 'compliance.review', 'audit.read', 'techs.vet', 'jobs.moderate'],
  },
};

/** Legacy roles from the previous dashboard, mapped onto titles. */
export const LEGACY_ROLE_TITLES = { admin: 'founder', employee: 'ops_manager', support: 'customer_success' };

/** Roles a person may choose when signing up publicly (everything else is staff-assigned). */
export const SELF_SERVE_ROLES = ['customer', 'field_tech'];

export function isStaffTitle(title) {
  return Object.prototype.hasOwnProperty.call(STAFF_TITLES, title);
}

export function permsForTitle(title) {
  return isStaffTitle(title) ? [...STAFF_TITLES[title].perms] : [];
}

/**
 * Resolve a user's permissions from token claims.
 * Only `role: 'staff'` accounts have permissions. Legacy `admin`/`employee`/`support` roles are
 * deliberately NOT honoured: the old `onboardEmployee` callable and user-doc rules let anyone
 * self-assign them, so they can't be trusted. Real staff are re-created with
 * scripts/staff/bootstrap-founder.mjs (first founder) and `staffInvite` (everyone else).
 */
export function permsFromClaims(claims = {}) {
  if (!claims || claims.role !== 'staff') return [];
  if (Array.isArray(claims.perms)) return claims.perms.filter((p) => ALL_PERMISSIONS.includes(p));
  return permsForTitle(claims.staffTitle);
}

export function can(claims, perm) {
  return permsFromClaims(claims).includes(perm);
}

export function isStaff(claims = {}) {
  return claims?.role === 'staff';
}

/** A staff member may only grant titles whose permissions are a subset of their own. */
export function canAssignTitle(actorClaims, title) {
  if (!isStaffTitle(title) || !can(actorClaims, 'staff.manage')) return false;
  const mine = new Set(permsFromClaims(actorClaims));
  return STAFF_TITLES[title].perms.every((p) => mine.has(p));
}

/** Staff console modules and the permission each needs. */
export const CONSOLE_MODULES = [
  { id: 'overview', label: 'Overview', perm: 'dashboard.view', icon: 'i-trend' },
  { id: 'moderation', label: 'Job moderation', perm: 'jobs.moderate', icon: 'i-shield' },
  { id: 'publish', label: 'Publish a job', perm: 'jobs.publish', icon: 'i-spark' },
  { id: 'dispatch', label: 'Dispatch board', perm: 'dispatch.manage', icon: 'i-map' },
  { id: 'applications', label: 'Applications', perm: 'applications.manage', icon: 'i-users' },
  { id: 'techs', label: 'Technician vetting', perm: 'techs.vet', icon: 'i-wrench' },
  { id: 'clients', label: 'Clients', perm: 'clients.manage', icon: 'i-layers' },
  { id: 'support', label: 'Support inbox', perm: 'support.handle', icon: 'i-message' },
  { id: 'sources', label: 'Sources & ingest', perm: 'sources.manage', icon: 'i-cpu' },
  { id: 'billing', label: 'Billing', perm: 'billing.view', icon: 'i-clock' },
  { id: 'compliance', label: 'Compliance', perm: 'compliance.review', icon: 'i-eye' },
  { id: 'staff', label: 'Staff & titles', perm: 'staff.manage', icon: 'i-users' },
  { id: 'audit', label: 'Audit log', perm: 'audit.read', icon: 'i-ban' },
];

export function modulesFor(claims) {
  const perms = new Set(permsFromClaims(claims));
  return CONSOLE_MODULES.filter((m) => perms.has(m.perm));
}
