import { type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useNetwork } from '@/lib/net';
import { useTheme } from '@/theme';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

const MAX_CONTENT_WIDTH = 720;

export interface ScreenProps {
  children: ReactNode;
  scroll?: boolean;
  padded?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  footer?: ReactNode;
  testID?: string;
}

/** Screen container: themed background, offline banner, optional scroll + pull-to-refresh, sticky footer. */
export function Screen({ children, scroll = true, padded = true, refreshing, onRefresh, footer, testID }: ScreenProps) {
  const { colors, space } = useTheme();
  const pad = padded ? { padding: space.md } : null;
  const inner = <View style={[styles.content, pad]}>{children}</View>;
  return (
    <SafeAreaView edges={['left', 'right']} style={[styles.flex, { backgroundColor: colors.bg }]} testID={testID}>
      <OfflineBanner />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {scroll ? (
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.grow}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              onRefresh ? (
                <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />
              ) : undefined
            }
          >
            {inner}
          </ScrollView>
        ) : (
          <View style={styles.flex}>{inner}</View>
        )}
        {footer ? (
          <View style={[styles.footer, { borderTopColor: colors.border, backgroundColor: colors.surface, padding: space.sm }]}>
            {footer}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function OfflineBanner() {
  const { isConnected } = useNetwork();
  const { colors, space } = useTheme();
  if (isConnected) return null;
  return (
    <View
      accessibilityRole="alert"
      style={[styles.banner, { backgroundColor: colors.warningSurface, borderColor: colors.warningBorder, padding: space.xs }]}
    >
      <Icon name="wifi-off" size={16} color={colors.warning} />
      <Text variant="bodySmall" tone="warning">
        You’re offline
      </Text>
    </View>
  );
}

export interface CardProps {
  children: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  testID?: string;
}

export function Card({ children, onPress, accessibilityLabel, testID }: CardProps) {
  const { colors, radius, space, elevation } = useTheme();
  const style = [
    styles.card,
    elevation.xs,
    { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.md, padding: space.md },
  ];
  if (!onPress) {
    return (
      <View style={style} testID={testID} accessibilityLabel={accessibilityLabel}>
        {children}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [style, pressed && { backgroundColor: colors.surface3 }]}
    >
      {children}
    </Pressable>
  );
}

export function Section({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) {
  const { space } = useTheme();
  return (
    <View style={{ marginBottom: space.xl, gap: space.xs }}>
      {title ? (
        <Text variant="label" tone="soft" accessibilityRole="header">
          {title.toUpperCase()}
        </Text>
      ) : null}
      {children}
      {footer ? (
        typeof footer === 'string' ? (
          <Text variant="bodySmall" tone="muted">
            {footer}
          </Text>
        ) : (
          footer
        )
      ) : null}
    </View>
  );
}

export function Divider() {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border, alignSelf: 'stretch' }} />;
}

export interface ListItemProps {
  title: string;
  subtitle?: string;
  left?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  chevron?: boolean;
  testID?: string;
}

export function ListItem({ title, subtitle, left, right, onPress, chevron, testID }: ListItemProps) {
  const { colors, space } = useTheme();
  const body = (
    <>
      {left ? <View style={{ marginRight: space.sm }}>{left}</View> : null}
      <View style={styles.flex}>
        <Text variant="body">{title}</Text>
        {subtitle ? (
          <Text variant="bodySmall" tone="soft">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ? <View style={{ marginLeft: space.sm }}>{right}</View> : null}
      {chevron ? <Icon name="chevron-right" size={20} color={colors.textMuted} /> : null}
    </>
  );
  const style = [styles.listItem, { paddingHorizontal: space.md, backgroundColor: colors.surface }];
  if (!onPress) {
    return (
      <View style={style} testID={testID}>
        {body}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      style={({ pressed }) => [style, pressed && { backgroundColor: colors.surface3 }]}
    >
      {body}
    </Pressable>
  );
}

export function KeyValueRow({ label, value }: { label: string; value: ReactNode }) {
  const { space } = useTheme();
  return (
    <View style={[styles.kv, { paddingVertical: space.xs }]} accessible>
      <Text variant="bodySmall" tone="soft" style={styles.flex}>
        {label}
      </Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text variant="body" style={styles.kvValue}>
          {value}
        </Text>
      ) : (
        value
      )}
    </View>
  );
}

export function FormFooter({ children }: { children: ReactNode }) {
  const { space } = useTheme();
  return <View style={{ gap: space.xs, marginTop: space.lg }}>{children}</View>;
}

export function Avatar({ name, size = 44 }: { name: string | null | undefined; size?: number }) {
  const { colors } = useTheme();
  const initials =
    (name ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || '?';
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colors.accentSurfaceStrong,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text variant="label" tone="accent">
        {initials}
      </Text>
    </View>
  );
}

export function StatTile({
  label,
  value,
  onPress,
  testID,
}: {
  label: string;
  value: string | number;
  onPress?: () => void;
  testID?: string;
}) {
  const { colors, radius, space } = useTheme();
  const content = (
    <>
      <Text variant="h2" style={{ fontVariant: ['tabular-nums'] }}>
        {String(value)}
      </Text>
      <Text variant="bodySmall" tone="soft">
        {label}
      </Text>
    </>
  );
  const style = [
    styles.tile,
    { backgroundColor: colors.surface, borderColor: colors.border, borderRadius: radius.md, padding: space.sm },
  ];
  if (!onPress) {
    return (
      <View style={style} testID={testID} accessible accessibilityLabel={`${label}: ${value}`}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      style={({ pressed }) => [style, pressed && { backgroundColor: colors.surface3 }]}
    >
      {content}
    </Pressable>
  );
}

export type { IconName };

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flexGrow: 1 },
  content: { width: '100%', maxWidth: MAX_CONTENT_WIDTH, alignSelf: 'center' },
  footer: { borderTopWidth: StyleSheet.hairlineWidth },
  banner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderBottomWidth: 1 },
  card: { borderWidth: 1 },
  listItem: { minHeight: 56, flexDirection: 'row', alignItems: 'center', paddingVertical: 10 },
  kv: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  kvValue: { flexShrink: 1, textAlign: 'right' },
  tile: { borderWidth: 1, minHeight: 72, flex: 1, minWidth: 120 },
});
