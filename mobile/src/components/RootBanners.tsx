/**
 * App-wide banners from config/mobile: maintenance (not dismissible) and soft update (dismissible for this
 * build). Rendered above the root Stack; when visible, the Stack below gets top inset 0 so headers don't
 * double-pad.
 */
import { useState, type ReactNode } from 'react';
import { Linking, View } from 'react-native';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { safeUrl } from '@leta/core';

import { APP_BUILD, DEFAULT_ANDROID_STORE_URL, useMobileConfig } from '@/lib/config';
import { kv } from '@/lib/storage';
import { useTheme } from '@/theme';
import { Button, Callout } from '@/ui';

const SOFT_UPDATE_DISMISSED_KEY = 'leta:softUpdateDismissedFor';

export function storeUrlFrom(url: string | undefined | null): string {
  const safe = url ? (safeUrl(url) as string | null) : null;
  return safe && safe.startsWith('https://') ? safe : DEFAULT_ANDROID_STORE_URL;
}

export async function openStore(url: string | undefined | null): Promise<void> {
  try {
    await Linking.openURL(storeUrlFrom(url));
  } catch {
    // Nothing else to do: the store isn't available on this device.
  }
}

export function RootBanners({ children }: { children: ReactNode }) {
  const { maintenance, updateAvailable, updateRequired, config } = useMobileConfig();
  const insets = useSafeAreaInsets();
  const { colors, space } = useTheme();
  const [dismissedFor, setDismissedFor] = useState(() => kv.getStringSync(SOFT_UPDATE_DISMISSED_KEY));
  const latest = String(config?.android?.latestBuild ?? '');
  const showUpdate = updateAvailable && !updateRequired && dismissedFor !== latest;
  const showMaintenance = maintenance.active;
  const visible = showUpdate || showMaintenance;

  if (!visible) return <>{children}</>;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ paddingTop: insets.top + space.xs, paddingHorizontal: space.sm, paddingBottom: space.xs, gap: space.xs }}>
        {showMaintenance ? (
          <Callout
            tone="warning"
            title="Leta is under maintenance"
            body={maintenance.message || 'Some things may not work for a little while. Saved items still work offline.'}
          />
        ) : null}
        {showUpdate ? (
          <Callout
            tone="info"
            body={`A new version of Leta is available (you have build ${APP_BUILD}).`}
            action={
              <View style={{ flexDirection: 'row', gap: space.xs }}>
                <Button title="Update" size="sm" onPress={() => void openStore(config?.android?.storeUrl)} testID="banner-update" />
                <Button
                  title="Not now"
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    kv.setStringSync(SOFT_UPDATE_DISMISSED_KEY, latest);
                    setDismissedFor(latest);
                  }}
                  testID="banner-update-dismiss"
                />
              </View>
            }
          />
        ) : null}
      </View>
      <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>{children}</SafeAreaInsetsContext.Provider>
    </View>
  );
}
