/**
 * Root layout (scaffold-owned). Provider order is frozen:
 *   GestureHandlerRootView > SafeAreaProvider > ThemeProvider > NetworkProvider > SessionProvider >
 *   MobileConfigProvider > StoresProvider > JobsFeedProvider
 */
import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider as NavThemeProvider, usePathname, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { RootBanners } from '@/components/RootBanners';
import { JobsFeedProvider } from '@/data/jobsFeed';
import { StoresProvider } from '@/data/stores';
import { NotificationsBridge } from '@/features/notifications/public';
import { MobileConfigProvider, useMobileConfig } from '@/lib/config';
import { initCrash, setCrashUser } from '@/lib/crash';
import { NetworkProvider } from '@/lib/net';
import { routes } from '@/lib/routes';
import { SessionProvider, useSession } from '@/lib/session';
import { ThemeProvider, useTheme } from '@/theme';
import { ToastHost } from '@/ui';

export const SPLASH_MAX_MS = 2_500;

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
initCrash();

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider>
          <NetworkProvider>
            <SessionProvider>
              <MobileConfigProvider>
                <StoresProvider>
                  <JobsFeedProvider>
                    <RootNavigator />
                  </JobsFeedProvider>
                </StoresProvider>
              </MobileConfigProvider>
            </SessionProvider>
          </NetworkProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function RootNavigator() {
  const theme = useTheme();
  const session = useSession();
  const { updateRequired } = useMobileConfig();
  const pathname = usePathname();
  const router = useRouter();
  const [fontsLoaded, fontError] = useFonts({ ...Feather.font, ...MaterialCommunityIcons.font });
  const [timedOut, setTimedOut] = useState(false);

  // Splash: until icon fonts are ready and the session has settled, at most SPLASH_MAX_MS.
  useEffect(() => {
    const t = setTimeout(() => setTimedOut(true), SPLASH_MAX_MS);
    return () => clearTimeout(t);
  }, []);
  const ready = timedOut || ((fontsLoaded || !!fontError) && session.status !== 'loading');
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  const uid = session.status === 'signedIn' ? session.uid : null;
  useEffect(() => {
    if (uid) setCrashUser(uid);
  }, [uid]);

  // Forced update wins over any deep link.
  useEffect(() => {
    if (updateRequired && pathname !== '/update-required') router.replace(routes.updateRequired());
  }, [updateRequired, pathname, router]);

  const navTheme = useMemo(() => {
    const base = theme.scheme === 'dark' ? DarkTheme : DefaultTheme;
    const c = theme.colors;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: c.accent,
        background: c.bg,
        card: c.surface,
        text: c.text,
        border: c.border,
        notification: c.dangerSolid,
      },
    };
  }, [theme]);

  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />
      <RootBanners>
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: theme.colors.surface },
            headerTintColor: theme.colors.text,
            headerTitleStyle: { fontFamily: theme.type.h3.fontFamily, fontSize: theme.type.h3.fontSize },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: theme.colors.bg },
            headerBackButtonDisplayMode: 'minimal',
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="(auth)" options={{ headerShown: false }} />
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="inbox" options={{ title: 'Inbox' }} />
          <Stack.Screen name="delete-account" options={{ title: 'Delete account', presentation: 'modal' }} />
          <Stack.Screen name="update-required" options={{ headerShown: false, gestureEnabled: false }} />
          <Stack.Screen name="+not-found" options={{ title: 'Not found' }} />
        </Stack>
      </RootBanners>
      <NotificationsBridge />
      <ToastHost />
    </NavThemeProvider>
  );
}
