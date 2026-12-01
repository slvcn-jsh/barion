import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { AppShell } from '@/components/AppShell';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState, LoadErrorNotice, LoadingState } from '@/components/ScreenState';
import type { ArchivedItem, StudyCard, TrashItem } from '@/domain/types';
import { initializeDatabase } from '@/storage/database';
import {
  deleteCardsToTrash,
  findDuplicateCardGroups,
  getArchivedItems,
  getCardsByTag,
  getCardsNeedingSourceReview,
  getLeechCards,
  getTrashItems,
  listLibraryTags,
  restoreCardFromSourceReview,
  restoreArchivedItem,
  restoreTrashItem,
  setCardsSuspended,
  type DuplicateCardEntry,
  type DuplicateCardGroup,
  type TaggedCardItem,
  type TagSummary,
} from '@/storage/repository';
import { colors, fonts, radii } from '@/theme/colors';

export default function ManageLibraryScreen() {
  const actionLock = useRef(false);
  const focused = useRef(false);
  const loadVersion = useRef(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(25);
  const [archived, setArchived] = useState<ArchivedItem[]>([]);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [leeches, setLeeches] = useState<StudyCard[]>([]);
  const [needsReview, setNeedsReview] = useState<StudyCard[]>([]);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [taggedCards, setTaggedCards] = useState<TaggedCardItem[]>([]);
  const [duplicates, setDuplicates] = useState<DuplicateCardGroup[]>([]);
  const [duplicateTrashTarget, setDuplicateTrashTarget] = useState<DuplicateCardEntry | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      await initializeDatabase();
      const [nextArchived, nextTrash, nextLeeches, nextNeedsReview, nextTags, nextDuplicates] = await Promise.all([
        getArchivedItems(), getTrashItems(), getLeechCards(), getCardsNeedingSourceReview(),
        listLibraryTags(), findDuplicateCardGroups(),
      ]);
      const resolvedTag = selectedTag && nextTags.some((item) => item.tag === selectedTag) ? selectedTag : null;
      const nextTaggedCards = resolvedTag ? await getCardsByTag(resolvedTag) : [];
      if (!focused.current || version !== loadVersion.current) return;
      setArchived(nextArchived);
      setTrash(nextTrash);
      setLeeches(nextLeeches);
      setNeedsReview(nextNeedsReview);
      setTags(nextTags);
      setSelectedTag(resolvedTag);
      setTaggedCards(nextTaggedCards);
      setDuplicates(nextDuplicates);
      setLoadError(null);
    } catch { if (focused.current && version === loadVersion.current) setLoadError('Library controls could not be loaded.'); }
    finally { if (focused.current && version === loadVersion.current) setLoading(false); }
  }, [selectedTag]);

  useFocusEffect(useCallback(() => {
    focused.current = true; void refresh();
    return () => { focused.current = false; loadVersion.current += 1; };
  }, [refresh]));

  async function runAction(id: string, action: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true;
    setActionId(id);
    try {
      await action();
      await refresh();
    } catch { setLoadError('That library change was not saved. Please try again.'); }
    finally {
      actionLock.current = false;
      setActionId(null);
    }
  }

  async function selectTag(tag: string) {
    const next = selectedTag === tag ? null : tag;
    setSelectedTag(next);
    if (!next) {
      setTaggedCards([]);
      return;
    }
    try {
      setTaggedCards(await getCardsByTag(next));
    } catch {
      setLoadError('Tagged cards could not be loaded.');
    }
  }

  if (loadError && !archived.length && !trash.length && !leeches.length && !needsReview.length && !tags.length && !duplicates.length) return <ErrorState message={loadError} onRetry={() => void refresh()} />;
  if (loading) return <LoadingState label="Opening library controls" />;

  return (
    <AppShell active="more">
      <ScrollView contentContainerStyle={styles.container}>
      <LoadErrorNotice message={loadError} onRetry={() => void refresh()} />
      <View style={styles.hero}>
        <View style={styles.heroIcon}>
          <Ionicons name="library-outline" size={27} color={colors.blue} />
        </View>
        <View style={styles.heroCopy}>
          <Text style={styles.eyebrow}>SAFE LIBRARY CONTROL</Text>
          <Text style={styles.title}>Archive, clean up, and recover.</Text>
          <Text style={styles.body}>
            Removed study material stays recoverable for 30 days. Privacy and data controls explain permanent erasure.
          </Text>
        </View>
        <AppButton icon="documents-outline" label="Source library" variant="secondary" onPress={() => router.push('/sources')} />
        <AppButton icon="stats-chart-outline" label="Mastery & workload" variant="secondary" onPress={() => router.push('/analytics')} />
        <AppButton icon="shield-checkmark-outline" label="Data & backup" variant="secondary" onPress={() => router.push('/data')} />
      </View>

      <LibrarySection
        body="Browse cards across decks by tag. Add or edit tags from any card's History & tags view."
        count={tags.length}
        icon="pricetag-outline"
        title="Tag browser"
      >
        {!tags.length ? <EmptyRow body="No card tags assigned yet." /> : (
          <View style={styles.tagGrid}>
            {tags.slice(0, visibleCount).map((item) => (
              <AppButton
                key={item.tag}
                label={`#${item.tag} (${item.cardCount})`}
                variant={selectedTag === item.tag ? 'primary' : 'secondary'}
                onPress={() => void selectTag(item.tag)}
              />
            ))}
          </View>
        )}
        {selectedTag ? (
          <View style={styles.tagResults}>
            <Text style={styles.meta}>Showing {taggedCards.length} card{taggedCards.length === 1 ? '' : 's'} tagged #{selectedTag}</Text>
            {taggedCards.slice(0, visibleCount).map((card) => (
              <View key={card.cardId} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text numberOfLines={2} style={styles.rowTitle}>{card.prompt}</Text>
                  <Text style={styles.meta}>{card.deckTitle} · {card.tags.map((t) => `#${t}`).join(' ')}</Text>
                </View>
                <AppButton icon="time-outline" label="Open card" variant="secondary" onPress={() => router.push({ pathname: '/card/[id]', params: { id: card.cardId } })} />
                <AppButton icon="open-outline" label="Open set" variant="quiet" onPress={() => router.push({ pathname: '/deck/[id]', params: { id: card.deckId } })} />
              </View>
            ))}
          </View>
        ) : null}
      </LibrarySection>

      <LibrarySection
        body="Cards sharing the same normalized prompt across active decks. Reviewed or evidenced copies are marked to keep; extra copies move safely to Trash."
        count={duplicates.length}
        icon="copy-outline"
        title="Duplicate inspector"
      >
        {!duplicates.length ? <EmptyRow body="No duplicate card prompts detected across active decks." /> : null}
        {duplicates.slice(0, visibleCount).map((group) => (
          <View key={group.key} style={styles.duplicateGroup}>
            <Text style={styles.meta}>
              {group.cards.length} copies · {group.exactAnswerMatch ? 'Exact duplicate answer' : 'Same prompt, different answers'}
            </Text>
            {group.cards.map((entry, index) => (
              <View key={entry.id} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text numberOfLines={2} style={styles.rowTitle}>{entry.prompt}</Text>
                  <Text style={styles.meta}>
                    {entry.deckTitle} · {entry.reviewCount} reviews · {entry.evidenceCount} evidence links
                    {index === 0 ? ' · Recommended keep' : ''}
                  </Text>
                </View>
                <AppButton icon="time-outline" label="History" variant="secondary" onPress={() => router.push({ pathname: '/card/[id]', params: { id: entry.id } })} />
                {index > 0 ? (
                  <AppButton
                    disabled={actionId === entry.id}
                    icon="trash-outline"
                    label="Move duplicate to Trash"
                    variant="quiet"
                    onPress={() => setDuplicateTrashTarget(entry)}
                  />
                ) : null}
              </View>
            ))}
          </View>
        ))}
      </LibrarySection>

      <LibrarySection
        body="Cards marked confusing or unsafe are paused before they can affect recall. Check the evidence, edit if needed, then allow study again."
        count={needsReview.length}
        icon="alert-circle-outline"
        title="Source checks"
      >
        {!needsReview.length ? <EmptyRow body="No cards are waiting for source review." /> : null}
        {needsReview.slice(0, visibleCount).map((card) => (
          <View key={card.id} style={styles.row}>
            <View style={[styles.rowIcon, styles.sourceCheckIcon]}><Ionicons name="alert-circle-outline" size={21} color="#9a5b09" /></View>
            <View style={styles.rowCopy}>
              <Text numberOfLines={2} style={styles.rowTitle}>{card.prompt}</Text>
              <Text style={styles.meta}>
                {card.deckTitle}{card.evidence ? ` · ${card.evidence.sourceTitle} · ${card.evidence.locator}` : ' · no source evidence'}
              </Text>
              {card.qualityNotes ? <Text style={styles.reviewNote}>{card.qualityNotes}</Text> : null}
            </View>
            <AppButton icon="open-outline" label="Open set" variant="secondary" onPress={() => router.push({ pathname: '/deck/[id]', params: { id: card.deckId } })} />
            <AppButton
              disabled={actionId === card.id}
              icon="play-circle-outline"
              label={actionId === card.id ? 'Restoring…' : 'Allow study'}
              variant="quiet"
              onPress={() => void runAction(card.id, () => restoreCardFromSourceReview(card.id))}
            />
          </View>
        ))}
      </LibrarySection>

      <LibrarySection
        body="Cards with eight or more lapses are flagged for a Builder rewrite. Pausing one protects the learner while its wording or source is checked."
        count={leeches.length}
        icon="warning-outline"
        title="Needs rewrite"
      >
        {!leeches.length ? <EmptyRow body="No persistent leeches detected." /> : null}
        {leeches.slice(0, visibleCount).map((card) => (
          <View key={card.id} style={styles.row}>
            <View style={[styles.rowIcon, styles.warningIcon]}><Ionicons name="warning-outline" size={21} color={colors.gold} /></View>
            <View style={styles.rowCopy}>
              <Text numberOfLines={2} style={styles.rowTitle}>{card.prompt}</Text>
              <Text style={styles.meta}>{card.deckTitle} · {card.lapseCount ?? 0} lapses</Text>
            </View>
            <AppButton icon="open-outline" label="Open set" variant="secondary" onPress={() => router.push({ pathname: '/deck/[id]', params: { id: card.deckId } })} />
            <AppButton disabled={Boolean(card.isSuspended) || actionId === card.id} label={card.isSuspended ? 'Paused' : 'Pause card'} variant="quiet" onPress={() => void runAction(card.id, () => setCardsSuspended([card.id], true))} />
          </View>
        ))}
      </LibrarySection>

      <LibrarySection
        body="Archived sets are paused and excluded from search, dashboard totals, and study queues."
        count={archived.length}
        icon="archive-outline"
        title="Archived"
      >
        {!archived.length ? <EmptyRow body="No paused study sets." /> : null}
        {archived.slice(0, visibleCount).map((item) => (
          <View key={`${item.entityType}-${item.entityId}`} style={styles.row}>
            <View style={styles.rowIcon}><Ionicons name="archive-outline" size={21} color={colors.blue} /></View>
            <View style={styles.rowCopy}>
              <Text style={styles.rowTitle}>{item.title}</Text>
              <Text style={styles.meta}>{item.itemCount} cards · archived {formatDate(item.archivedAt)}</Text>
            </View>
            <AppButton
              disabled={actionId === item.entityId}
              icon="return-up-back-outline"
              label={actionId === item.entityId ? 'Restoring…' : 'Restore'}
              variant="secondary"
              onPress={() => void runAction(item.entityId, () => restoreArchivedItem(item.entityType, item.entityId))}
            />
          </View>
        ))}
      </LibrarySection>

      <LibrarySection
        body="Trash hides items without erasing cards, evidence, or FSRS review history."
        count={trash.length}
        icon="trash-outline"
        title="Recently removed"
      >
        {!trash.length ? <EmptyRow body="Trash is empty." /> : null}
        {trash.slice(0, visibleCount).map((item) => (
          <View key={item.id} style={styles.row}>
            <View style={[styles.rowIcon, styles.trashIcon]}><Ionicons name="trash-outline" size={21} color={colors.red} /></View>
            <View style={styles.rowCopy}>
              <Text numberOfLines={2} style={styles.rowTitle}>{item.title}</Text>
              <Text style={styles.meta}>
                {item.itemCount} item{item.itemCount === 1 ? '' : 's'} · removed {formatDate(item.deletedAt)}
              </Text>
              {item.reviewedCardCount ? (
                <Text style={styles.historyNote}>{item.reviewedCardCount} reviewed card{item.reviewedCardCount === 1 ? '' : 's'} preserved</Text>
              ) : null}
            </View>
            <AppButton
              disabled={actionId === item.id}
              icon="refresh-outline"
              label={actionId === item.id ? 'Restoring…' : 'Restore'}
              variant="secondary"
              onPress={() => void runAction(item.id, () => restoreTrashItem(item.id))}
            />
          </View>
        ))}
      </LibrarySection>
      {[archived, trash, leeches, needsReview, tags, duplicates, taggedCards].some((items) => items.length > visibleCount) ? <AppButton label="Show more library items" variant="secondary" onPress={() => setVisibleCount((value) => value + 25)} /> : null}
      </ScrollView>
      <ConfirmDialog
        body="This copy will move to Trash for 30 days. Its scheduling history and the kept copy remain safe."
        busy={duplicateTrashTarget !== null && actionId === duplicateTrashTarget.id}
        confirmLabel="Move duplicate to Trash"
        reviewedCardCount={duplicateTrashTarget?.reviewCount ?? 0}
        title="Move this duplicate card to Trash?"
        visible={duplicateTrashTarget !== null}
        onCancel={() => setDuplicateTrashTarget(null)}
        onConfirm={() => {
          if (!duplicateTrashTarget) return;
          const targetId = duplicateTrashTarget.id;
          setDuplicateTrashTarget(null);
          void runAction(targetId, () => deleteCardsToTrash([targetId]));
        }}
      />
    </AppShell>
  );
}

function LibrarySection({ body, children, count, icon, title }: {
  body: string;
  children: React.ReactNode;
  count: number;
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeading}>
        <View style={styles.sectionTitleRow}>
          <Ionicons name={icon} size={20} color={colors.blueDark} />
          <View style={styles.sectionCopy}>
            <Text style={styles.sectionTitle}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
          </View>
        </View>
        <Text style={styles.count}>{count}</Text>
      </View>
      {children}
    </View>
  );
}

function EmptyRow({ body }: { body: string }) {
  return (
    <View style={styles.empty}>
      <Ionicons name="checkmark-circle-outline" size={22} color={colors.tealDark} />
      <Text style={styles.body}>{body}</Text>
    </View>
  );
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const styles = StyleSheet.create({
  body: { color: colors.muted, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19 },
  container: { gap: 20, marginHorizontal: 'auto', maxWidth: 980, padding: 18, paddingBottom: 48, width: '100%' },
  count: { backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, color: colors.blueDark, fontFamily: fonts.bold, minWidth: 34, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 6, textAlign: 'center' },
  duplicateGroup: { backgroundColor: colors.canvas, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, gap: 10, padding: 12 },
  tagGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tagResults: { gap: 10, marginTop: 4 },
  empty: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderStyle: 'dashed', borderWidth: 1, flexDirection: 'row', gap: 9, padding: 17 },
  eyebrow: { color: colors.blueDark, fontFamily: fonts.bold, fontSize: 10, letterSpacing: 1.25 },
  hero: { alignItems: 'center', backgroundColor: colors.surfaceMuted, borderRadius: radii.lg, flexDirection: 'row', flexWrap: 'wrap', gap: 15, padding: 20 },
  heroCopy: { flexBasis: 200, flexGrow: 1, gap: 6, maxWidth: '100%', minWidth: 0 },
  heroIcon: { alignItems: 'center', backgroundColor: colors.surface, borderRadius: 16, height: 54, justifyContent: 'center', width: 54 },
  historyNote: { color: colors.tealDark, fontFamily: fonts.semibold, fontSize: 11 },
  meta: { color: colors.muted, fontFamily: fonts.medium, fontSize: 11, lineHeight: 17 },
  row: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 14 },
  rowCopy: { flex: 1, gap: 4, minWidth: 190 },
  rowIcon: { alignItems: 'center', backgroundColor: colors.surfaceMuted, borderRadius: 12, height: 44, justifyContent: 'center', width: 44 },
  rowTitle: { color: colors.ink, fontFamily: fonts.bold, fontSize: 14, lineHeight: 20 },
  reviewNote: { color: '#9a5b09', fontFamily: fonts.semibold, fontSize: 11, lineHeight: 17 },
  section: { gap: 10 },
  sectionCopy: { flex: 1, gap: 3 },
  sectionHeading: { alignItems: 'flex-start', flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
  sectionTitle: { color: colors.ink, fontFamily: fonts.bold, fontSize: 19 },
  sectionTitleRow: { alignItems: 'flex-start', flex: 1, flexDirection: 'row', gap: 9 },
  sourceCheckIcon: { backgroundColor: colors.warningSurface },
  title: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 25, lineHeight: 32 },
  trashIcon: { backgroundColor: colors.dangerSurface },
  warningIcon: { backgroundColor: colors.warningSurface },
});
