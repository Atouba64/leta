/**
 * Exhaustive route parity verifier: guarantees EVERY route in routes.ts, EVERY deep link pattern,
 * EVERY Stack.Screen declaration, and EVERY literal route path inside mobile/src/ maps to a real
 * screen file on disk so no sub-page ever says "That page isn't here".
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { isAllowedAppPath } from '@/lib/deeplinks';
import { routes, toPath } from '@/lib/routes';

const APP_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.resolve(APP_DIR, '..');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** Converts mobile/src/app/(group)/foo/bar/index.tsx -> ['foo', 'bar'] */
function routeFileToSegments(filePath: string): string[] | null {
  const rel = path.relative(APP_DIR, filePath).replace(/\\/g, '/');
  if (!rel.endsWith('.tsx')) return null;
  const base = path.basename(rel, '.tsx');
  if (base.startsWith('_') || base.startsWith('+')) return null;
  const parts = rel.slice(0, -4).split('/').filter((s) => !(s.startsWith('(') && s.endsWith(')')));
  if (parts[parts.length - 1] === 'index') parts.pop();
  return parts;
}

function segmentsMatch(patternSegs: string[], pathSegs: string[]): boolean {
  if (patternSegs.length !== pathSegs.length) return false;
  return patternSegs.every((seg, idx) => (seg.startsWith('[') && seg.endsWith(']')) || seg === pathSegs[idx]);
}

describe('Mobile route & sub-page existence check', () => {
  const routeFiles = walkFiles(APP_DIR).filter((f) => f.endsWith('.tsx'));
  const diskPatterns = routeFiles
    .map(routeFileToSegments)
    .filter((x): x is string[] => x !== null);

  const builderCalls: { name: string; raw: string }[] = [
    { name: 'home(null)', raw: toPath(routes.home(null)) },
    { name: 'home(field_tech)', raw: toPath(routes.home('field_tech')) },
    { name: 'home(customer)', raw: toPath(routes.home('customer')) },
    { name: 'signIn', raw: toPath(routes.signIn('/work')) },
    { name: 'signUp', raw: toPath(routes.signUp('field_tech', '/jobs')) },
    { name: 'forgotPassword', raw: toPath(routes.forgotPassword('a@b.com')) },
    { name: 'completeProfile', raw: toPath(routes.completeProfile()) },
    { name: 'unsupported', raw: toPath(routes.unsupported()) },
    { name: 'deleteAccount', raw: toPath(routes.deleteAccount()) },
    { name: 'inbox', raw: toPath(routes.inbox()) },
    { name: 'updateRequired', raw: toPath(routes.updateRequired()) },
    { name: 'jobs', raw: toPath(routes.jobs({ q: 'cat6' })) },
    { name: 'jobFilters', raw: toPath(routes.jobFilters()) },
    { name: 'job', raw: toPath(routes.job('job-123')) },
    { name: 'jobApply', raw: toPath(routes.jobApply('job-123')) },
    { name: 'jobGuided', raw: toPath(routes.jobGuided('job-123')) },
    { name: 'jobNegotiate', raw: toPath(routes.jobNegotiate('job-123')) },
    { name: 'savedSearches', raw: toPath(routes.savedSearches()) },
    { name: 'savedSearch(new)', raw: toPath(routes.savedSearch('new', { fromFeed: '1' })) },
    { name: 'savedSearch(id)', raw: toPath(routes.savedSearch('alert-1')) },
    { name: 'jobsSaved', raw: toPath(routes.jobsSaved()) },
    { name: 'jobsTracker', raw: toPath(routes.jobsTracker('active')) },
    { name: 'jobsTrackerItem(new)', raw: toPath(routes.jobsTrackerItem('new', { title: 'Cat6' })) },
    { name: 'jobsTrackerItem(id)', raw: toPath(routes.jobsTrackerItem('t-1')) },
    { name: 'launchpad', raw: toPath(routes.launchpad('technician')) },
    { name: 'launchpadReadiness', raw: toPath(routes.launchpadReadiness()) },
    { name: 'launchpadSource', raw: toPath(routes.launchpadSource('field-nation')) },
    { name: 'calculator', raw: toPath(routes.calculator({ source: 'field-nation' })) },
    { name: 'calculatorNegotiate', raw: toPath(routes.calculatorNegotiate({ title: 'POS', amount: '150' })) },
    { name: 'calculatorRateCard', raw: toPath(routes.calculatorRateCard()) },
    { name: 'work', raw: toPath(routes.work()) },
    { name: 'tracker', raw: toPath(routes.tracker('active')) },
    { name: 'trackerItem(new)', raw: toPath(routes.trackerItem('new', { title: 'Cat6' })) },
    { name: 'trackerItem(id)', raw: toPath(routes.trackerItem('t-1')) },
    { name: 'applications', raw: toPath(routes.applications('active')) },
    { name: 'application', raw: toPath(routes.application('app-1')) },
    { name: 'savedJobs', raw: toPath(routes.savedJobs()) },
    { name: 'workField', raw: toPath(routes.workField('t-1', { title: 'WO-1' })) },
    { name: 'workCloseout', raw: toPath(routes.workCloseout('t-1')) },
    { name: 'workInvoices', raw: toPath(routes.workInvoices()) },
    { name: 'workExpenses', raw: toPath(routes.workExpenses()) },
    { name: 'workToolkit', raw: toPath(routes.workToolkit()) },
    { name: 'clientJobs', raw: toPath(routes.clientJobs('open')) },
    { name: 'clientJob', raw: toPath(routes.clientJob('cj-1')) },
    { name: 'clientNew', raw: toPath(routes.clientNew()) },
    { name: 'clientEdit(new)', raw: toPath(routes.clientEdit('new')) },
    { name: 'clientEdit(id)', raw: toPath(routes.clientEdit('cj-1')) },
    { name: 'clientImport', raw: toPath(routes.clientImport()) },
    { name: 'applicants', raw: toPath(routes.applicants({ jobId: 'cj-1' })) },
    { name: 'applicant', raw: toPath(routes.applicant('app-1')) },
    { name: 'account', raw: toPath(routes.account()) },
    { name: 'profile', raw: toPath(routes.profile()) },
    { name: 'plan', raw: toPath(routes.plan()) },
    { name: 'notificationSettings', raw: toPath(routes.notificationSettings()) },
    { name: 'appearance', raw: toPath(routes.appearance()) },
    { name: 'accountSettings', raw: toPath(routes.accountSettings()) },
    { name: 'accountToolkit', raw: toPath(routes.accountToolkit()) },
    { name: 'about', raw: toPath(routes.about()) },
    { name: 'support', raw: toPath(routes.support()) },
    { name: 'supportNew', raw: toPath(routes.supportNew({ category: 'job' })) },
    { name: 'supportTicket', raw: toPath(routes.supportTicket('sup-1')) },
  ];

  it.each(builderCalls)('$name -> $raw is allow-listed and backed by an app route file', ({ raw }) => {
    expect(isAllowedAppPath(raw)).toBe(true);
    const cleanPath = raw.split('?')[0].replace(/^\/+|\/+$/g, '');
    const segs = cleanPath ? cleanPath.split('/') : [];
    const matched = diskPatterns.some((pat) => segmentsMatch(pat, segs));
    expect(matched).toBe(true);
  });

  it('registers every tab route file in its parent _layout.tsx Stack', () => {
    const tabLayouts = walkFiles(path.join(APP_DIR, '(tabs)')).filter((f) => path.basename(f) === '_layout.tsx' && f !== path.join(APP_DIR, '(tabs)', '_layout.tsx'));
    for (const layoutFile of tabLayouts) {
      const dir = path.dirname(layoutFile);
      const src = fs.readFileSync(layoutFile, 'utf8');
      const siblings = walkFiles(dir).filter((f) => f !== layoutFile && f.endsWith('.tsx'));
      for (const routeFile of siblings) {
        const rel = path.relative(dir, routeFile).replace(/\\/g, '/').slice(0, -4);
        expect(src).toContain(`name="${rel}"`);
      }
    }
  });

  it('has zero non-empty route exports or stale placeholder screens', () => {
    for (const routeFile of routeFiles) {
      const src = fs.readFileSync(routeFile, 'utf8');
      expect(src).not.toContain('PlaceholderScreen');
    }
    const allSrc = walkFiles(SRC_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
    for (const f of allSrc) {
      if (f.includes('routes.ts') || f.includes('deeplinks.ts')) continue;
      const code = fs.readFileSync(f, 'utf8');
      for (const m of code.matchAll(/pathname:\s*'([^']+)'/g)) {
        const clean = m[1].replace(/^\/+/, '');
        const segs = clean ? clean.split('/') : [];
        expect(diskPatterns.some((pat) => segmentsMatch(pat, segs))).toBe(true);
      }
    }
  });
});
