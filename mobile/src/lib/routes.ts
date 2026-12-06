/**
 * Typed href builders for every route in the app. Every builder returns a plain path string
 * ('/jobs/abc?x=1'), typed as expo-router's Href, so the same value works for router.push(), <Link>,
 * `next` parameters, notification `route` data and isAllowedAppPath().
 *
 *   import { routes } from '@/lib/routes';
 *   router.push(routes.job(id));
 */
import type { Href } from 'expo-router';

type QueryValue = string | number | boolean | null | undefined;
type QueryParams = Record<string, QueryValue>;

function enc(v: string): string {
  return encodeURIComponent(v);
}

/** Appends a query string built from defined, non-empty params (stable key order as given). */
export function withQuery(path: string, params?: QueryParams | null): string {
  if (!params) return path;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${enc(k)}=${enc(String(v))}`);
  }
  return parts.length ? `${path}?${parts.join('&')}` : path;
}

function href(path: string, params?: QueryParams | null): Href {
  return withQuery(path, params) as Href;
}

/** Converts an Href produced by these builders (or any string href) to a path string. */
export function toPath(h: Href): string {
  if (typeof h === 'string') return h;
  const o = h as { pathname?: string; params?: Record<string, unknown> };
  let path = o.pathname ?? '/';
  const rest: QueryParams = {};
  for (const [k, v] of Object.entries(o.params ?? {})) {
    if (path.includes(`[${k}]`)) path = path.replace(`[${k}]`, enc(String(v)));
    else rest[k] = v as QueryValue;
  }
  return withQuery(path, rest);
}

export type RouteRole = 'field_tech' | 'customer' | 'remote_tech' | 'partner_dispatcher' | 'staff' | 'staff_inactive';

/* ------------------------------------------------------------------ root */

/** Home for a role: technician/guest → /jobs, client → /client, other roles → /unsupported. */
export function home(role?: RouteRole | null): Href {
  if (!role || role === 'field_tech') return href('/jobs');
  if (role === 'customer') return href('/client');
  return href('/unsupported');
}
export const signIn = (next?: string | null) => href('/sign-in', { next });
export const signUp = (role?: 'field_tech' | 'customer' | null, next?: string | null) => href('/sign-up', { role, next });
export const forgotPassword = (email?: string | null) => href('/forgot-password', { email });
export const completeProfile = () => href('/complete-profile');
export const unsupported = () => href('/unsupported');
export const deleteAccount = () => href('/delete-account');
export const inbox = () => href('/inbox');
export const updateRequired = () => href('/update-required');

/* ------------------------------------------------------------------ jobs */

export type JobsParams = Partial<
  Record<'q' | 'loc' | 'group' | 'skill' | 'state' | 'remote' | 'min' | 'apply' | 'sort' | 'kind' | 'category' | 'source' | 'alert', string>
>;
export const jobs = (params?: JobsParams) => href('/jobs', params);
export const jobFilters = () => href('/jobs/filters');
export const job = (id: string) => href(`/jobs/${enc(id)}`);
export const jobApply = (id: string) => href(`/jobs/${enc(id)}/apply`);
export const jobGuided = (id: string) => href(`/jobs/${enc(id)}/guided`);
export const jobNegotiate = (id: string) => href(`/jobs/${enc(id)}/negotiate`);
export const savedSearches = () => href('/jobs/saved-searches');
export const savedSearch = (id: string | 'new', params?: { fromFeed?: '1' }) =>
  href(`/jobs/saved-searches/${enc(id)}`, params);
export const jobsSaved = () => href('/jobs/saved');
export const jobsTracker = (filter?: string) => href('/jobs/tracker', { filter });
export const jobsTrackerItem = (id: string | 'new', params?: TrackerItemParams) => href(`/jobs/tracker/${enc(id)}`, params);

/* ------------------------------------------------------------------ launchpad, calculator */

export type NegotiateParams = {
  jobId?: string;
  title?: string;
  source?: string;
  payType?: 'fixed' | 'hourly' | 'blended';
  amount?: string | number;
  estHours?: string | number;
  feePct?: string | number;
};

export const launchpad = (tab?: 'all' | 'technician' | 'business') => href('/launchpad', { tab });
export const launchpadReadiness = () => href('/launchpad/readiness');
export const launchpadSource = (id: string) => href(`/launchpad/${enc(id)}`);
export const calculator = (params?: { source?: string }) => href('/calculator', params);
export const calculatorNegotiate = (params?: NegotiateParams) => href('/calculator/negotiate', params);
export const calculatorRateCard = () => href('/calculator/rate-card');

/* ------------------------------------------------------------------ technician work */

export type TrackerItemParams = { jobId?: string; title?: string; sourceId?: string; sourceName?: string; url?: string };
export type FieldWorkspaceParams = { title?: string; sourceName?: string; woNumber?: string };
export const work = () => href('/work');
export const tracker = (filter?: string) => href('/work/tracker', { filter });
export const trackerItem = (id: string | 'new', params?: TrackerItemParams) => href(`/work/tracker/${enc(id)}`, params);
export const applications = (filter?: string) => href('/work/applications', { filter });
export const application = (id: string) => href(`/work/applications/${enc(id)}`);
export const savedJobs = () => href('/work/saved');
export const workField = (itemId: string, params?: FieldWorkspaceParams) => href(`/work/field/${enc(itemId)}`, params);
export const workCloseout = (itemId: string) => href(`/work/closeout/${enc(itemId)}`);
export const workInvoices = () => href('/work/invoices');
export const workExpenses = () => href('/work/expenses');
export const workToolkit = () => href('/work/toolkit');

/* ------------------------------------------------------------------ client */

export const clientJobs = (filter?: string) => href('/client', { filter });
export const clientJob = (id: string) => href(`/client/${enc(id)}`);
export const clientNew = () => href('/client/new');
export const clientEdit = (id: string | 'new', params?: { from?: 'import' }) => href(`/client/edit/${enc(id)}`, params);
export const clientImport = () => href('/client/import');
export const applicants = (params?: { jobId?: string; filter?: string }) => href('/applicants', params);
export const applicant = (id: string) => href(`/applicants/${enc(id)}`);

/* ------------------------------------------------------------------ account */

export type SupportNewParams = { category?: string; jobId?: string; subject?: string; body?: string };
export const account = () => href('/account');
export const profile = () => href('/account/profile');
export const plan = () => href('/account/plan');
export const notificationSettings = () => href('/account/notifications');
export const appearance = () => href('/account/appearance');
export const accountSettings = () => href('/account/settings');
export const accountToolkit = () => href('/account/toolkit');
export const about = () => href('/account/about');
export const support = () => href('/account/support');
export const supportNew = (params?: SupportNewParams) => href('/account/support/new', params);
export const supportTicket = (id: string) => href(`/account/support/${enc(id)}`);

/** All builders as one object: `routes.job(id)`. */
export const routes = {
  home,
  signIn,
  signUp,
  forgotPassword,
  completeProfile,
  unsupported,
  deleteAccount,
  inbox,
  updateRequired,
  jobs,
  jobFilters,
  job,
  jobApply,
  jobGuided,
  jobNegotiate,
  savedSearches,
  savedSearch,
  jobsSaved,
  jobsTracker,
  jobsTrackerItem,
  launchpad,
  launchpadReadiness,
  launchpadSource,
  calculator,
  calculatorNegotiate,
  calculatorRateCard,
  work,
  tracker,
  trackerItem,
  applications,
  application,
  savedJobs,
  workField,
  workCloseout,
  workInvoices,
  workExpenses,
  workToolkit,
  clientJobs,
  clientJob,
  clientNew,
  clientEdit,
  clientImport,
  applicants,
  applicant,
  account,
  profile,
  plan,
  notificationSettings,
  appearance,
  accountSettings,
  accountToolkit,
  about,
  support,
  supportNew,
  supportTicket,
} as const;
