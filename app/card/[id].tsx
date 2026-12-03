import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { retrieveRelevantSegmentsForQuery } from '@/ai/bariChat';
import type { BariChatSourceSegment } from '@/ai/types';
import { AppButton } from '@/components/AppButton';
import { BariChatModal } from '@/components/BariChatModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadErrorNotice, LoadingState } from '@/components/ScreenState';
import type { DeckSummary, SourceSegment } from '@/domain/types';
import { initializeDatabase } from '@/storage/database';
import {
  getCardHistory,
  getDashboard,
  getSourceSegmentsForDeck,
  moveCardsToDeck,
  normalizeTag,
  restoreCardRevision,
  setCardTags,
  type CardHistoryDetail,
  type CardRevisionEntry,
} from '@/storage/repository';
import { colors, fonts, radii } from '@/theme/colors';

export default function CardHistoryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const actionLock = useRef(false);
  const focused = useRef(false);
  const loadVersion = useRef(0);
  const [detail, setDetail] = useState<CardHistoryDetail | null | undefined>(undefined);
  const [decks, setDecks] = useState<DeckSummary[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tagInput, setTagInput] = useState('');
  const [moveTarget, setMoveTarget] = useState<DeckSummary | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<CardRevisionEntry | null>(null);
  const [bariChatOpen, setBariChatOpen] = useState(false);
  const deckSegmentsCache = useRef<{ deckId: string; segments: SourceSegment[] } | null>(null);

  const cardEvidence = useMemo<BariChatSourceSegment[]>(() => {
    if (!detail) return [];
    const text = `Question: ${detail.card.prompt}\nAnswer: ${detail.card.answer}`.trim();
    if (!text) return [];
    return [{
      segmentId: `card-${detail.card.id}`,
      locator: detail.card.deckTitle || 'Card Context',
      sectionPath: 'Current Card',
      text,
    }];
  }, [detail]);

  const resolveCardEvidence = useCallback(async (query: string) => {
    if (!detail) return [];
    let segments: SourceSegment[] = [];
    if (deckSegmentsCache.current?.deckId === detail.card.deckId) {
      segments = deckSegmentsCache.current.segments;
    } else {
      segments = await getSourceSegmentsForDeck(detail.card.deckId);
      deckSegmentsCache.current = { deckId: detail.card.deckId, segments };
    }
    const relevant = retrieveRelevantSegmentsForQuery(segments, query, 6);
    const seen = new Set<string>();
    const combined: BariChatSourceSegment[] = [];
    for (const item of [...cardEvidence, ...relevant]) {
      if (!item.segmentId || seen.has(item.segmentId)) continue;
      seen.add(item.segmentId);
      combined.push(item);
      if (combined.length >= 8) break;
    }
    return combined;
  }, [detail, cardEvidence]);

  const refresh = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      if (!id) {
        if (focused.current) setDetail(null);
        return;
      }
      await initializeDatabase();
      const [history, dashboard] = await Promise.all([getCardHistory(id), getDashboard()]);
      if (!focused.current || version !== loadVersion.current) return;
      setDetail(history);
      setDecks(dashboard.decks);
      setLoadError(null);
    } catch {
      if (focused.current && version === loadVersion.current) {
        setLoadError('Card history and tags could not be loaded.');
      }
    }
  }, [id]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    return () => {
      focused.current = false;
      loadVersion.current += 1;
    };
  }, [refresh]));

  async function runAction(action: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    setLoadError(null);
    try {
      await action();
      setMoveTarget(null);
      setRestoreTarget(null);
      await refresh();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Change could not be saved.');
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  async function handleAddTag() {
    if (!detail) return;
    const normalized = normalizeTag(tagInput);
    if (!normalized) {
      setLoadError('Enter a valid tag name using letters or numbers.');
      return;
    }
    await runAction(async () => {
      await setCardTags(detail.card.id, [...detail.tags, normalized]);
      setTagInput('');
    });
  }

  async function handleRemoveTag(tagToRemove: string) {
    if (!detail) return;
    await runAction(() => setCardTags(detail.card.id, detail.tags.filter((tag) => tag !== tagToRemove)));
  }

  if (detail === undefined && loadError) return <ErrorState message={loadError} onRetry={() => void refresh()} />;
  if (detail === undefined) return <LoadingState label="Opening card history" />;
  if (!detail) return <EmptyState title="Card not found" body="This card may have been moved to Trash or removed." />;

  const destinationDecks = decks.filter((deck) => deck.id !== detail.card.deckId);

  return (
    <>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <LoadErrorNotice message={loadError} onRetry={() => void refresh()} />

        <View style={styles.card}>
          <Text style={styles.eyebrow}>{detail.card.deckTitle} · {detail.card.status.replace(/_/g, ' ')}</Text>
          <Text accessibilityRole="header" style={styles.title}>{detail.card.prompt}</Text>
          <Text style={styles.body}>{detail.card.answer}</Text>
          <View style={styles.actions}>
            <AppButton
              icon="chatbubbles-outline"
              label="Ask Bari"
              variant="secondary"
              onPress={() => setBariChatOpen(true)}
            />
            <AppButton
              icon="arrow-back"
              label="Back to deck"
              variant="secondary"
              onPress={() => router.push({ pathname: '/deck/[id]', params: { id: detail.card.deckId } })}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Card tags</Text>
          <Text style={styles.meta}>Group cards across decks by system, drug class, or exam topic.</Text>
          <View style={styles.chipRow}>
            {detail.tags.length === 0 ? <Text style={styles.meta}>No tags assigned yet.</Text> : null}
            {detail.tags.map((tag) => (
              <View key={tag} style={styles.chip}>
                <Text style={styles.chipText}>#{tag}</Text>
                <AppButton
                  accessibilityLabel={`Remove tag ${tag}`}
                  disabled={busy}
                  icon="close"
                  label="Remove"
                  variant="quiet"
                  onPress={() => void handleRemoveTag(tag)}
                />
              </View>
            ))}
          </View>
          <View style={styles.tagRow}>
            <TextInput
              accessibilityLabel="Add card tag"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              onChangeText={setTagInput}
              onSubmitEditing={() => void handleAddTag()}
              placeholder="e.g. cardiology or arrhythmia"
              placeholderTextColor={colors.slate}
              style={styles.input}
              value={tagInput}
            />
            <AppButton
              disabled={busy || !normalizeTag(tagInput)}
              icon="pricetag-outline"
              label="Add tag"
              onPress={() => void handleAddTag()}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Move to another deck</Text>
          <Text style={styles.meta}>Moving preserves FSRS scheduling memory, review history, source evidence, tags, and saved revisions.</Text>
          {destinationDecks.length === 0 ? (
            <Text style={styles.meta}>No other active decks available yet.</Text>
          ) : (
            <View style={styles.actions}>
              {destinationDecks.slice(0, 12).map((deck) => (
                <AppButton
                  key={deck.id}
                  disabled={busy}
                  icon="folder-open-outline"
                  label={deck.title}
                  variant="secondary"
                  onPress={() => setMoveTarget(deck)}
                />
              ))}
            </View>
          )}
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Review history ({detail.reviews.length})</Text>
          <Text style={styles.meta}>Append-only FSRS grading log recorded on this device.</Text>
          {detail.reviews.length === 0 ? (
            <Text style={styles.meta}>This card has not been reviewed yet.</Text>
          ) : (
            detail.reviews.slice(0, 30).map((review) => (
              <View key={review.id} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text style={styles.rowTitle}>
                    {review.rating.toUpperCase()} · {review.studyMode}
                    {review.revertedAt ? ' (Undone)' : ''}
                  </Text>
                  <Text style={styles.meta}>
                    {formatTimestamp(review.reviewedAt)} · {Math.round(review.responseTimeMs / 100) / 10}s
                  </Text>
                </View>
              </View>
            ))
          )}
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Saved revisions ({detail.revisions.length})</Text>
          <Text style={styles.meta}>Snapshots created on card approval, manual edits, and prior restores.</Text>
          {detail.revisions.length === 0 ? (
            <Text style={styles.meta}>No saved revisions yet. Editing this card records its prior wording automatically.</Text>
          ) : (
            detail.revisions.slice(0, 20).map((revision) => (
              <View key={revision.id} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text style={styles.rowTitle}>{revision.changeReason} · {revision.status.replace(/_/g, ' ')}</Text>
                  <Text style={styles.meta}>{formatTimestamp(revision.createdAt)}</Text>
                  <Text style={styles.revisionText}>Q: {revision.prompt}</Text>
                  <Text style={styles.revisionText}>A: {revision.answer}</Text>
                </View>
                <AppButton
                  disabled={busy}
                  icon="return-up-back-outline"
                  label="Restore revision"
                  variant="secondary"
                  onPress={() => setRestoreTarget(revision)}
                />
              </View>
            ))
          )}
        </View>
      </ScrollView>

      <ConfirmDialog
        body={moveTarget ? `Move this card to "${moveTarget.title}"? Scheduling memory, review history, and source evidence remain attached.` : ''}
        busy={busy}
        busyLabel="Moving"
        confirmIcon="swap-horizontal-outline"
        confirmLabel="Move card"
        eyebrow="MOVE CARD"
        icon="swap-horizontal-outline"
        title={moveTarget ? `Move to ${moveTarget.title}?` : 'Move card?'}
        visible={moveTarget !== null}
        onCancel={() => { if (!busy) setMoveTarget(null); }}
        onConfirm={() => {
          if (moveTarget) void runAction(() => moveCardsToDeck([detail.card.id], moveTarget.id));
        }}
      />

      <ConfirmDialog
        body="Current wording is saved as a new snapshot before restoring this revision. Review scheduling history stays unchanged."
        busy={busy}
        busyLabel="Restoring"
        confirmIcon="return-up-back-outline"
        confirmLabel="Restore revision"
        eyebrow="RESTORE CARD WORDING"
        icon="return-up-back-outline"
        title="Restore this saved revision?"
        visible={restoreTarget !== null}
        onCancel={() => { if (!busy) setRestoreTarget(null); }}
        onConfirm={() => {
          if (restoreTarget) void runAction(() => restoreCardRevision(detail.card.id, restoreTarget.id));
        }}
      />

      <BariChatModal
        visible={bariChatOpen}
        onClose={() => setBariChatOpen(false)}
        contextType="card"
        contextId={detail.card.id}
        contextTitle={detail.card.prompt}
        evidence={cardEvidence}
        resolveEvidence={resolveCardEvidence}
      />
    </>
  );
}

function formatTimestamp(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  body: { color: colors.inkSoft, fontFamily: fonts.regular, fontSize: 14, lineHeight: 22 },
  card: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1, gap: 12, maxWidth: '100%', minWidth: 0, padding: 18, width: '100%' },
  chip: { alignItems: 'center', backgroundColor: colors.surfaceMuted, borderColor: colors.line, borderRadius: radii.pill, borderWidth: 1, flexDirection: 'row', gap: 4, maxWidth: '100%', paddingLeft: 12, paddingRight: 4, paddingVertical: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipText: { color: colors.blueDark, fontFamily: fonts.bold, fontSize: 12 },
  container: { alignSelf: 'center', gap: 16, maxWidth: 880, padding: 18, paddingBottom: 48, width: '100%' },
  eyebrow: { color: colors.tealDark, fontFamily: fonts.bold, fontSize: 11, letterSpacing: 0.7, textTransform: 'uppercase' },
  heading: { color: colors.ink, fontFamily: fonts.bold, fontSize: 18 },
  input: { backgroundColor: colors.canvas, borderColor: colors.lineStrong, borderRadius: radii.sm, borderWidth: 1, color: colors.ink, flexBasis: 180, flexGrow: 1, fontFamily: fonts.medium, fontSize: 14, maxWidth: '100%', minHeight: 46, minWidth: 0, paddingHorizontal: 12 },
  meta: { color: colors.muted, fontFamily: fonts.regular, fontSize: 12, lineHeight: 18 },
  revisionText: { color: colors.inkSoft, fontFamily: fonts.regular, fontSize: 13, lineHeight: 19 },
  row: { alignItems: 'flex-start', backgroundColor: colors.canvas, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', padding: 12 },
  rowCopy: { flexBasis: 200, flexGrow: 1, gap: 4, maxWidth: '100%', minWidth: 0 },
  rowTitle: { color: colors.ink, fontFamily: fonts.bold, fontSize: 13 },
  tagRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  title: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 21, lineHeight: 28 },
});
