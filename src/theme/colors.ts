import { Platform, type ViewStyle } from 'react-native';

export const colors = {
  canvas: '#f6f9fd',
  surface: '#ffffff',
  surfaceMuted: '#eef6ff',
  surfaceTeal: '#e8fbf8',
  ink: '#0f2d60',
  inkSoft: '#35547d',
  muted: '#64748b',
  slate: '#94a3b8',
  line: '#d8e4f2',
  lineStrong: '#bfd2e8',
  blue: '#3b82f6',
  blueDark: '#1d5fd1',
  teal: '#14b8a6',
  tealDark: '#0f766e',
  coral: '#e7655b',
  gold: '#f0aa3c',
  green: '#168467',
  indigo: '#3157c8',
  red: '#c43d4b',
  warningSurface: '#fff7e8',
  warningBorder: '#efd59f',
  warningText: '#854d0e',
  successSurface: '#eaf8f2',
  successBorder: '#b9e2d4',
  tealBorder: '#b8e7df',
  dangerSurface: '#fff0f1',
};

export const radii = {
  sm: 10,
  md: 16,
  lg: 24,
  pill: 999,
};

export const webFocusOutline: ViewStyle =
  Platform.OS === 'web'
    ? ({ outlineColor: colors.blueDark, outlineOffset: 2, outlineStyle: 'solid', outlineWidth: 2 } as ViewStyle)
    : {};

export const shadows: Record<'sm' | 'md' | 'lg', ViewStyle> = {
  sm: Platform.OS === 'web'
    ? ({ boxShadow: '0 1px 2px rgba(0, 0, 0, 0.05)' } as ViewStyle)
    : { elevation: 1, shadowColor: '#000', shadowOffset: { height: 1, width: 0 }, shadowOpacity: 0.05, shadowRadius: 2 },
  md: Platform.OS === 'web'
    ? ({ boxShadow: '0 4px 6px rgba(0, 0, 0, 0.1)' } as ViewStyle)
    : { elevation: 3, shadowColor: '#000', shadowOffset: { height: 4, width: 0 }, shadowOpacity: 0.1, shadowRadius: 6 },
  lg: Platform.OS === 'web'
    ? ({ boxShadow: '0 10px 15px rgba(0, 0, 0, 0.15)' } as ViewStyle)
    : { elevation: 6, shadowColor: '#000', shadowOffset: { height: 10, width: 0 }, shadowOpacity: 0.15, shadowRadius: 15 },
};

export const fonts = {
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semibold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
  extraBold: 'PlusJakartaSans_800ExtraBold',
};
