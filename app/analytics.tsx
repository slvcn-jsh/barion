import { Ionicons } from '@expo/vector-icons';
import { File as ExpoFile, Paths } from 'expo-file-system';
import { router, useFocusEffect } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { BariChatSourceSegment } from '@/ai/types';
import { AppButton } from '@/components/AppButton';
import { AppShell } from '@/components/AppShell';
import { BariChatModal } from '@/components/BariChatModal';
import { ErrorState, LoadErrorNotice, LoadingState } from '@/components/ScreenState';
import { initializeDatabase } from '@/storage/database';
import { searchLocalLibraryEvidence } from '@/storage/repositories/bariRepository';
import {
  exportClinicalReviewPacket,
  getGenerationHistory,
  getMasteryAnalytics,
  type GenerationHistorySummary,
  type MasteryAnalyticsReport,
} from '@/storage/repository';
import { colors, fonts, radii } from '@/theme/colors';

export default function MasteryAnalyticsScreen() {
  const focused = useRef(false);
  const loadVersion = useRef(0);
  const [horizonDays, setHorizonDays] = useState<7 | 14>(14);
  const [report, setReport] = useState<MasteryAnalyticsReport | null>(null);
  const [history, setHistory] = useState<GenerationHistorySummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [visibleDecks, setVisibleDecks] = useState(20);
  const [exportingReview, setExportingReview] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);

  const reportWeakHotspots = report?.weakHotspots;
  const weakCoachEvidence = useMemo<BariChatSourceSegment[]>(
    () => (reportWeakHotspots ?? []).slice(0, 6).map((card, index) => ({
      segmentId: `weak-card-${card.cardId}`,
      locator: `${card.deckTitle} · weak score ${card.weakScore}${card.isLeech ? ' · Leech' : ''}`,
      sectionPath: `Weak hotspot #${index + 1}`,
      text: `Prompt: ${card.prompt} (${card.lapseCount} lapse${card.lapseCount === 1 ? '' : 's'})`,
    })),
    [reportWeakHotspots],
  );
  const weakCoachPrompt = useMemo(() => {
    if (!reportWeakHotspots || reportWeakHotspots.length === 0) {
      return 'Help me review my weakest study concepts and build a focused remediation plan.';
    }
    const topics = reportWeakHotspots
      .slice(0, 4)
      .map((card) => `"${card.prompt.slice(0, 70)}" (${card.deckTitle})`)
      .join('; ');
    return `Coach me on my weakest concepts: ${topics}. Explain the core distinctions I am likely confusing and quiz me on one concept first.`;
  }, [reportWeakHotspots]);
  const resolveWeakEvidence = useCallback(async (query: string) => {
    const libraryMatches = await searchLocalLibraryEvidence(query, 6);
    const seen = new Set<string>();
    const combined: BariChatSourceSegment[] = [];
    for (const item of [...libraryMatches, ...weakCoachEvidence]) {
      if (!item.segmentId || seen.has(item.segmentId)) continue;
      seen.add(item.segmentId);
      combined.push(item);
      if (combined.length >= 8) break;
    }
    return combined;
  }, [weakCoachEvidence]);

  const refresh = useCallback(async (days: 7 | 14 = horizonDays) => {
    const version = ++loadVersion.current;
    try {
      await initializeDatabase();
      const [next, nextHistory] = await Promise.all([
        getMasteryAnalytics(days),
        getGenerationHistory(15),
      ]);
      if (focused.current && version === loadVersion.current) {
        setReport(next);
        setHistory(nextHistory);
        setLoadError(null);
      }
    } catch {
      if (focused.current && version === loadVersion.current) {
        setLoadError('Mastery analytics could not be loaded.');
      }
    }
  }, [horizonDays]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh(horizonDays);
    return () => {
      focused.current = false;
      loadVersion.current += 1;
    };
  }, [horizonDays, refresh]));

  async function handleExportClinicalReview() {
    if (exportingReview) return;
    setExportingReview(true);
    try {
      const packet = await exportClinicalReviewPacket(50);
      if (packet.summary.totalCards === 0) {
        Alert.alert('No cards to export', 'Add or generate flashcards in Library before exporting a clinical review packet.');
        return;
      }

      const filename = `barion-clinical-review-${packet.exportedAt.slice(0, 10)}.json`;
      const serialized = JSON.stringify(packet, null, 2);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        Alert.alert(
          'Clinical review packet exported',
          `Exported ${packet.summary.totalCards} de-identified cards (${packet.summary.verifiedEvidenceCount} with verified evidence).`,
        );
      } else {
        const file = new ExpoFile(Paths.cache, filename);
        if (!file.exists) file.create();
        file.write(serialized);
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(file.uri, {
            dialogTitle: 'Export Barion clinical review packet',
            mimeType: 'application/json',
            UTI: 'public.json',
          });
        } else {
          Alert.alert('Clinical review packet ready', `Saved ${packet.summary.totalCards} cards to ${file.uri}`);
        }
      }
    } catch (error) {
      Alert.alert(
        'Clinical review export failed',
        error instanceof Error ? error.message : 'Unable to export clinical review packet.',
      );
    } finally {
      setExportingReview(false);
    }
  }

  if (!report && loadError) return <ErrorState message={loadError} onRetry={() => void refresh()} />;
  if (!report) return <AppShell active="more"><LoadingState label="Calculating mastery and workload" /></AppShell>;

  const { totals, retention30d, forecast, deckBreakdown, weakHotspots } = report;
  const maxDayLoad = Math.max(1, ...forecast.days.map((day) => day.totalLoad));

  return (
    <>
    <AppShell active="more">
      <ScrollView contentContainerStyle={styles.container}>
        <LoadErrorNotice message={loadError} onRetry={() => void refresh()} />

        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <Ionicons name="stats-chart" size={26} color={colors.surface} />
          </View>
          <View style={styles.heroCopy}>
            <Text style={styles.eyebrow}>LOCAL LEARNING ANALYTICS</Text>
            <Text accessibilityRole="header" style={styles.title}>Mastery and workload</Text>
            <Text style={styles.heroBody}>
              Computed locally from append-only FSRS review logs, card stability, and your Study Profile guardrails.
            </Text>
          </View>
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Mastery breakdown</Text>
          <View style={styles.statsGrid}>
            <StatTile label="Total active" value={String(totals.totalCards)} />
            <StatTile label="Mastered" value={String(totals.masteredCount)} accent={colors.tealDark} />
            <StatTile label="Review" value={String(totals.reviewCount)} accent={colors.blueDark} />
            <StatTile label="Learning" value={String(totals.learningCount)} />
            <StatTile label="New" value={String(totals.newCount)} />
            <StatTile label="Weak" value={String(totals.weakCount)} accent="#9a5b09" />
            <StatTile label="Leeches" value={String(totals.leechCount)} accent={colors.red} />
            <StatTile label="Paused" value={String(totals.suspendedCount)} />
          </View>
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>30-day recall retention</Text>
          <View style={styles.statsGrid}>
            <StatTile
              label="Retention rate"
              value={retention30d.retentionRate === null ? 'No reviews' : `${retention30d.retentionRate}%`}
              accent={colors.tealDark}
            />
            <StatTile label="Passed / Lapsed" value={`${retention30d.passedReviews} / ${retention30d.lapsedReviews}`} />
            <StatTile
              label="Avg recall speed"
              value={retention30d.averageResponseMs === null ? '—' : `${(retention30d.averageResponseMs / 1000).toFixed(1)}s`}
            />
            <StatTile label="Active days" value={`${retention30d.activeDays} / 30`} />
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <View style={styles.headerCopy}>
              <Text accessibilityRole="header" style={styles.heading}>FSRS workload forecast</Text>
              <Text style={styles.meta}>
                Daily limit: {forecast.dailyReviewLimit} reviews · {forecast.dailyNewLimit} new · Avg {forecast.averageDuePerDay} due/day
                {forecast.overdueCount > 0 ? ` · ${forecast.overdueCount} overdue rolled into today` : ''}
              </Text>
            </View>
            <View style={styles.horizonActions}>
              <AppButton
                label="7 days"
                variant={horizonDays === 7 ? 'primary' : 'secondary'}
                onPress={() => setHorizonDays(7)}
              />
              <AppButton
                label="14 days"
                variant={horizonDays === 14 ? 'primary' : 'secondary'}
                onPress={() => setHorizonDays(14)}
              />
            </View>
          </View>

          {forecast.days.map((day) => {
            const widthPct = Math.min(100, Math.round((day.totalLoad / maxDayLoad) * 100));
            return (
              <View key={day.date} style={styles.forecastRow}>
                <View style={styles.forecastLabels}>
                  <Text style={styles.forecastDay}>{day.label}</Text>
                  <Text style={[styles.forecastCount, day.overLimit && styles.overLimitText]}>
                    {day.dueCount} due{day.estimatedNewCount > 0 ? ` + ${day.estimatedNewCount} new` : ''}
                    {day.overLimit ? ' · over limit' : ''}
                  </Text>
                </View>
                <View style={styles.barTrack}>
                  <View
                    style={[
                      styles.barFill,
                      day.overLimit && styles.barFillOverLimit,
                      { width: `${Math.max(day.totalLoad > 0 ? 4 : 0, widthPct)}%` },
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Deck mastery</Text>
          {deckBreakdown.length === 0 ? (
            <Text style={styles.meta}>No active decks yet.</Text>
          ) : (
            deckBreakdown.slice(0, visibleDecks).map((deck) => (
              <View key={deck.deckId} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text style={styles.rowTitle}>{deck.title}</Text>
                  <Text style={styles.meta}>
                    {deck.totalCards} cards · {deck.masteredCount} mastered · {deck.dueCount} due
                    {deck.weakCount > 0 ? ` · ${deck.weakCount} weak` : ''}
                    {deck.retentionRate !== null ? ` · ${deck.retentionRate}% 30d retention` : ''}
                  </Text>
                </View>
                <AppButton
                  label="Open deck"
                  variant="secondary"
                  onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.deckId } })}
                />
              </View>
            ))
          )}
          {deckBreakdown.length > visibleDecks ? (
            <AppButton label="Show more decks" variant="secondary" onPress={() => setVisibleDecks((v) => v + 20)} />
          ) : null}
        </View>

        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <View style={styles.headerCopy}>
              <Text accessibilityRole="header" style={styles.heading}>Weak concept hotspots</Text>
              <Text style={styles.meta}>Cards with missed reviews, test errors, or leech flags.</Text>
            </View>
            {weakHotspots.length > 0 ? (
              <View style={styles.horizonActions}>
                <AppButton
                  icon="sparkles-outline"
                  label="Coach with Bari"
                  variant="secondary"
                  onPress={() => setCoachOpen(true)}
                />
                <AppButton
                  icon="school-outline"
                  label="Practice weak cards"
                  variant="secondary"
                  onPress={() => router.push({ pathname: '/test', params: { scope: 'weak' } })}
                />
              </View>
            ) : null}
          </View>
          {weakHotspots.length === 0 ? (
            <Text style={styles.meta}>No weak concept hotspots detected right now.</Text>
          ) : (
            weakHotspots.map((card) => (
              <View key={card.cardId} style={styles.row}>
                <View style={styles.rowCopy}>
                  <Text numberOfLines={2} style={styles.rowTitle}>{card.prompt}</Text>
                  <Text style={styles.meta}>
                    {card.deckTitle} · weak score {card.weakScore} · {card.lapseCount} lapse{card.lapseCount === 1 ? '' : 's'}
                    {card.isLeech ? ' · Leech' : ''}
                  </Text>
                </View>
                <AppButton
                  label="Inspect card"
                  variant="secondary"
                  onPress={() => router.push({ pathname: '/card/[id]', params: { id: card.cardId } })}
                />
              </View>
            ))
          )}
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Smart Generation history</Text>
          <Text style={styles.meta}>Local log of baseline extraction and optional Cloud AI card builds on this device.</Text>
          {history && history.totalJobs > 0 ? (
            <>
              <View style={styles.statsGrid}>
                <StatTile label="Runs" value={String(history.totalJobs)} />
                <StatTile label="Published" value={String(history.totalPublishedCards)} accent={colors.tealDark} />
                <StatTile label="Held drafts" value={String(history.totalHeldCandidates)} accent="#9a5b09" />
                <StatTile label="Fallback rate" value={`${history.fallbackRate}%`} accent={history.fallbackRate > 30 ? colors.red : colors.blueDark} />
              </View>
              {history.recentJobs.slice(0, 6).map((job) => (
                <View key={job.id} style={styles.row}>
                  <View style={styles.rowCopy}>
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {job.sourceTitle || 'Study source'}
                    </Text>
                    <Text style={styles.meta}>
                      {job.modelId} · {job.publishedCardCount} published · {job.heldCandidateCount} held
                      {job.fallbackReason ? ` · fallback: ${job.fallbackReason}` : ''}
                    </Text>
                  </View>
                  {job.sourceId ? (
                    <AppButton
                      label="Open source"
                      variant="secondary"
                      onPress={() => router.push({ pathname: '/source/[id]', params: { id: job.sourceId! } })}
                    />
                  ) : null}
                </View>
              ))}
            </>
          ) : (
            <Text style={styles.meta}>No source generation runs recorded yet. Import notes or a PDF to see build history.</Text>
          )}
        </View>

        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <View style={styles.headerCopy}>
              <Text style={styles.heading}>Clinical & pilot review export</Text>
              <Text style={styles.meta}>
                Export up to 50 de-identified cards with attached source evidence and blank clinician adjudication fields for external pilot grading.
              </Text>
            </View>
            <AppButton
              disabled={exportingReview}
              label={exportingReview ? 'Exporting...' : 'Export clinical review packet (JSON)'}
              onPress={() => void handleExportClinicalReview()}
              variant="secondary"
            />
          </View>
        </View>
      </ScrollView>
    </AppShell>
    <BariChatModal
      visible={coachOpen}
      onClose={() => setCoachOpen(false)}
      contextType="general"
      contextId="weak-hotspots"
      contextTitle="Weak concept coach"
      evidence={weakCoachEvidence}
      resolveEvidence={resolveWeakEvidence}
      initialPrompt={weakCoachPrompt}
    />
    </>
  );
}

function StatTile({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <View style={styles.statTile}>
      <Text style={[styles.statValue, accent ? { color: accent } : null]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  barFill: { backgroundColor: colors.blue, borderRadius: radii.pill, height: '100%' },
  barFillOverLimit: { backgroundColor: colors.red },
  barTrack: { backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, height: 8, overflow: 'hidden', width: '100%' },
  card: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1, gap: 14, maxWidth: '100%', minWidth: 0, padding: 18, width: '100%' },
  container: { alignSelf: 'center', gap: 16, maxWidth: 960, padding: 18, paddingBottom: 48, width: '100%' },
  eyebrow: { color: '#c8dbf7', fontFamily: fonts.bold, fontSize: 10, letterSpacing: 1.1 },
  forecastCount: { color: colors.muted, fontFamily: fonts.semibold, fontSize: 12 },
  forecastDay: { color: colors.ink, fontFamily: fonts.bold, fontSize: 13 },
  forecastLabels: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between' },
  forecastRow: { gap: 5 },
  headerCopy: { flexBasis: 200, flexGrow: 1, gap: 4, maxWidth: '100%', minWidth: 0 },
  heading: { color: colors.ink, fontFamily: fonts.bold, fontSize: 18 },
  hero: { alignItems: 'center', backgroundColor: colors.ink, borderRadius: radii.lg, flexDirection: 'row', flexWrap: 'wrap', gap: 14, padding: 20 },
  heroBody: { color: '#d8e5f7', fontFamily: fonts.regular, fontSize: 13, lineHeight: 20 },
  heroCopy: { flexBasis: 200, flexGrow: 1, gap: 5, maxWidth: '100%', minWidth: 0 },
  heroIcon: { alignItems: 'center', backgroundColor: colors.blue, borderRadius: 15, height: 52, justifyContent: 'center', width: 52 },
  horizonActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  meta: { color: colors.muted, fontFamily: fonts.regular, fontSize: 12, lineHeight: 18 },
  overLimitText: { color: colors.red },
  row: { alignItems: 'center', backgroundColor: colors.canvas, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', padding: 12 },
  rowCopy: { flexBasis: 200, flexGrow: 1, gap: 3, maxWidth: '100%', minWidth: 0 },
  rowTitle: { color: colors.ink, fontFamily: fonts.bold, fontSize: 14 },
  sectionHeader: { alignItems: 'flex-start', flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
  statLabel: { color: colors.muted, fontFamily: fonts.medium, fontSize: 11 },
  statTile: { backgroundColor: colors.canvas, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexBasis: 120, flexGrow: 1, gap: 3, maxWidth: '100%', minWidth: 0, padding: 12 },
  statValue: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 20 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  title: { color: colors.surface, fontFamily: fonts.extraBold, fontSize: 24, lineHeight: 30 },
});
