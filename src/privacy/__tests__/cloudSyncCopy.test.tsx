import { useEffect, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { cleanup, fireEvent, render } from '@testing-library/react-native';

import PrivacyScreen from '../../../app/privacy';
import SignInScreen from '../../../app/signin';

// Eagerly touch lazy React Native exports at module load so cold-cache runs
// do not spend the first test's 5000ms budget initializing RN internals.
void [KeyboardAvoidingView, Modal, Pressable, ScrollView, Switch, Text, TextInput, View];

const mockUseEffect = useEffect;
let mockSession: { user: { id: string; email: string } } | null = null;

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('@/components/BrandMark', () => ({
  BrandMark: () => null,
}));
jest.mock('@/components/ScreenState', () => ({
  ErrorState: () => null,
  LoadErrorNotice: () => null,
  LoadingState: () => null,
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn() },
  useFocusEffect: (callback: () => void | (() => void)) => {
    mockUseEffect(() => callback(), [callback]);
  },
}));
jest.mock('@/auth', () => ({
  createSupabaseAccessTokenProvider: () => async () => null,
  resetPassword: jest.fn(async () => undefined),
  signIn: jest.fn(async () => undefined),
  signUp: jest.fn(async () => ({ session: null })),
  useAuth: () => ({ session: mockSession, sessionReady: true, passwordRecovery: false }),
}));
jest.mock('@/auth/supabaseClient', () => ({
  getSupabaseClient: () => null,
}));
jest.mock('@/privacy/dataControls', () => ({
  clearLocalLearningData: jest.fn(async () => undefined),
}));
jest.mock('@/privacy/preferences', () => ({
  getCloudPreferences: jest.fn(async () => ({
    aiEnabled: false,
    nativeExtractionEnabled: false,
    cloudSyncEnabled: false,
    authorizedSubject: null,
  })),
  updateCloudPreferences: jest.fn(async () => ({
    aiEnabled: false,
    nativeExtractionEnabled: false,
    cloudSyncEnabled: false,
    authorizedSubject: null,
  })),
}));
jest.mock('@/ai/cloudReadiness', () => ({
  inspectCloudAiReadiness: jest.fn(async () => ({
    status: 'disabled',
    summary: 'Cloud AI is off.',
  })),
  probeCloudAiConnection: jest.fn(async () => ({
    authVerified: false,
    detail: 'Disabled',
  })),
}));

beforeEach(() => {
  mockSession = null;
});

afterEach(() => {
  cleanup();
});

describe('cloud sync UI copy consistency', () => {
  it('describes opt-in cloud sync and discloses snapshot upload contents in the consent dialog', async () => {
    mockSession = { user: { id: 'user-1', email: 'student@example.com' } };
    const screen = await render(<PrivacyScreen />);

    expect(
      await screen.findByText(/cloud sync stays off until you explicitly enable Cross-device cloud sync below/i),
    ).toBeTruthy();
    expect(
      screen.getByText(/uploads a checksummed portable backup snapshot \(up to 10 MB\).*barion_library_snapshots/i),
    ).toBeTruthy();
    expect(
      screen.queryByText(/Signing in does not create a private library or sync study progress/i),
    ).toBeNull();

    await fireEvent(screen.getByLabelText('Cross-device cloud sync'), 'valueChange', true);

    expect(await screen.findByText('Allow cross-device cloud sync?')).toBeTruthy();
    expect(
      screen.getByText(
        /extracted source text, study guides, FSRS review and activity history, tags, settings, saved Bari chat history, and a platform device label/i,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Original uploaded document files remain local/i)).toBeTruthy();
  });

  it('describes optional opt-in cloud sync accurately across SignIn modes and footer hint', async () => {
    const screen = await render(<SignInScreen />);

    expect(
      screen.getByText(/Signing in does not automatically enable synchronization; your local library stays on this device/i),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Signing in does not automatically enable cloud sync; cross-device sync stays off until you enable it in Privacy and data/i,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Signing in does not sync your library\./i)).toBeNull();
    expect(screen.queryByText(/Cross-device library sync is not available/i)).toBeNull();

    await fireEvent.press(screen.getByText('Create account'));

    expect(
      screen.getByText(
        /optional opt-in cross-device sync \(off by default in Privacy and data\)\. Signing in does not automatically enable synchronization/i,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Signing in does not sync your library\./i)).toBeNull();
    expect(screen.queryByText(/Cross-device library sync is not available/i)).toBeNull();
  });
});
