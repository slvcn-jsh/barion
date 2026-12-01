/**
 * Supabase session helpers and gateway access-token provider.
 *
 * Gateway token contract (from docs/architecture/ai-gateway-authentication.md):
 *   1. Obtain current access token via getSession() (auto-refreshes when needed).
 *   2. On 401, force one refresh and retry once.
 *   3. If retry 401 or refresh fails, surface authentication_error; fall back to local generation.
 *   4. Refresh tokens never leave this module.
 */
import * as Linking from 'expo-linking';
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import type { GatewayAccessTokenProvider } from '@/ai/gatewayProvider';
import { createRecoveryAuthClient, getSupabaseClient } from '@/auth/supabaseClient';

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

export type AuthCredentials = { email: string; password: string };

/** Sign in with email + password. Returns session or throws. */
export async function signIn(credentials: AuthCredentials): Promise<Session> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Authentication not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  }
  invalidatePasswordRecovery();
  const { data, error } = await client.auth.signInWithPassword(credentials);
  if (error || !data.session) {
    throw new Error(error?.message ?? 'Sign-in failed.');
  }
  return data.session;
}

export type SignUpResult = {
  session: Session | null;
  user: User | null;
};

/** Sign up with email + password. Returns session and user or throws. */
export async function signUp(credentials: AuthCredentials): Promise<SignUpResult> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Authentication not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  }
  invalidatePasswordRecovery();
  const { data, error } = await client.auth.signUp(credentials);
  if (error) {
    throw new Error(error.message);
  }
  return { session: data.session ?? null, user: data.user ?? null };
}

/** Send a password reset email for the given address. */
export async function resetPassword(email: string): Promise<void> {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Authentication not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  }
  const { error } = await client.auth.resetPasswordForEmail(email.trim(), { redirectTo: Linking.createURL('auth/recovery') });
  if (error) {
    throw new Error(error.message);
  }
}


/** Sign out and clear persisted session. */
export async function signOut(): Promise<void> {
  const client = getSupabaseClient();
  if (!client) return; // No-op when auth not configured
  invalidatePasswordRecovery();
  const { error } = await client.auth.signOut();
  if (error) throw new Error(error.message);
}

/**
 * Restore a persisted session from secure storage.
 * Returns the session if one exists and is valid, otherwise null.
 * Safe to call on app launch before any UI renders.
 * Returns null when Supabase is not configured.
 */
export async function restoreSession(): Promise<Session | null> {
  const client = getSupabaseClient();
  if (!client) return null; // Auth not configured
  const { data, error } = await client.auth.getSession();
  if (error) throw new Error(error.message);
  return data.session ?? null;
}

/** Returns the current authenticated user, or null if signed out. */
export async function getCurrentUser(): Promise<User | null> {
  const client = getSupabaseClient();
  if (!client) return null; // Auth not configured
  const { data } = await client.auth.getUser();
  return data.user ?? null;
}

// ---------------------------------------------------------------------------
// Gateway access-token provider
// ---------------------------------------------------------------------------

/**
 * Creates a GatewayAccessTokenProvider backed by the live Supabase session.
 *
 * When forceRefresh=true the client is asked to refresh the session before
 * returning the token (used on 401 retry by gatewayProvider.ts).
 *
 * Returns null when no session is present or auth is not configured; the
 * gateway will omit the Authorization header and the request will fail with
 * 401, which is correct.
 */
export function createSupabaseAccessTokenProvider(): GatewayAccessTokenProvider {
  const client = getSupabaseClient();

  return async (forceRefresh = false): Promise<string | null> => {
    if (!client) return null; // Auth not configured

    if (forceRefresh) {
      const { data, error } = await client.auth.refreshSession();
      if (error || !data.session) return null;
      return data.session.access_token;
    }

    const { data } = await client.auth.getSession();
    return data.session?.access_token ?? null;
  };
}

// ---------------------------------------------------------------------------
// Auth state change listener
// ---------------------------------------------------------------------------

export type AuthStateListener = (session: Session | null, event: AuthChangeEvent) => void;

/**
 * Subscribe to auth state changes (sign-in, sign-out, token refresh).
 * Returns an unsubscribe function (no-op when auth not configured).
 */
export function onAuthStateChange(listener: AuthStateListener): () => void {
  const client = getSupabaseClient();
  if (!client) {
    // Auth not configured - return no-op unsubscribe
    return () => undefined;
  }
  const { data } = client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || (verifiedRecovery && session?.user.id !== verifiedRecovery.user.id)) {
      invalidatePasswordRecovery();
    }
    if (event === 'PASSWORD_RECOVERY' && session && manualRecoveryExchanges === 0) {
      if (!recoveryCallback) invalidatePasswordRecovery();
      verifiedRecovery = session;
      recoveryVerifiedAt = Date.now();
    }
    listener(session, event);
  });
  return () => data.subscription.unsubscribe();
}

const RECOVERY_WINDOW_MS = 10 * 60_000;
let verifiedRecovery: Session | null = null;
let recoveryVerifiedAt = 0;
let recoveryRevision = 0;
let recoveryCallback: { url: string; revision: number; promise: Promise<Session> } | null = null;
let recoveryTail: Promise<unknown> = Promise.resolve();
let manualRecoveryExchanges = 0;

export function invalidatePasswordRecovery(): void {
  verifiedRecovery = null;
  recoveryVerifiedAt = 0;
  recoveryCallback = null;
  recoveryRevision += 1;
}

export function getVerifiedPasswordRecoverySession(): Session | null {
  if (verifiedRecovery && Date.now() - recoveryVerifiedAt >= RECOVERY_WINDOW_MS) invalidatePasswordRecovery();
  return verifiedRecovery;
}

/** Coalesce duplicate callback delivery. Tokens and one-use codes remain private and bounded to one callback. */
export function completePasswordRecovery(url: string): Promise<Session> {
  getVerifiedPasswordRecoverySession();
  if (recoveryCallback?.url === url && recoveryCallback.revision === recoveryRevision) return recoveryCallback.promise;
  invalidatePasswordRecovery();
  const revision = recoveryRevision;
  const promise = recoveryTail.catch(() => undefined).then(async () => {
    if (revision !== recoveryRevision) throw new Error('Recovery link changed. Open the latest recovery email.');
    const client = getSupabaseClient();
    if (!client) throw new Error('Authentication is not configured.');
    const parsed = new URL(url);
    const params = new URLSearchParams(parsed.search);
    new URLSearchParams(parsed.hash.slice(1)).forEach((value, key) => params.set(key, value));
    if (params.get('error') || params.get('error_code')) {
      throw new Error('This recovery link is invalid or expired. Request a new link.');
    }
    const code = params.get('code');
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    let result;
    manualRecoveryExchanges += 1;
    try {
      result = code
        ? await client.auth.exchangeCodeForSession(code)
        : accessToken && refreshToken && params.get('type') === 'recovery'
          ? await client.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
          : null;
    } finally { manualRecoveryExchanges -= 1; }
    if (revision !== recoveryRevision || !result || result.error || !result.data.session?.user?.id) {
      throw new Error('This recovery link is invalid or expired. Request a new link on this device.');
    }
    verifiedRecovery = result.data.session;
    recoveryVerifiedAt = Date.now();
    return result.data.session;
  });
  recoveryCallback = { url, revision, promise };
  recoveryTail = promise;
  return promise;
}

export async function updateRecoveredPassword(password: string, expectedSubject: string): Promise<void> {
  if (password.length < 8) throw new Error('Choose a password with at least 8 characters.');
  const recovery = getVerifiedPasswordRecoverySession();
  const revision = recoveryRevision;
  const client = getSupabaseClient();
  if (!client || !recovery || recovery.user.id !== expectedSubject) {
    throw new Error('Verify a new recovery link before updating your password.');
  }
  const current = await client.auth.getSession();
  if (current.error || current.data.session?.user.id !== expectedSubject || recoveryRevision !== revision) {
    invalidatePasswordRecovery();
    throw new Error('Your account session changed. Request a new password recovery link.');
  }
  const pinned = createRecoveryAuthClient();
  if (!pinned) throw new Error('Authentication is not configured.');
  // A concurrent account switch cannot change which account this private client updates.
  const bound = await pinned.auth.setSession({ access_token: recovery.access_token, refresh_token: recovery.refresh_token });
  if (bound.error || bound.data.session?.user.id !== expectedSubject || recoveryRevision !== revision) {
    invalidatePasswordRecovery();
    throw new Error('Your recovery session changed or expired. Request a new link.');
  }
  const latest = await client.auth.getSession();
  if (latest.error || latest.data.session?.user.id !== expectedSubject || recoveryRevision !== revision) {
    invalidatePasswordRecovery();
    throw new Error('Your account session changed. Request a new password recovery link.');
  }
  const { error } = await pinned.auth.updateUser({ password });
  if (error) throw new Error(error.message);
  invalidatePasswordRecovery();
}
