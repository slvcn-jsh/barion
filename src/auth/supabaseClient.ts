/**
 * Singleton Supabase client.
 *
 * Storage adapter:
 *   - Native (iOS/Android): expo-secure-store (encrypted keychain)
 *   - Web: window.localStorage (standard Supabase JS default)
 *
 * Never import this file server-side; it references browser/native storage APIs.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  || '';

// Account features are optional. Callers present setup guidance when the client is absent.

/**
 * SecureStore adapter for @supabase/supabase-js on native platforms.
 * Keys are sanitised because SecureStore rejects certain characters.
 */
const secureStoreAdapter = {
  getItem: (key: string): string | null | Promise<string | null> =>
    SecureStore.getItemAsync(sanitiseKey(key)),
  setItem: (key: string, value: string): void | Promise<void> =>
    SecureStore.setItemAsync(sanitiseKey(key), value),
  removeItem: (key: string): void | Promise<void> =>
    SecureStore.deleteItemAsync(sanitiseKey(key)),
};

function sanitiseKey(key: string) {
  // SecureStore accepts [A-Za-z0-9._-]; replace anything else with '_'
  return key.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 255);
}

let _client: SupabaseClient | null = null;
let _clientAttempted = false;

/**
 * Returns the Supabase client if configured, otherwise null.
 * Safe to call even when EXPO_PUBLIC_SUPABASE_* vars are missing.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (_clientAttempted) return _client;
  _clientAttempted = true;

  // Supabase not configured - auth features disabled
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return null;
  }

  try {
    const url = new URL(SUPABASE_URL);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
        || url.username || url.password || url.search || url.hash) return null;
  } catch { return null; }

  _client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      storage: Platform.OS === 'web' ? undefined : secureStoreAdapter,
      autoRefreshToken: true,
      persistSession: true,
      // Recovery route owns its one-use callback; avoid exchanging the same code twice.
      detectSessionInUrl: Platform.OS === 'web'
        && !(typeof window !== 'undefined' && window.location?.pathname.endsWith('/auth/recovery')),
    },
  });

  return _client;
}

/** Isolated memory-only auth state pins a recovery update to its verified tokens. */
export function createRecoveryAuthClient(): SupabaseClient | null {
  if (!getSupabaseClient()) return null;
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      storageKey: 'barion-password-recovery',
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
