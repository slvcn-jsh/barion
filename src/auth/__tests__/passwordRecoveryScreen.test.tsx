import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import PasswordRecoveryScreen from '../../../app/auth/recovery';

const mockComplete = jest.fn();
const mockUpdate = jest.fn();
const mockReplace = jest.fn();
const mockFinish = jest.fn();
const mockInvalidate = jest.fn();
const mockInitialURL = jest.fn();
const recoveredSession = { access_token: 'verified-recovery-session', user: { id: 'recovery-user' } };
let mockURL: string | null = 'barion://auth/recovery?code=example';
let mockSession: typeof recoveredSession | null = recoveredSession;
let mockPasswordRecovery = false;
jest.mock('expo-linking', () => ({ useURL: () => mockURL, getInitialURL: () => mockInitialURL() }));
jest.mock('expo-router', () => ({ router: { replace: (...args: unknown[]) => mockReplace(...args) } }));
jest.mock('@/auth', () => ({
  completePasswordRecovery: (...args: unknown[]) => mockComplete(...args),
  updateRecoveredPassword: (...args: unknown[]) => mockUpdate(...args),
  invalidatePasswordRecovery: () => mockInvalidate(),
  getVerifiedPasswordRecoverySession: () => null,
  useAuth: () => ({ session: mockSession, sessionReady: true, passwordRecovery: mockPasswordRecovery, finishPasswordRecovery: mockFinish }),
}));
// Keep this route test focused on auth state; shared button/loading rendering has its own coverage.
jest.mock('@/components/AppButton', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { AppButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled}><Text>{label}</Text></Pressable> };
});
jest.mock('@/components/ScreenState', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { LoadingState: ({ label }: { label: string }) => <Text>{label}</Text> };
});
beforeEach(() => {
  jest.resetAllMocks(); mockURL = 'barion://auth/recovery?code=example'; mockSession = recoveredSession; mockPasswordRecovery = false;
  mockComplete.mockResolvedValue(recoveredSession); mockUpdate.mockResolvedValue(undefined);
});
it('verifies callback before showing fields and submits password for verified subject', async () => {
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByLabelText('New password')).toBeTruthy());
  await fireEvent.changeText(screen.getByLabelText('New password'), 'new-safe-password');
  await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'new-safe-password');
  await fireEvent.press(screen.getByRole('button', { name: 'Update password' }));
  await waitFor(() => expect(screen.getByText('Password updated')).toBeTruthy());
  expect(mockUpdate).toHaveBeenCalledWith('new-safe-password', 'recovery-user');
});
it('does not expose password update for expired link', async () => {
  mockComplete.mockRejectedValue(new Error('Recovery link expired.'));
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByText('Recovery link expired.')).toBeTruthy());
  expect(screen.queryByLabelText('New password')).toBeNull(); expect(mockUpdate).not.toHaveBeenCalled();
});
it('coalesces initial URL and live URL delivery before consuming a one-use code', async () => {
  mockURL = null; mockInitialURL.mockResolvedValue('barion://auth/recovery?code=example');
  let resolve!: (value: unknown) => void;
  mockComplete.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(mockComplete).toHaveBeenCalledTimes(1));
  mockURL = 'barion://auth/recovery?code=example';
  await screen.rerender(<PasswordRecoveryScreen />);
  expect(mockComplete).toHaveBeenCalledTimes(1);
  await act(async () => resolve(recoveredSession));
  expect(screen.getByLabelText('New password')).toBeTruthy();
});
it('revokes ready form when a different invalid recovery link arrives', async () => {
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByLabelText('New password')).toBeTruthy());
  mockURL = 'barion://auth/recovery#error_code=otp_expired';
  mockComplete.mockRejectedValueOnce(new Error('New link expired.'));
  await screen.rerender(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByText('New link expired.')).toBeTruthy());
  expect(screen.queryByLabelText('New password')).toBeNull(); expect(mockInvalidate).toHaveBeenCalled();
});
it.each(['logout', 'switch'])('revokes recovery form on account %s', async (change) => {
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByLabelText('New password')).toBeTruthy());
  mockSession = change === 'logout' ? null : { ...recoveredSession, user: { id: 'other-user' } };
  await screen.rerender(<PasswordRecoveryScreen />);
  expect(screen.queryByLabelText('New password')).toBeNull(); expect(mockUpdate).not.toHaveBeenCalled();
  expect(mockInvalidate).toHaveBeenCalled();
});

it('does not re-consume old callback when recovery flag falls on logout', async () => {
  mockPasswordRecovery = true;
  const screen = await render(<PasswordRecoveryScreen />);
  await waitFor(() => expect(screen.getByLabelText('New password')).toBeTruthy());
  mockPasswordRecovery = false; mockSession = null;
  await screen.rerender(<PasswordRecoveryScreen />);
  expect(screen.queryByLabelText('New password')).toBeNull();
  expect(mockComplete).toHaveBeenCalledTimes(1);
});
