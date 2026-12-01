import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { completePasswordRecovery, getVerifiedPasswordRecoverySession, invalidatePasswordRecovery, updateRecoveredPassword, useAuth } from '@/auth';
import { AppButton } from '@/components/AppButton';
import { LoadingState } from '@/components/ScreenState';
import { colors, fonts } from '@/theme/colors';

export default function PasswordRecoveryScreen() {
  const url = Linking.useURL();
  const { session, sessionReady, passwordRecovery, finishPasswordRecovery } = useAuth();
  const [verified, setVerified] = useState<{ subject: string; callback: string | null } | null>(null);
  const [callback, setCallback] = useState<string | null>(null);
  const [callbackResolved, setCallbackResolved] = useState(false);
  const initialURL = useRef<Promise<string | null> | null>(null);
  const verificationVersion = useRef(0);
  const lastCallback = useRef<string | null | undefined>(undefined);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const savedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);

  // Resolve initial and live links into one value before consuming a one-use code.
  useEffect(() => {
    let active = true;
    if (url) { setCallback(url); setCallbackResolved(true); return; }
    initialURL.current ??= Linking.getInitialURL();
    void initialURL.current.then((initial) => {
      if (active) { setCallback(initial); setCallbackResolved(true); }
    }).catch(() => { if (active) { setCallback(null); setCallbackResolved(true); } });
    return () => { active = false; };
  }, [url]);

  useEffect(() => {
    if (!callbackResolved || (savedRef.current && lastCallback.current === callback)) return;
    // A falling recovery flag means completion or logout, never a fresh link to consume.
    if (lastCallback.current === callback && !passwordRecovery) return;
    const changedLink = lastCallback.current !== undefined && lastCallback.current !== callback;
    if (changedLink) invalidatePasswordRecovery();
    lastCallback.current = callback;
    const version = ++verificationVersion.current;
    let active = true;
    savedRef.current = false;
    setVerified(null); setPassword(''); setConfirmation(''); setSaved(false); setError(null); setChecking(true);
    void (async () => {
      try {
        const eventSession = !changedLink && passwordRecovery ? getVerifiedPasswordRecoverySession() : null;
        const recovered = eventSession || (callback ? await completePasswordRecovery(callback) : null);
        if (!recovered?.user?.id) throw new Error('Open the latest password recovery email on this device.');
        if (active && version === verificationVersion.current) {
          setVerified({ subject: recovered.user.id, callback });
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState({}, '', '/auth/recovery');
          }
        }
      } catch (cause) {
        if (active && version === verificationVersion.current) {
          setVerified(null);
          setError(cause instanceof Error ? cause.message : 'Recovery link could not be verified.');
        }
      } finally { if (active && version === verificationVersion.current) setChecking(false); }
    })();
    return () => { active = false; };
  }, [callback, callbackResolved, passwordRecovery]);

  useEffect(() => {
    if (!verified || !sessionReady || session?.user?.id === verified.subject) return;
    verificationVersion.current += 1;
    invalidatePasswordRecovery();
    setVerified(null); setPassword(''); setConfirmation(''); setChecking(false); setBusy(false);
    setError('Your account session changed. Request a new password recovery link.');
  }, [session?.user?.id, sessionReady, verified]);

  const ready = !!verified
    && (!url || verified.callback === url)
    && (!sessionReady || session?.user?.id === verified.subject);

  async function save() {
    if (actionLock.current || !ready || !verified) return;
    const version = verificationVersion.current;
    const subject = verified.subject;
    if (password !== confirmation) { setError('Passwords do not match.'); return; }
    actionLock.current = true; setBusy(true); setError(null);
    try {
      await updateRecoveredPassword(password, subject);
      if (version !== verificationVersion.current) return;
      savedRef.current = true;
      finishPasswordRecovery?.();
      setPassword(''); setConfirmation(''); setSaved(true);
    } catch (cause) {
      if (version === verificationVersion.current) {
        if (getVerifiedPasswordRecoverySession()?.user.id !== subject) setVerified(null);
        setError(cause instanceof Error ? cause.message : 'Password could not be updated.');
      }
    }
    finally { actionLock.current = false; if (version === verificationVersion.current) setBusy(false); }
  }

  if (checking) return <LoadingState label="Verifying recovery link" />;
  return <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 24, alignItems: 'center', justifyContent: 'center' }} keyboardShouldPersistTaps="handled">
    <View style={{ width: '100%', maxWidth: 440, gap: 16 }}>
      <Text accessibilityRole="header" style={{ color: colors.ink, fontFamily: fonts.bold, fontSize: 24 }}>{saved ? 'Password updated' : 'Choose a new password'}</Text>
      {error ? <Text accessibilityRole="alert" style={{ color: colors.red }}>{error}</Text> : null}
      {ready && !saved ? <>
        <TextInput accessibilityLabel="New password" autoComplete="new-password" secureTextEntry value={password} onChangeText={setPassword} editable={!busy} placeholder="New password (at least 8 characters)" style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 14, color: colors.ink }} />
        <TextInput accessibilityLabel="Confirm new password" autoComplete="new-password" secureTextEntry value={confirmation} onChangeText={setConfirmation} editable={!busy} placeholder="Confirm new password" style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 14, color: colors.ink }} />
        <AppButton label={busy ? 'Updating password' : 'Update password'} disabled={busy} onPress={() => void save()} />
      </> : <AppButton label={saved ? 'Continue studying' : 'Request another recovery link'} onPress={() => router.replace(saved ? '/' : '/signin')} />}
    </View>
  </ScrollView>;
}
