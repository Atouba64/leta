/**
 * Account-level notices shown at the top of signed-in screens: suspended account, unverified email, and an
 * incomplete technician profile. Renders nothing for guests or when nothing applies.
 */
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { friendlyError } from '@/lib/errors';
import { reloadUser, sendVerification } from '@/lib/firebase/auth';
import { routes } from '@/lib/routes';
import { refreshSession, useSession } from '@/lib/session';
import { useTheme } from '@/theme';
import { Button, Callout, showToast } from '@/ui';

export type AccountNoticeKind = 'suspended' | 'verifyEmail' | 'profile';
export const RESEND_COOLDOWN_MS = 60_000;

const ALL: AccountNoticeKind[] = ['suspended', 'verifyEmail', 'profile'];

export function AccountNotices({ show = ALL }: { show?: AccountNoticeKind[] }) {
  const session = useSession();
  const router = useRouter();
  const { space } = useTheme();
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (cooldownUntil <= now) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(1000, cooldownUntil - now));
    return () => clearTimeout(t);
  }, [cooldownUntil, now]);

  if (session.status !== 'signedIn') return null;

  const notices: React.ReactNode[] = [];

  if (show.includes('suspended') && session.suspended) {
    notices.push(
      <Callout
        key="suspended"
        tone="danger"
        title="Account paused"
        body="Your account is paused, so applying and posting are turned off."
        action={{
          label: 'Contact support',
          onPress: () => router.push(routes.supportNew({ category: 'account' })),
          testID: 'notice-suspended-support',
        }}
      />
    );
  }

  if (show.includes('verifyEmail') && !session.emailVerified && session.email) {
    const cooling = cooldownUntil > now;
    const secondsLeft = Math.ceil((cooldownUntil - now) / 1000);
    notices.push(
      <Callout
        key="verifyEmail"
        tone="warning"
        title="Confirm your email"
        body={`Confirm your email — we sent a link to ${session.email}.`}
        action={
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
            <Button
              title={cooling ? `Resend in ${secondsLeft}s` : 'Resend link'}
              size="sm"
              variant="secondary"
              disabled={cooling}
              testID="notice-verify-resend"
              onPress={async () => {
                try {
                  await sendVerification();
                  const until = Date.now() + RESEND_COOLDOWN_MS;
                  setCooldownUntil(until);
                  setNow(Date.now());
                  showToast({ message: `Sent. Check ${session.email}.`, tone: 'success' });
                } catch (e) {
                  showToast({ message: friendlyError(e, { context: 'auth' }), tone: 'danger' });
                }
              }}
            />
            <Button
              title="I’ve confirmed"
              size="sm"
              variant="ghost"
              loading={checking}
              testID="notice-verify-done"
              onPress={async () => {
                setChecking(true);
                try {
                  const user = await reloadUser();
                  await refreshSession();
                  if (!user?.emailVerified) showToast({ message: 'Not confirmed yet. Open the link in the email first.' });
                } catch (e) {
                  showToast({ message: friendlyError(e), tone: 'danger' });
                } finally {
                  setChecking(false);
                }
              }}
            />
          </View>
        }
      />
    );
  }

  if (
    show.includes('profile') &&
    session.role === 'field_tech' &&
    session.profileStatus === 'ready' &&
    (!session.profile?.skills?.length || !session.profile?.state)
  ) {
    notices.push(
      <Callout
        key="profile"
        tone="info"
        body="Get better job matches: add your skills and home state."
        action={{ label: 'Update profile', onPress: () => router.push(routes.profile()), testID: 'notice-profile' }}
      />
    );
  }

  if (!notices.length) return null;
  return (
    <View style={{ gap: space.xs }} testID="account-notices">
      {notices}
    </View>
  );
}
