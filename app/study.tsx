import { useAuth } from '@/auth';
import { buildBariCardEvidence, retrieveRelevantSegmentsForQuery } from '@/ai/bariChat';
import { BariChatModal } from '@/components/BariChatModal';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { learnerAnswer } from '@/cards/answerView';
import { cardTrustSummary } from '@/cards/trust';
import { AppButton } from '@/components/AppButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FlipStudyCard } from '@/components/FlipStudyCard';
import { EmptyState, LoadingState } from '@/components/ScreenState';
import type {
  ActiveStudySession,
  ReviewRating,
  SourceSegment,
  StudyActivityOutcome,
  StudyCard,
  StudyProfile,
  StudyQueueEmptyReason,
} from '@/domain/types';
import { cloudTransmissionAllowed } from '@/privacy/preferences';
import { previewFsrsOutcomes } from '@/scheduler/fsrs';
import { initializeDatabase } from '@/storage/database';
import {
  getLatestActiveStudySession,
  getModeStudyQueue,
  getSourceSegmentsForDeck,
  getStudyProfile,
  getStudyQueueResult,
  markCardNeedsSourceReview,
  recordCardReview,
  startStudySession,
  undoLastReview,
} from '@/storage/repository';
import { triggerAutoCloudSyncIfEnabled } from '@/sync/autoSync';
import { syncCloudLibrary } from '@/sync/cloudSync';
import {
  chooseLearnActivity,
  effectiveMemoryPolicy,
  formatFsrsInterval,
  modeUsesAllActiveCards,
  parseStudyEngineMode,
  parseStudyLearningGoal,
  spacedSortLabel,
  STUDY_MODES,
} from '@/study/engine';
import { studyQueueEmptyCopy } from '@/study/availability';
import { recordStudyActivity } from '@/study/repository';
import { colors, fonts, radii, webFocusOutline } from '@/theme/colors';
import { recordCardQualityFeedback } from '@/evaluation/qualityFeedback';
import { evaluateShortAnswer } from '@/testing/shortAnswerGrading';

export default function StudyScreen() {
  const { session: authSession } = useAuth();
  const params = useLocalSearchParams<{ deckId?: string; moduleId?: string; focus?: string; mode?: string; size?: string; engine?: string; goal?: string }>();
  const [queue, setQueue] = useState<StudyCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const [startedAt, setStartedAt] = useState(Date.now());
  const [lastReviewed, setLastReviewed] = useState<StudyCard | null>(null);
  const [bariChatOpen, setBariChatOpen] = useState(false);
  const [sessionTotal, setSessionTotal] = useState(0);
  const [profile, setProfile] = useState<StudyProfile | null>(null);
  const [session, setSession] = useState<ActiveStudySession | null>(null);
  const [reviewHoldCard, setReviewHoldCard] = useState<StudyCard | null>(null);
  const [holdingReview, setHoldingReview] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const actionLock = useRef(false);
  const [recallDraft, setRecallDraft] = useState('');
  const [canCloudSync, setCanCloudSync] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<string | null>(null);
  const [feedbackByCardId, setFeedbackByCardId] = useState<Record<string, 'helpful' | 'unclear'>>({});
  const autoSyncedSession = useRef(false);

  const sessionComplete = !loading && queue.length === 0 && sessionTotal > 0;
  useEffect(() => {
    if (!sessionComplete || !authSession) {
      setCanCloudSync(false);
      autoSyncedSession.current = false;
      return;
    }
    let active = true;
    void cloudTransmissionAllowed('cloud-sync')
      .then((allowed) => {
        if (!active) return;
        setCanCloudSync(allowed);
        if (allowed && !autoSyncedSession.current) {
          autoSyncedSession.current = true;
          void triggerAutoCloudSyncIfEnabled({ force: true }).then((result) => {
            if (!active) return;
            if (result.outcome === 'synced') {
              setCloudSyncStatus(`Auto-synced to cloud (${result.pulledCount ?? 0} merged).`);
            }
          });
        }
      })
      .catch(() => {
        if (active) setCanCloudSync(false);
      });
    return () => {
      active = false;
    };
  }, [authSession, sessionComplete]);
  const [emptyReason, setEmptyReason] = useState<StudyQueueEmptyReason>('no-cards');

  const engineMode = parseStudyEngineMode(params.engine);
  const learningGoal = parseStudyLearningGoal(params.goal);
  const memoryPolicy = effectiveMemoryPolicy(engineMode, learningGoal);
  const modeDefinition = STUDY_MODES.find((mode) => mode.id === engineMode) ?? STUDY_MODES[0];

  const current = queue[0];
  const cardEvidence = useMemo(
    () => (current ? buildBariCardEvidence(current, current.evidence) : []),
    [current],
  );
  const deckSegmentsCache = useRef<{ deckId: string; segments: SourceSegment[] } | null>(null);
  const resolveStudyEvidence = useCallback(async (query: string) => {
    if (!current) return [];
    let segments: SourceSegment[] = [];
    if (deckSegmentsCache.current?.deckId === current.deckId) {
      segments = deckSegmentsCache.current.segments;
    } else {
      segments = await getSourceSegmentsForDeck(current.deckId);
      deckSegmentsCache.current = { deckId: current.deckId, segments };
    }
    const relevant = retrieveRelevantSegmentsForQuery(segments, query, 6);
    const seen = new Set<string>();
    const combined = [];
    for (const item of [...cardEvidence, ...relevant]) {
      if (!item.segmentId || seen.has(item.segmentId)) continue;
      seen.add(item.segmentId);
      combined.push(item);
      if (combined.length >= 8) break;
    }
    return combined;
  }, [current, cardEvidence]);
  const remaining = queue.length;
  const completed = Math.max(sessionTotal - remaining, 0);
  const progress = sessionTotal ? completed / sessionTotal : 0;
  const trust = current ? cardTrustSummary(current) : null;
  const learnActivity = current && engineMode === 'learn' ? chooseLearnActivity(current) : null;
  const intervalLabels = useMemo(() => {
    if (!current) return null;
    if (memoryPolicy === 'short-term') {
      return {
        again: spacedSortLabel('again'),
        hard: spacedSortLabel('hard'),
        good: spacedSortLabel('good'),
        easy: spacedSortLabel('easy'),
      };
    }
    const now = new Date();
    const preview = previewFsrsOutcomes(current.fsrsCardJson, now);
    return {
      again: formatFsrsInterval(preview.again, now),
      hard: formatFsrsInterval(preview.hard, now),
      good: formatFsrsInterval(preview.good, now),
      easy: formatFsrsInterval(preview.easy, now),
    };
  }, [current, memoryPolicy]);

  useEffect(() => () => { void Speech.stop(); }, []);

  useEffect(() => {
    if (engineMode !== 'audio' || !current) return;
    void Speech.stop().then(() => {
      Speech.speak(current.prompt, { language: 'en-US', rate: 0.94, useApplicationAudioSession: false });
    });
  }, [current, engineMode]);

  useEffect(() => {
    if (engineMode !== 'audio' || !current || !revealed) return;
    void Speech.stop().then(() => {
      Speech.speak(learnerAnswer(current.answer), { language: 'en-US', rate: 0.92, useApplicationAudioSession: false });
    });
  }, [current, engineMode, revealed]);

  const refresh = useCallback(async () => {
    setLoading(true);
    await initializeDatabase();
    const planSize = params.size === 'minimum' ? 'minimum' : 'normal';
    const sessionFocus = params.moduleId
      ? `module:${params.moduleId}${params.focus === 'weak' ? ':weak' : ''}`
      : params.focus;
    const requestedMode: ActiveStudySession['mode'] = params.focus === 'weak'
      ? 'weak'
      : params.mode === 'autopilot'
        ? 'autopilot'
        : 'deck';
    const [activeSession, nextProfile] = await Promise.all([
      getLatestActiveStudySession(),
      getStudyProfile(),
    ]);
    const canResume = Boolean(
      activeSession &&
        activeSession.engineMode === engineMode &&
        activeSession.learningGoal === learningGoal &&
        (!params.deckId || activeSession.deckId === params.deckId) &&
        (!sessionFocus || activeSession.focus === sessionFocus),
    );
    let nextSession = canResume ? activeSession : null;
    if (!nextSession) {
      let dueCards;
      if (modeUsesAllActiveCards(engineMode, learningGoal)) {
        dueCards = await getModeStudyQueue(params.deckId, params.moduleId, planSize === 'minimum' ? 5 : undefined);
        setEmptyReason('no-cards');
      } else {
        const queueResult = await getStudyQueueResult(
          params.deckId,
          params.focus === 'weak' ? 'weak' : undefined,
          planSize === 'minimum' ? 5 : undefined,
          params.moduleId,
        );
        dueCards = queueResult.cards;
        setEmptyReason(queueResult.emptyReason);
      }
      nextSession = dueCards.length
        ? await startStudySession({
            cards: dueCards,
            deckId: params.deckId,
            focus: sessionFocus,
            mode: requestedMode,
            planSize,
            engineMode,
            learningGoal,
          })
        : null;
    }
    const dueCards = nextSession?.cards ?? [];
    setSession(nextSession);
    setQueue(dueCards);
    setProfile(nextProfile);
    setSessionTotal(nextSession?.totalCount ?? dueCards.length);
    setRevealed(false);
    setRecallDraft('');
    setStartedAt(Date.now());
    setLastReviewed(null);
    setLoading(false);
  }, [engineMode, learningGoal, params.deckId, params.focus, params.mode, params.moduleId, params.size]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );

  function beginAction() {
    if (actionLock.current) return false;
    actionLock.current = true;
    setActionBusy(true);
    return true;
  }

  function endAction() {
    actionLock.current = false;
    setActionBusy(false);
  }

  async function grade(rating: ReviewRating) {
    if (!current || !beginAction()) {
      return;
    }

    try {
      const card = current;
      const responseTime = Date.now() - startedAt;
      if (memoryPolicy === 'fsrs') {
        await recordCardReview(
          card,
          rating,
          responseTime,
          engineMode === 'audio' ? 'audio' : engineMode === 'learn' ? 'learn' : 'scheduled',
          session?.id,
        );
        setLastReviewed(card);
        setQueue((items) => items.slice(1));
        setSession((value) => value ? { ...value, completedCount: value.completedCount + 1, cards: value.cards.filter((item) => item.id !== card.id) } : value);
      } else if (session) {
        const result = await recordStudyActivity({
          sessionId: session.id,
          card,
          engineMode,
          learningGoal,
          outcome: rating,
          responseTimeMs: responseTime,
        });
        setLastReviewed(null);
        setQueue((items) => result.requeue ? (items.length > 1 ? [...items.slice(1), items[0]] : items) : items.slice(1));
        setSession((value) => value ? {
          ...value,
          completedCount: value.completedCount + (result.requeue ? 0 : 1),
          cards: result.requeue
            ? (value.cards.length > 1 ? [...value.cards.slice(1), value.cards[0]] : value.cards)
            : value.cards.filter((item) => item.id !== card.id),
        } : value);
      }
      setRevealed(false);
      setRecallDraft('');
      setStartedAt(Date.now());
    } catch (error) {
      Alert.alert('Rating was not saved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      endAction();
    }
  }

  async function recordSimpleOutcome(outcome: StudyActivityOutcome) {
    if (!current || !session || !beginAction()) return;
    try {
      const card = current;
      const result = await recordStudyActivity({
        sessionId: session.id,
        card,
        engineMode,
        learningGoal,
        outcome,
        responseTimeMs: Date.now() - startedAt,
      });
      setQueue((items) => result.requeue ? (items.length > 1 ? [...items.slice(1), items[0]] : items) : items.slice(1));
      setSession((value) => value ? {
        ...value,
        completedCount: value.completedCount + (result.requeue ? 0 : 1),
        cards: result.requeue
          ? (value.cards.length > 1 ? [...value.cards.slice(1), value.cards[0]] : value.cards)
          : value.cards.filter((item) => item.id !== card.id),
      } : value);
      setRevealed(false);
      setRecallDraft('');
      setStartedAt(Date.now());
    } catch (error) {
      Alert.alert('Study action was not saved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      endAction();
    }
  }

  async function undo() {
    if (!lastReviewed || !beginAction()) {
      return;
    }

    try {
      const card = lastReviewed;
      const restored = await undoLastReview(card.id, session?.id);
      if (restored) {
        setQueue((items) => [card, ...items.filter((item) => item.id !== card.id)]);
        setLastReviewed(null);
        setSession((value) => value ? { ...value, completedCount: Math.max(0, value.completedCount - 1), cards: [card, ...value.cards.filter((item) => item.id !== card.id)] } : value);
        setRevealed(false);
        setRecallDraft('');
        setStartedAt(Date.now());
      }
    } catch (error) {
      Alert.alert('Undo was not saved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      endAction();
    }
  }

  function skip() {
    setQueue((items) => (items.length > 1 ? [...items.slice(1), items[0]] : items));
    setRevealed(false);
    setRecallDraft('');
    setStartedAt(Date.now());
  }

  function flip() {
    setRevealed((value) => !value);
  }

  function speakQuestion() {
    if (!current) return;
    void Speech.stop().then(() => Speech.speak(current.prompt, { language: 'en-US', rate: 0.94, useApplicationAudioSession: false }));
  }

  function speakAnswer() {
    if (!current) return;
    void Speech.stop().then(() => Speech.speak(learnerAnswer(current.answer), { language: 'en-US', rate: 0.92, useApplicationAudioSession: false }));
  }

  async function holdForSourceCheck() {
    if (!reviewHoldCard || holdingReview) {
      return;
    }

    setHoldingReview(true);
    try {
      await markCardNeedsSourceReview(reviewHoldCard.id, session?.id);
      setQueue((items) => items.filter((card) => card.id !== reviewHoldCard.id));
      setSession((value) =>
        value
          ? {
              ...value,
              totalCount: Math.max(0, value.totalCount - 1),
              cards: value.cards.filter((card) => card.id !== reviewHoldCard.id),
            }
          : value,
      );
      setSessionTotal((value) => Math.max(0, value - 1));
      setReviewHoldCard(null);
      setRevealed(false);
      setRecallDraft('');
      setStartedAt(Date.now());
    } catch (error) {
      Alert.alert('Card was not held', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setHoldingReview(false);
    }
  }

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (loading || !current || actionBusy || holdingReview || bariChatOpen || reviewHoldCard !== null) return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName?.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
      return;
    }

    if (event.code === 'Space' || event.key === ' ') {
      if (tag === 'BUTTON' || target?.getAttribute?.('role') === 'button') return;
      event.preventDefault();
      flip();
      return;
    }

    const lowerKey = event.key.toLowerCase();
    if (lowerKey === 'b') {
      event.preventDefault();
      setBariChatOpen(true);
      return;
    }
    if (lowerKey === 'u' && lastReviewed) {
      event.preventDefault();
      void undo();
      return;
    }

    if (
      revealed &&
      engineMode !== 'browse' &&
      engineMode !== 'basic-sort' &&
      engineMode !== 'loop-sort'
    ) {
      const ratingByKey: Record<string, ReviewRating> = {
        '1': 'again',
        '2': 'hard',
        '3': 'good',
        '4': 'easy',
      };
      const rating = ratingByKey[event.key];
      if (rating) {
        event.preventDefault();
        void grade(rating);
      }
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') {
      return;
    }
    const listener = (event: KeyboardEvent) => {
      keyHandlerRef.current(event);
    };
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
    };
  }, []);

  if (loading) {
    return <LoadingState label="Loading due queue" />;
  }

  if (!current) {
    if (sessionTotal > 0) {
      return (
        <ScrollView contentContainerStyle={styles.completeContainer}>
          <View style={styles.completeCard}>
            <View style={styles.completeIcon}><Ionicons name="checkmark" size={31} color={colors.surface} /></View>
            <Text style={styles.completeEyebrow}>{engineMode === 'fsrs' ? 'TODAY’S PLAN COMPLETE' : `${modeDefinition.title.toUpperCase()} COMPLETE`}</Text>
            <Text style={styles.completeTitle}>{sessionTotal} card{sessionTotal === 1 ? '' : 's'} finished</Text>
            <Text style={styles.completeBody}>
              {memoryPolicy === 'fsrs'
                ? 'Barion saved every rating and will bring each concept back when another retrieval is useful.'
                : memoryPolicy === 'short-term'
                  ? 'This practice pass was saved as short-term learning evidence without pretending it changed durable FSRS memory.'
                  : 'Browse progress was saved without changing card scheduling.'}
            </Text>
            <View style={styles.primaryActions}>
              <AppButton icon="home-outline" label="Back to today" onPress={() => router.replace('/')} />
              <AppButton icon="school-outline" label="Test weak concepts" variant="secondary" onPress={() => router.replace({ pathname: '/test', params: { scope: 'weak' } })} />
              {canCloudSync && authSession ? (
                <AppButton
                  disabled={syncingCloud}
                  icon="cloud-upload-outline"
                  label={syncingCloud ? 'Syncing to cloud…' : 'Sync progress to cloud'}
                  variant="secondary"
                  onPress={() => {
                    if (syncingCloud) return;
                    setSyncingCloud(true);
                    setCloudSyncStatus(null);
                    void syncCloudLibrary()
                      .then((res) => setCloudSyncStatus(`Synced to cloud (${res.pulledCount} merged).`))
                      .catch((err) => setCloudSyncStatus(err instanceof Error ? err.message : 'Cloud sync did not finish.'))
                      .finally(() => setSyncingCloud(false));
                  }}
                />
              ) : null}
              {lastReviewed ? <AppButton icon="arrow-undo-outline" label="Undo last rating" variant="quiet" onPress={() => void undo()} /> : null}
            </View>
            {cloudSyncStatus ? <Text accessibilityLiveRegion="polite" style={styles.completeBody}>{cloudSyncStatus}</Text> : null}
          </View>
        </ScrollView>
      );
    }
    const emptyCopy = modeUsesAllActiveCards(engineMode, learningGoal)
      ? studyQueueEmptyCopy('no-cards')
      : studyQueueEmptyCopy(emptyReason);
    if (emptyReason === 'daily-new-limit' && params.deckId) {
      return (
        <EmptyState title={emptyCopy.title} body={emptyCopy.body}>
          <View style={{ gap: 9, marginTop: 16, width: '100%', maxWidth: 300 }}>
            <AppButton
              icon="albums-outline"
              label="Browse all cards"
              onPress={() => router.replace({ pathname: '/study', params: { ...params, engine: 'browse' } })}
            />
            <AppButton
              icon="school-outline"
              label="Learn without daily limit"
              variant="secondary"
              onPress={() => router.replace({ pathname: '/study', params: { ...params, engine: 'loop-sort' } })}
            />
            <AppButton
              icon="options-outline"
              label="Adjust daily limit"
              variant="quiet"
              onPress={() => router.push('/profile')}
            />
          </View>
        </EmptyState>
      );
    }
    return (
      <EmptyState
        title={emptyCopy.title}
        body={emptyCopy.body}
      />
    );
  }

  return (
    <>
    <ScrollView contentContainerStyle={styles.container}>
      <View style={styles.sessionHeader}>
        <View style={styles.topline}>
          <Text style={styles.meta}>{params.focus === 'weak' ? `${remaining} weak` : `${remaining} in session`}</Text>
          <Text style={styles.meta}>
            {completed}/{sessionTotal} complete
          </Text>
        </View>
        <View style={styles.modeLine}>
          <View style={styles.modeBadge}><Ionicons name={engineMode === 'audio' ? 'headset-outline' : engineMode.includes('sort') ? 'swap-horizontal-outline' : 'school-outline'} size={14} color={colors.blueDark} /><Text style={styles.modeBadgeText}>{modeDefinition.title}</Text></View>
          <Text style={styles.memoryPolicy}>{memoryPolicy === 'fsrs' ? 'Long-term memory' : memoryPolicy === 'short-term' ? 'Short-term only' : 'No scheduling change'}</Text>
        </View>
        {session?.completedCount ? <View style={styles.resumeBadge}><Ionicons name="time-outline" size={14} color={colors.tealDark} /><Text style={styles.resumeText}>Saved plan resumed</Text></View> : null}
        {profile ? <Pressable accessibilityRole="button" onPress={() => router.push('/profile')} style={styles.profileChip}><Ionicons name="options-outline" size={14} color={colors.blueDark} /><Text style={styles.profileChipText}>{profile.reviewStyle.replace(/-/g, ' ')} · {profile.difficulty}</Text></Pressable> : null}
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${Math.min(progress * 100, 100)}%` }]} />
        </View>
      </View>

      {trust && trust.tone === 'review' ? (
        <View style={[styles.safetyNotice, trust.tone === 'review' && styles.safetyNoticeWarn]}>
          <Ionicons
            name={trust.tone === 'review' ? 'alert-circle-outline' : 'link-outline'}
            size={19}
            color={trust.tone === 'review' ? colors.warningText : colors.tealDark}
          />
          <Text style={[styles.safetyNoticeText, trust.tone === 'review' && styles.safetyNoticeTextWarn]}>
            This card is pending source confirmation and has been held out of normal study.
          </Text>
        </View>
      ) : null}

      {learnActivity ? (
        <View style={styles.activityHint}><Ionicons name="bulb-outline" size={17} color={colors.tealDark} /><Text style={styles.activityHintText}>This card uses {learnActivity}. Recall first, then reveal the answer.</Text></View>
      ) : null}

      {engineMode === 'learn' && !revealed ? (
        <View style={styles.recallPanel}>
          <Text style={styles.recallLabel}>YOUR RECALL · OPTIONAL</Text>
          <TextInput
            accessibilityLabel="Your recall before revealing"
            multiline
            onChangeText={setRecallDraft}
            placeholder={learnActivity === 'clinical reasoning' ? 'Reason through the case or say your answer aloud…' : 'Write the key idea, sequence, or explanation from memory…'}
            placeholderTextColor={colors.muted}
            style={styles.recallInput}
            value={recallDraft}
          />
          <Text style={styles.recallHelp}>This stays with the current card only. Barion will not falsely auto-grade free medical wording.</Text>
        </View>
      ) : null}

      <FlipStudyCard
        key={current.id}
        card={current}
        evidenceDisplay={profile?.evidenceDisplay}
        reviewStyle={profile?.reviewStyle}
        revealed={revealed}
        qualityFeedback={feedbackByCardId[current.id] ?? null}
        onQualityFeedback={(rating) => {
          setFeedbackByCardId((prev) => ({ ...prev, [current.id]: rating }));
          void recordCardQualityFeedback({
            cardId: current.id,
            deckId: current.deckId,
            rating,
            prompt: current.prompt,
            answer: current.answer,
            cardType: current.cardType,
          }).catch(() => {
            setFeedbackByCardId((previous) => {
              if (previous[current.id] !== rating) return previous;
              const next = { ...previous };
              delete next[current.id];
              return next;
            });
            Alert.alert('Feedback was not saved', 'Please try rating this card again.');
          });
        }}
        onFlip={flip}
      />

      {engineMode === 'learn' && revealed && recallDraft.trim() ? (() => {
        const advisory = evaluateShortAnswer(recallDraft, current.answer);
        const pct = Math.round(advisory.conceptCoverage * 100);
        return (
          <View style={styles.recallComparison}>
            <View style={styles.advisoryTopline}>
              <Text style={styles.recallLabel}>WHAT YOU RECALLED</Text>
              <Text
                style={[
                  styles.advisoryBadge,
                  advisory.verdict === 'polarity-mismatch'
                    ? styles.advisoryBadgeWarn
                    : advisory.verdict === 'strong-match'
                      ? styles.advisoryBadgeStrong
                      : styles.advisoryBadgeMid,
                ]}
              >
                {pct}% concept overlap
              </Text>
            </View>
            <Text style={styles.recallText}>{recallDraft.trim()}</Text>
            {advisory.missingTerms.length ? (
              <Text style={styles.recallHelp}>
                Check missing terms: {advisory.missingTerms.slice(0, 5).join(', ')}
              </Text>
            ) : null}
            {advisory.qualifierAlerts.map((alertText) => (
              <Text key={alertText} style={styles.advisoryAlert}>{alertText}</Text>
            ))}
            <Text style={styles.recallHelp}>Advisory only — compare meaning and required qualifiers before rating.</Text>
          </View>
        );
      })() : null}

      <AppButton icon="sparkles-outline" label="Ask Bari" variant="quiet" onPress={() => setBariChatOpen(true)} />

      {engineMode === 'audio' ? (
        <View style={styles.audioBar}>
          <AppButton icon="volume-high-outline" label="Question" variant="secondary" onPress={speakQuestion} />
          <AppButton disabled={!revealed} icon="volume-medium-outline" label="Answer" variant="secondary" onPress={speakAnswer} />
          <AppButton icon="stop-circle-outline" label="Stop audio" variant="quiet" onPress={() => void Speech.stop()} />
        </View>
      ) : null}

      {!revealed ? (
        <View style={styles.primaryActions}>
          <AppButton disabled={actionBusy} label={engineMode === 'learn' ? 'Compare answer' : 'Reveal'} icon="eye-outline" onPress={() => setRevealed(true)} />
          <AppButton disabled={actionBusy} label="Skip" icon="play-skip-forward-outline" variant="secondary" onPress={skip} />
          <AppButton
            disabled={holdingReview || actionBusy}
            label="Hold for source check"
            icon="alert-circle-outline"
            variant="quiet"
            onPress={() => setReviewHoldCard(current)}
          />
        </View>
      ) : (
        <>
          {engineMode === 'browse' ? (
            <AppButton disabled={actionBusy} icon="arrow-forward" label={remaining === 1 ? 'Finish browsing' : 'Next card'} onPress={() => void recordSimpleOutcome('viewed')} />
          ) : engineMode === 'basic-sort' || engineMode === 'loop-sort' ? (
            <View style={styles.sortGrid}>
              <RatingButton disabled={actionBusy} label="Still learning" helper={engineMode === 'loop-sort' ? 'Returns in this round' : 'Save for practice'} tone="danger" onPress={() => void recordSimpleOutcome('learning')} />
              <RatingButton disabled={actionBusy} label="Know" helper="Clear for this round" tone="calm" onPress={() => void recordSimpleOutcome('known')} />
            </View>
          ) : (
            <View style={styles.gradeGrid}>
              <RatingButton disabled={actionBusy} label="Again" helper={intervalLabels?.again ?? 'Soon'} tone="danger" onPress={() => void grade('again')} />
              <RatingButton disabled={actionBusy} label="Hard" helper={intervalLabels?.hard ?? 'Soon'} tone="warn" onPress={() => void grade('hard')} />
              <RatingButton disabled={actionBusy} label="Good" helper={intervalLabels?.good ?? 'Later'} tone="primary" onPress={() => void grade('good')} />
              <RatingButton disabled={actionBusy} label="Easy" helper={intervalLabels?.easy ?? 'Later'} tone="calm" onPress={() => void grade('easy')} />
            </View>
          )}
          <AppButton
            disabled={holdingReview || actionBusy}
            label="Answer is confusing or unsafe"
            icon="alert-circle-outline"
            variant="secondary"
            onPress={() => setReviewHoldCard(current)}
          />
        </>
      )}

      {lastReviewed ? (
        <AppButton disabled={actionBusy} label="Undo Last Rating" icon="arrow-undo-outline" variant="secondary" onPress={undo} />
      ) : null}
      {Platform.OS === 'web' ? (
        <Text style={styles.shortcutHint}>
          Shortcuts: Space flip · {engineMode === 'browse' || engineMode === 'basic-sort' || engineMode === 'loop-sort' ? 'B Ask Bari · U undo' : '1–4 rate · B Ask Bari · U undo'}
        </Text>
      ) : null}
    </ScrollView>
    <ConfirmDialog
      body="This card will be removed from study and tests, flagged as needing a source check, and kept recoverable in Manage Library."
      busy={holdingReview}
      confirmLabel="Hold card"
      title="Hold this card for source review?"
      visible={reviewHoldCard !== null}
      onCancel={() => setReviewHoldCard(null)}
      onConfirm={() => void holdForSourceCheck()}
    />
    {current ? (
      <BariChatModal
        visible={bariChatOpen}
        onClose={() => setBariChatOpen(false)}
        contextType="card"
        contextId={current.id}
        contextTitle={current.prompt}
        evidence={cardEvidence}
        resolveEvidence={resolveStudyEvidence}
      />
    ) : null}
    </>
  );
}

function RatingButton({
  label,
  helper,
  tone,
  disabled = false,
  onPress,
}: {
  label: string;
  helper: string;
  tone: 'danger' | 'warn' | 'primary' | 'calm';
  disabled?: boolean;
  onPress: () => void;
}) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.ratingButton,
        styles[tone],
        disabled && styles.ratingDisabled,
        hovered && !disabled && !pressed && styles.ratingHovered,
        focused && !disabled && styles.ratingFocused,
        pressed && !disabled && styles.ratingPressed,
      ]}
    >
      <Text style={[styles.ratingLabel, tone === 'danger' && styles.ratingLabelOnDark]}>
        {label}
      </Text>
      <Text style={[styles.ratingHelper, tone === 'danger' && styles.ratingHelperOnDark]}>
        {helper}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  activityHint: { alignItems: 'center', backgroundColor: colors.surfaceTeal, borderRadius: radii.sm, flexDirection: 'row', gap: 8, padding: 11 },
  activityHintText: { color: colors.tealDark, flex: 1, fontFamily: fonts.semibold, fontSize: 11, lineHeight: 17 },
  audioBar: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 10 },
  calm: {
    backgroundColor: colors.successSurface,
    borderColor: colors.successBorder,
  },
  completeBody: { color: colors.muted, fontFamily: fonts.regular, fontSize: 14, lineHeight: 22, maxWidth: 520, textAlign: 'center' },
  completeCard: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1, gap: 12, maxWidth: 620, padding: 30, width: '100%' },
  completeContainer: { alignItems: 'center', justifyContent: 'center', minHeight: '100%', padding: 20 },
  completeEyebrow: { color: colors.tealDark, fontFamily: fonts.bold, fontSize: 10, letterSpacing: 1.2 },
  completeIcon: { alignItems: 'center', backgroundColor: colors.green, borderRadius: 999, height: 64, justifyContent: 'center', width: 64 },
  completeTitle: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 25, lineHeight: 32, textAlign: 'center' },
  container: {
    gap: 16,
    marginHorizontal: 'auto',
    maxWidth: 820,
    padding: 18,
    paddingBottom: 36,
    width: '100%',
  },
  danger: {
    backgroundColor: colors.red,
    borderColor: colors.red,
  },
  gradeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  meta: {
    color: colors.muted,
    fontFamily: fonts.bold,
    fontSize: 13,
    textTransform: 'uppercase',
  },
  memoryPolicy: { color: colors.muted, fontFamily: fonts.semibold, fontSize: 10 },
  modeBadge: { alignItems: 'center', backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, flexDirection: 'row', gap: 5, paddingHorizontal: 9, paddingVertical: 6 },
  modeBadgeText: { color: colors.blueDark, fontFamily: fonts.bold, fontSize: 10 },
  modeLine: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
  primary: {
    backgroundColor: colors.surfaceTeal,
    borderColor: colors.tealBorder,
  },
  primaryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  progressFill: {
    backgroundColor: colors.blue,
    borderRadius: 999,
    height: '100%',
  },
  progressTrack: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: 999,
    height: 8,
    overflow: 'hidden',
  },
  profileChip: { alignItems: 'center', alignSelf: 'flex-start', backgroundColor: colors.surfaceMuted, borderRadius: radii.pill, flexDirection: 'row', gap: 6, paddingHorizontal: 10, paddingVertical: 7 },
  profileChipText: { color: colors.blueDark, fontFamily: fonts.bold, fontSize: 10, textTransform: 'capitalize' },
  advisoryAlert: { color: colors.warningText, fontFamily: fonts.semibold, fontSize: 11, lineHeight: 17 },
  advisoryBadge: { borderRadius: radii.pill, fontFamily: fonts.bold, fontSize: 10, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 4 },
  advisoryBadgeMid: { backgroundColor: colors.surfaceMuted, color: colors.blueDark },
  advisoryBadgeStrong: { backgroundColor: colors.successSurface, color: colors.tealDark },
  advisoryBadgeWarn: { backgroundColor: colors.warningSurface, color: colors.warningText },
  advisoryTopline: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', maxWidth: '100%' },
  recallComparison: { backgroundColor: colors.surface, borderColor: colors.lineStrong, borderRadius: radii.md, borderWidth: 1, gap: 7, maxWidth: '100%', padding: 14 },
  recallHelp: { color: colors.muted, fontFamily: fonts.regular, fontSize: 10, lineHeight: 16 },
  recallInput: { backgroundColor: colors.canvas, borderColor: colors.lineStrong, borderRadius: radii.sm, borderWidth: 1, color: colors.ink, fontFamily: fonts.medium, fontSize: 14, lineHeight: 21, minHeight: 86, padding: 12, textAlignVertical: 'top' },
  recallLabel: { color: colors.blueDark, fontFamily: fonts.bold, fontSize: 9, letterSpacing: 0.9 },
  recallPanel: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, gap: 8, padding: 14 },
  recallText: { color: colors.ink, fontFamily: fonts.semibold, fontSize: 13, lineHeight: 20 },
  ratingButton: {
    borderRadius: radii.md,
    borderWidth: 1,
    flex: 1,
    gap: 4,
    minHeight: 64,
    minWidth: 148,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  ratingDisabled: {
    opacity: 0.5,
  },
  ratingFocused: {
    borderColor: colors.blueDark,
    borderWidth: 2,
    ...webFocusOutline,
  },
  ratingHovered: {
    opacity: 0.92,
  },
  ratingHelper: {
    color: colors.inkSoft,
    fontFamily: fonts.semibold,
    fontSize: 12,
  },
  ratingHelperOnDark: {
    color: colors.surface,
    opacity: 0.9,
  },
  ratingLabel: {
    color: colors.ink,
    fontFamily: fonts.bold,
    fontSize: 16,
  },
  ratingLabelOnDark: {
    color: colors.surface,
  },
  ratingPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.99 }],
  },
  resumeBadge: { alignItems: 'center', alignSelf: 'flex-start', backgroundColor: colors.surfaceTeal, borderRadius: radii.pill, flexDirection: 'row', gap: 6, paddingHorizontal: 10, paddingVertical: 7 },
  resumeText: { color: colors.tealDark, fontFamily: fonts.bold, fontSize: 10 },
  sessionHeader: {
    gap: 10,
  },
  sortGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  safetyNotice: {
    alignItems: 'center',
    backgroundColor: colors.surfaceTeal,
    borderColor: colors.tealBorder,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 9,
    padding: 12,
  },
  safetyNoticeText: {
    color: colors.tealDark,
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 18,
  },
  safetyNoticeTextWarn: {
    color: colors.warningText,
  },
  safetyNoticeWarn: {
    backgroundColor: colors.warningSurface,
    borderColor: colors.warningBorder,
  },
  shortcutHint: {
    color: colors.muted,
    fontFamily: fonts.medium,
    fontSize: 11,
    textAlign: 'center',
  },
  topline: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  warn: {
    backgroundColor: colors.warningSurface,
    borderColor: colors.warningBorder,
  },
});
