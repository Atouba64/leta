/**
 * Test helpers. Every provider takes an injected value, so screens render without Firebase:
 *
 *   await renderWithProviders(<MyScreen />, { session: makeSession({ role: 'customer' }), feed: { jobs: [makeJob()] } });
 *   expect(screen.getByText('…')).toBeOnTheScreen();
 *
 * Note: @testing-library/react-native 14 renders asynchronously — always `await` render / renderWithProviders.
 */
import { render } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { FeedValue } from '@/data/jobsFeed';
import { JobsFeedProvider } from '@/data/jobsFeed';
import type { Application, Job, TrackerItem } from '@/data/models';
import { StoresProvider, type StoresOverrides } from '@/data/stores';
import { MobileConfigProvider, type MobileConfig } from '@/lib/config';
import { FlagOverridesProvider, type FlagName } from '@/lib/flags';
import { NetworkProvider } from '@/lib/net';
import { SessionProvider, type Session, type SignedInSession } from '@/lib/session';
import { ThemeProvider } from '@/theme';

export interface ProviderOptions {
  /** Defaults to signed out. */
  session?: Session;
  flags?: Partial<Record<FlagName, boolean>>;
  /** Defaults to true. */
  isConnected?: boolean;
  stores?: StoresOverrides;
  feed?: Partial<FeedValue>;
  config?: Partial<MobileConfig>;
  scheme?: 'light' | 'dark';
}

const SAFE_AREA_METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

export function TestProviders({ children, options = {} }: { children: ReactNode; options?: ProviderOptions }) {
  const connected = options.isConnected ?? true;
  return (
    <SafeAreaProvider initialMetrics={SAFE_AREA_METRICS}>
      <ThemeProvider scheme={options.scheme ?? 'light'}>
        <NetworkProvider value={{ isConnected: connected, isInternetReachable: connected }}>
          <SessionProvider value={options.session ?? SIGNED_OUT}>
            <MobileConfigProvider value={options.config ?? {}}>
              <FlagOverridesProvider overrides={options.flags ?? {}}>
                <StoresProvider value={options.stores ?? {}}>
                  <JobsFeedProvider value={options.feed ?? {}}>{children}</JobsFeedProvider>
                </StoresProvider>
              </FlagOverridesProvider>
            </MobileConfigProvider>
          </SessionProvider>
        </NetworkProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

export function renderWithProviders(ui: ReactElement, options: ProviderOptions = {}) {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => <TestProviders options={options}>{children}</TestProviders>,
  });
}

/* ------------------------------------------------------------------ factories */

export const SIGNED_OUT: Session = { status: 'signedOut' };
export const LOADING: Session = { status: 'loading' };

let seq = 0;
const nextId = (prefix: string) => `${prefix}${++seq}`;

export function makeSession(overrides: Partial<SignedInSession> = {}): SignedInSession {
  const role = overrides.role === undefined ? 'field_tech' : overrides.role;
  return {
    status: 'signedIn',
    uid: 'uid-test',
    email: 'tech@example.com',
    emailVerified: true,
    displayName: 'Test Tech',
    createdAt: new Date('2026-01-01T12:00:00Z'),
    role,
    claimsRole: role,
    supported: role === 'field_tech' || role === 'customer',
    profile: {
      role: role ?? undefined,
      email: 'tech@example.com',
      displayName: 'Test Tech',
      state: 'VA',
      city: 'Lynchburg',
      skills: ['networking'],
      accountStatus: 'active',
    },
    profileStatus: 'ready',
    entitlements: { plan: 'free' },
    suspended: false,
    isStaff: false,
    ...overrides,
  };
}

export function makeJob(overrides: Partial<Job> = {}): Job {
  const id = overrides.id ?? nextId('job-');
  return {
    id,
    sourceId: 'leta-client',
    sourceName: 'Leta',
    sourceCategory: 'leta',
    externalId: null,
    externalUrl: null,
    title: 'Network switch install',
    summary: 'Replace two access switches and test drops.',
    description: 'Replace two access switches, re-patch and test 24 drops.',
    kind: 'gig',
    workType: 'onsite',
    skills: ['networking'],
    location: { city: 'Lynchburg', state: 'VA', zip: '24502', lat: null, lng: null, remote: false },
    pay: { type: 'hourly', min: 45, max: 55, currency: 'USD', period: 'hour' },
    schedule: { startDate: null, endDate: null, durationLabel: null, estHours: 4 },
    postedAt: '2026-12-01T15:00:00.000Z',
    expiresAt: null,
    applyMode: 'leta',
    applySteps: [],
    requirements: [],
    poster: { name: 'Acme IT', type: 'client' },
    status: 'open',
    visibility: 'public',
    featured: false,
    featuredUntil: null,
    ...overrides,
  };
}

export function makeApplication(overrides: Partial<Application> = {}): Application {
  return {
    id: overrides.id ?? nextId('app-'),
    jobId: 'job-1',
    jobTitle: 'Network switch install',
    techId: 'uid-test',
    techName: 'Test Tech',
    techSkills: ['networking'],
    techState: 'VA',
    techCity: 'Lynchburg',
    techCertifications: [],
    techVerified: false,
    techPro: false,
    clientId: 'uid-client',
    note: 'Available this week.',
    rate: 50,
    availability: 'This week',
    status: 'submitted',
    history: [{ status: 'submitted', by: 'uid-test', at: '2026-12-02T10:00:00.000Z' }],
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

export function makeTrackerItem(overrides: Partial<TrackerItem> = {}): TrackerItem {
  return {
    id: overrides.id ?? nextId('trk-'),
    jobId: null,
    title: 'Field tech — POS refresh',
    sourceId: 'workmarket',
    sourceName: 'WorkMarket',
    url: null,
    status: 'interested',
    notes: '',
    followUpAt: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

export * from '@testing-library/react-native';
