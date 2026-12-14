import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleProp, StyleSheet, Text, ViewStyle } from 'react-native';

import { colors, fonts, radii, webFocusOutline } from '@/theme/colors';

type Props = {
  label: string;
  accessibilityLabel?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  variant?: 'primary' | 'secondary' | 'inverse' | 'quiet' | 'danger';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  onPress: () => void;
};

export function getAppButtonAccessibilityState(disabled: boolean) {
  return { disabled };
}

export function getAppButtonStyle(
  variant: NonNullable<Props['variant']>,
  disabled: boolean,
  focused: boolean,
  pressed: boolean,
  style?: StyleProp<ViewStyle>,
  hovered = false,
) {
  return [
    styles.base,
    styles[variant],
    disabled && styles.disabled,
    hovered && !disabled && !pressed && (variant === 'primary' || variant === 'danger' ? styles.hoveredDark : styles.hoveredLight),
    focused && !disabled && (variant === 'primary' || variant === 'danger' ? styles.focusedOnDark : styles.focusedOnLight),
    pressed && !disabled && styles.pressed,
    style,
  ];
}

export function AppButton({
  label,
  accessibilityLabel,
  icon,
  variant = 'primary',
  disabled = false,
  style,
  onPress,
}: Props) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      accessibilityState={getAppButtonAccessibilityState(disabled)}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
      style={({ pressed }) => getAppButtonStyle(variant, disabled, focused, pressed, style, hovered)}
    >
      {icon ? (
        <Ionicons
          name={icon}
          size={18}
          color={
            variant === 'primary' || variant === 'danger'
              ? colors.surface
              : variant === 'inverse'
                ? colors.ink
                : colors.ink
          }
        />
      ) : null}
      <Text
        style={[
          styles.label,
          (variant === 'primary' || variant === 'danger') && styles.labelOnDark,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    borderRadius: radii.sm,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    maxWidth: '100%',
    minHeight: 48,
    paddingHorizontal: 18,
  },
  danger: {
    backgroundColor: colors.red,
  },
  disabled: {
    opacity: 0.5,
  },
  focusedOnDark: {
    borderColor: colors.surface,
    borderWidth: 2,
    ...webFocusOutline,
  },
  focusedOnLight: {
    borderColor: colors.blueDark,
    borderWidth: 2,
    ...webFocusOutline,
  },
  hoveredDark: {
    opacity: 0.9,
  },
  hoveredLight: {
    backgroundColor: colors.line,
  },
  label: {
    color: colors.ink,
    flexShrink: 1,
    fontFamily: fonts.bold,
    fontSize: 15,
  },
  labelOnDark: {
    color: colors.surface,
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.99 }],
  },
  primary: {
    backgroundColor: colors.blueDark,
  },
  inverse: {
    backgroundColor: colors.surface,
  },
  quiet: {
    backgroundColor: 'transparent',
  },
  secondary: {
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.lineStrong,
    borderWidth: 1,
  },
});
