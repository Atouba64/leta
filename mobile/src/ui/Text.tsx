import { Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { useTheme, type Palette, type TypeVariant } from '@/theme';

export type TextTone = 'default' | 'soft' | 'muted' | 'accent' | 'success' | 'warning' | 'danger' | 'inverse';

export interface TextProps extends RNTextProps {
  variant?: TypeVariant;
  tone?: TextTone;
}

export function toneColor(colors: Palette, tone: TextTone): string {
  switch (tone) {
    case 'soft':
      return colors.textSoft;
    case 'muted':
      return colors.textMuted;
    case 'accent':
      return colors.accentText;
    case 'success':
      return colors.success;
    case 'warning':
      return colors.warning;
    case 'danger':
      return colors.danger;
    case 'inverse':
      return colors.textInverse;
    default:
      return colors.text;
  }
}

export function Text({ variant = 'body', tone = 'default', style, ...rest }: TextProps) {
  const t = useTheme();
  const isHeading = variant === 'display' || variant === 'h1' || variant === 'h2' || variant === 'h3';
  return (
    <RNText
      accessibilityRole={isHeading ? 'header' : rest.accessibilityRole}
      {...rest}
      style={[t.type[variant], { color: toneColor(t.colors, tone) }, style]}
    />
  );
}
