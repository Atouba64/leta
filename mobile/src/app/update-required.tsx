import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { openStore } from '@/components/RootBanners';
import { APP_BUILD, APP_VERSION, useMobileConfig } from '@/lib/config';
import { useTheme } from '@/theme';
import { Button, Icon, Text } from '@/ui';

export default function UpdateRequired() {
  const { config } = useMobileConfig();
  const { colors, space } = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} testID="update-required">
      <View style={{ flex: 1, justifyContent: 'center', padding: space.lg, gap: space.sm, maxWidth: 560, alignSelf: 'center' }}>
        <Icon name="refresh" size={40} color={colors.accent} />
        <Text variant="h1">Update Leta to keep going</Text>
        <Text tone="soft">
          This version is no longer supported. Update from the store to keep finding and tracking work. Your saved
          items stay on your account.
        </Text>
        <Button
          title="Update Leta"
          icon="external"
          fullWidth
          onPress={() => void openStore(config?.android?.storeUrl)}
          testID="update-required-store"
        />
        <Text variant="caption" tone="muted">
          You have version {APP_VERSION ?? '—'} (build {APP_BUILD}).
        </Text>
      </View>
    </SafeAreaView>
  );
}
