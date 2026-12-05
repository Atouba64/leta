import { type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme, type Palette } from '@/theme';

import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { Text } from './Text';

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export function toneColors(colors: Palette, tone: Tone): { fg: string; bg: string; border: string } {
  switch (tone) {
    case 'accent':
      return { fg: colors.accentText, bg: colors.accentSurface, border: colors.accentBorder };
    case 'success':
      return { fg: colors.success, bg: colors.successSurface, border: colors.successBorder };
    case 'warning':
      return { fg: colors.warning, bg: colors.warningSurface, border: colors.warningBorder };
    case 'danger':
      return { fg: colors.danger, bg: colors.dangerSurface, border: colors.dangerBorder };
    case 'info':
      return { fg: colors.info, bg: colors.infoSurface, border: colors.infoBorder };
    default:
      return { fg: colors.textSoft, bg: colors.surface2, border: colors.border };
  }
}

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const { colors, radius } = useTheme();
  const c = toneColors(colors, tone);
  return (
    <View style={[styles.badge, { backgroundColor: c.bg, borderColor: c.border, borderRadius: radius.pill }]}>
      <Text variant="caption" style={{ color: c.fg }} maxFontSizeMultiplier={1.5}>
        {label}
      </Text>
    </View>
  );
}

export function Chip({
  label,
  selected = false,
  onPress,
  count,
  testID,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  count?: number;
  testID?: string;
}) {
  const { colors, radius } = useTheme();
  const text = count != null ? `${label} (${count})` : label;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityState={{ selected }}
      accessibilityLabel={text}
      hitSlop={6}
      style={({ pressed }) => [
        styles.chip,
        {
          borderRadius: radius.pill,
          backgroundColor: selected ? colors.accentSurfaceStrong : pressed ? colors.surface3 : colors.surface,
          borderColor: selected ? colors.accent : colors.borderInput,
        },
      ]}
    >
      {selected ? <Icon name="check" size={14} color={colors.accentText} /> : null}
      <Text variant="label" style={{ color: selected ? colors.accentText : colors.text }} maxFontSizeMultiplier={1.5}>
        {text}
      </Text>
    </Pressable>
  );
}

export function EmptyState({
  icon = 'inbox',
  title,
  body,
  action,
}: {
  icon?: IconName;
  title: string;
  body?: string;
  action?: { label: string; onPress: () => void; testID?: string };
}) {
  const { colors, space } = useTheme();
  return (
    <View style={[styles.center, { padding: space.xl, gap: space.sm }]}>
      <Icon name={icon} size={36} color={colors.textMuted} />
      <Text variant="h3" style={styles.centerText}>
        {title}
      </Text>
      {body ? (
        <Text variant="body" tone="soft" style={styles.centerText}>
          {body}
        </Text>
      ) : null}
      {action ? <Button title={action.label} onPress={action.onPress} testID={action.testID} variant="secondary" /> : null}
    </View>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  const { colors, space } = useTheme();
  return (
    <View style={[styles.center, { padding: space.xl, gap: space.sm }]} accessibilityRole="alert">
      <Icon name="alert" size={36} color={colors.danger} />
      <Text variant="h3" style={styles.centerText}>
        {title}
      </Text>
      <Text variant="body" tone="soft" style={styles.centerText}>
        {message}
      </Text>
      {onRetry ? <Button title="Try again" icon="refresh" onPress={onRetry} variant="secondary" /> : null}
    </View>
  );
}

export function Skeleton({ lines = 3, height = 14 }: { lines?: number; height?: number }) {
  const { colors, radius, space } = useTheme();
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading" style={{ gap: space.xs }}>
      {Array.from({ length: Math.max(1, lines) }, (_, i) => (
        <View
          key={i}
          style={{
            height,
            borderRadius: radius.xs,
            backgroundColor: colors.surface3,
            width: i === lines - 1 && lines > 1 ? '60%' : '100%',
          }}
        />
      ))}
    </View>
  );
}

const CALLOUT_ICONS: Record<Tone, IconName> = {
  neutral: 'info',
  accent: 'info',
  info: 'info',
  success: 'check-circle',
  warning: 'alert',
  danger: 'alert',
};

export function Callout({
  tone,
  title,
  body,
  action,
}: {
  tone: Tone;
  title?: string;
  body: ReactNode;
  action?: { label: string; onPress: () => void; testID?: string } | ReactNode;
}) {
  const { colors, radius, space } = useTheme();
  const c = toneColors(colors, tone);
  const isActionObj = !!action && typeof action === 'object' && 'label' in (action as object) && 'onPress' in (action as object);
  const a = action as { label: string; onPress: () => void; testID?: string };
  return (
    <View
      accessibilityRole={tone === 'danger' || tone === 'warning' ? 'alert' : undefined}
      style={[styles.callout, { backgroundColor: c.bg, borderColor: c.border, borderRadius: radius.md, padding: space.sm, gap: space.xs }]}
    >
      <View style={styles.row}>
        <Icon name={CALLOUT_ICONS[tone]} size={18} color={c.fg} />
        <View style={[styles.flex, { gap: 2 }]}>
          {title ? (
            <Text variant="label" style={{ color: c.fg }}>
              {title}
            </Text>
          ) : null}
          {typeof body === 'string' ? <Text variant="bodySmall">{body}</Text> : body}
        </View>
      </View>
      {action ? (
        isActionObj ? (
          <Button title={a.label} onPress={a.onPress} testID={a.testID} size="sm" variant="secondary" />
        ) : (
          (action as ReactNode)
        )
      ) : null}
    </View>
  );
}

export function ProgressBar({ value, accessibilityLabel }: { value: number; accessibilityLabel: string }) {
  const { colors, radius } = useTheme();
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      style={[styles.track, { backgroundColor: colors.surface3, borderRadius: radius.pill }]}
    >
      <View style={{ width: `${v * 100}%`, height: '100%', backgroundColor: colors.accent, borderRadius: radius.pill }} />
    </View>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  const { colors, space } = useTheme();
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${current + 1} of ${steps.length}: ${steps[current] ?? ''}`}
      style={{ gap: space.xs }}
    >
      <View style={[styles.row, { gap: 4 }]}>
        {steps.map((s, i) => (
          <View
            key={s + i}
            style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= current ? colors.accent : colors.surface3 }}
          />
        ))}
      </View>
      <Text variant="caption" tone="soft">
        {`Step ${current + 1} of ${steps.length} · ${steps[current] ?? ''}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  badge: { borderWidth: 1, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
  chip: { minHeight: 36, borderWidth: 1, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 4 },
  center: { alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  callout: { borderWidth: 1 },
  track: { height: 8, overflow: 'hidden', alignSelf: 'stretch' },
});
