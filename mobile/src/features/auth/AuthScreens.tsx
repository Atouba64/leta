import { SKILLS, US_STATES } from '@leta/core';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import {
  APP_ROLE_LABELS,
  createMyProfile,
  deleteMyAccount,
  PROFILE_LIMITS,
  SUPPORT_LEGAL_URLS,
  SUPPORTED_ROLES,
  updateMyProfile,
  type NewProfileRole,
} from '@/data';
import { callPhone, openExternal, refreshSession, routes, signOut, useSession } from '@/lib';
import { friendlyError } from '@/lib/errors';
import {
  currentUser,
  reauthenticate,
  sendPasswordReset,
  sendVerification,
  signIn,
  signUp,
  updateDisplayName,
} from '@/lib/firebase/auth';
import { useTheme } from '@/theme';
import {
  Button,
  Callout,
  Card,
  Chip,
  FormFooter,
  RadioGroup,
  Screen,
  SelectField,
  showToast,
  Text,
  TextField,
} from '@/ui';

function safeNextRoute(raw: string | string[] | undefined): Href | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s || typeof s !== 'string') return null;
  if (!s.startsWith('/') || s.startsWith('//')) return null;
  if (s === '/sign-in' || s === '/sign-up' || s === '/complete-profile') return null;
  return s as Href;
}

function normalizePhoneInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, PROFILE_LIMITS.phone);
}

const US_STATE_OPTIONS = Object.entries(US_STATES)
  .map(([code, name]) => ({ value: code, label: `${name} (${code})` }))
  .sort((a, b) => a.label.localeCompare(b.label));

const QUICK_SIGNUP_SKILLS = SKILLS.slice(0, 10);

/* ------------------------------------------------------------------ Sign In */

export function SignInScreen() {
  const { next } = useLocalSearchParams<{ next?: string }>();
  const router = useRouter();
  const session = useSession();
  const { space } = useTheme();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const nextHref = useMemo(() => safeNextRoute(next), [next]);

  const submit = async () => {
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErr('Enter a valid email address.');
      return;
    }
    if (!password) {
      setErr('Enter your password.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await signIn(cleanEmail, password);
      const fresh = await refreshSession({ waitForRole: false });
      if (fresh.status !== 'signedIn') {
        setErr('Signed in, but your session is still loading. Try again.');
        return;
      }
      if (!fresh.role && fresh.profileStatus === 'missing') {
        router.replace(routes.completeProfile());
        return;
      }
      if (!fresh.supported) {
        router.replace(routes.unsupported());
        return;
      }
      router.replace(nextHref ?? routes.home(fresh.role));
    } catch (e) {
      setErr(friendlyError(e, { context: 'auth' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="sign-in-screen">
      <View style={{ gap: space.md }}>
        {session.status === 'signedIn' ? (
          <Callout
            tone="info"
            title={`Signed in as ${session.email ?? 'your account'}`}
            body={`Active role: ${session.role ? APP_ROLE_LABELS[session.role] : 'Account'}.`}
            action={{
              label: 'Go to workspace',
              onPress: () => router.replace(session.supported ? routes.home(session.role) : routes.unsupported()),
              testID: 'signin-continue-workspace',
            }}
          />
        ) : null}

        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Welcome back</Text>
          <Text tone="soft">Sign in to apply for 1099 gigs, track dispatches, or manage your jobs.</Text>
        </View>

        {err ? <Callout tone="danger" body={err} /> : null}

        <Card>
          <View style={{ gap: space.md }}>
            <TextField
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              autoComplete="email"
              placeholder="you@company.com"
              testID="signin-email"
            />
            <TextField
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPw}
              textContentType="password"
              autoComplete="password"
              onSubmitEditing={() => void submit()}
              returnKeyType="go"
              testID="signin-password"
            />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Button
                title={showPw ? 'Hide password' : 'Show password'}
                icon={showPw ? 'eye-off' : 'eye'}
                variant="ghost"
                size="sm"
                onPress={() => setShowPw((v) => !v)}
              />
              <Button
                title="Forgot password?"
                variant="ghost"
                size="sm"
                onPress={() => router.push(routes.forgotPassword(email.trim() || undefined))}
                testID="signin-forgot"
              />
            </View>
            <Button title="Sign in" fullWidth loading={busy} onPress={() => void submit()} testID="signin-submit" />
          </View>
        </Card>

        <Card>
          <View style={{ gap: space.xs, alignItems: 'center' }}>
            <Text variant="bodySmall" tone="soft">
              New to Leta?
            </Text>
            <Button
              title="Create free account"
              variant="secondary"
              fullWidth
              onPress={() => router.replace(routes.signUp(undefined, typeof next === 'string' ? next : undefined))}
              testID="signin-goto-signup"
            />
          </View>
        </Card>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Sign Up */

export function SignUpScreen() {
  const params = useLocalSearchParams<{ role?: string; next?: string }>();
  const router = useRouter();
  const { space } = useTheme();

  const initialRole: NewProfileRole = params.role === 'customer' ? 'customer' : 'field_tech';
  const [role, setRole] = useState<NewProfileRole>(initialRole);
  const [displayName, setDisplayName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [homeState, setHomeState] = useState<string | null>(null);
  const [zip, setZip] = useState('');
  const [skills, setSkills] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const nextHref = useMemo(() => safeNextRoute(params.next), [params.next]);

  const toggleSkill = (id: string) => {
    setSkills((prev) => (prev.includes(id) ? prev.filter((s) => s !== id) : prev.length < 16 ? [...prev, id] : prev));
  };

  const submit = async () => {
    const cleanName = displayName.trim();
    const cleanEmail = email.trim();
    const cleanZip = zip.trim();
    if (!cleanName) {
      setErr('Enter your full name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErr('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setErr('Use at least 8 characters for your password.');
      return;
    }
    if (cleanZip && !/^\d{5}$/.test(cleanZip)) {
      setErr('Enter a 5-digit ZIP code or leave it blank.');
      return;
    }

    setBusy(true);
    setErr(null);
    try {
      setStatusMsg('Creating your account…');
      await signUp(cleanEmail, password);
      await updateDisplayName(cleanName).catch(() => undefined);

      setStatusMsg('Saving your profile…');
      await createMyProfile({ role, displayName: cleanName, email: cleanEmail });

      const extra: Record<string, unknown> = {};
      const cleanPhone = normalizePhoneInput(phone);
      if (cleanPhone) extra.phone = cleanPhone;
      if (homeState) extra.state = homeState;
      if (cleanZip) extra.zip = cleanZip;
      if (role === 'field_tech' && skills.length) extra.skills = skills;
      if (role === 'customer' && companyName.trim()) extra.companyName = companyName.trim();
      if (Object.keys(extra).length > 0) {
        await updateMyProfile(extra).catch(() => undefined);
      }

      await sendVerification().catch(() => undefined);
      setStatusMsg('Setting up your workspace…');
      const fresh = await refreshSession({ waitForRole: true });
      const resolvedRole = fresh.status === 'signedIn' ? (fresh.role ?? role) : role;
      showToast({ message: 'Account created! Welcome to Leta.', tone: 'success' });
      router.replace(nextHref ?? routes.home(resolvedRole));
    } catch (e) {
      setErr(friendlyError(e, { context: 'auth' }));
    } finally {
      setBusy(false);
      setStatusMsg(null);
    }
  };

  return (
    <Screen testID="sign-up-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xxs }}>
          <Text variant="h1">Create your Leta account</Text>
          <Text tone="soft">Pick your role so we set up your feed, contact preferences, and daily gig matches right away.</Text>
        </View>

        {err ? <Callout tone="danger" body={err} /> : null}

        <Card>
          <View style={{ gap: space.md }}>
            <RadioGroup
              label="How will you use Leta?"
              value={role}
              onChange={setRole}
              options={[
                {
                  value: 'field_tech',
                  label: '1099 Technician',
                  description: 'Find fieldwork, calculate ticket profit, and get local dispatch calls/emails.',
                  testID: 'signup-role-tech',
                },
                {
                  value: 'customer',
                  label: 'Hiring / Client',
                  description: 'Post IT work orders, import jobs, and hire local technicians.',
                  testID: 'signup-role-client',
                },
              ]}
            />

            <TextField
              label="Full name"
              value={displayName}
              onChangeText={setDisplayName}
              textContentType="name"
              placeholder="Alex Rivera"
              testID="signup-name"
            />

            {role === 'customer' ? (
              <TextField
                label="Company name (optional)"
                value={companyName}
                onChangeText={setCompanyName}
                placeholder="Acme Retail IT"
                testID="signup-company"
              />
            ) : null}

            <TextField
              label="Phone number (optional)"
              helper={
                role === 'field_tech'
                  ? 'Recommended — Leta dispatchers can call or text you fast for urgent 1099 gigs near your ZIP.'
                  : 'Shared with technicians only when you hire them.'
              }
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              placeholder="(470) 555-0199"
              testID="signup-phone"
            />

            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <SelectField
                  label="Home state"
                  placeholder="Optional"
                  value={homeState}
                  options={US_STATE_OPTIONS}
                  onChange={setHomeState}
                  testID="signup-state"
                />
              </View>
              <View style={{ flex: 1 }}>
                <TextField
                  label="ZIP code (optional)"
                  value={zip}
                  onChangeText={setZip}
                  keyboardType="number-pad"
                  maxLength={5}
                  placeholder="24541"
                  testID="signup-zip"
                />
              </View>
            </View>

            {role === 'field_tech' ? (
              <View style={{ gap: space.xs }}>
                <Text variant="label">Your top skills (personalizes your Home feed & daily gig emails)</Text>
                <View style={styles.chipWrap}>
                  {QUICK_SIGNUP_SKILLS.map((sk) => (
                    <Chip
                      key={sk.id}
                      label={sk.label}
                      selected={skills.includes(sk.id)}
                      onPress={() => toggleSkill(sk.id)}
                      testID={`signup-skill-${sk.id}`}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            <TextField
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              placeholder="you@example.com"
              testID="signup-email"
            />

            <TextField
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPw}
              textContentType="newPassword"
              placeholder="At least 8 characters"
              testID="signup-password"
            />
            <View style={{ alignItems: 'flex-start' }}>
              <Button
                title={showPw ? 'Hide password' : 'Show password'}
                icon={showPw ? 'eye-off' : 'eye'}
                variant="ghost"
                size="sm"
                onPress={() => setShowPw((v) => !v)}
              />
            </View>

            <Text variant="caption" tone="muted">
              By creating an account you agree to the Leta Terms and Privacy Policy.
            </Text>

            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <Button title="Terms" variant="ghost" size="sm" onPress={() => void openExternal(SUPPORT_LEGAL_URLS.terms)} />
              <Button title="Privacy" variant="ghost" size="sm" onPress={() => void openExternal(SUPPORT_LEGAL_URLS.privacy)} />
            </View>

            {statusMsg ? (
              <Text variant="bodySmall" tone="accent">
                {statusMsg}
              </Text>
            ) : null}

            <Button title="Create account" fullWidth loading={busy} onPress={() => void submit()} testID="signup-submit" />
          </View>
        </Card>

        <Callout
          tone="neutral"
          title="Are you a Leta employee?"
          body="Staff accounts are provisioned by Leta admins so identity and dispatch roles stay isolated from tech/client accounts. Manage work orders at leta.repair/staff/."
        />

        <Button
          title="Already have an account? Sign in"
          variant="ghost"
          fullWidth
          onPress={() => router.replace(routes.signIn(typeof params.next === 'string' ? params.next : undefined))}
          testID="signup-goto-signin"
        />
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Complete Profile */

export function CompleteProfileScreen() {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const user = currentUser();

  const [role, setRole] = useState<NewProfileRole>('field_tech');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [phone, setPhone] = useState('');
  const [homeState, setHomeState] = useState<string | null>(null);
  const [zip, setZip] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (session.status === 'signedIn' && session.role && session.supported) {
    return (
      <Screen testID="complete-profile-done">
        <Callout
          tone="success"
          title="Your profile is ready"
          body={`You’re set up as ${APP_ROLE_LABELS[session.role]}.`}
          action={{ label: 'Continue', onPress: () => router.replace(routes.home(session.role)) }}
        />
      </Screen>
    );
  }

  const submit = async () => {
    const cleanName = displayName.trim();
    const email = user?.email ?? (session.status === 'signedIn' ? session.email : null);
    if (!cleanName) {
      setErr('Enter your full name.');
      return;
    }
    if (!email) {
      setErr('No email address found on this session. Please sign in again.');
      return;
    }
    const cleanZip = zip.trim();
    if (cleanZip && !/^\d{5}$/.test(cleanZip)) {
      setErr('Enter a 5-digit ZIP code or leave it blank.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await createMyProfile({ role, displayName: cleanName, email });
      const extra: Record<string, unknown> = {};
      const cleanPhone = normalizePhoneInput(phone);
      if (cleanPhone) extra.phone = cleanPhone;
      if (homeState) extra.state = homeState;
      if (cleanZip) extra.zip = cleanZip;
      if (Object.keys(extra).length) await updateMyProfile(extra).catch(() => undefined);
      const fresh = await refreshSession({ waitForRole: true });
      const resolvedRole = fresh.status === 'signedIn' ? (fresh.role ?? role) : role;
      router.replace(routes.home(resolvedRole));
    } catch (e) {
      setErr(friendlyError(e, { context: 'auth' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="complete-profile-screen">
      <View style={{ gap: space.md }}>
        <Text variant="h1">Finish setting up your account</Text>
        <Text tone="soft">
          Signed in as {user?.email ?? 'your account'}. Tell us how you’ll use Leta so we can route you cleanly.
        </Text>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <RadioGroup
              label="Account type"
              value={role}
              onChange={setRole}
              options={[
                { value: 'field_tech', label: '1099 Technician', description: 'Find fieldwork and direct dispatches' },
                { value: 'customer', label: 'Hiring / Client', description: 'Post jobs and hire local technicians' },
              ]}
            />
            <TextField label="Full name" value={displayName} onChangeText={setDisplayName} testID="complete-name" />
            <TextField
              label="Phone number (optional)"
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              placeholder="(470) 555-0199"
              testID="complete-phone"
            />
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <SelectField label="Home state" placeholder="Optional" value={homeState} options={US_STATE_OPTIONS} onChange={setHomeState} />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="ZIP code (optional)" value={zip} onChangeText={setZip} keyboardType="number-pad" maxLength={5} />
              </View>
            </View>
            <Button title="Save & continue" fullWidth loading={busy} onPress={() => void submit()} testID="complete-submit" />
          </View>
        </Card>
        <Button title="Sign out" variant="ghost" onPress={() => void signOut().then(() => router.replace(routes.jobs()))} />
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Forgot Password */

export function ForgotPasswordScreen() {
  const { email: prefill } = useLocalSearchParams<{ email?: string }>();
  const router = useRouter();
  const { space } = useTheme();
  const [email, setEmail] = useState(typeof prefill === 'string' ? prefill : '');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    const clean = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setErr('Enter a valid email address.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await sendPasswordReset(clean);
      setSent(true);
    } catch (e) {
      setErr(friendlyError(e, { context: 'auth' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="forgot-password-screen">
      <View style={{ gap: space.md }}>
        <Text variant="h1">Reset your password</Text>
        <Text tone="soft">We’ll email a reset link so you can choose a new password.</Text>
        {err ? <Callout tone="danger" body={err} /> : null}
        {sent ? (
          <Callout
            tone="success"
            title="Check your email"
            body={`If an account exists for ${email.trim()}, we sent a password reset link.`}
            action={{ label: 'Back to sign in', onPress: () => router.replace(routes.signIn()) }}
          />
        ) : (
          <Card>
            <View style={{ gap: space.md }}>
              <TextField
                label="Email"
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                keyboardType="email-address"
                placeholder="you@example.com"
                testID="forgot-email"
              />
              <Button title="Send reset link" fullWidth loading={busy} onPress={() => void submit()} testID="forgot-submit" />
            </View>
          </Card>
        )}
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Unsupported Role */

export function UnsupportedRoleScreen() {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();

  const role = session.status === 'signedIn' ? session.role : null;
  const isStaff = role === 'staff' || role === 'staff_inactive';

  return (
    <Screen testID="unsupported-screen">
      <View style={{ gap: space.md }}>
        <Text variant="h1">{isStaff ? 'Use the Leta Staff Web Console' : 'Use Leta on the web for this account'}</Text>
        <Text tone="soft">
          {isStaff
            ? 'This mobile app is built for 1099 technicians and hiring customers. Leta employees moderate jobs, manage team permissions, and triage Chrome-clipped/email work orders from leta.repair/staff/.'
            : `Your account role (${role ? APP_ROLE_LABELS[role] : 'web-only'}) works on leta.repair in your browser.`}
        </Text>

        <Card>
          <View style={{ gap: space.sm }}>
            <Text variant="h3">Need help switching accounts?</Text>
            <Text variant="bodySmall" tone="soft">
              Keep staff and technician/client logins on separate emails so moderation permissions never collide.
            </Text>
            <Button
              title={isStaff ? 'Open Leta Staff Web Console' : 'Open leta.repair'}
              icon="external"
              fullWidth
              onPress={() => void openExternal(isStaff ? 'https://leta.repair/staff/' : 'https://leta.repair/')}
              testID="unsupported-open-web"
            />
            <Button
              title="Sign out"
              variant="secondary"
              icon="log-out"
              fullWidth
              onPress={() => void signOut().then(() => router.replace(routes.jobs()))}
              testID="unsupported-signout"
            />
          </View>
        </Card>

        {!isStaff && session.status === 'signedIn' ? (
          <Button
            title="Need help? Call dispatch (470) 252-6681"
            variant="ghost"
            icon="phone"
            onPress={() => void callPhone('+14702526681')}
          />
        ) : null}

        {!isStaff && session.status === 'signedIn' && !(SUPPORTED_ROLES as readonly string[]).includes(role ?? '') ? (
          <Button
            title="Delete my account"
            variant="danger"
            onPress={() => router.push(routes.deleteAccount())}
            testID="unsupported-delete"
          />
        ) : null}
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Delete Account */

export function DeleteAccountScreen() {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (session.status === 'signedOut') {
    return (
      <Screen testID="delete-account-signed-out">
        <Callout
          tone="info"
          title="Sign in first"
          body="Sign in to the account you want to delete."
          action={{ label: 'Sign in', onPress: () => router.replace(routes.signIn('/delete-account')) }}
        />
      </Screen>
    );
  }

  const canSubmit = password.length > 0 && confirmText.trim() === 'DELETE' && !busy;

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await reauthenticate(password);
      await deleteMyAccount({
        confirm: 'DELETE',
        reason: reason.trim() || undefined,
        source: Platform.OS === 'ios' ? 'ios' : 'android',
      });
      await signOut();
      showToast({ message: 'Your account has been deleted.', tone: 'neutral' });
      router.replace(routes.jobs());
    } catch (e) {
      setErr(friendlyError(e, { context: 'auth' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="delete-account-screen">
      <View style={{ gap: space.md }}>
        <Callout
          tone="danger"
          title="This permanently deletes your account"
          body="Your profile, saved searches, tracker items, and launchpad progress will be removed. Active applications will be withdrawn."
        />
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <TextField
              label="Current password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              textContentType="password"
              testID="delete-password"
            />
            <TextField
              label="Type DELETE to confirm"
              value={confirmText}
              onChangeText={setConfirmText}
              autoCapitalize="characters"
              placeholder="DELETE"
              testID="delete-confirm"
            />
            <TextField
              label="Why are you leaving? (optional)"
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={500}
              testID="delete-reason"
            />
          </View>
        </Card>
        <FormFooter>
          <Button
            title="Delete my account"
            variant="danger"
            fullWidth
            loading={busy}
            disabled={!canSubmit}
            onPress={() => void submit()}
            testID="delete-submit"
          />
          <Button title="Cancel" variant="ghost" fullWidth onPress={() => router.back()} />
        </FormFooter>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
