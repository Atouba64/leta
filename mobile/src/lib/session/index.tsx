/**
 * Session: Firebase Auth user + ID-token claims + live users/{uid} and entitlements/{uid}.
 *
 *   <SessionProvider>            mounted once by the root layout (or with `value` in tests)
 *   useSession()                 'loading' | 'signedOut' | 'signedIn' (see Session)
 *   useSignedIn()                the signed-in session; throws outside a signed-in state
 *   refreshSession({ waitForRole }) re-reads token, user and profile; resolves with the new Session
 *   signOut({ reason })          hooks (3 s budget) → Firebase sign-out → per-user kv wipe → cache wipe flag
 *   registerSignOutHook(fn)      e.g. unregister the push device; returns an unregister function
 *   AuthGate                     route guard for tab layouts
 */
import { Redirect, usePathname } from 'expo-router';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { entitlementsFromData, profileFromData } from '@/data/converters';
import type { Entitlements, UserProfile } from '@/data/models';
import { useTheme } from '@/theme';

import { setCrashUser, logError } from '../crash';
import { toAppError } from '../errors';
import { db, doc, onSnapshot, WIPE_FIRESTORE_CACHE_KEY } from '../firebase';
import { currentUser, getIdTokenResult, onAuthChanged, signOutRaw, type AuthUser } from '../firebase/auth';
import { routes } from '../routes';
import { clearUserKeys, kv } from '../storage';
import { isStaffRole, isSupportedRole, resolveRole, roleHome, type AppRole } from './roles';

export { APP_ROLES, isAppRole, isStaffRole, isSupportedRole, resolveRole, roleHome } from './roles';
export type { AppRole } from './roles';

export type ProfileStatus = 'loading' | 'ready' | 'missing' | 'error';

export type SignedInSession = {
  status: 'signedIn';
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  createdAt: Date | null;
  role: AppRole | null;
  claimsRole: string | null;
  supported: boolean;
  profile: UserProfile | null;
  profileStatus: ProfileStatus;
  entitlements: Entitlements | null;
  suspended: boolean;
  isStaff: boolean;
};

export type Session = { status: 'loading' } | { status: 'signedOut' } | SignedInSession;

export const SIGNED_IN_SAFETY_TIMEOUT_MS = 6_000;
export const CLAIMS_POLL_INTERVAL_MS = 1_000;
export const CLAIMS_POLL_MAX_MS = 10_000;
export const NEW_ACCOUNT_WINDOW_MS = 10 * 60 * 1000;
export const SIGN_OUT_HOOK_BUDGET_MS = 3_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Pure: builds the signed-in session from its parts (exported for tests). */
export function buildSignedInSession(input: {
  user: Pick<AuthUser, 'uid' | 'email' | 'emailVerified' | 'displayName'> & {
    metadata?: { creationTime?: string | number | null };
  };
  claimsRole: string | null;
  profile: UserProfile | null;
  profileStatus: ProfileStatus;
  entitlements: Entitlements | null;
}): SignedInSession {
  const { user, claimsRole, profile, profileStatus, entitlements } = input;
  const role = resolveRole(claimsRole, profile?.role ?? null);
  const created = user.metadata?.creationTime != null ? new Date(user.metadata.creationTime) : null;
  return {
    status: 'signedIn',
    uid: user.uid,
    email: user.email ?? null,
    emailVerified: !!user.emailVerified,
    displayName: user.displayName ?? profile?.displayName ?? null,
    createdAt: created && !Number.isNaN(created.getTime()) ? created : null,
    role,
    claimsRole,
    supported: isSupportedRole(role),
    profile,
    profileStatus,
    entitlements,
    suspended: profile?.accountStatus === 'suspended',
    isStaff: isStaffRole(role),
  };
}

function claimRole(claims: Record<string, unknown> | undefined | null): string | null {
  const r = claims?.role;
  return typeof r === 'string' && r ? r : null;
}

/* ------------------------------------------------------------------ engine (outside React) */

type Listener = () => void;

class SessionEngine {
  private state: Session = { status: 'loading' };
  private listeners = new Set<Listener>();
  private authUnsub: (() => void) | null = null;
  private docUnsubs: (() => void)[] = [];
  private timers: ReturnType<typeof setTimeout>[] = [];
  private user: AuthUser | null = null;
  private uid: string | null = null;
  private claimsRole: string | null = null;
  private claimsLoaded = false;
  private profile: UserProfile | null = null;
  private profileStatus: ProfileStatus = 'loading';
  private entitlements: Entitlements | null = null;
  private entsLoaded = false;
  private timedOut = false;
  private generation = 0;

  getSnapshot = () => this.state;

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  start() {
    if (this.authUnsub) return;
    this.authUnsub = onAuthChanged((u) => this.handleUser(u));
  }

  stop() {
    this.authUnsub?.();
    this.authUnsub = null;
    this.teardown();
  }

  private set(next: Session) {
    this.state = next;
    for (const l of this.listeners) l();
  }

  private teardown() {
    this.generation++;
    for (const u of this.docUnsubs) u();
    this.docUnsubs = [];
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private handleUser(u: AuthUser | null) {
    if (!u) {
      this.teardown();
      this.user = null;
      this.uid = null;
      this.set({ status: 'signedOut' });
      return;
    }
    if (u.uid === this.uid) {
      this.user = u;
      this.recompute();
      return;
    }
    this.teardown();
    const gen = this.generation;
    this.user = u;
    this.uid = u.uid;
    this.claimsRole = null;
    this.claimsLoaded = false;
    this.profile = null;
    this.profileStatus = 'loading';
    this.entitlements = null;
    this.entsLoaded = false;
    this.timedOut = false;
    this.set({ status: 'loading' });

    void this.loadClaims(false, gen).then(() => this.maybePollClaims(gen));

    this.docUnsubs.push(
      onSnapshot(
        doc(db, 'users', u.uid),
        (snap) => {
          if (gen !== this.generation) return;
          if (snap.exists()) {
            this.profile = profileFromData(snap.data({ serverTimestamps: 'estimate' }));
            this.profileStatus = 'ready';
          } else {
            this.profile = null;
            this.profileStatus = 'missing';
          }
          this.recompute();
        },
        (err) => {
          if (gen !== this.generation) return;
          const e = toAppError(err);
          this.profile = null;
          this.profileStatus = e.code === 'permission-denied' ? 'missing' : 'error';
          if (e.code !== 'permission-denied') logError(e, 'session.profile');
          this.recompute();
        }
      )
    );
    this.docUnsubs.push(
      onSnapshot(
        doc(db, 'entitlements', u.uid),
        (snap) => {
          if (gen !== this.generation) return;
          this.entitlements = snap.exists() ? entitlementsFromData(snap.data({ serverTimestamps: 'estimate' })) : null;
          this.entsLoaded = true;
          this.recompute();
        },
        (err) => {
          if (gen !== this.generation) return;
          const e = toAppError(err);
          if (e.code !== 'permission-denied') logError(e, 'session.entitlements');
          this.entitlements = null;
          this.entsLoaded = true;
          this.recompute();
        }
      )
    );
    this.timers.push(
      setTimeout(() => {
        if (gen !== this.generation) return;
        this.timedOut = true;
        this.recompute();
      }, SIGNED_IN_SAFETY_TIMEOUT_MS)
    );
  }

  private async loadClaims(force: boolean, gen: number): Promise<void> {
    try {
      const res = await getIdTokenResult(force);
      if (gen !== this.generation) return;
      this.claimsRole = claimRole(res?.claims as Record<string, unknown> | undefined);
    } catch (e) {
      if (gen === this.generation && force === false) logError(e, 'session.claims');
    } finally {
      if (gen === this.generation) {
        this.claimsLoaded = true;
        this.recompute();
      }
    }
  }

  /** New accounts get their role claim from a trigger: poll for it briefly, never blocking the UI. */
  private async maybePollClaims(gen: number) {
    if (gen !== this.generation || this.claimsRole || !this.user) return;
    const created = this.user.metadata?.creationTime ? new Date(this.user.metadata.creationTime).getTime() : 0;
    if (!created || Date.now() - created > NEW_ACCOUNT_WINDOW_MS) return;
    const until = Date.now() + CLAIMS_POLL_MAX_MS;
    while (Date.now() < until && gen === this.generation && !this.claimsRole) {
      await sleep(CLAIMS_POLL_INTERVAL_MS);
      if (gen !== this.generation) return;
      await this.loadClaims(true, gen);
    }
  }

  private recompute() {
    const u = this.user;
    if (!u) return;
    const loaded = this.claimsLoaded && this.profileStatus !== 'loading' && this.entsLoaded;
    if (!loaded && !this.timedOut) return;
    this.set(
      buildSignedInSession({
        user: u,
        claimsRole: this.claimsRole,
        profile: this.profile,
        profileStatus: this.profileStatus,
        entitlements: this.entitlements,
      })
    );
  }

  /** Waits until the session reflects the current Firebase user and has left 'loading'. */
  private async settle(maxMs: number): Promise<Session> {
    const until = Date.now() + maxMs;
    for (;;) {
      const u = currentUser();
      const s = this.state;
      const matches = u ? s.status === 'signedIn' && s.uid === u.uid : s.status === 'signedOut';
      if (matches || Date.now() >= until) return s;
      await sleep(50);
    }
  }

  async refresh(opts: { waitForRole?: boolean } = {}): Promise<Session> {
    let s = await this.settle(SIGNED_IN_SAFETY_TIMEOUT_MS + 1_000);
    if (s.status !== 'signedIn') return s;
    const fresh = currentUser();
    if (fresh) this.user = fresh; // picks up emailVerified after reloadUser()
    const gen = this.generation;
    await this.loadClaims(true, gen);
    s = this.state;
    if (!opts.waitForRole) return s;
    const until = Date.now() + CLAIMS_POLL_MAX_MS;
    while (s.status === 'signedIn' && !s.role && Date.now() < until && gen === this.generation) {
      await sleep(CLAIMS_POLL_INTERVAL_MS);
      await this.loadClaims(true, gen);
      s = this.state;
    }
    return s;
  }
}

/* ------------------------------------------------------------------ module API */

let activeEngine: SessionEngine | null = null;
const signOutHooks = new Set<() => Promise<void>>();

/** Registers work to run before sign-out (3 s total budget, best effort). Returns an unregister function. */
export function registerSignOutHook(fn: () => Promise<void>): () => void {
  signOutHooks.add(fn);
  return () => {
    signOutHooks.delete(fn);
  };
}

/** Re-reads token claims (forced) and the current user; with waitForRole, waits up to 10 s for a role. */
export async function refreshSession(opts: { waitForRole?: boolean } = {}): Promise<Session> {
  if (!activeEngine) return { status: currentUser() ? 'loading' : 'signedOut' } as Session;
  return activeEngine.refresh(opts);
}

export type SignOutReason = 'user' | 'deleted' | 'expired' | 'suspended' | string;

/**
 * Signs out: hooks (3 s budget) → crash user cleared → Firebase sign-out → per-user kv wiped →
 * Firestore cache wiped on next launch (keeps a shared device private).
 */
export async function signOut(_opts: { reason?: SignOutReason } = {}): Promise<void> {
  const hooks = [...signOutHooks];
  if (hooks.length) {
    await Promise.race([
      Promise.allSettled(
        hooks.map((h) => {
          try {
            return h();
          } catch (e) {
            return Promise.reject(e);
          }
        })
      ),
      sleep(SIGN_OUT_HOOK_BUDGET_MS),
    ]);
  }
  setCrashUser(null);
  try {
    await signOutRaw();
  } finally {
    await clearUserKeys().catch((e: unknown) => logError(e, 'session.clearUserKeys'));
    await kv.setString(WIPE_FIRESTORE_CACHE_KEY, '1').catch((e: unknown) => logError(e, 'session.wipeFlag'));
  }
}

/* ------------------------------------------------------------------ React */

interface SessionStore {
  getSnapshot: () => Session;
  subscribe: (l: Listener) => () => void;
}

const staticStore = (s: Session): SessionStore => ({ getSnapshot: () => s, subscribe: () => () => undefined });
const SessionContext = createContext<SessionStore>(staticStore({ status: 'loading' }));

/** Pass `value` (tests) to pin the session without touching Firebase. */
export function SessionProvider({ children, value }: { children: ReactNode; value?: Session }) {
  const injected = value !== undefined;
  const engine = useMemo(() => (injected ? null : new SessionEngine()), [injected]);
  useEffect(() => {
    if (!engine) return;
    activeEngine = engine;
    engine.start();
    return () => {
      engine.stop();
      if (activeEngine === engine) activeEngine = null;
    };
  }, [engine]);
  const store = useMemo<SessionStore>(
    () => (engine ? { getSnapshot: engine.getSnapshot, subscribe: engine.subscribe } : staticStore(value as Session)),
    [engine, value]
  );
  return <SessionContext.Provider value={store}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const store = useContext(SessionContext);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** The signed-in session. Throws when used outside a signed-in state (wrap the screen in AuthGate). */
export function useSignedIn(): SignedInSession {
  const s = useSession();
  if (s.status !== 'signedIn') throw new Error('useSignedIn() used outside a signed-in session');
  return s;
}

function FullScreenSpinner() {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.center, { backgroundColor: colors.bg }]}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
    >
      <ActivityIndicator size="large" color={colors.accent} />
    </View>
  );
}

function AccountLoadError() {
  const { colors } = useTheme();
  return (
    <View style={[styles.center, { backgroundColor: colors.bg, padding: 24 }]}>
      <Text accessibilityRole="alert" style={[styles.msg, { color: colors.text }]}>
        We couldn’t load your account. Check your connection and try again.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Try again"
        onPress={() => void refreshSession()}
        style={[styles.retry, { borderColor: colors.accent }]}
      >
        <Text style={{ color: colors.accentText, fontFamily: 'PlusJakartaSans-SemiBold' }}>Try again</Text>
      </Pressable>
    </View>
  );
}

/**
 * Route guard. Signed out → sign-in (with next = current path); no profile → complete profile;
 * unsupported role → /unsupported; wrong role → that role's home; loading → spinner.
 */
export function AuthGate({ role, children }: { role?: 'field_tech' | 'customer'; children: ReactNode }) {
  const s = useSession();
  const pathname = usePathname();
  if (s.status === 'loading') return <FullScreenSpinner />;
  if (s.status === 'signedOut') return <Redirect href={routes.signIn(pathname)} />;
  if (!s.role) {
    if (s.profileStatus === 'missing') return <Redirect href={routes.completeProfile()} />;
    return <AccountLoadError />;
  }
  if (!s.supported) return <Redirect href={routes.unsupported()} />;
  if (role && s.role !== role) return <Redirect href={roleHome(s.role)} />;
  return <>{children}</>;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  msg: { fontFamily: 'PlusJakartaSans-Regular', fontSize: 16, lineHeight: 24, textAlign: 'center', marginBottom: 16 },
  retry: { minHeight: 48, paddingHorizontal: 20, borderWidth: 1, borderRadius: 999, justifyContent: 'center' },
});
