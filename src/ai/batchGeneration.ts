import type { ConceptTarget } from '@/ingestion/concepts';
import { selectSegmentsForConcept } from '@/ingestion/concepts';
import type { ParsedSegment } from '@/ingestion/types';
import type { CardGenerationInput, GroundedCardCandidate, GroundedCardGenerationResult, CardGenerationProvider } from '@/ai/types';
import { generateGroundedCards } from '@/ai/generate';
import { isAutoStudyEligible } from '@/ai/publicationPolicy';
import { coveredTargetIds } from '@/ai/targetCoverage';
import { evaluateGatewayCardQuality } from '@/ai/cardQuality';
import { AUTO_PUBLISH_QUALITY_SCORE } from '@/ingestion/drafts';

export const BATCH_SIZE = 16;
export const MAX_BATCHES = 8;
export const MAX_BATCH_SEGMENT_CHARS = 60_000;
const SEGMENTS_PER_CONCEPT = 3;

export type BatchPlan = {
  batches: ConceptBatch[];
  totalConcepts: number;
  criticalConceptCount: number;
  highConceptCount: number;
};

export type ConceptBatch = {
  batchIndex: number;
  concepts: ConceptTarget[];
  segmentIds: string[];
};

export type BatchResult = {
  batchIndex: number;
  requestId?: string;
  requestIds?: string[];
  segmentIds?: string[];
  candidates: GroundedCardCandidate[];
  generationResult: GroundedCardGenerationResult;
  conceptsAttempted: string[];
  conceptsCovered: string[];
};

export type CoverageState = {
  coveredTargetIds: Set<string>;
  batchesCompleted: number;
  totalCandidates: number;
  remoteCandidateCount: number;
  fallbackCandidateCount: number;
  remoteAIUsed: boolean;
  anyFallback: boolean;
};

export type BatchMetadata = {
  requestCount?: number;
  sourceCoverage?: {
    totalSegments: number;
    submittedSegments: number;
    unsentSegmentIds: string[];
  };
  totalBatches: number;
  batchesCompleted: number;
  totalConcepts: number;
  criticalConceptCount: number;
  highConceptCount: number;
  coveredConceptCount: number;
  uncoveredCriticalCount: number;
  uncoveredHighCount: number;
  gapBatchUsed: boolean;
  repairAttemptedTargetCount: number;
  repairedTargetCount: number;
  missingTargetIds: string[];
  batchDiagnostics: {
    batchIndex: number;
    attemptedTargetCount: number;
    coveredTargetCount: number;
    candidateCount: number;
    remoteCandidateCount: number;
    fallbackUsed: boolean;
    fallbackReason?: string;
  }[];
  stoppedReason: 'all_concepts_covered' | 'max_batches_reached' | 'no_concepts' | 'generation_failed';
  selection?: {
    rawCandidateCount: number;
    remoteCandidateCount: number;
    fallbackCandidateCount: number;
    publishableCandidateCount: number;
    selectedCandidateCount: number;
    targetCoverageRate: number;
    dispositionCounts: Record<'PUBLISH' | 'SANITIZE' | 'REVIEW' | 'REJECT' | 'UNEVALUATED', number>;
    droppedUnsafeCount: number;
    droppedLowQualityCount: number;
    droppedDuplicateCount: number;
    droppedBudgetCount: number;
    publicationFailureCount: number;
    reasonCodeCounts: Record<string, number>;
  };
};

export type BatchGenerationSummary = {
  conceptTargets?: ConceptTarget[];
  sourceSegmentIds?: string[];
  allBatchResults: BatchResult[];
  allCandidates: GroundedCardCandidate[];
  coverage: CoverageState;
  batchMetadata: BatchMetadata;
};

export function planConceptBatches(
  concepts: ConceptTarget[],
  batchSize: number = BATCH_SIZE,
  maxBatches: number = MAX_BATCHES,
): BatchPlan {
  const criticalConceptCount = concepts.filter((c) => c.importance === 'critical').length;
  const highConceptCount = concepts.filter((c) => c.importance === 'high').length;
  const prioritized = [
    ...concepts.filter((c) => c.importance === 'critical'),
    ...concepts.filter((c) => c.importance === 'high'),
    ...concepts.filter((c) => c.importance === 'standard'),
  ];
  const batchCount = prioritized.length > batchSize
    ? Math.min(maxBatches, Math.ceil(prioritized.length / batchSize))
    : (prioritized.length > 0 ? 1 : 0);
  const effectiveBatchSize = batchCount > 1
    ? Math.min(batchSize, Math.ceil(prioritized.length / batchCount))
    : batchSize;
  const batches: ConceptBatch[] = [];
  for (let i = 0; i < prioritized.length && batches.length < maxBatches; i += effectiveBatchSize) {
    const batch = prioritized.slice(i, i + effectiveBatchSize);
    const segmentIdSet = new Set<string>();
    for (const concept of batch) {
      for (const id of concept.segmentIds) segmentIdSet.add(id);
    }
    batches.push({ batchIndex: batches.length, concepts: batch, segmentIds: [...segmentIdSet] });
  }
  return { batches, totalConcepts: concepts.length, criticalConceptCount, highConceptCount };
}

export function selectBatchSegments(
  batch: ConceptBatch,
  allSegments: ParsedSegment[],
  maxChars: number = MAX_BATCH_SEGMENT_CHARS,
): ParsedSegment[] {
  const seen = new Set<string>();
  const result: ParsedSegment[] = [];
  let totalChars = 0;
  const segmentsByConcept = batch.concepts.map((concept) => (
    selectSegmentsForConcept(concept, allSegments, SEGMENTS_PER_CONCEPT)
  ));
  for (let rank = 0; rank < SEGMENTS_PER_CONCEPT; rank += 1) {
    for (const relevant of segmentsByConcept) {
      const seg = relevant[rank];
      if (!seg || seen.has(seg.id)) continue;
      if (result.length > 0 && totalChars + seg.text.length > maxChars) continue;
      seen.add(seg.id);
      result.push(seg);
      totalChars += seg.text.length;
    }
  }
  return result;
}

function capSegmentsToCharBudget(segments: ParsedSegment[], maxChars: number = MAX_BATCH_SEGMENT_CHARS): ParsedSegment[] {
  const result: ParsedSegment[] = [];
  let totalChars = 0;
  for (const segment of segments) {
    if (result.length > 0 && totalChars + segment.text.length > maxChars) continue;
    result.push(segment);
    totalChars += segment.text.length;
  }
  return result;
}

export function computeCoveredTargets(
  candidates: GroundedCardCandidate[],
  concepts: ConceptTarget[],
): string[] {
  return coveredTargetIds(
    candidates,
    concepts,
    (candidate) => Boolean(
      candidate.evaluation
      && isAutoStudyEligible(candidate.evaluation.publicationDisposition)
      && candidateQuality(candidate) >= AUTO_PUBLISH_QUALITY_SCORE
    ),
  );
}

function candidateQuality(candidate: GroundedCardCandidate) {
  return typeof candidate.qualityScore === 'number'
    ? candidate.qualityScore
    : evaluateGatewayCardQuality(candidate);
}

export function isCompletionCriteria(
  coverage: CoverageState,
  plan: BatchPlan,
  maxBatches: number = MAX_BATCHES,
): boolean {
  if (coverage.batchesCompleted >= maxBatches) return true;
  const allConcepts = plan.batches.flatMap((b) => b.concepts);
  return allConcepts.length > 0 && allConcepts.every((concept) => coverage.coveredTargetIds.has(concept.id));
}

export function buildGapBatch(
  concepts: ConceptTarget[],
  coverage: CoverageState,
  allSegments: ParsedSegment[],
  existingBatchCount: number,
): ConceptBatch | null {
  const uncovered = concepts.filter((concept) => !coverage.coveredTargetIds.has(concept.id));
  if (!uncovered.length) return null;
  const segmentIdSet = new Set<string>();
  for (const concept of uncovered) {
    const segs = selectSegmentsForConcept(concept, allSegments, SEGMENTS_PER_CONCEPT);
    for (const seg of segs) segmentIdSet.add(seg.id);
  }
  return { batchIndex: existingBatchCount, concepts: uncovered, segmentIds: [...segmentIdSet] };
}

export async function runBatchedGeneration(
  provider: CardGenerationProvider,
  requestId: string,
  sourceId: string,
  sourceTitle: string,
  concepts: ConceptTarget[],
  allSegments: ParsedSegment[],
  options: {
    batchSize?: number;
    maxBatches?: number;
    concurrency?: number;
    excludeTopics?: string[];
    onBatchComplete?: (result: BatchResult) => Promise<void>;
    resumeBatches?: BatchResult[];
    completedRequests?: Record<string, GroundedCardGenerationResult>;
    onRequestComplete?: (id: string, result: GroundedCardGenerationResult) => Promise<void>;
  } = {},
): Promise<BatchGenerationSummary> {
  const maxBatches = Math.max(1, Math.min(MAX_BATCHES, Math.floor(options.maxBatches ?? MAX_BATCHES)));
  const plan = planConceptBatches(concepts, options.batchSize ?? BATCH_SIZE, maxBatches);
  const allBatchResults = [...(options.resumeBatches ?? [])];
  const allCandidates = allBatchResults.flatMap((batch) => batch.candidates);
  const completedRequests = { ...options.completedRequests };
  const requestedIds = new Set(Object.keys(completedRequests));
  for (const batch of allBatchResults) {
    for (const id of batch.requestIds ?? [batch.requestId ?? batch.generationResult.provenance.requestId]) {
      requestedIds.add(id);
    }
  }
  const coverage: CoverageState = {
    coveredTargetIds: new Set(allBatchResults.flatMap((batch) => batch.conceptsCovered)),
    batchesCompleted: allBatchResults.length,
    totalCandidates: allCandidates.length,
    remoteCandidateCount: allBatchResults.reduce((total, batch) => total + batch.generationResult.provenance.remoteCandidateCount, 0),
    fallbackCandidateCount: 0,
    remoteAIUsed: allBatchResults.length > 0,
    anyFallback: false,
  };
  const submittedSegmentIds = new Set<string>();
  const conceptSegmentIds = new Set<string>();
  const coveredTopics = collectCoveredTopics(allCandidates);
  const exclusions = () => [...new Set([...(options.excludeTopics ?? []), ...coveredTopics])].slice(0, 50);
  const hasBatch = (id: string) => allBatchResults.some((batch) => (
    (batch.requestId ?? batch.generationResult.provenance.requestId) === id
  ));
  const canRequest = (id: string) => Boolean(completedRequests[id]) || requestedIds.size < maxBatches;
  const plannedSegments = new Set(plan.batches.flatMap((batch) => selectBatchSegments(batch, allSegments).map((segment) => segment.id)));
  const primaryRequestIds = plan.batches
    .filter((batch) => selectBatchSegments(batch, allSegments).length > 0)
    .map((batch) => `${requestId}-b${batch.batchIndex}`);
  const reservedSweepIds = buildPageSweepChunks(allSegments, plannedSegments).map((_, index) => `${requestId}-sweep-${index}`);
  const canRepair = (id: string) => Boolean(completedRequests[id]) || (
    requestedIds.size
      + primaryRequestIds.filter((key) => !requestedIds.has(key)).length
      + reservedSweepIds.filter((key) => !requestedIds.has(key)).length < maxBatches
  );
  const generate: typeof generateGroundedCards = async (currentProvider, input) => {
    const cached = completedRequests[input.requestId];
    if (cached) return cached;
    if (!canRequest(input.requestId)) throw new Error('Generation request budget exhausted.');
    // Reserve synchronously before awaiting so concurrent waves share one request budget.
    requestedIds.add(input.requestId);
    const result = await generateGroundedCards(currentProvider, input);
    completedRequests[input.requestId] = result;
    await options.onRequestComplete?.(input.requestId, result);
    return result;
  };
  const recordSegments = (segments: ParsedSegment[], isConceptBatch: boolean) => {
    for (const segment of segments) {
      submittedSegmentIds.add(segment.id);
      if (isConceptBatch) conceptSegmentIds.add(segment.id);
    }
  };
  const appendBatch = async (
    id: string,
    segments: ParsedSegment[],
    result: GroundedCardGenerationResult,
    attempted: ConceptTarget[],
    preferredIndex?: number,
  ) => {
    const covered = computeCoveredTargets(result.candidates, concepts);
    const nextIndex = Math.max(plan.batches.length - 1, ...allBatchResults.map((batch) => batch.batchIndex)) + 1;
    const batch: BatchResult = {
      batchIndex: preferredIndex !== undefined && !allBatchResults.some((saved) => saved.batchIndex === preferredIndex)
        ? preferredIndex : nextIndex,
      requestId: id,
      requestIds: [id, `${id}-smart-repair`].filter((key) => requestedIds.has(key)),
      segmentIds: segments.map((segment) => segment.id),
      candidates: result.candidates,
      generationResult: result,
      conceptsAttempted: attempted.map((concept) => concept.term),
      conceptsCovered: covered,
    };
    for (const targetId of covered) coverage.coveredTargetIds.add(targetId);
    allBatchResults.push(batch);
    allCandidates.push(...result.candidates);
    coveredTopics.push(...collectCoveredTopics(result.candidates));
    coverage.batchesCompleted = allBatchResults.length;
    coverage.totalCandidates = allCandidates.length;
    coverage.remoteCandidateCount += result.provenance.remoteCandidateCount;
    coverage.remoteAIUsed = true;
    await options.onBatchComplete?.(batch);
  };

  // Older checkpoints omitted submitted segment IDs. Recover planned scope, never
  // infer submission from returned candidates: a page can yield zero valid cards.
  for (const saved of allBatchResults) {
    const id = saved.requestId ?? saved.generationResult.provenance.requestId;
    if (id.startsWith(`${requestId}-sweep-`)) continue;
    const planned = plan.batches.find((batch) => id === `${requestId}-b${batch.batchIndex}`);
    const attempted = concepts.filter((concept) => saved.conceptsAttempted.includes(concept.term));
    const segments = saved.segmentIds
      ? allSegments.filter((segment) => saved.segmentIds!.includes(segment.id))
      : planned
        ? selectBatchSegments(planned, allSegments)
        : id === requestId
          ? capSegmentsToCharBudget(allSegments)
          : selectBatchSegments({ batchIndex: saved.batchIndex, concepts: attempted, segmentIds: [] }, allSegments);
    recordSegments(segments, true);
  }

  if (!concepts.length && !hasBatch(requestId) && canRequest(requestId)) {
    const segments = capSegmentsToCharBudget(allSegments);
    if (segments.length) {
      const result = await generate(provider, {
        requestId, sourceId, sourceTitle, maxCandidates: 18,
        segments: segments.map(toSourceSegment),
        ...(exclusions().length ? { excludeTopics: exclusions() } : {}),
      });
      recordSegments(segments, true);
      await appendBatch(requestId, segments, result, [], 0);
    }
  }

  const concurrency = Math.max(1, Math.min(3, Math.floor(options.concurrency ?? 2)));
  const remainingBatches = plan.batches.filter((batch) => !hasBatch(`${requestId}-b${batch.batchIndex}`));
  for (let waveStart = 0; waveStart < remainingBatches.length; waveStart += concurrency) {
    if (concepts.every((concept) => coverage.coveredTargetIds.has(concept.id))) break;
    const wave = remainingBatches.slice(waveStart, waveStart + concurrency);
    let slots = maxBatches - requestedIds.size;
    const runnableWave = wave.flatMap((batch) => {
      const id = `${requestId}-b${batch.batchIndex}`;
      if (!completedRequests[id] && slots-- <= 0) return [];
      const segments = selectBatchSegments(batch, allSegments);
      return segments.length ? [{ batch, segments, id }] : [];
    });
    const waveExclusions = exclusions();
    const results = await Promise.all(runnableWave.map(async ({ batch, segments, id }) => {
      const words = segments.reduce((total, segment) => total + (segment.text.match(/\S+/g)?.length ?? 0), 0);
      const capacity = Math.max(segments.length, Math.ceil(words / 80));
      const result = await generateCompleteBatch(
        provider, { requestId: id, sourceId, sourceTitle }, segments, batch.concepts,
        Math.min(18, Math.max(batch.concepts.length, Math.min(16, capacity))),
        generate, waveExclusions, canRepair,
      );
      return { batch, segments, id, result };
    }));
    for (const { batch, segments, id, result } of results) {
      recordSegments(segments, true);
      await appendBatch(id, segments, result, batch.concepts, batch.batchIndex);
    }
  }

  const repairId = `${requestId}-repair`;
  if (!hasBatch(repairId) && canRepair(repairId)) {
    const generatedTargetIds = new Set(coveredTargetIds(allCandidates, concepts, () => true));
    const gap = buildGapBatch(concepts, { ...coverage, coveredTargetIds: generatedTargetIds }, allSegments, plan.batches.length);
    if (gap) {
      const segments = selectBatchSegments(gap, allSegments);
      if (segments.length) {
        const result = await generateCompleteBatch(
          provider, { requestId: repairId, sourceId, sourceTitle }, segments, gap.concepts,
          Math.min(gap.concepts.length, 18), generate, exclusions(), canRepair,
        );
        recordSegments(segments, true);
        await appendBatch(repairId, segments, result, gap.concepts);
      }
    }
  }

  // Build stable sweep chunks from concept submissions only. Removing saved sweep
  // pages first would shift sweep-0 to different content and reuse wrong cached cards.
  const sweepChunks = buildPageSweepChunks(allSegments, conceptSegmentIds);
  for (let index = 0; index < sweepChunks.length; index++) {
    const id = `${requestId}-sweep-${index}`;
    const saved = allBatchResults.find((batch) => (batch.requestId ?? batch.generationResult.provenance.requestId) === id);
    if (saved) {
      recordSegments(saved.segmentIds
        ? allSegments.filter((segment) => saved.segmentIds!.includes(segment.id))
        : sweepChunks[index], false);
      continue;
    }
    if (!canRequest(id)) break;
    const segments = sweepChunks[index];
    const result = await generate(provider, {
      requestId: id, sourceId, sourceTitle,
      maxCandidates: Math.min(16, Math.max(6, segments.length * 3)),
      segments: segments.map(toSourceSegment),
      ...(exclusions().length ? { excludeTopics: exclusions() } : {}),
    });
    recordSegments(segments, false);
    await appendBatch(id, segments, result, []);
  }

  const substantiveSegments = allSegments.filter((segment) => segment.text.trim().length >= 120);
  const unsentSegmentIds = substantiveSegments.filter((segment) => !submittedSegmentIds.has(segment.id)).map((segment) => segment.id);
  const missingTargetIds = concepts.filter((concept) => !coverage.coveredTargetIds.has(concept.id)).map((concept) => concept.id);
  const gapResult = allBatchResults.find((batch) => (batch.requestId ?? batch.generationResult.provenance.requestId) === repairId);
  return {
    allBatchResults, allCandidates, coverage,
    batchMetadata: {
      requestCount: requestedIds.size,
      sourceCoverage: {
        totalSegments: substantiveSegments.length,
        submittedSegments: substantiveSegments.length - unsentSegmentIds.length,
        unsentSegmentIds,
      },
      totalBatches: Math.max(plan.batches.length, allBatchResults.length),
      batchesCompleted: allBatchResults.length,
      totalConcepts: concepts.length,
      criticalConceptCount: plan.criticalConceptCount,
      highConceptCount: plan.highConceptCount,
      coveredConceptCount: coverage.coveredTargetIds.size,
      uncoveredCriticalCount: concepts.filter((concept) => concept.importance === 'critical' && !coverage.coveredTargetIds.has(concept.id)).length,
      uncoveredHighCount: concepts.filter((concept) => concept.importance === 'high' && !coverage.coveredTargetIds.has(concept.id)).length,
      gapBatchUsed: Boolean(gapResult),
      repairAttemptedTargetCount: gapResult?.conceptsAttempted.length ?? 0,
      repairedTargetCount: gapResult?.conceptsCovered.length ?? 0,
      missingTargetIds,
      batchDiagnostics: allBatchResults.map((result) => ({
        batchIndex: result.batchIndex,
        attemptedTargetCount: result.conceptsAttempted.length,
        coveredTargetCount: result.conceptsCovered.length,
        candidateCount: result.candidates.length,
        remoteCandidateCount: result.generationResult.provenance.remoteCandidateCount,
        fallbackUsed: result.generationResult.provenance.fallbackUsed,
        fallbackReason: result.generationResult.provenance.fallbackReason,
      })),
      stoppedReason: unsentSegmentIds.length || missingTargetIds.length
        ? 'max_batches_reached' : concepts.length ? 'all_concepts_covered' : 'no_concepts',
    },
  };
}

function toSourceSegment(segment: ParsedSegment) {
  return { segmentId: segment.id, locator: segment.locator, sectionPath: segment.sectionPath, text: segment.text };
}

async function generateCompleteBatch(
  provider: CardGenerationProvider,
  identity: Pick<CardGenerationInput, 'requestId' | 'sourceId' | 'sourceTitle'>,
  segments: ParsedSegment[],
  concepts: ConceptTarget[],
  maxCandidates: number,
  generate: typeof generateGroundedCards = generateGroundedCards,
  excludeTopics?: string[],
  canRequest: (id: string) => boolean = () => true,
): Promise<GroundedCardGenerationResult> {
  const sourceSegments = segments.map((segment) => ({
    segmentId: segment.id,
    locator: segment.locator,
    sectionPath: segment.sectionPath,
    text: segment.text,
  }));
  const primary = await generate(
    provider,
    {
      ...identity,
      maxCandidates,
      segments: sourceSegments,
      conceptTargets: concepts,
      ...(excludeTopics?.length ? { excludeTopics } : {}),
    },
  );

  // Repair missing model output only. Evaluation failures usually indicate
  // source layout or grounding problems; repeating same request wastes quota.
  const covered = new Set(coveredTargetIds(primary.candidates, concepts, () => true));
  const missing = concepts.filter((concept) => !covered.has(concept.id));
  if (!missing.length || !canRequest(`${identity.requestId}-smart-repair`)) return primary;

  const repairSegments = selectBatchSegments(
    {
      batchIndex: 0,
      concepts: missing,
      segmentIds: [...new Set(missing.flatMap((concept) => concept.segmentIds))],
    },
    segments,
  );
  const repairSourceSegments = (repairSegments.length ? repairSegments : segments).map((segment) => ({
    segmentId: segment.id,
    locator: segment.locator,
    sectionPath: segment.sectionPath,
    text: segment.text,
  }));

  const repair = await generate(
    provider,
    {
      ...identity,
      requestId: `${identity.requestId}-smart-repair`,
      maxCandidates: missing.length,
      segments: repairSourceSegments,
      conceptTargets: missing,
      ...(excludeTopics?.length ? { excludeTopics } : {}),
    },
  );
  if (!repair.candidates.length) return primary;

  return {
    candidates: [...primary.candidates, ...repair.candidates],
    provenance: {
      ...primary.provenance,
      generationMode: 'REMOTE_AI',
      fallbackUsed: false,
      remoteCandidateCount: primary.candidates.length + repair.candidates.length,
    },
  };
}

function collectCoveredTopics(candidates: GroundedCardCandidate[]): string[] {
  const topics: string[] = [];
  for (const candidate of candidates) {
    const label = candidate.learningObjective?.trim() || candidate.question?.trim();
    if (label) topics.push(label.slice(0, 120));
  }
  return topics;
}

function buildPageSweepChunks(allSegments: ParsedSegment[], sentSegmentIds: Set<string>): ParsedSegment[][] {
  const uncovered = allSegments.filter((segment) => !sentSegmentIds.has(segment.id) && segment.text.trim().length >= 120);
  if (!uncovered.length) return [];
  const chunks: ParsedSegment[][] = [];
  let current: ParsedSegment[] = [];
  let currentChars = 0;
  for (const segment of uncovered) {
    if (current.length >= 6 || (current.length > 0 && currentChars + segment.text.length > 28_000)) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(segment);
    currentChars += segment.text.length;
  }
  if (current.length) {
    chunks.push(current);
  }
  return chunks;
}
