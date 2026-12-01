import { render, fireEvent } from '@testing-library/react-native';
import { BariMascot } from '@/components/BariMascot';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/hooks/useScreenActivity', () => ({ useReducedMotion: () => true, useScreenActivity: () => true }));

describe('BariMascot rendering', () => {
  it.each(['idle', 'thinking', 'explaining', 'happy'] as const)('renders %s expression through React', async (expression) => {
    const screen = await render(<BariMascot expression={expression} />);
    expect(screen.getByLabelText(`Bari Mascot (${expression})`)).toBeTruthy();
  });
  it('keeps interaction when animation is disabled', async () => {
    const onPress = jest.fn();
    const screen = await render(<BariMascot animated={false} interactive onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
