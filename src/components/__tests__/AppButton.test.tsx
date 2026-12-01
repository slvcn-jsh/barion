import { getAppButtonAccessibilityState, getAppButtonStyle } from '@/components/AppButton';
import { colors } from '@/theme/colors';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

function contrastRatio(foreground: string, background: string) {
  const channel = (value: string, offset: number) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
  const luminance = (value: string) => {
    const channels = [channel(value, 1), channel(value, 3), channel(value, 5)].map((component) => (
      component <= 0.03928 ? component / 12.92 : ((component + 0.055) / 1.055) ** 2.4
    ));
    return (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
  };

  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('AppButton accessibility', () => {
  it('exposes a named native button with disabled state', () => {
    expect(getAppButtonAccessibilityState(true)).toEqual({ disabled: true });
    expect(getAppButtonAccessibilityState(false)).toEqual({ disabled: false });
  });

  it('applies visible focus styling while focused and removes it on blur', () => {
    expect(getAppButtonStyle('primary', false, true, false)).toEqual(
      expect.arrayContaining([expect.objectContaining({ borderWidth: 2 })]),
    );

    expect(getAppButtonStyle('primary', false, false, false)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ borderWidth: 2 })]),
    );
  });

  it('keeps audited action text pairs above WCAG AA contrast', () => {
    expect(contrastRatio(colors.surface, colors.blueDark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.surface, colors.red)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.blueDark, colors.surface)).toBeGreaterThanOrEqual(4.5);
  });
});
