import {
  summarizeGenerationHistory,
  type GenerationHistorySummary,
  type GenerationJobHistoryItem,
} from '@/analytics/generationHistory';
import {
  classifyCardMastery,
  computeRetentionSummary,
  projectDailyWorkload,
  type MasteryTotals,
  type RetentionSummary,
  type WorkloadForecast,
} from '@/analytics/mastery';
import {
  buildClinicalReviewPacket,
  type ClinicalReviewCardInput,
  type ClinicalReviewPacket,
} from '@/evaluation/pilotExport';
import { getDatabase } from '@/storage/database';
import { getStudyProfile } from './studyRepository';

export type { ClinicalReviewPacket, GenerationHistorySummary, GenerationJobHistoryItem };

export type DeckMasterySummary = {
  deckId: string;
  title: string;
  totalCards: number;
  masteredCount: number;
  weakCount: number;
  dueCount: number;
  retentionRate: number | null;
};

export type WeakConceptHotspot = {
  cardId: string;
  deckId: string;
  deckTitle: string;
  prompt: string;
  weakScore: number;
  lapseCount: number;
  isLeech: boolean;
};

export type MasteryAnalyticsReport = {
  totals: MasteryTotals;
  retention30d: RetentionSummary;
  forecast: WorkloadForecast;
  deckBreakdown: DeckMasterySummary[];
  weakHotspots: WeakConceptHotspot[];
};

export async function getMasteryAnalytics(days = 14): Promise<MasteryAnalyticsReport> {
  const db = await getDatabase();
  const profile = await getStudyProfile();
  const now = new Date();
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [cards, recentReviews] = await Promise.all([
    db.getAllAsync<{
      cardId: string;
      deckId: string;
      deckTitle: string;
      prompt: string;
      status: string;
      dueAt: string;
      lastReviewedAt: string | null;
      stability: number | null;
      fsrsCardJson: string | null;
      weakScore: number;
      lapseCount: number;
      isLeech: number;
      isSuspended: number;
      buriedUntil: string | null;
    }>(
      `SELECT cards.id AS cardId,
              cards.deck_id AS deckId,
              decks.title AS deckTitle,
              cards.prompt,
              cards.status,
              memory_states.due_at AS dueAt,
              memory_states.last_reviewed_at AS lastReviewedAt,
              memory_states.stability,
              memory_states.fsrs_card_json AS fsrsCardJson,
              COALESCE(card_learning_state.weak_score, 0) AS weakScore,
              COALESCE(card_learning_state.lapse_count, 0) AS lapseCount,
              COALESCE(card_learning_state.is_leech, 0) AS isLeech,
              COALESCE(card_learning_state.is_suspended, 0) AS isSuspended,
              card_learning_state.buried_until AS buriedUntil
       FROM cards
       JOIN decks ON decks.id = cards.deck_id
       JOIN memory_states ON memory_states.card_id = cards.id
       LEFT JOIN card_learning_state ON card_learning_state.card_id = cards.id
       WHERE cards.deleted_at IS NULL
         AND decks.deleted_at IS NULL
         AND decks.archived_at IS NULL`,
    ),
    db.getAllAsync<{
      cardId: string;
      deckId: string;
      rating: string;
      reviewedAt: string;
      responseTimeMs: number;
      revertedAt: string | null;
    }>(
      `SELECT card_id AS cardId,
              deck_id AS deckId,
              rating,
              reviewed_at AS reviewedAt,
              response_time_ms AS responseTimeMs,
              reverted_at AS revertedAt
       FROM review_events
       WHERE reviewed_at >= ?
         AND study_mode != 'preview'`,
      windowStart,
    ),
  ]);

  const totals: MasteryTotals = {
    totalCards: 0,
    newCount: 0,
    learningCount: 0,
    reviewCount: 0,
    masteredCount: 0,
    leechCount: 0,
    suspendedCount: 0,
    weakCount: 0,
  };

  const reviewedDueDates: string[] = [];
  let newCardCount = 0;

  const deckMap = new Map<
    string,
    {
      deckId: string;
      title: string;
      totalCards: number;
      masteredCount: number;
      weakCount: number;
      dueCount: number;
    }
  >();

  const hotspots: WeakConceptHotspot[] = [];

  for (const row of cards) {
    const isSuspended = Boolean(Number(row.isSuspended));
    const isLeech = Boolean(Number(row.isLeech));
    const weakScore = Number(row.weakScore ?? 0);
    const lapseCount = Number(row.lapseCount ?? 0);

    const bucket = classifyCardMastery({
      lastReviewedAt: row.lastReviewedAt,
      stability: row.stability === null ? null : Number(row.stability),
      fsrsCardJson: row.fsrsCardJson,
      isSuspended,
      isLeech,
    });

    totals.totalCards += 1;
    if (bucket === 'new') totals.newCount += 1;
    else if (bucket === 'learning') totals.learningCount += 1;
    else if (bucket === 'review') totals.reviewCount += 1;
    else if (bucket === 'mastered') totals.masteredCount += 1;
    else if (bucket === 'leech') totals.leechCount += 1;
    else if (bucket === 'suspended') totals.suspendedCount += 1;

    if (weakScore > 0) totals.weakCount += 1;
    if (weakScore > 0 || lapseCount > 0 || isLeech) {
      hotspots.push({
        cardId: row.cardId,
        deckId: row.deckId,
        deckTitle: row.deckTitle,
        prompt: row.prompt,
        weakScore,
        lapseCount,
        isLeech,
      });
    }

    const activeForStudy =
      !isSuspended &&
      row.status !== 'needs_review' &&
      (!row.buriedUntil || row.buriedUntil <= nowIso);

    if (activeForStudy) {
      if (row.lastReviewedAt) reviewedDueDates.push(row.dueAt);
      else newCardCount += 1;
    }

    let deckStats = deckMap.get(row.deckId);
    if (!deckStats) {
      deckStats = {
        deckId: row.deckId,
        title: row.deckTitle,
        totalCards: 0,
        masteredCount: 0,
        weakCount: 0,
        dueCount: 0,
      };
      deckMap.set(row.deckId, deckStats);
    }
    deckStats.totalCards += 1;
    if (bucket === 'mastered') deckStats.masteredCount += 1;
    if (weakScore > 0) deckStats.weakCount += 1;
    if (activeForStudy && row.dueAt <= nowIso) deckStats.dueCount += 1;
  }

  const retention30d = computeRetentionSummary(recentReviews, now, 30);
  const forecast = projectDailyWorkload({
    dueDates: reviewedDueDates,
    now,
    days,
    dailyReviewLimit: profile.dailyReviewLimit,
    dailyNewLimit: profile.dailyNewLimit,
    newCardCount,
  });

  const reviewsByDeck = new Map<string, typeof recentReviews>();
  for (const review of recentReviews) {
    const list = reviewsByDeck.get(review.deckId);
    if (list) list.push(review);
    else reviewsByDeck.set(review.deckId, [review]);
  }

  const deckBreakdown: DeckMasterySummary[] = [...deckMap.values()]
    .map((deck) => ({
      ...deck,
      retentionRate: computeRetentionSummary(reviewsByDeck.get(deck.deckId) ?? [], now, 30).retentionRate,
    }))
    .sort((left, right) => right.dueCount - left.dueCount || right.totalCards - left.totalCards || left.title.localeCompare(right.title));

  const weakHotspots = hotspots
    .sort((left, right) =>
      Number(right.isLeech) - Number(left.isLeech)
      || right.weakScore - left.weakScore
      || right.lapseCount - left.lapseCount
      || left.prompt.localeCompare(right.prompt),
    )
    .slice(0, 10);

  return {
    totals,
    retention30d,
    forecast,
    deckBreakdown,
    weakHotspots,
  };
}

export async function getGenerationHistory(limit = 20): Promise<GenerationHistorySummary> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const db = await getDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    sourceId: string | null;
    sourceTitle: string | null;
    status: string;
    purpose: string;
    providerId: string;
    modelId: string;
    generationMode: string | null;
    fallbackUsed: number;
    fallbackReason: string | null;
    publishedCardCount: number;
    heldCandidateCount: number;
    inputTokens: number | null;
    outputTokens: number | null;
    durationMs: number | null;
    createdAt: string;
  }>(
    `SELECT generation_jobs.id AS id,
            generation_jobs.source_id AS sourceId,
            sources.title AS sourceTitle,
            generation_jobs.status AS status,
            generation_jobs.purpose AS purpose,
            generation_jobs.provider_id AS providerId,
            generation_jobs.model_id AS modelId,
            generation_jobs.generation_mode AS generationMode,
            generation_jobs.fallback_used AS fallbackUsed,
            generation_jobs.fallback_reason AS fallbackReason,
            generation_jobs.published_card_count AS publishedCardCount,
            generation_jobs.held_candidate_count AS heldCandidateCount,
            generation_jobs.input_tokens AS inputTokens,
            generation_jobs.output_tokens AS outputTokens,
            generation_jobs.duration_ms AS durationMs,
            generation_jobs.created_at AS createdAt
     FROM generation_jobs
     LEFT JOIN sources ON sources.id = generation_jobs.source_id
     ORDER BY generation_jobs.created_at DESC
     LIMIT ?`,
    safeLimit,
  );

  const items: GenerationJobHistoryItem[] = rows.map((row) => ({
    id: row.id,
    sourceId: row.sourceId,
    sourceTitle: row.sourceTitle,
    status: row.status,
    purpose: row.purpose,
    providerId: row.providerId,
    modelId: row.modelId,
    generationMode: row.generationMode,
    fallbackUsed: Boolean(row.fallbackUsed),
    fallbackReason: row.fallbackReason,
    publishedCardCount: Number(row.publishedCardCount || 0),
    heldCandidateCount: Number(row.heldCandidateCount || 0),
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  }));

  return summarizeGenerationHistory(items);
}

/** Build an anonymized clinical review packet from active cards and attached evidence. */
export async function exportClinicalReviewPacket(limit = 50): Promise<ClinicalReviewPacket> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const db = await getDatabase();
  const rows = await db.getAllAsync<{
    cardId: string;
    deckId: string;
    deckTitle: string;
    cardType: string;
    prompt: string;
    answer: string;
    status: string;
    updatedAt: string;
    learningObjective: string | null;
    qualityScore: number | null;
    qualityNotes: string | null;
    evidenceText: string | null;
    supportScore: number | null;
    verificationStatus: string | null;
    locator: string | null;
    sectionPath: string | null;
  }>(
    `SELECT cards.id AS cardId,
            cards.deck_id AS deckId,
            decks.title AS deckTitle,
            cards.card_type AS cardType,
            cards.prompt AS prompt,
            cards.answer AS answer,
            cards.status AS status,
            cards.updated_at AS updatedAt,
            card_quality.learning_objective AS learningObjective,
            card_quality.quality_score AS qualityScore,
            card_quality.quality_notes AS qualityNotes,
            card_evidence.evidence_text AS evidenceText,
            card_evidence.support_score AS supportScore,
            card_evidence.verification_status AS verificationStatus,
            source_segments.locator AS locator,
            source_segments.section_path AS sectionPath
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     LEFT JOIN card_quality ON card_quality.card_id = cards.id
     LEFT JOIN card_evidence ON card_evidence.card_id = cards.id
     LEFT JOIN source_segments ON source_segments.id = card_evidence.segment_id
     WHERE cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
     ORDER BY cards.updated_at DESC, card_evidence.support_score DESC`,
  );

  const byCard = new Map<string, ClinicalReviewCardInput>();
  for (const row of rows) {
    const candidate: ClinicalReviewCardInput = {
      cardId: row.cardId,
      deckId: row.deckId,
      deckTitle: row.deckTitle,
      cardType: row.cardType,
      prompt: row.prompt,
      answer: row.answer,
      status: row.status,
      learningObjective: row.learningObjective ?? '',
      qualityScore: row.qualityScore,
      qualityNotes: row.qualityNotes ?? '',
      evidenceText: row.evidenceText,
      supportScore: row.supportScore,
      verificationStatus: row.verificationStatus,
      locator: row.locator,
      sectionPath: row.sectionPath,
      updatedAt: row.updatedAt,
    };

    const existing = byCard.get(row.cardId);
    if (!existing) {
      if (byCard.size >= safeLimit) break;
      byCard.set(row.cardId, candidate);
    } else if ((candidate.supportScore ?? -1) > (existing.supportScore ?? -1)) {
      byCard.set(row.cardId, candidate);
    }
  }

  return buildClinicalReviewPacket([...byCard.values()]);
}
