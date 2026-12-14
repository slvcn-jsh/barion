import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { useAuth, createSupabaseAccessTokenProvider } from '@/auth';
import {
  inspectCloudAiReadiness,
  probeCloudAiConnection,
  type CloudAiReadiness,
  type CloudConnectionDiagnostic,
} from '@/ai/cloudReadiness';
import { AppButton } from '@/components/AppButton';
import { AppShell } from '@/components/AppShell';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState, LoadErrorNotice, LoadingState } from '@/components/ScreenState';
import { clearLocalLearningData } from '@/privacy/dataControls';
import { getCloudPreferences, updateCloudPreferences } from '@/privacy/preferences';
import { colors, fonts, radii } from '@/theme/colors';

type Preferences = Awaited<ReturnType<typeof getCloudPreferences>>;
type CloudChoice = 'aiEnabled' | 'nativeExtractionEnabled' | 'cloudSyncEnabled' | 'reauthorize';

export function getCloudConsentDialogCopy(choice: CloudChoice | null, preferences: Pick<Preferences, 'aiEnabled' | 'nativeExtractionEnabled' | 'cloudSyncEnabled'>) {
  if (choice === 'cloudSyncEnabled') {
    return {
      title: 'Allow cross-device cloud sync?',
      body: "Only continue if you are authorized to sync this device's study library. Enabling cross-device cloud sync uploads a checksummed portable backup snapshot (up to 10 MB) of this device's local library—decks, notes, cards, extracted source text, study guides, FSRS review and activity history, tags, settings, saved Bari chat history, and a platform device label—to your private Supabase barion_library_snapshots row, and non-destructively merges remote snapshots into this device. Original uploaded document files remain local. This permission binds to the current account context; signing in does not isolate this device's shared local library.",
    };
  }
  if (choice === 'reauthorize') {
    const syncDetails = preferences.cloudSyncEnabled
      ? " Cross-device cloud sync uploads and non-destructively merges a checksummed portable backup snapshot (up to 10 MB) of this device's local library—including extracted source text, cards, study guides, FSRS review and activity history, tags, settings, saved Bari chat history, and a platform device label—with your private Supabase barion_library_snapshots row (original uploaded document files remain local)."
      : '';
    return {
      title: 'Review cloud authorization for this account?',
      body: `Only continue if you are authorized to use the selected cloud features with this device's study data. Cloud AI can receive source text, questions, and recent chat history; remote OCR receives mobile PDFs or selected lecture slide images.${syncDetails} This permission binds to the current account context. Signing in does not isolate the local library.`,
    };
  }
  return {
    title: 'Allow cloud transmission?',
    body: "Only continue if you are authorized to send this device's study material. Cloud AI can receive source text, questions, and recent chat history; remote OCR receives mobile PDFs or selected lecture slide images. This permission binds to the current account context. Signing in does not isolate the local library.",
  };
}

export default function PrivacyScreen() {
  const { session, sessionReady } = useAuth();
  const subject = session?.user.id ?? null;
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [readiness, setReadiness] = useState<CloudAiReadiness | null>(null);
  const [connectionResult, setConnectionResult] = useState<CloudConnectionDiagnostic | null>(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [slowWake, setSlowWake] = useState(false);
  const wakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<CloudChoice | null>(null);
  const [eraseText, setEraseText] = useState('');
  const [confirmErase, setConfirmErase] = useState(false);
  const lock = useRef(false);
  const authorizationSubject = useRef<string | null>(subject);
  const requestChoice = (next: CloudChoice) => { authorizationSubject.current = subject; setChoice(next); };
  const focused = useRef(false);
  const clearWakeTimer = useCallback(() => {
    if (wakeTimer.current) {
      clearTimeout(wakeTimer.current);
      wakeTimer.current = null;
    }
  }, []);
  const reload = useCallback(async () => {
    try {
      const [value, nextReadiness] = await Promise.all([
        getCloudPreferences(),
        inspectCloudAiReadiness().catch(() => null),
      ]);
      if (focused.current) { setPreferences(value); setReadiness(nextReadiness); setError(null); }
    }
    catch { if (focused.current) setError('Privacy settings could not be loaded. Cloud access remains blocked until settings are available.'); }
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void reload();
    return () => {
      focused.current = false;
      clearWakeTimer();
    };
  }, [clearWakeTimer, reload]));

  async function save(patch: Partial<Preferences>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try {
      const next = await updateCloudPreferences(patch);
      const nextReadiness = await inspectCloudAiReadiness().catch(() => null);
      setPreferences(next);
      setReadiness(nextReadiness);
      setConnectionResult(null);
      setChoice(null);
    }
    catch { setError('Privacy setting was not saved. Please try again.'); }
    finally { lock.current = false; setBusy(false); }
  }
  async function checkConnection() {
    if (lock.current || checkingConnection) return;
    setCheckingConnection(true);
    setSlowWake(false);
    clearWakeTimer();
    wakeTimer.current = setTimeout(() => {
      if (focused.current) setSlowWake(true);
    }, 6000);
    try {
      const diagnostic = await probeCloudAiConnection({
        accessTokenProvider: createSupabaseAccessTokenProvider(),
      });
      if (focused.current) setConnectionResult(diagnostic);
    } finally {
      clearWakeTimer();
      if (focused.current) {
        setSlowWake(false);
        setCheckingConnection(false);
      }
    }
  }
  function authorize() {
    if (authorizationSubject.current !== subject) { setChoice(null); setError('Your account changed. Review cloud authorization again.'); return; }
    void save({
      ...(choice === 'aiEnabled' ? { aiEnabled: true } : {}),
      ...(choice === 'nativeExtractionEnabled' ? { nativeExtractionEnabled: true } : {}),
      ...(choice === 'cloudSyncEnabled' ? { cloudSyncEnabled: true } : {}),
      authorizedSubject: subject,
    });
  }
  async function erase() {
    if (lock.current || eraseText !== 'ERASE') return;
    lock.current = true; setBusy(true); setError(null);
    try { await clearLocalLearningData(); setConfirmErase(false); setEraseText(''); router.replace('/'); }
    catch { setError('Device erasure did not finish. Keep any existing backup and try again.'); setConfirmErase(false); }
    finally { lock.current = false; setBusy(false); }
  }

  if (!preferences && error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!preferences) return <LoadingState label="Loading privacy settings" />;
  const accountChanged = preferences.authorizedSubject !== subject && (preferences.aiEnabled || preferences.nativeExtractionEnabled || preferences.cloudSyncEnabled);
  const consentCopy = getCloudConsentDialogCopy(choice, preferences);
  return <AppShell active="more"><ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={styles.title}>Privacy and data</Text>
    <LoadErrorNotice message={error} onRetry={() => void reload()} />
    <View style={styles.card}>
      <Text style={styles.heading}>This device owns the local library</Text>
      <Text style={styles.body}>Your local study library belongs to this device, not to a specific account. Signing in does not isolate this local library, and cloud sync stays off until you explicitly enable Cross-device cloud sync below. Anyone using this Barion installation can access its cards and saved conversations; signing out keeps the local library.</Text>
      <Text style={styles.body}>Current account: {session?.user.email ?? 'not signed in'}. Review cloud permissions before sending material from a shared device.</Text>
      {accountChanged ? <>
        <Text accessibilityRole="alert" style={styles.warning}>Cloud permissions belong to a different account context. Transmission is paused. Review who owns the material before authorizing this account.</Text>
        <AppButton label="Review cloud authorization for this account" disabled={busy} onPress={() => requestChoice('reauthorize')} />
      </> : null}
    </View>
    <View style={styles.card}>
      <Text style={styles.heading}>Choose what leaves this device</Text>
      <Text style={styles.body}>Cloud options start off. Local study and text extraction stay available. Do not upload identifiable patient information or material you are not authorized to share.</Text>
      <View style={styles.toggle}><Text style={styles.toggleLabel}>Cloud AI generation and Bari chat</Text><Switch accessibilityLabel="Cloud AI generation and Bari chat" disabled={busy || !sessionReady} value={preferences.aiEnabled} onValueChange={(enabled) => enabled ? requestChoice('aiEnabled') : void save({ aiEnabled: false })} /></View>
      <Text style={styles.body}>When enabled, selected source text, questions and recent chat history may be sent to the configured AI gateway and its model provider. Generated answers are study aids, not clinical verification.</Text>
      <View style={styles.toggle}><Text style={styles.toggleLabel}>Remote PDF &amp; slide image OCR</Text><Switch accessibilityLabel="Remote PDF and slide image OCR" disabled={busy || !sessionReady} value={preferences.nativeExtractionEnabled} onValueChange={(enabled) => enabled ? requestChoice('nativeExtractionEnabled') : void save({ nativeExtractionEnabled: false })} /></View>
      <Text style={styles.body}>Sends mobile PDFs or selected lecture slide images to the configured OCR service. Web PDF extraction runs locally. Disabling a cloud option blocks new work; a request already received by a server may finish.</Text>
      <View style={styles.toggle}><Text style={styles.toggleLabel}>Cross-device cloud sync (optional)</Text><Switch accessibilityLabel="Cross-device cloud sync" disabled={busy || !sessionReady || !subject} value={preferences.cloudSyncEnabled} onValueChange={(enabled) => enabled ? requestChoice('cloudSyncEnabled') : void save({ cloudSyncEnabled: false })} /></View>
      <Text style={styles.body}>When signed in and enabled, sync uploads a checksummed portable backup snapshot (up to 10 MB) of this device&apos;s local library—decks, notes, cards, extracted source text, study guides, FSRS review history, tags, settings, saved Bari chat history, and a platform device label—to your private Supabase barion_library_snapshots row and merges remote snapshots non-destructively. Original document binaries remain local.</Text>
      {readiness ? <Text style={styles.body}>{readiness.summary}</Text> : null}
      <AppButton
        variant="secondary"
        label={checkingConnection ? 'Checking cloud connection…' : 'Check cloud connection'}
        disabled={busy || checkingConnection || !preferences.aiEnabled || accountChanged}
        onPress={() => void checkConnection()}
      />
      {checkingConnection && slowWake ? (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          Waking cloud server (first request on Render Free can take 30–50 seconds)…
        </Text>
      ) : null}
      {connectionResult ? (
        <Text accessibilityLiveRegion="polite" style={connectionResult.authVerified ? styles.statusSuccess : styles.body}>
          {connectionResult.detail}
        </Text>
      ) : null}
    </View>
    <View style={styles.card}>
      <Text style={styles.heading}>Backups and saved conversations</Text>
      <Text style={styles.body}>Learning backups contain readable study text, answers, progress and saved chat. Keep exported files private. Original documents and copies saved outside Barion are not removed by device erasure.</Text>
      <AppButton variant="secondary" label="Open data and backup" onPress={() => router.push('/data')} />
      <Text style={styles.body}>Use Clear chat inside Bari to delete that saved conversation from this device. This does not retract requests already sent to a provider.</Text>
    </View>
    <View style={styles.card}>
      <Text style={styles.heading}>Erase this device&apos;s study library</Text>
      <Text style={styles.body}>Create and verify a backup first. Device erasure permanently removes local study data and saved conversations. It does not delete your cloud account or exported copies.</Text>
      <TextInput accessibilityLabel="Type ERASE to enable local data erasure" value={eraseText} onChangeText={setEraseText} autoCapitalize="characters" autoCorrect={false} editable={!busy} placeholder="Type ERASE" style={styles.input} />
      <AppButton variant="danger" label="Erase local study data" disabled={busy || eraseText !== 'ERASE'} onPress={() => setConfirmErase(true)} />
    </View>
    <ConfirmDialog visible={choice !== null} title={consentCopy.title} eyebrow="CLOUD PRIVACY" icon="cloud-upload-outline" confirmIcon="checkmark" confirmLabel="Allow selected cloud option" body={consentCopy.body} busy={busy} busyLabel="Saving permission" onCancel={() => { if (!busy) setChoice(null); }} onConfirm={authorize} />
    <ConfirmDialog visible={confirmErase} title="Permanently erase local study data?" confirmLabel="Erase this device's data" body="Local cards, notes, progress and saved conversations will be erased. This cannot be undone without your own backup. Cloud accounts and exported copies remain." busy={busy} busyLabel="Erasing local data" onCancel={() => { if (!busy) setConfirmErase(false); }} onConfirm={() => void erase()} />
  </ScrollView></AppShell>;
}
const styles = StyleSheet.create({
  container: { padding: 18, paddingBottom: 48, gap: 18, maxWidth: 860, width: '100%', marginHorizontal: 'auto', minWidth: 0 },
  title: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 26 },
  heading: { color: colors.ink, fontFamily: fonts.bold, fontSize: 18 },
  card: { padding: 18, gap: 14, backgroundColor: colors.surface, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.line, minWidth: 0, width: '100%' },
  body: { color: colors.muted, fontFamily: fonts.regular, fontSize: 14, lineHeight: 22 },
  warning: { color: colors.red, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 22 },
  statusSuccess: { color: colors.tealDark, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 22 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 14, minWidth: 0 },
  toggleLabel: { flex: 1, minWidth: 0, color: colors.ink, fontFamily: fonts.bold, fontSize: 14 },
  input: { minHeight: 48, minWidth: 0, width: '100%', padding: 14, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.line, color: colors.ink },
});
