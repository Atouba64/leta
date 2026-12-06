import { activePlans, SKILLS, US_STATES } from '@leta/core';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  APP_ROLE_LABELS,
  createSupportTicket,
  deleteNotificationItem,
  markAllNotificationsRead,
  markNotificationRead,
  NOTIFICATION_PREF_OPTIONS,
  PROFILE_LIMITS,
  RADIUS_OPTIONS,
  sendSupportReply,
  setSupportTicketStatus,
  SUPPORT_CATEGORIES,
  SUPPORT_LEGAL_URLS,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_PHONE_RAW,
  updateMyProfile,
  useMySupportTickets,
  useNotificationsList,
  useSupportMessages,
  useSupportTicket,
  type NotificationCategory,
  type SupportCategory,
} from '@/data';
import { ensurePushPermission, getPushPermissionState } from '@/features/notifications/public';
import {
  APP_BUILD,
  APP_VERSION,
  callPhone,
  mailSupport,
  openExternal,
  relativeTime,
  routes,
  signOut,
  SUPPORT_EMAIL,
  textPhone,
  toPath,
  useSession,
} from '@/lib';
import { friendlyError } from '@/lib/errors';
import { useTheme, useThemePreference, type ThemePreference } from '@/theme';
import {
  Avatar,
  Badge,
  Button,
  Callout,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  FormFooter,
  KeyValueRow,
  ListItem,
  Screen,
  Section,
  SegmentedControl,
  SelectField,
  showToast,
  Skeleton,
  SwitchRow,
  TagInput,
  Text,
  TextField,
} from '@/ui';

const STATE_OPTIONS = [
  { value: '', label: 'Not set' },
  ...Object.entries(US_STATES)
    .map(([code, name]) => ({ value: code, label: `${name} (${code})` }))
    .sort((a, b) => a.label.localeCompare(b.label)),
];

const RADIUS_SELECT = RADIUS_OPTIONS.map((r) => ({ value: String(r), label: `${r} miles` }));

/* ------------------------------------------------------------------ Account Home */

export function AccountScreen() {
  const session = useSession();
  const router = useRouter();
  const { space, scheme } = useTheme();
  const [themePref, setThemePref] = useThemePreference();

  const signedIn = session.status === 'signedIn';
  const roleLabel = signedIn && session.role ? APP_ROLE_LABELS[session.role] : 'Guest';
  const appearanceDesc =
    themePref === 'system' ? `System (currently ${scheme === 'dark' ? 'Dark' : 'Light'})` : themePref === 'dark' ? 'Dark mode on' : 'Light mode on';

  return (
    <Screen testID="account-screen">
      <View style={{ gap: space.md }}>
        {signedIn ? (
          <Card>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Avatar name={session.displayName || session.email} size={52} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="h2">{session.displayName || 'Leta member'}</Text>
                <Text variant="bodySmall" tone="soft">
                  {session.email}
                </Text>
                <View style={styles.chipWrap}>
                  <Badge label={roleLabel} tone="accent" />
                  {session.profile?.verified ? <Badge label="Leta Verified" tone="success" /> : null}
                  {session.profile?.phone ? <Badge label="Phone on file" tone="neutral" /> : null}
                </View>
              </View>
            </View>
          </Card>
        ) : (
          <Card>
            <View style={{ gap: space.sm }}>
              <Text variant="h2">Sign in to Leta</Text>
              <Text variant="bodySmall" tone="soft">
                Save 1099 searches, sync your Application Tracker, apply in Leta, or post IT work orders.
              </Text>
              <View style={styles.chipWrap}>
                <Button title="Sign in" onPress={() => router.push(routes.signIn())} testID="account-signin" />
                <Button title="Create account" variant="secondary" onPress={() => router.push(routes.signUp())} testID="account-signup" />
              </View>
            </View>
          </Card>
        )}

        <Section title="Settings & Preferences">
          <Card>
            <View style={{ gap: space.xs }}>
              <SwitchRow
                label="Dark mode"
                description={themePref === 'system' ? `Following device (${scheme})` : 'Manual appearance override'}
                value={scheme === 'dark'}
                onValueChange={(enabled) => setThemePref(enabled ? 'dark' : 'light')}
                testID="account-darkmode-switch"
              />
              <ListItem
                title="Appearance"
                subtitle={appearanceDesc}
                chevron
                onPress={() => router.push(routes.appearance())}
                testID="account-appearance"
              />
              <ListItem
                title="Preferences & Readiness"
                subtitle="Quick toggles, dispatch defaults, and app diagnostics"
                chevron
                onPress={() => router.push(routes.accountSettings())}
                testID="account-settings"
              />
              <ListItem
                title="Toolkit & Compliance Locker"
                subtitle="Owned test gear, ladders, W-9 & GL COI readiness"
                chevron
                onPress={() => router.push(routes.accountToolkit())}
                testID="account-toolkit"
              />
            </View>
          </Card>
        </Section>

        <Section title="Your account">
          <Card>
            {signedIn ? (
              <>
                <ListItem
                  title="Edit profile, skills & phone"
                  subtitle={session.profile?.phone ? session.profile.phone : 'Add phone number for fast dispatch calls'}
                  chevron
                  onPress={() => router.push(routes.profile())}
                  testID="account-profile"
                />
                <ListItem
                  title="Notifications"
                  subtitle="Push alerts and daily 1099 match emails"
                  chevron
                  onPress={() => router.push(routes.notificationSettings())}
                  testID="account-notifications"
                />
                <ListItem
                  title="Plan overview"
                  subtitle="Current account entitlements"
                  chevron
                  onPress={() => router.push(routes.plan())}
                  testID="account-plan"
                />
              </>
            ) : (
              <ListItem
                title="Notifications"
                subtitle="Configure job alert preferences"
                chevron
                onPress={() => router.push(routes.notificationSettings())}
                testID="account-notifications"
              />
            )}
          </Card>
        </Section>

        <Section title="Help & Leta Dispatch">
          <Card>
            <ListItem
              title={`Support & dispatch (${SUPPORT_PHONE_DISPLAY})`}
              subtitle="Call, text, email support@leta.repair, or message us"
              chevron
              onPress={() => router.push(routes.support())}
              testID="account-support"
            />
            <ListItem
              title="About Leta & legal"
              subtitle={`Version ${APP_VERSION ?? '1.0.0'} (${APP_BUILD})`}
              chevron
              onPress={() => router.push(routes.about())}
              testID="account-about"
            />
          </Card>
        </Section>

        {signedIn ? (
          <View style={{ gap: space.xs }}>
            <Button
              title="Sign out"
              variant="secondary"
              icon="log-out"
              fullWidth
              onPress={() => void signOut().then(() => router.replace(routes.jobs()))}
              testID="account-signout"
            />
            <Button
              title="Delete account"
              variant="ghost"
              fullWidth
              onPress={() => router.push(routes.deleteAccount())}
              testID="account-delete"
            />
          </View>
        ) : null}
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Profile Edit */

export function ProfileEditScreen() {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const p = session.status === 'signedIn' ? session.profile : null;

  const [displayName, setDisplayName] = useState(p?.displayName ?? (session.status === 'signedIn' ? session.displayName : '') ?? '');
  const [phone, setPhone] = useState(p?.phone ?? '');
  const [companyName, setCompanyName] = useState(p?.companyName ?? '');
  const [city, setCity] = useState(p?.city ?? '');
  const [stateCode, setStateCode] = useState<string | null>(p?.state ?? null);
  const [zip, setZip] = useState(p?.zip ?? '');
  const [radiusStr, setRadiusStr] = useState(p?.radiusMiles ? String(p.radiusMiles) : '50');
  const [skills, setSkills] = useState<string[]>(p?.skills ?? []);
  const [certs, setCerts] = useState<string[]>(p?.certifications ?? []);
  const [bio, setBio] = useState(p?.bio ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (session.status !== 'signedIn') {
    return (
      <Screen testID="profile-signed-out">
        <EmptyState
          icon="user"
          title="Sign in to edit your profile"
          action={{ label: 'Sign in', onPress: () => router.push(routes.signIn(toPath(routes.profile()))) }}
        />
      </Screen>
    );
  }

  const toggleSkill = (skId: string) => {
    setSkills((prev) => (prev.includes(skId) ? prev.filter((x) => x !== skId) : [...prev, skId]));
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await updateMyProfile({
        displayName: displayName.trim(),
        phone: phone.trim() || null,
        companyName: companyName.trim() || null,
        city: city.trim() || null,
        state: stateCode || null,
        zip: zip.trim() || null,
        radiusMiles: Number(radiusStr) || 50,
        skills,
        certifications: certs,
        bio: bio.trim(),
      });
      showToast({ message: 'Profile saved', tone: 'success' });
      router.back();
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="profile-edit-screen">
      <View style={{ gap: space.md }}>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <TextField label="Display name" value={displayName} onChangeText={setDisplayName} maxLength={PROFILE_LIMITS.displayName} testID="profile-name" />
            <TextField
              label="Phone number (optional)"
              helper="Helps Leta dispatchers call or text you fast for matching local gigs."
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              maxLength={PROFILE_LIMITS.phone}
              testID="profile-phone"
            />
            {session.role === 'customer' ? (
              <TextField label="Company name (optional)" value={companyName} onChangeText={setCompanyName} maxLength={PROFILE_LIMITS.companyName} />
            ) : null}
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <TextField label="City (optional)" value={city} onChangeText={setCity} maxLength={PROFILE_LIMITS.city} />
              </View>
              <View style={{ flex: 1 }}>
                <TextField label="ZIP code (optional)" value={zip} onChangeText={setZip} keyboardType="number-pad" maxLength={5} testID="profile-zip" />
              </View>
            </View>
            <SelectField label="Home state" placeholder="Select state" value={stateCode} options={STATE_OPTIONS} onChange={(v) => setStateCode(v || null)} />
            <SelectField label="Travel radius" value={radiusStr} options={RADIUS_SELECT} onChange={setRadiusStr} />
          </View>
        </Card>

        {session.role === 'field_tech' ? (
          <Card>
            <View style={{ gap: space.md }}>
              <Text variant="h3">Skills & credentials</Text>
              <View style={styles.chipWrap}>
                {SKILLS.map((sk) => (
                  <Chip key={sk.id} label={sk.label} selected={skills.includes(sk.id)} onPress={() => toggleSkill(sk.id)} />
                ))}
              </View>
              <TagInput
                label="Certifications (CompTIA, BICSI, OSHA…)"
                values={certs}
                onChange={setCerts}
                maxItems={PROFILE_LIMITS.certifications}
                maxLength={PROFILE_LIMITS.certificationLength}
              />
              <TextField
                label="Bio & toolkit summary (optional)"
                value={bio}
                onChangeText={setBio}
                multiline
                maxLength={PROFILE_LIMITS.bio}
                placeholder="Own Fluke tester, 6ft/8ft ladders, Cat6 crimpers, and COI."
              />
            </View>
          </Card>
        ) : null}

        <FormFooter>
          <Button title="Save profile" fullWidth loading={busy} onPress={() => void save()} testID="profile-save" />
        </FormFooter>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Consumption-Only Plan Overview */

export function PlanOverviewScreen() {
  const session = useSession();
  const { space } = useTheme();
  const ent = session.status === 'signedIn' ? session.entitlements : null;
  const active = activePlans(ent as never);
  const label = active.length ? active.join(', ') : 'Free';

  return (
    <Screen testID="plan-overview-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="label" tone="soft">
              CURRENT ACCOUNT STATUS
            </Text>
            <Text variant="h1">{label.toUpperCase()}</Text>
            <Text variant="bodySmall" tone="soft">
              {session.status === 'signedIn' && session.profile?.verified ? 'Leta Verified status active' : 'Standard member account'}
            </Text>
          </View>
        </Card>
        <Callout
          tone="info"
          title="Account management on the web"
          body="Your Leta mobile app automatically unlocks features tied to your account. Subscription status and verification are managed in your browser at leta.repair."
        />
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Notifications & Appearance & About */

export function NotificationSettingsScreen() {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const [osGranted, setOsGranted] = useState(false);

  useEffect(() => {
    void getPushPermissionState().then((s: { granted: boolean }) => setOsGranted(s.granted));
  }, []);

  if (session.status !== 'signedIn') {
    return (
      <Screen testID="notif-signed-out">
        <EmptyState
          icon="bell"
          title="Sign in to manage alerts"
          action={{ label: 'Sign in', onPress: () => router.push(routes.signIn(toPath(routes.notificationSettings()))) }}
        />
      </Screen>
    );
  }

  const prefs = session.profile?.notificationPrefs ?? {};

  const togglePref = async (key: NotificationCategory, nextVal: boolean) => {
    const nextPrefs = { ...prefs, [key]: nextVal };
    try {
      await updateMyProfile({ notificationPrefs: nextPrefs });
    } catch (e) {
      showToast({ message: friendlyError(e), tone: 'danger' });
    }
  };

  return (
    <Screen testID="notif-settings-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <View style={{ gap: space.xs }}>
            <Text variant="h3">Device push alerts</Text>
            <Text variant="bodySmall" tone="soft">
              {osGranted ? 'Push notifications are enabled on this device.' : 'Enable push notifications so you don’t miss urgent dispatches.'}
            </Text>
            {!osGranted ? (
              <Button
                title="Enable push alerts"
                size="sm"
                variant="secondary"
                onPress={async () => {
                  const ok = await ensurePushPermission({ reason: 'settings' });
                  setOsGranted(ok);
                }}
              />
            ) : null}
          </View>
        </Card>

        <Card>
          {NOTIFICATION_PREF_OPTIONS.map((opt) => (
            <SwitchRow
              key={opt.key}
              label={opt.label}
              description={opt.description}
              value={prefs[opt.key] !== false}
              onValueChange={(v) => void togglePref(opt.key, v)}
              testID={`notif-pref-${opt.key}`}
            />
          ))}
        </Card>
      </View>
    </Screen>
  );
}

export function AppearanceScreen() {
  const [pref, setPref] = useThemePreference();
  const { space, scheme } = useTheme();
  return (
    <Screen testID="appearance-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <View style={{ gap: space.sm }}>
            <Text variant="h3">Theme</Text>
            <Text variant="bodySmall" tone="soft">
              Choose Dark mode for late-night IDF closet or vehicle dispatch work, or follow your phone&apos;s system setting.
            </Text>
            <SegmentedControl
              value={pref}
              onChange={(v) => setPref(v as ThemePreference)}
              options={[
                { value: 'system', label: 'System', testID: 'theme-system' },
                { value: 'light', label: 'Light', testID: 'theme-light' },
                { value: 'dark', label: 'Dark', testID: 'theme-dark' },
              ]}
            />
            <SwitchRow
              label="Enable Dark mode"
              description={`Active appearance: ${scheme === 'dark' ? 'Dark' : 'Light'}`}
              value={scheme === 'dark'}
              onValueChange={(enabled) => setPref(enabled ? 'dark' : 'light')}
              testID="appearance-dark-switch"
            />
          </View>
        </Card>
      </View>
    </Screen>
  );
}

export function SettingsOverviewScreen() {
  const [pref, setPref] = useThemePreference();
  const { scheme, space } = useTheme();
  const session = useSession();
  const router = useRouter();

  return (
    <Screen testID="settings-overview-screen">
      <View style={{ gap: space.md }}>
        <Section title="Display & theme">
          <Card>
            <View style={{ gap: space.xs }}>
              <SwitchRow
                label="Dark mode"
                description={pref === 'system' ? `Following System (${scheme})` : `Pinned to ${scheme}`}
                value={scheme === 'dark'}
                onValueChange={(enabled) => setPref(enabled ? 'dark' : 'light')}
                testID="settings-dark-switch"
              />
              <ListItem title="Detailed theme options" subtitle="System, Light, or Dark" chevron onPress={() => router.push(routes.appearance())} />
            </View>
          </Card>
        </Section>

        <Section title="Technician dispatch tools">
          <Card>
            <ListItem
              title="Toolkit & Compliance Locker"
              subtitle="Track test gear, ladders, W-9 & COI"
              chevron
              onPress={() => router.push(routes.accountToolkit())}
            />
            <ListItem
              title="Marketplace Readiness"
              subtitle="Check Field Nation, WorkMarket & Barrister requirements"
              chevron
              onPress={() => router.push(routes.launchpadReadiness())}
            />
            <ListItem
              title="Counter-Offer & Rate Card"
              subtitle="Set minimum hourly rates and copy buyer scripts"
              chevron
              onPress={() => router.push(routes.calculatorRateCard())}
            />
          </Card>
        </Section>

        <Section title="Account & support">
          <Card>
            {session.status === 'signedIn' ? (
              <>
                <ListItem title="Edit profile, skills & phone" chevron onPress={() => router.push(routes.profile())} />
                <ListItem title="Notification settings" chevron onPress={() => router.push(routes.notificationSettings())} />
              </>
            ) : null}
            <ListItem title={`Dispatch line (${SUPPORT_PHONE_DISPLAY})`} chevron onPress={() => router.push(routes.support())} />
          </Card>
        </Section>
      </View>
    </Screen>
  );
}

export function AboutScreen() {
  const { space } = useTheme();
  return (
    <Screen testID="about-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <KeyValueRow label="App version" value={`${APP_VERSION ?? '1.0.0'} (build ${APP_BUILD})`} />
          <KeyValueRow label="Dispatch line" value={SUPPORT_PHONE_DISPLAY} />
          <KeyValueRow label="Email" value={SUPPORT_EMAIL} />
        </Card>
        <Card>
          <ListItem title="Privacy policy" chevron onPress={() => void openExternal(SUPPORT_LEGAL_URLS.privacy)} />
          <ListItem title="Terms of service" chevron onPress={() => void openExternal(SUPPORT_LEGAL_URLS.terms)} />
          <ListItem title="Mobile help" chevron onPress={() => void openExternal(SUPPORT_LEGAL_URLS.help)} />
        </Card>
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Support & Direct Phone Dispatch */

export function SupportListScreen() {
  const session = useSession();
  const tickets = useMySupportTickets();
  const router = useRouter();
  const { space } = useTheme();

  return (
    <Screen testID="support-list-screen">
      <View style={{ gap: space.md }}>
        <Card>
          <View style={{ gap: space.sm }}>
            <Text variant="h2">Talk directly to Leta Dispatch</Text>
            <Text variant="bodySmall" tone="soft">
              Our 3-person ops team answers live — call, text, or email us directly about urgent 1099 contracts, payouts, or onboarding.
            </Text>
            <View style={styles.chipWrap}>
              <Button
                title={`Call ${SUPPORT_PHONE_DISPLAY}`}
                icon="phone"
                onPress={() => void callPhone(SUPPORT_PHONE_RAW)}
                testID="support-call-btn"
              />
              <Button
                title="Text / SMS"
                icon="message"
                variant="secondary"
                onPress={() => void textPhone(SUPPORT_PHONE_RAW, 'Hi Leta Dispatch, ')}
                testID="support-sms-btn"
              />
              <Button
                title="Email team"
                icon="mail"
                variant="secondary"
                onPress={() => void mailSupport('Leta mobile support inquiry')}
                testID="support-email-btn"
              />
            </View>
          </View>
        </Card>

        {session.status === 'signedIn' ? (
          <Section title="Your messages">
            <View style={{ gap: space.sm }}>
              <Button
                title="Send message in app"
                icon="plus"
                variant="secondary"
                onPress={() => router.push(routes.supportNew())}
                testID="support-new-btn"
              />
              {tickets.loading && !tickets.data.length ? (
                <Skeleton lines={3} />
              ) : tickets.data.length === 0 ? (
                <Text variant="bodySmall" tone="muted">
                  No open message threads. Call {SUPPORT_PHONE_DISPLAY} anytime or start a message thread above.
                </Text>
              ) : (
                tickets.data.map((t) => (
                  <Card key={t.id} onPress={() => router.push(routes.supportTicket(t.id))} testID={`ticket-${t.id}`}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <Text variant="h3" style={{ flex: 1 }}>
                        {t.subject}
                      </Text>
                      <Badge label={t.status} tone={t.status === 'resolved' ? 'success' : 'accent'} />
                    </View>
                    <Text variant="caption" tone="muted">
                      {t.category} · {relativeTime(t.updatedAt ?? t.createdAt)}
                    </Text>
                  </Card>
                ))
              )}
            </View>
          </Section>
        ) : null}
      </View>
    </Screen>
  );
}

export function SupportNewScreen() {
  const params = useLocalSearchParams<{ category?: string; jobId?: string }>();
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();

  const initCat = SUPPORT_CATEGORIES.some((c) => c.id === params.category) ? (params.category as SupportCategory) : 'other';
  const [category, setCategory] = useState<SupportCategory>(initCat);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (session.status !== 'signedIn') {
    return (
      <Screen testID="support-new-signed-out">
        <EmptyState
          icon="headset"
          title="Call or sign in"
          body={`Call dispatch at ${SUPPORT_PHONE_DISPLAY} anytime, or sign in to track your support message.`}
          action={{ label: `Call ${SUPPORT_PHONE_DISPLAY}`, onPress: () => void callPhone(SUPPORT_PHONE_RAW) }}
        />
      </Screen>
    );
  }

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      const id = await createSupportTicket({
        uid: session.uid,
        role: session.role || 'user',
        email: session.email,
        category,
        subject,
        body,
        jobId: typeof params.jobId === 'string' ? params.jobId : null,
      });
      showToast({ message: 'Message sent to Leta team', tone: 'success' });
      router.replace(routes.supportTicket(id));
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="support-new-screen">
      <View style={{ gap: space.md }}>
        {err ? <Callout tone="danger" body={err} /> : null}
        <Card>
          <View style={{ gap: space.md }}>
            <SelectField
              label="Topic"
              value={category}
              options={SUPPORT_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))}
              onChange={(v) => setCategory(v as SupportCategory)}
            />
            <TextField label="Subject" value={subject} onChangeText={setSubject} maxLength={200} placeholder="Brief summary" testID="support-subject" />
            <TextField label="Message" value={body} onChangeText={setBody} multiline maxLength={5000} placeholder="Include phone number if you want us to call back." testID="support-body" />
          </View>
        </Card>
        <FormFooter>
          <Button title="Send message" fullWidth loading={busy} onPress={() => void submit()} testID="support-submit" />
        </FormFooter>
      </View>
    </Screen>
  );
}

export function SupportDetailScreen() {
  const { ticketId } = useLocalSearchParams<{ ticketId: string }>();
  const id = Array.isArray(ticketId) ? ticketId[0] : ticketId;
  const session = useSession();
  const ticketState = useSupportTicket(id);
  const msgs = useSupportMessages(id);
  const { space } = useTheme();
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);

  if (ticketState.loading) {
    return (
      <Screen testID="support-detail-loading">
        <Skeleton lines={4} />
      </Screen>
    );
  }
  const t = ticketState.data;
  if (!t) {
    return (
      <Screen testID="support-detail-missing">
        <EmptyState icon="headset" title="Message thread not found" />
      </Screen>
    );
  }

  const send = async () => {
    if (session.status !== 'signedIn' || !reply.trim()) return;
    setBusy(true);
    try {
      await sendSupportReply({ ticketId: t.id, uid: session.uid, body: reply });
      setReply('');
    } catch (e) {
      showToast({ message: friendlyError(e), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="support-detail-screen">
      <View style={{ gap: space.md }}>
        <View style={{ gap: space.xs }}>
          <Badge label={t.status} tone={t.status === 'resolved' ? 'success' : 'accent'} />
          <Text variant="h1">{t.subject}</Text>
          <Text variant="caption" tone="muted">
            {t.category} · Opened {relativeTime(t.createdAt)}
          </Text>
        </View>

        <Card>
          <Text variant="body">{t.body}</Text>
        </Card>

        {msgs.data.map((m) => (
          <Card key={m.id}>
            <View style={{ gap: 4 }}>
              <Text variant="caption" tone={m.senderRole === 'staff' ? 'accent' : 'soft'}>
                {m.senderRole === 'staff' ? 'Leta Dispatch' : 'You'} · {relativeTime(m.createdAt)}
              </Text>
              <Text variant="bodySmall">{m.body}</Text>
            </View>
          </Card>
        ))}

        <Card>
          <View style={{ gap: space.sm }}>
            <TextField label="Reply" value={reply} onChangeText={setReply} multiline placeholder="Write a reply…" testID="support-reply-input" />
            <Button title="Send reply" loading={busy} onPress={() => void send()} testID="support-reply-send" />
          </View>
        </Card>

        <Button
          title={t.status === 'resolved' ? 'Reopen conversation' : 'Mark as resolved'}
          variant="ghost"
          onPress={() => void setSupportTicketStatus(t.id, t.status === 'resolved' ? 'open' : 'resolved')}
        />
      </View>
    </Screen>
  );
}

/* ------------------------------------------------------------------ Inbox */

export function InboxScreen() {
  const session = useSession();
  const list = useNotificationsList();
  const router = useRouter();
  const { space } = useTheme();

  if (session.status !== 'signedIn') {
    return (
      <Screen testID="inbox-signed-out">
        <EmptyState
          icon="inbox"
          title="Sign in for your inbox"
          body="See job alerts, application updates, and Leta dispatch replies here."
          action={{ label: 'Sign in', onPress: () => router.replace(routes.signIn('/inbox')) }}
        />
      </Screen>
    );
  }

  const unreadCount = list.data.filter((n) => !n.read).length;

  const openItem = async (item: (typeof list.data)[number]) => {
    if (!item.read) await markNotificationRead(session.uid, item.id, true).catch(() => undefined);
    if (item.route && item.route.startsWith('/')) {
      router.push(item.route as Href);
    } else if (item.jobId) {
      router.push(routes.job(item.jobId));
    } else if (item.applicationId) {
      router.push(session.role === 'customer' ? routes.applicant(item.applicationId) : routes.application(item.applicationId));
    } else if (item.supportTicketId) {
      router.push(routes.supportTicket(item.supportTicketId));
    } else if (item.url) {
      await openExternal(item.url);
    }
  };

  return (
    <Screen testID="inbox-screen">
      <View style={{ gap: space.md }}>
        {unreadCount > 0 ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text variant="bodySmall" tone="soft">
              {unreadCount} unread
            </Text>
            <Button
              title="Mark all read"
              size="sm"
              variant="ghost"
              onPress={() => void markAllNotificationsRead(session.uid, list.data)}
              testID="inbox-mark-all"
            />
          </View>
        ) : null}

        {list.loading && !list.data.length ? (
          <Skeleton lines={5} />
        ) : list.error && !list.data.length ? (
          <ErrorState message={friendlyError(list.error)} />
        ) : list.data.length === 0 ? (
          <EmptyState
            icon="inbox"
            title="You’re all caught up"
            body="Alerts for new 1099 gigs matching your profile and application updates land here."
            action={{ label: 'Browse 1099 gigs', onPress: () => router.replace(routes.jobs()) }}
          />
        ) : (
          list.data.map((n) => (
            <Card key={n.id} onPress={() => void openItem(n)} testID={`notif-${n.id}`}>
              <View style={{ gap: space.xs }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <Text variant="h3" style={{ flex: 1 }}>
                    {n.title || 'Update'}
                  </Text>
                  {!n.read ? <Badge label="New" tone="accent" /> : null}
                </View>
                {n.body ? (
                  <Text variant="bodySmall" tone="soft">
                    {n.body}
                  </Text>
                ) : null}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text variant="caption" tone="muted">
                    {relativeTime(n.createdAt)}
                  </Text>
                  <Button title="Delete" size="sm" variant="ghost" onPress={() => void deleteNotificationItem(session.uid, n.id)} />
                </View>
              </View>
            </Card>
          ))
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
});
