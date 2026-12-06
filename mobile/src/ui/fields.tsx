import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Switch, TextInput, View, type TextInputProps } from 'react-native';

import { dateToYmd, formatDate, ymdToDate } from '@/lib/format';
import { useTheme } from '@/theme';

import { Button } from './Button';
import { Icon } from './Icon';
import { Sheet } from './Sheet';
import { Text } from './Text';

function FieldLabel({ label, required }: { label: string; required?: boolean }) {
  return (
    <Text variant="label" tone="soft">
      {label}
      {required ? ' *' : ''}
    </Text>
  );
}

function FieldError({ error }: { error?: string | null }) {
  if (!error) return null;
  return (
    <Text variant="bodySmall" tone="danger" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {error}
    </Text>
  );
}

export interface TextFieldProps extends Omit<TextInputProps, 'value' | 'onChangeText'> {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  error?: string | null;
  helper?: string;
  required?: boolean;
  maxLength?: number;
  multiline?: boolean;
  counter?: boolean;
}

export function TextField({
  label,
  value,
  onChangeText,
  error,
  helper,
  required,
  maxLength,
  multiline,
  counter,
  style,
  ...rest
}: TextFieldProps) {
  const { colors, radius, type } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <FieldLabel label={label} required={required} />
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={helper}
        placeholderTextColor={colors.textMuted}
        {...rest}
        value={value}
        onChangeText={onChangeText}
        maxLength={maxLength}
        multiline={multiline}
        onFocus={(e) => {
          setFocused(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          rest.onBlur?.(e);
        }}
        style={[
          type.body,
          styles.input,
          multiline && styles.multiline,
          {
            color: colors.text,
            backgroundColor: colors.surface,
            borderColor: error ? colors.danger : focused ? colors.focus : colors.borderInput,
            borderRadius: radius.sm,
          },
          style,
        ]}
      />
      <View style={styles.helperRow}>
        <View style={styles.flex}>
          <FieldError error={error} />
          {helper && !error ? (
            <Text variant="bodySmall" tone="muted">
              {helper}
            </Text>
          ) : null}
        </View>
        {counter && maxLength ? (
          <Text variant="caption" tone="muted">{`${value.length}/${maxLength}`}</Text>
        ) : null}
      </View>
    </View>
  );
}

export interface SelectFieldProps<T> {
  label: string;
  value: T | null;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  error?: string | null;
  placeholder?: string;
  testID?: string;
}

export function SelectField<T>({ label, value, options, onChange, error, placeholder = 'Choose…', testID }: SelectFieldProps<T>) {
  const { colors, radius, space } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <View style={styles.field}>
      <FieldLabel label={label} />
      <Pressable
        testID={testID}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current?.label ?? 'not set'}`}
        style={[
          styles.input,
          styles.selectRow,
          { borderColor: error ? colors.danger : colors.borderInput, borderRadius: radius.sm, backgroundColor: colors.surface },
        ]}
      >
        <Text variant="body" tone={current ? 'default' : 'muted'} style={styles.flex}>
          {current?.label ?? placeholder}
        </Text>
        <Icon name="chevron-down" size={18} color={colors.textMuted} />
      </Pressable>
      <FieldError error={error} />
      <Sheet visible={open} onClose={() => setOpen(false)} title={label}>
        <View style={{ gap: space.xxs }}>
          {options.map((o, i) => {
            const selected = o.value === value;
            return (
              <Pressable
                key={`${String(o.value)}-${i}`}
                testID={testID ? `${testID}-option-${i}` : undefined}
                onPress={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                accessibilityRole="radio"
                accessibilityState={{ selected, checked: selected }}
                style={({ pressed }) => [
                  styles.option,
                  { borderRadius: radius.sm, backgroundColor: selected ? colors.accentSurface : pressed ? colors.surface3 : 'transparent' },
                ]}
              >
                <Text variant="body" style={styles.flex}>
                  {o.label}
                </Text>
                {selected ? <Icon name="check" size={18} color={colors.accentText} /> : null}
              </Pressable>
            );
          })}
        </View>
      </Sheet>
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  testID,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testID?: string;
}) {
  const { colors, radius } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={() => onChange(!checked)}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      style={styles.checkRow}
    >
      <View
        style={[
          styles.box,
          { borderRadius: radius.xs, borderColor: checked ? colors.accent : colors.borderInput, backgroundColor: checked ? colors.accent : colors.surface },
        ]}
      >
        {checked ? <Icon name="check" size={16} color={colors.onPrimary} /> : null}
      </View>
      <Text variant="body" style={styles.flex}>
        {label}
      </Text>
    </Pressable>
  );
}

export function RadioGroup<T>({
  label,
  value,
  options,
  onChange,
}: {
  label?: string;
  value: T | null;
  options: { value: T; label: string; description?: string; testID?: string }[];
  onChange: (v: T) => void;
}) {
  const { colors } = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.field}>
      {label ? <FieldLabel label={label} /> : null}
      {options.map((o, i) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={`${String(o.value)}-${i}`}
            testID={o.testID}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, selected }}
            accessibilityLabel={o.description ? `${o.label}, ${o.description}` : o.label}
            style={styles.checkRow}
          >
            <View style={[styles.radio, { borderColor: selected ? colors.accent : colors.borderInput }]}>
              {selected ? <View style={[styles.radioDot, { backgroundColor: colors.accent }]} /> : null}
            </View>
            <View style={styles.flex}>
              <Text variant="body">{o.label}</Text>
              {o.description ? (
                <Text variant="bodySmall" tone="soft">
                  {o.description}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SwitchRow({
  label,
  description,
  value,
  onValueChange,
  disabled,
  testID,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={() => !disabled && onValueChange(!value)}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: !!disabled }}
      accessibilityLabel={description ? `${label}, ${description}` : label}
      style={[styles.checkRow, disabled && { opacity: 0.5 }]}
    >
      <View style={styles.flex}>
        <Text variant="body">{label}</Text>
        {description ? (
          <Text variant="bodySmall" tone="soft">
            {description}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: colors.accent, false: colors.borderStrong }}
        thumbColor={colors.surface}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </Pressable>
  );
}

export function SegmentedControl<T>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; testID?: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { colors, radius } = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.segment, { backgroundColor: colors.surface2, borderRadius: radius.pill, borderColor: colors.border }]}
    >
      {options.map((o, i) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={`${String(o.value)}-${i}`}
            testID={o.testID}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={o.label}
            style={[styles.segmentItem, { borderRadius: radius.pill, backgroundColor: selected ? colors.surface : 'transparent' }]}
          >
            <Text variant="label" style={{ color: selected ? colors.accentText : colors.textSoft }} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export interface DateFieldProps {
  label: string;
  /** 'YYYY-MM-DD' or null */
  value: string | null;
  onChange: (v: string | null) => void;
  minimumDate?: Date;
  clearable?: boolean;
  testID?: string;
}

/** Date-only field. Values are local-noon based, so they never shift by timezone. */
export function DateField({ label, value, onChange, minimumDate, clearable, testID }: DateFieldProps) {
  const { colors, radius, scheme } = useTheme();
  const [iosOpen, setIosOpen] = useState(false);
  const current = ymdToDate(value) ?? null;
  const display = current ? formatDate(current, { withYear: true }) : 'Not set';
  const pick = (e: DateTimePickerEvent, d?: Date) => {
    if (e.type === 'set' && d) onChange(dateToYmd(d));
  };
  const open = () => {
    const base = current ?? ymdToDate(dateToYmd(new Date())) ?? new Date();
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({ value: base, mode: 'date', minimumDate, onChange: pick });
    } else {
      setIosOpen(true);
    }
  };
  return (
    <View style={styles.field}>
      <FieldLabel label={label} />
      <View style={styles.dateRow}>
        <Pressable
          testID={testID}
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${display}`}
          style={[styles.input, styles.selectRow, styles.flex, { borderColor: colors.borderInput, borderRadius: radius.sm, backgroundColor: colors.surface }]}
        >
          <Icon name="calendar" size={18} color={colors.textMuted} />
          <Text variant="body" tone={current ? 'default' : 'muted'} style={styles.flex}>
            {display}
          </Text>
        </Pressable>
        {clearable && value ? (
          <Button title="Clear" variant="ghost" size="sm" onPress={() => onChange(null)} accessibilityLabel={`Clear ${label}`} />
        ) : null}
      </View>
      {Platform.OS === 'ios' ? (
        <Sheet visible={iosOpen} onClose={() => setIosOpen(false)} title={label}>
          <DateTimePicker
            value={current ?? new Date()}
            mode="date"
            display="inline"
            themeVariant={scheme}
            minimumDate={minimumDate}
            onChange={(e, d) => {
              pick(e, d);
              setIosOpen(false);
            }}
          />
        </Sheet>
      ) : null}
    </View>
  );
}

export function TagInput({
  label,
  values,
  onChange,
  maxItems,
  maxLength,
}: {
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  maxItems: number;
  maxLength: number;
}) {
  const { colors, radius } = useTheme();
  const [draft, setDraft] = useState('');
  const full = values.length >= maxItems;
  const add = () => {
    const t = draft.trim().slice(0, maxLength);
    if (!t || full) return;
    if (values.some((v) => v.toLowerCase() === t.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...values, t]);
    setDraft('');
  };
  return (
    <View style={styles.field}>
      <FieldLabel label={label} />
      <View style={styles.tags}>
        {values.map((v) => (
          <View key={v} style={[styles.tag, { backgroundColor: colors.accentSurface, borderRadius: radius.pill, borderColor: colors.accentBorder }]}>
            <Text variant="label" tone="accent">
              {v}
            </Text>
            <Pressable
              onPress={() => onChange(values.filter((x) => x !== v))}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${v}`}
              hitSlop={12}
            >
              <Icon name="x" size={14} color={colors.accentText} />
            </Pressable>
          </View>
        ))}
      </View>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={add}
        onBlur={add}
        editable={!full}
        maxLength={maxLength}
        returnKeyType="done"
        accessibilityLabel={`Add to ${label}`}
        placeholder={full ? `Up to ${maxItems}` : 'Type and press enter'}
        placeholderTextColor={colors.textMuted}
        style={[styles.input, { color: colors.text, borderColor: colors.borderInput, borderRadius: radius.sm, backgroundColor: colors.surface }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  field: { gap: 6, alignSelf: 'stretch' },
  input: { minHeight: 48, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  multiline: { minHeight: 110, textAlignVertical: 'top' },
  helperRow: { flexDirection: 'row', gap: 8 },
  selectRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
  checkRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12 },
  box: { width: 24, height: 24, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 12, height: 12, borderRadius: 6 },
  segment: { flexDirection: 'row', padding: 4, borderWidth: 1 },
  segmentItem: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1 },
});
