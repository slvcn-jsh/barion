import { nowIso } from '@/domain/ids';
import { stripPotentialIdentifiers } from '@/evaluation/pilotExport';
import { listCardQualityFeedback } from '@/evaluation/qualityFeedback';
import { getDatabase } from '@/storage/database';

export const GENERATION_AUDIT_VERSION = '1.0.0';

type CardRow = {
  id: string; deckId: string; cardType: string; prompt: string; answer: string; status: string;
  learningObjective: string | null; qualityScore: number | null; qualityNotes: string | null;
};
type EvidenceRow = {
  cardId: string; segmentId: string; text: string; locator: string; sectionPath: string;
  supportScore: number; verificationStatus: string;
};
type CandidateRow = {
  id: string; jobId: string; segmentId: string | null; targetId: string | null; publishedCardId: string | null;
  cardType: string; question: string; answer: string; learningObjective: string; evidenceText: string;
  locator: string; qualityScore: number; qualityNotes: string; status: string; publicationDisposition: string;
  supportScore: number; verificationStatus: string; evaluationVersion: string; policyVersion: string;
  sanitizationReason: string | null; evaluationJson: string | null; originalCandidateJson: string | null;
};
type JobRow = {
  id: string; deckId: string | null; status: string; summary: string; purpose: string;
  generationMode: string | null; providerId: string; modelId: string; promptId: string; promptVersion: string;
  inputTokens: number | null; outputTokens: number | null; durationMs: number | null; attemptCount: number;
  remoteCandidateCount: number; publishedCardCount: number; heldCandidateCount: number;
  fallbackUsed: number; fallbackReason: string | null; failureReason: string | null; batchMetadataJson: string | null;
};

/** Read a local source audit. The caller controls whether and where this report is shared. */
export async function exportSourceGenerationAudit(
  sourceId: string,
  options: { includeQualityFeedback?: boolean } = {},
) {
  const db = await getDatabase();
  const source = await db.getFirstAsync<{ id: string; title: string; filename: string; deckId: string | null }>(
    `SELECT id, title, filename, default_deck_id AS deckId FROM sources
     WHERE id = ? AND deleted_at IS NULL AND archived_at IS NULL`, sourceId,
  );
  if (!source) throw new Error('This source is unavailable for a generation audit.');

  const cards = await db.getAllAsync<CardRow>(
    `SELECT c.id, c.deck_id AS deckId, c.card_type AS cardType, c.prompt, c.answer, c.status,
            q.learning_objective AS learningObjective, q.quality_score AS qualityScore, q.quality_notes AS qualityNotes
     FROM cards c JOIN notes n ON n.id = c.note_id JOIN sources s ON s.id = n.source_id
     JOIN decks d ON d.id = c.deck_id LEFT JOIN card_quality q ON q.card_id = c.id
     WHERE n.source_id = ? AND s.deleted_at IS NULL AND s.archived_at IS NULL
       AND c.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL
     ORDER BY c.created_at, c.id`, sourceId,
  );
  const evidence = await db.getAllAsync<EvidenceRow>(
    `SELECT e.card_id AS cardId, e.segment_id AS segmentId, e.evidence_text AS text,
            e.support_score AS supportScore, e.verification_status AS verificationStatus,
            sg.locator, sg.section_path AS sectionPath
     FROM card_evidence e JOIN source_segments sg ON sg.id = e.segment_id
     JOIN cards c ON c.id = e.card_id JOIN notes n ON n.id = c.note_id
     JOIN sources s ON s.id = n.source_id JOIN decks d ON d.id = c.deck_id
     WHERE n.source_id = ? AND sg.source_id = n.source_id
       AND s.deleted_at IS NULL AND s.archived_at IS NULL
       AND c.deleted_at IS NULL AND n.deleted_at IS NULL AND d.deleted_at IS NULL
     ORDER BY e.created_at, e.id`, sourceId,
  );
  const candidates = await db.getAllAsync<CandidateRow>(
    `SELECT c.id, c.job_id AS jobId, c.segment_id AS segmentId, c.target_id AS targetId,
            c.published_card_id AS publishedCardId, c.card_type AS cardType, c.question, c.answer,
            c.learning_objective AS learningObjective, c.evidence_text AS evidenceText, c.locator,
            c.quality_score AS qualityScore, c.quality_notes AS qualityNotes, c.status,
            c.publication_disposition AS publicationDisposition, c.support_score AS supportScore,
            c.verification_status AS verificationStatus, c.evaluation_version AS evaluationVersion,
            c.policy_version AS policyVersion, c.sanitization_reason AS sanitizationReason,
            c.evaluation_json AS evaluationJson, c.original_candidate_json AS originalCandidateJson
     FROM generated_candidates c JOIN generation_jobs j ON j.id = c.job_id
     JOIN sources s ON s.id = j.source_id LEFT JOIN source_segments sg ON sg.id = c.segment_id
     WHERE j.source_id = ? AND s.deleted_at IS NULL AND s.archived_at IS NULL
       AND (c.segment_id IS NULL OR sg.source_id = j.source_id)
       AND ((c.published_card_id IS NULL AND c.status <> 'approved') OR EXISTS (
         SELECT 1 FROM cards pc JOIN notes pn ON pn.id = pc.note_id JOIN decks pd ON pd.id = pc.deck_id
         WHERE pc.id = c.published_card_id AND pn.source_id = j.source_id
           AND pc.deleted_at IS NULL AND pn.deleted_at IS NULL AND pd.deleted_at IS NULL
       ))
     ORDER BY j.created_at, j.rowid, c.created_at, c.id`, sourceId,
  );
  const job = await db.getFirstAsync<JobRow>(
    `SELECT j.id, j.deck_id AS deckId, j.status, j.summary, j.purpose,
            j.generation_mode AS generationMode, j.provider_id AS providerId, j.model_id AS modelId,
            j.prompt_id AS promptId, j.prompt_version AS promptVersion, j.input_tokens AS inputTokens,
            j.output_tokens AS outputTokens, j.duration_ms AS durationMs, j.attempt_count AS attemptCount,
            j.remote_candidate_count AS remoteCandidateCount, j.published_card_count AS publishedCardCount,
            j.held_candidate_count AS heldCandidateCount, j.fallback_used AS fallbackUsed,
            j.fallback_reason AS fallbackReason, j.failure_reason AS failureReason,
            j.batch_metadata_json AS batchMetadataJson
     FROM generation_jobs j JOIN sources s ON s.id = j.source_id
     WHERE j.source_id = ? AND s.deleted_at IS NULL AND s.archived_at IS NULL
     ORDER BY j.created_at DESC, j.rowid DESC LIMIT 1`, sourceId,
  );

  const metadata = parseObject(job?.batchMetadataJson);
  const sourceCoverage = asObject(metadata?.sourceCoverage);
  const excluded = [source.id, source.title, source.filename, source.deckId, job?.id, job?.deckId,
    ...cards.flatMap((card) => [card.id, card.deckId]), ...evidence.map((row) => row.segmentId),
    ...candidates.flatMap((row) => [row.id, row.jobId, row.segmentId, row.targetId, row.publishedCardId]),
    ...stringArray(metadata?.missingTargetIds), ...stringArray(sourceCoverage?.unsentSegmentIds),
  ].filter((value): value is string => typeof value === 'string' && value.length > 0);
  const clean = (value: string | null | undefined) => {
    let text = value ?? '';
    for (const identifier of new Set(excluded)) text = text.split(identifier).join('[REDACTED_REFERENCE]');
    return stripPotentialIdentifiers(text);
  };
  const cardRefs = new Map(cards.map((card, index) => [card.id, itemRef('card', index)]));
  const jobRefs = new Map<string, string>();
  for (const candidate of candidates) {
    if (!jobRefs.has(candidate.jobId)) jobRefs.set(candidate.jobId, itemRef('job', jobRefs.size));
  }
  if (job && !jobRefs.has(job.id)) jobRefs.set(job.id, itemRef('job', jobRefs.size));
  const feedback = options.includeQualityFeedback ? await listCardQualityFeedback() : [];

  return {
    schemaVersion: GENERATION_AUDIT_VERSION,
    exportedAt: nowIso(),
    privacy: {
      identifierRemoval: 'best-effort' as const,
      notice: 'Automatic identifier stripping is best-effort. Source-derived text may still contain sensitive information; review before sharing.',
      qualityFeedbackIncluded: Boolean(options.includeQualityFeedback),
    },
    interpretation: {
      sourceSupport: 'Source support does not establish clinical truth.',
      reviewStatus: 'Automatic audit; not human-adjudicated or training-ready.',
      candidateScope: 'All candidate statuses across this source, excluding candidates linked to deleted cards and approved candidates without a current card.',
    },
    summary: {
      currentCardCount: cards.length,
      candidateCount: candidates.length,
      dispositionCounts: countValues(candidates.map((row) => clean(row.publicationDisposition))),
      candidateStatusCounts: countValues(candidates.map((row) => clean(row.status))),
    },
    latestJob: job ? {
      itemRef: jobRefs.get(job.id)!, status: clean(job.status), purpose: clean(job.purpose), summary: clean(job.summary),
      generationMode: clean(job.generationMode), provider: clean(job.providerId), model: clean(job.modelId),
      prompt: clean(job.promptId), promptVersion: clean(job.promptVersion),
      inputTokens: finiteNumber(job.inputTokens), outputTokens: finiteNumber(job.outputTokens),
      durationMs: finiteNumber(job.durationMs), attemptCount: finiteNumber(job.attemptCount),
      remoteCandidateCount: finiteNumber(job.remoteCandidateCount), publishedCardCount: finiteNumber(job.publishedCardCount),
      heldCandidateCount: finiteNumber(job.heldCandidateCount), fallbackUsed: Boolean(job.fallbackUsed),
      fallbackReason: clean(job.fallbackReason), failureReason: clean(job.failureReason),
      coverage: summarizeCoverage(metadata), selection: summarizeSelection(asObject(metadata?.selection), clean),
      metadataAvailable: metadata !== null,
    } : null,
    cards: cards.map((card) => ({
      itemRef: cardRefs.get(card.id)!, cardType: clean(card.cardType), status: clean(card.status),
      prompt: clean(card.prompt), answer: clean(card.answer), learningObjective: clean(card.learningObjective),
      qualityScore: finiteNumber(card.qualityScore), qualityNotes: clean(card.qualityNotes),
      evidence: evidence.filter((row) => row.cardId === card.id).map((row) => ({
        text: clean(row.text), locator: clean(row.locator), sectionPath: clean(row.sectionPath),
        supportScore: finiteNumber(row.supportScore), verificationStatus: clean(row.verificationStatus),
      })),
      ...(options.includeQualityFeedback ? {
        qualityFeedback: feedback.filter((entry) => entry.cardId === card.id).map((entry) => ({ rating: entry.rating })),
      } : {}),
    })),
    candidates: candidates.map((candidate, index) => ({
      itemRef: itemRef('candidate', index), jobRef: jobRefs.get(candidate.jobId)!,
      publishedCardRef: candidate.publishedCardId ? cardRefs.get(candidate.publishedCardId) ?? null : null,
      cardType: clean(candidate.cardType), question: clean(candidate.question), answer: clean(candidate.answer),
      learningObjective: clean(candidate.learningObjective), evidenceText: clean(candidate.evidenceText), locator: clean(candidate.locator),
      status: clean(candidate.status), publicationDisposition: clean(candidate.publicationDisposition),
      qualityScore: finiteNumber(candidate.qualityScore), qualityNotes: clean(candidate.qualityNotes),
      dropReason: clean(candidate.qualityNotes.match(/Omitted automatically:\s*([^.]*)/i)?.[1]) || null,
      reasonCodes: stringArray(parseObject(candidate.evaluationJson)?.reasonCodes).map(clean),
      supportScore: finiteNumber(candidate.supportScore), verificationStatus: clean(candidate.verificationStatus),
      evaluationVersion: clean(candidate.evaluationVersion), policyVersion: clean(candidate.policyVersion),
      sanitizationReason: clean(candidate.sanitizationReason),
      originalCandidate: summarizeOriginal(parseObject(candidate.originalCandidateJson), clean),
    })),
  };
}

function itemRef(kind: string, index: number) { return `${kind}-${String(index + 1).padStart(3, '0')}`; }
function finiteNumber(value: unknown): number | null { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function parseObject(value: string | null | undefined) {
  try { return value ? asObject(JSON.parse(value)) : null; } catch { return null; }
}
function stringArray(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; }
function stringListCount(value: unknown): number | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.length : null;
}
function countValues(values: string[]) {
  return Object.fromEntries([...new Set(values)].map((value) => [value, values.filter((item) => item === value).length]));
}
function numbersFrom(record: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map((key) => [key, finiteNumber(record[key])]));
}
function summarizeCoverage(metadata: Record<string, unknown> | null) {
  if (!metadata) return null;
  const source = asObject(metadata.sourceCoverage);
  return {
    ...numbersFrom(metadata, ['totalBatches', 'batchesCompleted', 'requestCount', 'totalConcepts', 'criticalConceptCount',
      'highConceptCount', 'coveredConceptCount', 'uncoveredCriticalCount', 'uncoveredHighCount',
      'repairAttemptedTargetCount', 'repairedTargetCount']),
    missingTargetCount: stringListCount(metadata.missingTargetIds),
    gapBatchUsed: typeof metadata.gapBatchUsed === 'boolean' ? metadata.gapBatchUsed : null,
    stoppedReason: ['all_concepts_covered', 'max_batches_reached', 'no_concepts', 'generation_failed'].includes(String(metadata.stoppedReason))
      ? String(metadata.stoppedReason) : null,
    sourceCoverage: source ? {
      ...numbersFrom(source, ['totalSegments', 'submittedSegments']),
      unsentSegmentCount: stringListCount(source.unsentSegmentIds),
    } : null,
  };
}
function summarizeSelection(selection: Record<string, unknown> | null, clean: (value: string) => string) {
  if (!selection) return null;
  const numericCounts = (value: unknown) => Object.fromEntries(Object.entries(asObject(value) ?? {})
    .filter(([, count]) => finiteNumber(count) !== null).map(([key, count]) => [clean(key), count as number]));
  return {
    ...numbersFrom(selection, ['rawCandidateCount', 'remoteCandidateCount', 'fallbackCandidateCount', 'publishableCandidateCount',
      'selectedCandidateCount', 'targetCoverageRate', 'droppedUnsafeCount', 'droppedLowQualityCount',
      'droppedDuplicateCount', 'droppedBudgetCount', 'publicationFailureCount']),
    dispositionCounts: numericCounts(selection.dispositionCounts), reasonCodeCounts: numericCounts(selection.reasonCodeCounts),
  };
}
function summarizeOriginal(original: Record<string, unknown> | null, clean: (value: string) => string) {
  if (!original) return null;
  return Object.fromEntries(['question', 'answer', 'cardType', 'learningObjective', 'evidenceText', 'locator']
    .filter((key) => typeof original[key] === 'string').map((key) => [key, clean(original[key] as string)]));
}
