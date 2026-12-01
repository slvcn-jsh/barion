jest.mock('expo-linking', () => ({ createURL: (path: string) => `barion://${path}` }));
/**
 * Unit tests for src/auth/sessionProvider.ts
 * Supabase client singleton mocked; native modules mocked for Jest.
 */

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

const mockSession = {
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
  user: { id: 'user-1', email: 'user@example.com' },
};

const mockPinnedSetSession = jest.fn();
const mockSetSession = jest.fn();
const mockExchangeCode = jest.fn();
const mockUpdateUser = jest.fn();
const mockGetSession = jest.fn();
const mockGetUser = jest.fn();
const mockSignIn = jest.fn();
const mockSignUp = jest.fn();
const mockResetPassword = jest.fn();
const mockSignOut = jest.fn();
const mockRefreshSession = jest.fn();
const mockOnAuthStateChange = jest.fn((_callback: (event: string, session: unknown) => void) => ({
  data: { subscription: { unsubscribe: jest.fn() } },
}));

const mockSupabaseClient = {
  auth: {
    getSession: mockGetSession,
    setSession: mockSetSession,
    exchangeCodeForSession: mockExchangeCode,
    updateUser: jest.fn(),
    getUser: mockGetUser,
    signInWithPassword: mockSignIn,
    signUp: mockSignUp,
    resetPasswordForEmail: mockResetPassword,
    signOut: mockSignOut,
    refreshSession: mockRefreshSession,
    onAuthStateChange: mockOnAuthStateChange,
  },
};

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => mockSupabaseClient,
}));

// Mock supabaseClient to return configured client for these tests
jest.mock('@/auth/supabaseClient', () => ({
  getSupabaseClient: () => mockSupabaseClient,
  createRecoveryAuthClient: () => ({ auth: { setSession: mockPinnedSetSession, updateUser: mockUpdateUser } }),
}));

import {
  completePasswordRecovery,
  invalidatePasswordRecovery,
  getVerifiedPasswordRecoverySession,
  updateRecoveredPassword,
  createSupabaseAccessTokenProvider,
  getCurrentUser,
  onAuthStateChange,
  resetPassword,
  restoreSession,
  signIn,
  signOut,
  signUp,
} from '@/auth/sessionProvider';

beforeEach(() => { jest.clearAllMocks(); invalidatePasswordRecovery(); });


describe('restoreSession', () => {
  it('returns session when one exists', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: mockSession } });
    expect(await restoreSession()).toBe(mockSession);
  });

  it('returns null when no session', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: null } });
    expect(await restoreSession()).toBeNull();
  });
});

describe('signIn', () => {
  it('returns session on success', async () => {
    mockSignIn.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
    const result = await signIn({ email: 'user@example.com', password: 'secret' });
    expect(result).toBe(mockSession);
    expect(mockSignIn).toHaveBeenCalledWith({ email: 'user@example.com', password: 'secret' });
  });

  it('throws when Supabase returns error', async () => {
    mockSignIn.mockResolvedValueOnce({ data: { session: null }, error: { message: 'Invalid credentials' } });
    await expect(signIn({ email: 'bad@example.com', password: 'wrong' })).rejects.toThrow('Invalid credentials');
  });

  it('throws generic when session missing without error object', async () => {
    mockSignIn.mockResolvedValueOnce({ data: { session: null }, error: null });
    await expect(signIn({ email: 'x@x.com', password: 'y' })).rejects.toThrow('Sign-in failed.');
  });
});

describe('signUp', () => {
  it('returns session and user on success', async () => {
    mockSignUp.mockResolvedValueOnce({
      data: { session: mockSession, user: mockSession.user },
      error: null,
    });
    const result = await signUp({ email: 'new@example.com', password: 'secretpassword' });
    expect(result.session).toBe(mockSession);
    expect(result.user).toBe(mockSession.user);
    expect(mockSignUp).toHaveBeenCalledWith({ email: 'new@example.com', password: 'secretpassword' });
  });

  it('handles sign-up with email confirmation required (no session returned)', async () => {
    mockSignUp.mockResolvedValueOnce({
      data: { session: null, user: mockSession.user },
      error: null,
    });
    const result = await signUp({ email: 'new@example.com', password: 'secretpassword' });
    expect(result.session).toBeNull();
    expect(result.user).toBe(mockSession.user);
  });

  it('throws error when signUp fails', async () => {
    mockSignUp.mockResolvedValueOnce({
      data: { session: null, user: null },
      error: { message: 'User already registered' },
    });
    await expect(signUp({ email: 'existing@example.com', password: 'pass' })).rejects.toThrow(
      'User already registered'
    );
  });
});

describe('resetPassword', () => {
  it('calls resetPasswordForEmail with trimmed email', async () => {
    mockResetPassword.mockResolvedValueOnce({ data: {}, error: null });
    await resetPassword('  user@example.com  ');
    expect(mockResetPassword).toHaveBeenCalledWith('user@example.com', { redirectTo: 'barion://auth/recovery' });
  });

  it('throws error when resetPassword fails', async () => {
    mockResetPassword.mockResolvedValueOnce({
      data: {},
      error: { message: 'Rate limit exceeded' },
    });
    await expect(resetPassword('user@example.com')).rejects.toThrow('Rate limit exceeded');
  });
});

describe('signOut', () => {
  it('calls supabase signOut', async () => {
    mockSignOut.mockResolvedValueOnce({});
    await signOut();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});

describe('getCurrentUser', () => {
  it('returns user when present', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: mockSession.user } });
    expect(await getCurrentUser()).toBe(mockSession.user);
  });

  it('returns null when no user', async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: null } });
    expect(await getCurrentUser()).toBeNull();
  });
});

describe('createSupabaseAccessTokenProvider', () => {
  it('returns token from session when forceRefresh=false', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: mockSession } });
    expect(await createSupabaseAccessTokenProvider()(false)).toBe('test-access-token');
    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it('returns null when no session and forceRefresh=false', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: null } });
    expect(await createSupabaseAccessTokenProvider()(false)).toBeNull();
  });

  it('force-refreshes and returns new token when forceRefresh=true', async () => {
    mockRefreshSession.mockResolvedValueOnce({
      data: { session: { ...mockSession, access_token: 'refreshed-token' } },
      error: null,
    });
    expect(await createSupabaseAccessTokenProvider()(true)).toBe('refreshed-token');
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it('returns null when force-refresh fails', async () => {
    mockRefreshSession.mockResolvedValueOnce({ data: { session: null }, error: { message: 'Failed' } });
    expect(await createSupabaseAccessTokenProvider()(true)).toBeNull();
  });

  it('defaults forceRefresh to false', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: mockSession } });
    await createSupabaseAccessTokenProvider()();
    expect(mockGetSession).toHaveBeenCalledTimes(1);
    expect(mockRefreshSession).not.toHaveBeenCalled();
  });
});

describe('onAuthStateChange', () => {
  it('calls listener and returns working unsubscribe', () => {
    const listener = jest.fn();
    const fakeUnsub = jest.fn();
    (mockOnAuthStateChange as jest.Mock).mockImplementationOnce((cb: (e: string, s: unknown) => void) => {
      cb('SIGNED_IN', mockSession);
      return { data: { subscription: { unsubscribe: fakeUnsub } } };
    });
    const unsub = onAuthStateChange(listener);
    expect(listener).toHaveBeenCalledWith(mockSession, 'SIGNED_IN');
    unsub();
    expect(fakeUnsub).toHaveBeenCalledTimes(1);
  });

  it('passes null session on sign-out', () => {
    const listener = jest.fn();
    (mockOnAuthStateChange as jest.Mock).mockImplementationOnce((cb: (e: string, s: unknown) => void) => {
      cb('SIGNED_OUT', null);
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    onAuthStateChange(listener);
    expect(listener).toHaveBeenCalledWith(null, 'SIGNED_OUT');
  });
});

describe('password recovery callback', () => {
  it('establishes native recovery session before allowing password update', async () => {
    mockSetSession.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
    expect(await completePasswordRecovery('barion://auth/recovery#type=recovery&access_token=access&refresh_token=refresh')).toBe(mockSession);
    expect(mockSetSession).toHaveBeenCalledWith({ access_token: 'access', refresh_token: 'refresh' });
    mockUpdateUser.mockResolvedValueOnce({ data: {}, error: null });
    mockGetSession.mockResolvedValue({ data: { session: mockSession }, error: null });
    mockPinnedSetSession.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
    await updateRecoveredPassword('new-safe-password', mockSession.user.id);
    expect(mockUpdateUser).toHaveBeenCalledWith({ password: 'new-safe-password' });
  });
  it('exchanges a PKCE code and rejects invalid provider recovery responses', async () => {
    mockExchangeCode.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
    expect(await completePasswordRecovery('https://app.example/auth/recovery?code=example-code')).toBe(mockSession);
    expect(mockExchangeCode).toHaveBeenCalledWith('example-code');
    await expect(completePasswordRecovery('barion://auth/recovery#error_code=otp_expired')).rejects.toThrow('expired');
    await expect(completePasswordRecovery('barion://auth/recovery')).rejects.toThrow('expired');
    expect(mockSetSession).not.toHaveBeenCalled();
  });
  it('does not submit mismatched callback types or short passwords', async () => {
    await expect(completePasswordRecovery('barion://auth/recovery#type=signup&access_token=x&refresh_token=y')).rejects.toThrow();
    await expect(updateRecoveredPassword('short', mockSession.user.id)).rejects.toThrow('8 characters');
    expect(mockSetSession).not.toHaveBeenCalled(); expect(mockUpdateUser).not.toHaveBeenCalled();
  });
  it('reports storage and sign-out errors to caller', async () => {
    mockGetSession.mockResolvedValueOnce({ data: { session: null }, error: { message: 'Storage unavailable' } });
    await expect(restoreSession()).rejects.toThrow('Storage unavailable');
    mockSignOut.mockResolvedValueOnce({ error: { message: 'Sign-out unavailable' } });
    await expect(signOut()).rejects.toThrow('Sign-out unavailable');
  });
});

it('coalesces duplicate callback delivery and refuses account switch before password update', async () => {
  let resolve!: (value: unknown) => void;
  mockExchangeCode.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const first = completePasswordRecovery('barion://auth/recovery?code=one-use');
  const second = completePasswordRecovery('barion://auth/recovery?code=one-use');
  expect(first).toBe(second);
  await Promise.resolve(); await Promise.resolve();
  resolve({ data: { session: mockSession }, error: null });
  await Promise.all([first, second]);
  expect(mockExchangeCode).toHaveBeenCalledTimes(1);
  mockGetSession.mockResolvedValueOnce({ data: { session: { ...mockSession, user: { id: 'other-user' } } }, error: null });
  await expect(updateRecoveredPassword('valid-new-password', mockSession.user.id)).rejects.toThrow('session changed');
  expect(mockPinnedSetSession).not.toHaveBeenCalled(); expect(mockUpdateUser).not.toHaveBeenCalled();
});

it('invalidates recovery grant after a different invalid link or logout', async () => {
  mockExchangeCode.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
  await completePasswordRecovery('barion://auth/recovery?code=good');
  await expect(completePasswordRecovery('barion://auth/recovery#error_code=otp_expired')).rejects.toThrow('expired');
  await expect(updateRecoveredPassword('valid-new-password', mockSession.user.id)).rejects.toThrow('Verify a new');
  expect(mockUpdateUser).not.toHaveBeenCalled();
});

it('pins the password update to verified recovery tokens through isolated auth state', async () => {
  mockExchangeCode.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
  await completePasswordRecovery('barion://auth/recovery?code=pinned');
  mockGetSession.mockResolvedValue({ data: { session: mockSession }, error: null });
  mockPinnedSetSession.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
  mockUpdateUser.mockResolvedValueOnce({ data: { user: mockSession.user }, error: null });
  await updateRecoveredPassword('valid-new-password', mockSession.user.id);
  expect(mockPinnedSetSession).toHaveBeenCalledWith({ access_token: mockSession.access_token, refresh_token: mockSession.refresh_token });
  expect(mockSupabaseClient.auth.updateUser).not.toHaveBeenCalled();
});

it('rejects an account switch during recovery-client binding before sending password update', async () => {
  mockExchangeCode.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
  await completePasswordRecovery('barion://auth/recovery?code=switch-during-binding');
  mockGetSession.mockResolvedValueOnce({ data: { session: mockSession }, error: null })
    .mockResolvedValueOnce({ data: { session: { ...mockSession, user: { id: 'switched-user' } } }, error: null });
  mockPinnedSetSession.mockResolvedValueOnce({ data: { session: mockSession }, error: null });
  await expect(updateRecoveredPassword('valid-new-password', mockSession.user.id)).rejects.toThrow('session changed');
  expect(mockUpdateUser).not.toHaveBeenCalled();
});

it('does not resurrect invalidated grant from late SDK recovery event during manual exchange', async () => {
  let authEvent!: (event: string, session: unknown) => void;
  mockOnAuthStateChange.mockImplementationOnce((callback) => {
    authEvent = callback;
    return { data: { subscription: { unsubscribe: jest.fn() } } };
  });
  onAuthStateChange(jest.fn());
  let resolve!: (value: unknown) => void;
  mockExchangeCode.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const first = completePasswordRecovery('barion://auth/recovery?code=delayed-a');
  const firstFailure = expect(first).rejects.toThrow('expired');
  await Promise.resolve(); await Promise.resolve();
  const second = completePasswordRecovery('barion://auth/recovery#error_code=expired-b');
  const secondFailure = expect(second).rejects.toThrow('expired');
  authEvent('PASSWORD_RECOVERY', mockSession);
  expect(getVerifiedPasswordRecoverySession()).toBeNull();
  resolve({ data: { session: mockSession }, error: null });
  await Promise.all([firstFailure, secondFailure]);
  expect(getVerifiedPasswordRecoverySession()).toBeNull();
  await expect(updateRecoveredPassword('valid-new-password', mockSession.user.id)).rejects.toThrow('Verify a new');
  expect(mockUpdateUser).not.toHaveBeenCalled();
});
