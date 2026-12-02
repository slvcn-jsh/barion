const mockCreateClient = jest.fn((..._args: unknown[]) => ({ auth: {} }));
jest.mock('@supabase/supabase-js', () => ({ createClient: (...args: unknown[]) => mockCreateClient(...args) }));
jest.mock('react-native', () => ({ Platform: { OS: 'web' } }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
const original = {
  url: process.env.EXPO_PUBLIC_SUPABASE_URL,
  publishable: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  anon: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
};
afterEach(() => {
  for (const [key, value] of Object.entries({ EXPO_PUBLIC_SUPABASE_URL: original.url, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: original.publishable, EXPO_PUBLIC_SUPABASE_ANON_KEY: original.anon })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  jest.resetModules(); jest.clearAllMocks();
});
function client() {
  let result: unknown;
  jest.isolateModules(() => {
    const supabaseClient = jest.requireActual('@/auth/supabaseClient') as typeof import('@/auth/supabaseClient');
    result = supabaseClient.getSupabaseClient();
  });
  return result;
}
it('accepts template publishable key while preserving legacy anon key compatibility', () => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://project.supabase.co';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-client-key';
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'legacy-public-client-key';
  expect(client()).not.toBeNull();
  expect(mockCreateClient).toHaveBeenLastCalledWith('https://project.supabase.co', 'public-client-key', expect.any(Object));
  delete process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  expect(client()).not.toBeNull();
  expect(mockCreateClient).toHaveBeenLastCalledWith('https://project.supabase.co', 'legacy-public-client-key', expect.any(Object));
});
it('leaves optional account features disabled for invalid routing configuration', () => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'invalid-url';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-client-key';
  expect(client()).toBeNull(); expect(mockCreateClient).not.toHaveBeenCalled();
});

it('rejects plaintext remote authentication endpoints while allowing local development', () => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://auth.example.com';
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'public-client-key';
  expect(client()).toBeNull(); expect(mockCreateClient).not.toHaveBeenCalled();
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
  expect(client()).not.toBeNull();
  expect(mockCreateClient).toHaveBeenCalledWith('http://127.0.0.1:54321', 'public-client-key', expect.any(Object));
});
