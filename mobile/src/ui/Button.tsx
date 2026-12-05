import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';

import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export interface ButtonProps {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  disabled = false,
  fullWidth = false,
  accessibilityLabel,
  testID,
}: ButtonProps) {
  const { colors, radius } = useTheme();
  const inactive = disabled || loading;
  const palette = {
    primary: { bg: colors.primary, fg: colors.onPrimary, border: colors.primary, pressed: colors.primaryActive },
    secondary: { bg: colors.surface, fg: colors.accentText, border: colors.borderInput, pressed: colors.surface3 },
    ghost: { bg: 'transparent', fg: colors.accentText, border: 'transparent', pressed: colors.surface3 },
    danger: { bg: colors.dangerSolid, fg: colors.onPrimary, border: colors.dangerSolid, pressed: colors.dangerSolidHover },
  }[variant];
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: inactive, busy: loading }}
      hitSlop={size === 'sm' ? 6 : 0}
      style={({ pressed }) => [
        styles.base,
        size === 'sm' ? styles.sm : styles.md,
        {
          backgroundColor: pressed && !inactive ? palette.pressed : palette.bg,
          borderColor: palette.border,
          borderRadius: radius.pill,
          opacity: inactive && !loading ? 0.5 : 1,
          alignSelf: fullWidth ? 'stretch' : 'flex-start',
        },
      ]}
    >
      <View style={styles.row}>
        {loading ? (
          <ActivityIndicator size="small" color={palette.fg} />
        ) : icon ? (
          <Icon name={icon} size={size === 'sm' ? 16 : 18} color={palette.fg} />
        ) : null}
        <Text variant={size === 'sm' ? 'label' : 'body'} style={[styles.label, { color: palette.fg }]} numberOfLines={2}>
          {title}
        </Text>
      </View>
    </Pressable>
  );
}

export interface IconButtonProps {
  icon: IconName;
  onPress: () => void;
  accessibilityLabel: string;
  badge?: number;
  testID?: string;
}

export function IconButton({ icon, onPress, accessibilityLabel, badge, testID }: IconButtonProps) {
  const { colors } = useTheme();
  const count = badge && badge > 0 ? (badge > 99 ? '99+' : String(badge)) : null;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={count ? `${accessibilityLabel}, ${count} unread` : accessibilityLabel}
      style={({ pressed }) => [styles.iconBtn, pressed && { backgroundColor: colors.surface3 }]}
    >
      <Icon name={icon} size={22} color={colors.text} />
      {count ? (
        <View style={[styles.badge, { backgroundColor: colors.dangerSolid }]}>
          <Text variant="caption" style={[styles.badgeText, { color: colors.onPrimary }]} maxFontSizeMultiplier={1.5}>
            {count}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  md: { minHeight: 48, paddingHorizontal: 20, paddingVertical: 10 },
  sm: { minHeight: 36, paddingHorizontal: 14, paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  label: { fontFamily: 'PlusJakartaSans-SemiBold', textAlign: 'center' },
  iconBtn: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: 6,
    right: 4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontSize: 11, lineHeight: 14 },
});
