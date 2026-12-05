import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme';

import { toneColors, type Tone } from './feedback';
import { Text } from './Text';

export interface ToastOptions {
  message: string;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  action?: { label: string; onPress: () => void };
}

type ToastListener = (t: (ToastOptions & { id: number }) | null) => void;
let listener: ToastListener | null = null;
let seq = 0;
const TOAST_MS = 4000;

/** Shows a toast (one at a time, 4 s). Announced to screen readers. */
export function showToast(opts: ToastOptions): void {
  AccessibilityInfo.announceForAccessibility(opts.message);
  listener?.({ ...opts, id: ++seq });
}

/** Mounted once by the root layout. Sits above the tab bar and the safe area. */
export function ToastHost() {
  const [toast, setToast] = useState<(ToastOptions & { id: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { colors, radius, space, elevation } = useTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    listener = (t) => {
      if (timer.current) clearTimeout(timer.current);
      setToast(t);
      if (t) timer.current = setTimeout(() => setToast(null), TOAST_MS);
    };
    return () => {
      listener = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (!toast) return null;
  const c = toneColors(colors, (toast.tone ?? 'neutral') as Tone);
  return (
    <View pointerEvents="box-none" style={[styles.host, { bottom: insets.bottom + 72 }]}>
      <View
        accessibilityLiveRegion="polite"
        accessibilityRole={toast.tone === 'danger' ? 'alert' : undefined}
        style={[
          styles.toast,
          elevation.md,
          { backgroundColor: colors.surface, borderColor: c.border, borderRadius: radius.md, padding: space.sm },
        ]}
      >
        <View style={[styles.bar, { backgroundColor: c.fg }]} />
        <Text variant="bodySmall" style={styles.flex}>
          {toast.message}
        </Text>
        {toast.action ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={toast.action.label}
            hitSlop={10}
            onPress={() => {
              toast.action?.onPress();
              setToast(null);
            }}
            style={styles.action}
          >
            <Text variant="label" tone="accent">
              {toast.action.label}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

/** Native confirm dialog. Resolves true when confirmed. */
export function confirm({ title, message, confirmLabel = 'OK', cancelLabel = 'Cancel', destructive }: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 12, right: 12, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, maxWidth: 640, alignSelf: 'stretch' },
  bar: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  flex: { flex: 1 },
  action: { minHeight: 40, justifyContent: 'center', paddingHorizontal: 6 },
});
