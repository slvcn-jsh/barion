import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadErrorNotice, LoadingState } from '@/components/ScreenState';
import type { GeneratedCandidate } from '@/domain/types';
import { approveCandidate, getSourceCandidates, rejectCandidate, updateCandidateDraft } from '@/storage/repository';
import { colors, fonts, radii } from '@/theme/colors';

export default function CandidateReviewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [candidates, setCandidates] = useState<GeneratedCandidate[] | null>(null);
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [confirming, setConfirming] = useState<GeneratedCandidate | null>(null);
  const actionLock = useRef(false);
  const active = useRef(false);
  const revision = useRef(0);
  const reload = useCallback(async () => {
    const version = ++revision.current;
    try {
      const values = id ? await getSourceCandidates(id) : [];
      if (active.current && version === revision.current) { setCandidates(values); setError(null); }
    } catch { if (active.current && version === revision.current) setError('Source drafts could not be loaded. Your current study cards are unchanged.'); }
  }, [id]);
  useFocusEffect(useCallback(() => { active.current = true; void reload(); return () => { active.current = false; revision.current += 1; }; }, [reload]));
  async function change(action: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true; setBusy(true); setError(null);
    try { await action(); setEditing(null); setConfirming(null); await reload(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Draft change did not finish.'); }
    finally { actionLock.current = false; setBusy(false); }
  }
  if (!candidates && error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!candidates) return <LoadingState label="Opening held source drafts" />;
  const pending = candidates.filter((candidate) => candidate.status === 'pending');
  const approved = candidates.filter((candidate) => candidate.status === 'approved');
  const rejected = candidates.filter((candidate) => candidate.status === 'rejected');
  const visibleCandidates = filter === 'approved' ? approved : filter === 'rejected' ? rejected : pending;
  const generatedCount = candidates.length;
  const publishedCount = approved.length;
  const heldCount = pending.length;
  const rejectedCount = rejected.length;
  const emptyTitle = filter === 'approved'
    ? 'No accepted drafts'
    : filter === 'rejected'
      ? 'No rejected drafts'
      : 'No held drafts';
  return <>
    <FlatList data={visibleCandidates} keyExtractor={(candidate) => candidate.id} contentContainerStyle={styles.container}
      ListHeaderComponent={<View style={styles.section}>
        <Text accessibilityRole="header" style={styles.title}>Review source drafts</Text>
        <Text style={styles.meta}>{generatedCount} generated · {publishedCount} published · {heldCount} held · {rejectedCount} rejected</Text>
        <View style={styles.filterRow}>
          {([
            { id: 'pending', label: `Held (${heldCount})` },
            { id: 'approved', label: `Published (${publishedCount})` },
            { id: 'rejected', label: `Rejected (${rejectedCount})` },
          ] as const).map((tab) => (
            <Pressable
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: filter === tab.id }}
              onPress={() => { setEditing(null); setFilter(tab.id); }}
              style={[styles.filterTab, filter === tab.id && styles.filterTabActive]}
            >
              <Text style={[styles.filterTabText, filter === tab.id && styles.filterTabTextActive]}>{tab.label}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.body}>{pending.length} held draft{pending.length === 1 ? '' : 's'} awaiting review. Check each answer against its exact source evidence before accepting it.</Text>
        <Text style={styles.warning}>Accepting a draft records your own review. It does not make the answer medically verified or replace current clinical guidance.</Text>
        <LoadErrorNotice message={error} onRetry={() => void reload()} />
        <AppButton label="Back to source" variant="secondary" onPress={() => router.push({ pathname: '/source/[id]', params: { id } })} />
      </View>}
      ListEmptyComponent={<EmptyState title={emptyTitle} body="Available study cards remain in the source's deck. Rejected drafts are never added automatically." />}
      renderItem={({ item }) => <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>{item.question}</Text>
        <Text style={styles.body}>{item.answer}</Text>
        <Text style={styles.meta}>Disposition: {item.publicationDisposition} · {item.verificationStatus}</Text>
        <Text style={styles.body}>{item.qualityNotes}</Text>
        <Text style={styles.heading}>Supporting source · {item.locator || 'location unavailable'}</Text>
        <Text selectable style={styles.evidence}>{item.evidenceText || 'No linked source evidence. This draft cannot be accepted.'}</Text>
        {item.status !== 'pending' ? (
          <Text style={styles.meta}>
            {item.status === 'approved' ? 'Accepted by your review' : 'Rejected draft — excluded from study'}
          </Text>
        ) : editing === item.id ? <>
          <TextInput accessibilityLabel="Draft question" multiline value={question} onChangeText={setQuestion} editable={!busy} style={styles.input} />
          <TextInput accessibilityLabel="Draft answer" multiline value={answer} onChangeText={setAnswer} editable={!busy} style={styles.input} />
          <AppButton label="Save draft edit" disabled={busy || !question.trim() || !answer.trim()} onPress={() => void change(() => updateCandidateDraft(item.id, question, answer))} />
          <AppButton label="Cancel editing" variant="quiet" disabled={busy} onPress={() => setEditing(null)} />
        </> : <View style={styles.actions}>
          <AppButton label="Check and accept draft" disabled={busy || item.publicationDisposition === 'REJECT' || !item.segmentId || !item.evidenceText} onPress={() => setConfirming(item)} />
          <AppButton label="Edit draft" variant="secondary" disabled={busy} onPress={() => { setQuestion(item.question); setAnswer(item.answer); setEditing(item.id); }} />
          <AppButton label="Reject draft" variant="quiet" disabled={busy} onPress={() => void change(() => rejectCandidate(item.id))} />
        </View>}
      </View>} />
    <ConfirmDialog visible={confirming !== null} eyebrow="YOUR SOURCE REVIEW" icon="document-text-outline" title="Accept this draft for study?" body="Confirm that the question and answer are supported by the displayed source. This records user approval, not clinical verification. Existing reviewed and edited cards remain protected." confirmLabel="Accept reviewed draft" confirmIcon="checkmark" busy={busy} busyLabel="Saving review" onCancel={() => { if (!busy) setConfirming(null); }} onConfirm={() => { if (confirming) void change(() => approveCandidate(confirming.id)); }} />
  </>;
}
const styles = StyleSheet.create({
  container: { padding: 18, paddingBottom: 48, gap: 16, maxWidth: 920, width: '100%', alignSelf: 'center' },
  section: { gap: 12, marginBottom: 12 },
  card: { padding: 18, gap: 12, backgroundColor: colors.surface, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.line },
  title: { fontFamily: fonts.extraBold, fontSize: 26, color: colors.ink },
  heading: { fontFamily: fonts.bold, fontSize: 16, lineHeight: 24, color: colors.ink },
  body: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 22, color: colors.muted },
  warning: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 22, color: colors.red },
  evidence: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 23, color: colors.ink, padding: 14, backgroundColor: colors.surfaceMuted, borderRadius: radii.sm },
  meta: { fontFamily: fonts.medium, fontSize: 12, color: colors.tealDark },
  input: { borderWidth: 1, borderColor: colors.line, padding: 12, borderRadius: radii.sm, minHeight: 52, color: colors.ink },
  actions: { gap: 10, flexDirection: 'row', flexWrap: 'wrap' },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filterTab: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.pill, borderWidth: 1, minWidth: 0, paddingHorizontal: 12, paddingVertical: 8 },
  filterTabActive: { backgroundColor: colors.blueDark, borderColor: colors.blueDark },
  filterTabText: { color: colors.ink, fontFamily: fonts.semibold, fontSize: 12 },
  filterTabTextActive: { color: colors.surface },
});
