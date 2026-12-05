/**
 * Entry redirect (ARCHITECTURE.md §5): update required → /update-required; signed out or technician → /jobs;
 * client → /client; no role and no profile → /complete-profile; unsupported role → /unsupported.
 */
import { Redirect } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';

import { useMobileConfig } from '@/lib/config';
import { routes } from '@/lib/routes';
import { roleHome, useSession } from '@/lib/session';
import { useTheme } from '@/theme';

export default function Index() {
  const session = useSession();
  const { updateRequired } = useMobileConfig();
  const { colors } = useTheme();

  if (updateRequired) return <Redirect href={routes.updateRequired()} />;
  if (session.status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="Loading" />
      </View>
    );
  }
  if (session.status === 'signedOut') return <Redirect href={routes.jobs()} />;
  if (!session.role) {
    if (session.profileStatus === 'missing') return <Redirect href={routes.completeProfile()} />;
    // Profile couldn't load (offline / timeout): the public feed still works; gated tabs show a retry.
    return <Redirect href={routes.jobs()} />;
  }
  if (!session.supported) return <Redirect href={routes.unsupported()} />;
  return <Redirect href={roleHome(session.role)} />;
}
