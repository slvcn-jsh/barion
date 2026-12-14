import { BarionAIError } from '@/ai/errors';
import type { GroundedCardCandidate } from '@/ai/types';
import type { BatchGenerationSummary } from '@/ai/batchGeneration';
import { extractConceptTargets } from '@/ingestion/concepts';
import { serializeBatchProgress, serializeGenerationCheckpoint } from '@/ai/generationCheckpoint';
import { generateAiStudyGuide } from '@/ai/studyGuide';
import { upsertSourceStudyGuide } from '@/storage/repositories/shared';

import {
  enhanceDraftsForSource,
  generateDraftsForSource,
  generateLocalFirstStudySetForSource,
  generateMoreCardsForSource,
  generateOfflineBasicCardsFallbackForSource,
  queueSmartEnhancementForSource,
  resumeQueuedGenerationJobs,
} from '@/storage/repositories/generationRepository';
import { cloudTransmissionAllowed } from '@/privacy/preferences';

jest.mock('@/privacy/preferences', () => ({
  cloudTransmissionAllowed: jest.fn(async () => true),
  requireCloudTransmission: jest.fn(async () => undefined),
}));

const mockGetDatabase = jest.fn();
const mockReadGatewayConfig = jest.fn();
const mockCreateGatewayProvider = jest.fn();
const mockGenerateLocalBaselineCards = jest.fn();
const mockRunBatchedGeneration = jest.fn();
let mockIdSequence = 0;

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-test-${++mockIdSequence}`,
  nowIso: () => '2026-09-28T00:00:00.000Z',
}));

jest.mock('@/storage/database', () => ({
  getDatabase: () => mockGetDatabase(),
}));

jest.mock('@/ai/config', () => ({
  readExpoPublicGatewayConfig: () => mockReadGatewayConfig(),
}));

jest.mock('@/ai/gatewayProvider', () => ({
  createGatewayCardGenerationProvider: (...args: unknown[]) => mockCreateGatewayProvider(...args),
}));

jest.mock('@/ai/studyGuide', () => ({
  ...jest.requireActual('@/ai/studyGuide'),
  generateAiStudyGuide: jest.fn(async () => null),
}));

jest.mock('@/ai/generate', () => ({
  ...jest.requireActual('@/ai/generate'),
  generateLocalBaselineCards: (...args: unknown[]) => mockGenerateLocalBaselineCards(...args),
}));

jest.mock('@/ai/batchGeneration', () => ({
  ...jest.requireActual('@/ai/batchGeneration'),
  runBatchedGeneration: (...args: unknown[]) => mockRunBatchedGeneration(...args),
}));

jest.mock('@/auth/sessionProvider', () => ({
  createSupabaseAccessTokenProvider: () => async () => null,
}));

jest.mock('@/scheduler/fsrs', () => ({
  createInitialFsrsCard: () => '{}',
  schedulerVersion: 'test-scheduler',
}));

jest.mock('@/storage/repositories/shared', () => ({
  resolveRegeneratedCardTrash: jest.fn(async () => undefined),
  runWriteTransaction: async (_db: unknown, work: (db: unknown) => Promise<void>) => work(_db),
  upsertSearchIndex: jest.fn(async () => undefined),
  upsertSourceStudyGuide: jest.fn(async () => undefined),
}));

jest.mock('@/storage/repositories/sourceRepository', () => ({
  processSource: jest.fn(),
}));

type CandidateRecord = {
  id: string;
  jobId: string;
  targetId: string | null;
  segmentId: string;
  cardType: string;
  learningObjective: string;
  qualityScore: number;
  qualityNotes: string;
  question: string;
  answer: string;
  evidenceText: string;
  verificationStatus: string;
  publicationDisposition: string;
  supportScore: number;
  status: string;
};

function createFakeDatabase(sourceCardCount = 0, candidatePersistenceFailures = 0) {
  const state = {
    activeCardCount: sourceCardCount,
    batchMetadata: null as Record<string, unknown> | null,
    candidateCheckpointJson: null as string | null,
    candidateInsertAttempts: 0,
    candidates: new Map<string, CandidateRecord>(),
    existingFacts: [] as { question: string; answer: string; learningObjective: string; segmentId: string | null }[],
    savedGuide: null as null | { title: string; overview: string; outlineJson: string; quickReferenceJson: string; discussionJson: string },
    failureReason: null as string | null,
    generationJobInsertCount: 0,
    heldCandidateCount: 0,
    jobAttemptCount: 0,
    jobGenerationKey: null as string | null,
    jobPurpose: null as string | null,
    jobRequestId: null as string | null,
    jobStatus: null as string | null,
    latestJobId: null as string | null,
    queuedJobs: [] as { jobId: string; sourceId: string; purpose: 'local-baseline' | 'smart-enhancement' | 'smart-expansion' }[],
    jobs: new Map<string, {
      id: string;
      status: string;
      purpose: string;
      generationKey: string | null;
      requestId: string | null;
      attemptCount: number;
      nextAttemptAt?: string | null;
      candidateCheckpointJson: string | null;
    }>(),
    remoteCandidateCount: 0,
    sourceStatus: 'ready',
    sourceError: null as string | null,
  };

  const db = {
    getAllAsync: jest.fn(async (sql: string) => {
      if (sql.includes("generation_jobs.status = 'queued'")) return state.queuedJobs;
      if (sql.includes('FROM source_segments')) {
        return [{
          id: 'segment-1',
          locator: 'Page 1',
          sectionPath: 'Definition',
          text: 'PCOS is an endocrine disorder.',
          startOffset: 0,
          endOffset: 30,
        }];
      }
      if (sql.includes('SELECT cards.id, cards.note_id AS noteId')) return [];
      if (sql.includes('cards.prompt AS question')) return state.existingFacts;
      return [];
    }),
    getFirstAsync: jest.fn(async (sql: string, ...params: unknown[]) => {
      if (sql.includes('FROM source_study_guides')) return state.savedGuide;
      if (sql.startsWith('SELECT status FROM generation_jobs')) return { status: state.jobStatus };
      if (sql.includes('SELECT sources.title')) {
        return {
          title: 'PCOS Notes',
          sha256: 'source-sha',
          defaultDeckId: 'deck-1',
          sourceCardCount,
        };
      }
      if (sql.includes('SELECT sources.sha256')) {
        return {
          sha256: 'source-sha',
          defaultDeckId: 'deck-1',
          sourceCardCount: state.activeCardCount,
          segmentCount: 1,
        };
      }
      if (sql.includes("status IN ('running', 'publishing')")) {
        return state.jobStatus === 'running' || state.jobStatus === 'publishing'
          ? { id: state.latestJobId, generationKey: state.jobGenerationKey }
          : null;
      }
      if (sql.includes('WHERE id = ? AND source_id = ?')) {
        const id = String(params[0]);
        const tracked = state.jobs.get(id);
        if (tracked) return { nextAttemptAt: null, ...tracked };
        return state.latestJobId === id
          ? {
              id: state.latestJobId,
              status: state.jobStatus,
              purpose: state.jobPurpose,
              generationKey: state.jobGenerationKey,
              requestId: state.jobRequestId,
              attemptCount: state.jobAttemptCount,
              nextAttemptAt: null,
              candidateCheckpointJson: state.candidateCheckpointJson,
            }
          : null;
      }
      if (sql.includes('WHERE generation_key = ?')) {
        return state.jobGenerationKey === String(params[0]) && state.latestJobId
          ? {
              id: state.latestJobId,
              requestId: state.jobRequestId,
              status: state.jobStatus,
              attemptCount: state.jobAttemptCount,
              candidateCheckpointJson: state.candidateCheckpointJson,
            }
          : null;
      }
      if (sql.includes('COALESCE(attempt_count, 1)')) return { attemptCount: state.jobAttemptCount || 1 };
      if (sql.includes('ORDER BY created_at DESC, rowid DESC') && sql.includes('FROM generation_jobs')) {
        return state.latestJobId ? { id: state.latestJobId } : null;
      }
      if (sql.includes('FROM generated_candidates') && sql.includes('JOIN generation_jobs')) {
        const candidate = state.candidates.get(String(params[0]));
        return candidate ? {
          ...candidate,
          sourceId: 'source-1',
          jobDeckId: 'deck-1',
          defaultDeckId: 'deck-1',
        } : null;
      }
      if (sql.includes('COUNT(DISTINCT COALESCE(published_card_id, id))')) {
        return { count: [...state.candidates.values()].filter((item) => item.status === 'approved').length };
      }
      if (sql.includes('SELECT status, published_card_count AS publishedCardCount')) {
        return {
          status: state.jobStatus,
          publishedCardCount: [...state.candidates.values()].filter((item) => item.status === 'approved').length,
        };
      }
      if (sql.includes("COUNT(*) AS count FROM generated_candidates")) {
        return { count: [...state.candidates.values()].filter((item) => item.status === 'pending').length };
      }
      if (sql.includes('ORDER BY CASE WHEN cards.deleted_at IS NULL')) return null;
      if (sql.includes("cards.status = 'source_extracted'")) return null;
      if (sql.includes('FROM cards') && sql.includes('JOIN notes')) {
        return { count: state.activeCardCount };
      }
      return null;
    }),
    runAsync: jest.fn(async (sql: string, ...params: unknown[]) => {
      if (sql.includes('INSERT INTO generation_jobs')) {
        const queuedInsert = sql.includes("VALUES (?, ?, ?, 'queued'");
        state.latestJobId = String(params[0]);
        state.jobStatus = queuedInsert ? 'queued' : String(params[3]);
        state.jobPurpose = queuedInsert ? 'smart-enhancement' : String(params[12]);
        state.jobGenerationKey = String(queuedInsert ? params[8] : params[13]);
        state.jobRequestId = String(queuedInsert ? params[9] : params[14]);
        state.jobAttemptCount = queuedInsert ? 0 : Number(params[22]);
        state.generationJobInsertCount += 1;
      } else if (sql.includes("SET status = 'running'")) {
        state.jobStatus = 'running';
        state.jobRequestId = String(params[6]);
        state.jobAttemptCount = Number(params[8]);
      } else if (sql.includes("SET status = 'publishing'") && sql.includes('Resuming saved cards')) {
        state.jobStatus = 'publishing';
        state.jobAttemptCount = Number(params[0]);
      } else if (sql.includes("SET status = 'publishing'") && sql.includes('candidate_checkpoint_json = ?')) {
        state.jobStatus = 'publishing';
        state.remoteCandidateCount = Number(params[8]);
        state.batchMetadata = JSON.parse(String(params[9])) as Record<string, unknown>;
        state.candidateCheckpointJson = String(params[10]);
      } else if (sql.includes('SET status = ?, summary = ?') && params[0] === 'publishing') {
        state.jobStatus = 'publishing';
        state.batchMetadata = params[18]
          ? JSON.parse(String(params[18])) as Record<string, unknown>
          : null;
      } else if (sql.includes("SET status = 'completed'")) {
        state.jobStatus = 'completed';
        if (sql.includes('candidate_checkpoint_json = NULL')) {
          state.heldCandidateCount = Number(params[2]);
        }
        state.candidateCheckpointJson = null;
      } else if (sql.includes("SET status = 'queued'")) {
        state.jobStatus = 'queued';
      } else if (sql.includes("SET status = 'superseded'")) {
        state.jobStatus = 'superseded';
      } else if (sql.includes('INSERT INTO generated_candidates')) {
        state.candidateInsertAttempts += 1;
        if (candidatePersistenceFailures > 0) {
          candidatePersistenceFailures -= 1;
          throw new Error('simulated publication failure');
        }
        state.candidates.set(String(params[0]), {
          id: String(params[0]),
          jobId: String(params[1]),
          targetId: params[2] === null ? null : String(params[2]),
          segmentId: String(params[3]),
          cardType: String(params[4]),
          learningObjective: String(params[5]),
          qualityScore: Number(params[6]),
          qualityNotes: String(params[7]),
          question: String(params[8]),
          answer: String(params[9]),
          evidenceText: String(params[10]),
          publicationDisposition: String(params[15]),
          verificationStatus: String(params[19]),
          supportScore: Number(params[20]),
          status: String(params[21]),
        });
      } else if (sql.includes("SET status = 'failed', generation_mode = 'FAILED'")) {
        state.jobStatus = 'failed';
        state.failureReason = String(params[3]);
        state.remoteCandidateCount = Number(params[7] ?? 0);
        state.batchMetadata = params[8]
          ? JSON.parse(String(params[8])) as Record<string, unknown>
          : null;
        if (Number(params[9]) === 1) state.candidateCheckpointJson = null;
      } else if (sql.includes("UPDATE generated_candidates SET status = 'approved'")) {
        const candidate = state.candidates.get(String(params[1]));
        if (candidate) candidate.status = 'approved';
      } else if (sql.includes('INSERT INTO cards')) {
        state.activeCardCount += 1;
      } else if (sql.includes('UPDATE sources') && sql.includes('SET status = ?')) {
        state.sourceStatus = String(params[0]);
        state.sourceError = params[1] === null ? null : String(params[1]);
      } else if (sql.includes("UPDATE sources SET status = 'ready'")) {
        state.sourceStatus = 'ready';
        state.sourceError = null;
      } else if (sql.includes("SET status = 'waiting-for-generation'")) {
        state.sourceStatus = 'waiting-for-generation';
        state.sourceError = null;
      }
      return { changes: 1 };
    }),
  };

  return { db, state };
}

const exactSourceSpan = {
  version: '1.0.0' as const,
  offsetEncoding: 'utf16-code-units' as const,
  boundaryConvention: 'half-open' as const,
  status: 'exact' as const,
  startOffset: 0,
  endOffset: 30,
  evidenceTextSha256: 'evidence-sha',
  sourceTextSha256: 'source-sha',
  matchCount: 1,
};

const localCandidate: GroundedCardCandidate = {
  targetId: 'target-1',
  segmentId: 'segment-1',
  locator: 'Page 1',
  cardType: 'definition',
  learningObjective: 'Recall PCOS.',
  qualityScore: 0.92,
  qualityNotes: '92% quality · deterministic source match.',
  question: 'What is PCOS?',
  answer: 'Answer: PCOS is an endocrine disorder.',
  evidenceText: 'PCOS is an endocrine disorder.',
  evidenceSpan: exactSourceSpan,
  evaluation: {
    contractVersion: '1.0.0',
    evaluationVersion: '1.0.0',
    policyVersion: '3.1.0',
    sourceSpan: exactSourceSpan,
    evidenceSpanVerified: true,
    sourceClaimSupported: 'supported',
    citationStatus: 'exact',
    medicalRisk: 'none',
    medicalVerificationStatus: 'verification_not_required',
    pedagogyStatus: 'acceptable',
    publicationDisposition: 'PUBLISH',
    reasonCodes: ['DETERMINISTIC_EXTRACTIVE_SOURCE_SUPPORT'],
  },
};

describe('local-first generation repository', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIdSequence = 0;
  });

  it('appends through checkpointed generation without replacing existing cards or facts', async () => {
    const { db, state } = createFakeDatabase(2);
    state.existingFacts = [{
      question: localCandidate.question, answer: localCandidate.answer,
      learningObjective: localCandidate.learningObjective, segmentId: 'segment-1',
    }];
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue(remoteBatch([
      localCandidate,
      { ...localCandidate, question: 'Which hormone is elevated?', answer: 'Answer: Androgens are elevated.', learningObjective: 'Recall androgen elevation.' },
    ]));

    const result = await generateMoreCardsForSource('source-1');

    expect(result).toEqual({ addedCount: 1, totalCardCount: 3, pending: false });
    expect(state.jobPurpose).toBe('smart-expansion');
    expect(state.candidateCheckpointJson).toBeNull();
    expect(state.batchMetadata?.selection).toEqual(expect.objectContaining({ droppedDuplicateCount: 1 }));
    expect(mockRunBatchedGeneration.mock.calls[0][6]).toEqual(expect.objectContaining({
      maxBatches: 2, excludeTopics: [localCandidate.question],
    }));
    expect(db.getAllAsync.mock.calls.some(([sql]) => sql.includes('SELECT cards.id, cards.note_id AS noteId'))).toBe(false);
    expect(generateAiStudyGuide).not.toHaveBeenCalled();
  });

  it('coalesces repeated expansion clicks and reports queued work honestly', async () => {
    const { db, state } = createFakeDatabase(2);
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockRejectedValue(new BarionAIError('rate_limited', 'Busy', { recoverable: true }));
    const first = generateMoreCardsForSource('source-1');
    const second = generateMoreCardsForSource('source-1');
    expect(first).toBe(second);
    expect(await first).toEqual({ addedCount: 0, totalCardCount: 2, pending: true });
    expect(state.jobStatus).toBe('queued');
    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
  });

  it('preserves saved AI notes when resuming a completed candidate checkpoint', async () => {
    const { db, state } = createFakeDatabase(2);
    const guide = { title: 'AI notes', overview: 'Organized source notes.', outline: [], quickReference: [], discussionQuestions: [] };
    state.savedGuide = { title: guide.title, overview: guide.overview, outlineJson: '[]', quickReferenceJson: '[]', discussionJson: '[]' };
    state.latestJobId = 'job-saved';
    state.jobStatus = 'failed';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'saved-request';
    const checkpoint = remoteBatch([localCandidate]);
    checkpoint.conceptTargets = [{
      id: localCandidate.targetId!, term: 'PCOS', detail: 'An endocrine disorder.', importance: 'high', emphasis: 'definition',
      segmentIds: ['segment-1'], locator: 'Page 1', targetType: 'named-concept', frontStyle: 'question', primary: true,
    }];
    state.candidateCheckpointJson = serializeGenerationCheckpoint(checkpoint);
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    await enhanceDraftsForSource('source-1');
    expect(upsertSourceStudyGuide).toHaveBeenLastCalledWith(db, 'source-1', guide, expect.any(String));
    expect(generateAiStudyGuide).not.toHaveBeenCalled();
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.batchMetadata?.selection).toEqual(expect.objectContaining({ targetCoverageRate: 1 }));
  });

  it('bounds retries of partial plans without regenerating the guide', async () => {
    const { db, state } = createFakeDatabase(2);
    state.latestJobId = 'job-partial';
    state.jobStatus = 'queued';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'partial-request';
    state.jobAttemptCount = 2;
    state.candidateCheckpointJson = serializeBatchProgress({ batches: [], requests: {}, conceptTargets: [], sourceSegmentIds: ['segment-1'] });
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockRejectedValue(new BarionAIError('rate_limited', 'Busy', { recoverable: true }));
    await expect(enhanceDraftsForSource('source-1')).rejects.toThrow('Busy');
    expect(state.jobAttemptCount).toBe(3);
    expect(state.jobStatus).toBe('failed');
    expect(generateAiStudyGuide).not.toHaveBeenCalled();
    await enhanceDraftsForSource('source-1');
    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
    expect(state.failureReason).toBe('retry_exhausted');
  });

  it('publishes a local baseline without reading gateway configuration', async () => {
    const { db, state } = createFakeDatabase();
    mockGetDatabase.mockResolvedValue(db);
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'local-request',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const published = await generateDraftsForSource('source-1');

    expect(published).toBe(1);
    expect(mockReadGatewayConfig).not.toHaveBeenCalled();
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.activeCardCount).toBe(1);
    expect(state.sourceStatus).toBe('ready');
    expect([...state.candidates.values()][0]).toEqual(expect.objectContaining({
      status: 'approved',
      verificationStatus: 'extractive-source-match',
      publicationDisposition: 'PUBLISH',
    }));
  });

  it('keeps existing cards ready when Smart Enhancement is rate limited', async () => {
    const { db, state } = createFakeDatabase(2);
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockRejectedValue(new BarionAIError(
      'rate_limited',
      'Provider quota exceeded.',
      { recoverable: true, providerId: 'gemini', modelId: 'flash' },
    ));

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(2);
    expect(state.activeCardCount).toBe(2);
    expect(state.sourceStatus).toBe('ready');
    expect(state.sourceError).toBeNull();
  });

  it('preserves remote selection evidence when publication fails after generation', async () => {
    const { db, state } = createFakeDatabase(2, Number.POSITIVE_INFINITY);
    const remoteCandidates = Array.from({ length: 60 }, (_, index) => ({
      ...localCandidate,
      targetId: `target-${index + 1}`,
      question: `What is PCOS fact ${index + 1}?`,
      answer: `Answer: PCOS fact ${index + 1}.`,
    }));
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue({
      allCandidates: remoteCandidates,
      allBatchResults: [{
        generationResult: {
          candidates: remoteCandidates,
          provenance: {
            requestId: 'remote-request',
            providerRequestId: 'gemini-request-1',
            generationMode: 'REMOTE_AI',
            fallbackUsed: false,
            providerId: 'gemini',
            modelId: 'flash',
            promptId: 'grounded-card-generation',
            promptVersion: 'test',
            generatedAt: '2026-09-28T00:00:00.000Z',
            remoteCandidateCount: 60,
            durationMs: 500,
            usage: { inputTokens: 1_000, outputTokens: 2_000 },
          },
        },
      }],
      coverage: {
        coveredTargetIds: new Set(remoteCandidates.map((candidate) => candidate.targetId)),
        batchesCompleted: 1,
        totalCandidates: 60,
        remoteCandidateCount: 60,
        fallbackCandidateCount: 0,
        remoteAIUsed: true,
        anyFallback: false,
      },
      batchMetadata: {
        totalBatches: 1,
        batchesCompleted: 1,
        totalConcepts: 60,
        criticalConceptCount: 0,
        highConceptCount: 0,
        coveredConceptCount: 60,
        uncoveredCriticalCount: 0,
        uncoveredHighCount: 0,
        gapBatchUsed: false,
        repairAttemptedTargetCount: 0,
        repairedTargetCount: 0,
        missingTargetIds: [],
        batchDiagnostics: [],
        stoppedReason: 'all_concepts_covered',
      },
    });

    await expect(enhanceDraftsForSource('source-1')).rejects.toThrow('simulated publication failure');

    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
    expect(state.remoteCandidateCount).toBe(60);
    expect(state.failureReason).toBe('internal_error');
    expect(state.batchMetadata).toEqual(expect.objectContaining({
      selection: expect.objectContaining({
        rawCandidateCount: 60,
        remoteCandidateCount: 60,
        publicationFailureCount: 2,
      }),
    }));
    expect(state.candidateInsertAttempts).toBe(2);
    expect(state.activeCardCount).toBe(2);
    expect(state.sourceStatus).toBe('ready');
  });

  it('retries remote publication once without making another provider request', async () => {
    const { db, state } = createFakeDatabase(2, 1);
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue(remoteBatch([localCandidate]));

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(1);
    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
    expect(state.candidateInsertAttempts).toBe(2);
    expect(state.jobStatus).toBe('completed');
    expect(state.batchMetadata).toEqual(expect.objectContaining({
      selection: expect.objectContaining({ publicationFailureCount: 1 }),
    }));
    expect(state.sourceStatus).toBe('ready');
  });

  it('resumes a durably checkpointed candidate batch without another provider request', async () => {
    const { db, state } = createFakeDatabase(2);
    const checkpointed = remoteBatch([localCandidate]);
    checkpointed.allBatchResults[0].generationResult.provenance.providerId = 'checkpoint-provider';
    checkpointed.allBatchResults[0].generationResult.provenance.modelId = 'checkpoint-model';
    checkpointed.allBatchResults[0].generationResult.provenance.attemptedProviderId = 'checkpoint-attempt-provider';
    checkpointed.allBatchResults[0].generationResult.provenance.attemptedModelId = 'checkpoint-attempt-model';
    state.latestJobId = 'job-checkpointed';
    state.jobStatus = 'failed';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'generation-request-checkpointed';
    state.jobAttemptCount = 3;
    state.candidateCheckpointJson = serializeGenerationCheckpoint(checkpointed);
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'current-provider', model: 'current-model', generate: jest.fn() });

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(1);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.jobStatus).toBe('completed');
    expect(state.candidateCheckpointJson).toBeNull();
    expect(state.activeCardCount).toBe(3);
    const checkpointWrite = db.runAsync.mock.calls.find(
      ([sql]) => sql.includes('candidate_checkpoint_json = ?'),
    );
    expect(checkpointWrite?.slice(2, 6)).toEqual([
      'checkpoint-provider',
      'checkpoint-model',
      'checkpoint-attempt-provider',
      'checkpoint-attempt-model',
    ]);
    const publicationUpdate = db.runAsync.mock.calls.find(
      ([sql, status]) => sql.includes('SET status = ?, summary = ?') && status === 'publishing',
    );
    expect(publicationUpdate?.slice(4, 10)).toEqual([
      'checkpoint-provider',
      'checkpoint-model',
      'checkpoint-attempt-provider',
      'checkpoint-attempt-model',
      'grounded-card-generation',
      '1.5.0',
    ]);
  });

  it('fails a corrupt checkpoint once and allows an explicit clean retry', async () => {
    const { db, state } = createFakeDatabase(2);
    state.latestJobId = 'job-corrupt';
    state.jobStatus = 'failed';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'generation-request-corrupt';
    state.jobAttemptCount = 1;
    state.candidateCheckpointJson = '{"checkpointVersion":1,"allCandidates":"damaged"}';
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    await expect(enhanceDraftsForSource('source-1')).rejects.toThrow('restored safely');

    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.jobStatus).toBe('failed');
    expect(state.failureReason).toBe('invalid_provider_response');
    expect(state.candidateCheckpointJson).toBeNull();
    expect(state.sourceStatus).toBe('ready');
  });

  it('persists REVIEW candidates as held and does not publish them automatically', async () => {
    const { db, state } = createFakeDatabase();
    const reviewCandidate: GroundedCardCandidate = {
      ...localCandidate,
      evaluation: {
        ...localCandidate.evaluation!,
        medicalRisk: 'high',
        medicalVerificationStatus: 'authority_unavailable',
        publicationDisposition: 'REVIEW',
        reasonCodes: ['HIGH_RISK_UNVERIFIED'],
      },
    };
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue(remoteBatch([reviewCandidate]));

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(0);
    expect([...state.candidates.values()]).toEqual([
      expect.objectContaining({ publicationDisposition: 'REVIEW', status: 'pending' }),
    ]);
    expect(state.heldCandidateCount).toBe(1);
    expect(state.sourceStatus).toBe('review-ready');
    expect(state.activeCardCount).toBe(0);
  });

  it('replaces only local cards whose concept targets have selected Smart replacements', async () => {
    const { db } = createFakeDatabase(2);
    const concepts = extractConceptTargets([{
      id: 'segment-1',
      locator: 'Page 1',
      sectionPath: 'Definition',
      text: 'PCOS is an endocrine disorder.',
      startOffset: 0,
      endOffset: 30,
    }]);
    expect(concepts.length).toBeGreaterThan(0);
    const replacement = { ...localCandidate, targetId: concepts[0].id };
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue(remoteBatch([replacement]));

    await enhanceDraftsForSource('source-1');

    const trashLookup = db.getAllAsync.mock.calls.find(
      ([sql]: [string]) => sql.includes('SELECT cards.id, cards.note_id AS noteId'),
    );
    expect(trashLookup).toBeDefined();
    expect(trashLookup?.[0]).toContain('replacement_evidence.segment_id IN (?)');
    expect(trashLookup?.[0]).toContain('replacement_candidates.target_id IN (?)');
    expect(trashLookup?.slice(1)).toEqual(['source-1', 'segment-1', concepts[0].id]);

    const replaceLookup = db.getFirstAsync.mock.calls.find(
      ([sql]) => sql.includes('FROM cards') && sql.includes('card_evidence.segment_id = ?'),
    );
    expect(replaceLookup).toBeDefined();
    expect(replaceLookup?.[0]).toContain('cards.updated_at = cards.created_at');
    expect(replaceLookup?.[0]).toContain('notes.updated_at = notes.created_at');
  });

  it('reuses a completed equivalent Smart Enhancement without another provider request', async () => {
    const { db, state } = createFakeDatabase(2);
    state.latestJobId = 'job-completed';
    state.jobStatus = 'completed';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'generation-request-completed';
    state.jobAttemptCount = 1;
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(2);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.generationJobInsertCount).toBe(0);
    expect(state.latestJobId).toBe('job-completed');
  });

  it('queues one durable Smart Enhancement for an equivalent source and prompt', async () => {
    const { db, state } = createFakeDatabase(2);
    mockGetDatabase.mockResolvedValue(db);

    const first = await queueSmartEnhancementForSource('source-1');
    const duplicate = await queueSmartEnhancementForSource('source-1');

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    expect(state.generationJobInsertCount).toBe(1);
    expect(state.jobStatus).toBe('queued');
    expect(state.jobPurpose).toBe('smart-enhancement');
    expect(state.jobAttemptCount).toBe(0);
    expect(state.jobGenerationKey).toBe(
      'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0',
    );
    expect(state.sourceStatus).toBe('waiting-for-generation');
  });

  it('resumes a queued Smart Enhancement in place with stable request identity', async () => {
    const { db, state } = createFakeDatabase(2);
    state.latestJobId = 'job-queued';
    state.jobStatus = 'queued';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'generation-request-stable';
    state.jobAttemptCount = 1;
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockRejectedValue(new BarionAIError(
      'rate_limited',
      'Provider quota exceeded.',
      { recoverable: true },
    ));

    await enhanceDraftsForSource('source-1');

    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
    expect(state.generationJobInsertCount).toBe(0);
    expect(state.latestJobId).toBe('job-queued');
    expect(state.jobRequestId).toBe('generation-request-stable');
    expect(state.jobAttemptCount).toBe(2);
    expect(state.jobStatus).toBe('queued');
  });

  it('terminates an exhausted queued Smart Enhancement without calling provider', async () => {
    const { db, state } = createFakeDatabase(2);
    state.latestJobId = 'job-exhausted';
    state.jobStatus = 'queued';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'generation-request-exhausted';
    state.jobAttemptCount = 3;
    mockGetDatabase.mockResolvedValue(db);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    const published = await enhanceDraftsForSource('source-1');

    expect(published).toBe(2);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.failureReason).toBe('retry_exhausted');
    expect(state.jobStatus).toBe('failed');
    expect(state.sourceStatus).toBe('ready');
  });

  it('resumes interrupted local work through local baseline instead of Smart Enhancement', async () => {
    const { db, state } = createFakeDatabase();
    state.latestJobId = 'job-local-queued';
    state.jobStatus = 'queued';
    state.jobPurpose = 'local-baseline';
    state.jobGenerationKey = 'source-1:source-sha:local-baseline:extractive-rules:extractive-v1';
    state.jobRequestId = 'generation-request-local';
    state.jobAttemptCount = 1;
    state.queuedJobs = [{ jobId: 'job-local-queued', sourceId: 'source-1', purpose: 'local-baseline' }];
    mockGetDatabase.mockResolvedValue(db);
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'generation-request-local',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const completed = await resumeQueuedGenerationJobs();

    expect(completed).toBe(1);
    expect(mockGenerateLocalBaselineCards).toHaveBeenCalledTimes(1);
    expect(mockReadGatewayConfig).not.toHaveBeenCalled();
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.latestJobId).toBe('job-local-queued');
    expect(state.jobStatus).toBe('completed');
  });

  it('skips local fallback baseline when Cloud AI is enabled and gateway is configured', async () => {
    const { db, state } = createFakeDatabase();
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockResolvedValue(remoteBatch([localCandidate]));

    const published = await generateLocalFirstStudySetForSource('source-1');

    expect(published).toBe(1);
    expect(mockGenerateLocalBaselineCards).not.toHaveBeenCalled();
    expect(mockRunBatchedGeneration).toHaveBeenCalledTimes(1);
    expect(state.activeCardCount).toBe(1);
    expect(state.sourceStatus).toBe('ready');
  });

  it('generates offline basic cards when Cloud AI failed or queued with zero cards', async () => {
    const { db, state } = createFakeDatabase(0);
    state.latestJobId = 'job-remote-queued';
    state.jobStatus = 'queued';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'remote-queued-request';
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'generation-request-offline-basic',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const published = await generateOfflineBasicCardsFallbackForSource('source-1');

    expect(published).toBe(1);
    expect(mockGenerateLocalBaselineCards).toHaveBeenCalledTimes(1);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.activeCardCount).toBe(1);
    expect(state.jobStatus).toBe('completed');
    expect(state.sourceStatus).toBe('ready');
  });

  it('coalesces concurrent offline basic fallback taps and no-ops once cards exist', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'generation-request-offline-basic',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const first = generateOfflineBasicCardsFallbackForSource('source-1');
    const second = generateOfflineBasicCardsFallbackForSource('source-1');
    expect(first).toBe(second);

    const [firstCount, secondCount] = await Promise.all([first, second]);
    const thirdCount = await generateOfflineBasicCardsFallbackForSource('source-1');

    expect(firstCount).toBe(1);
    expect(secondCount).toBe(1);
    expect(thirdCount).toBe(1);
    expect(mockGenerateLocalBaselineCards).toHaveBeenCalledTimes(1);
    expect(state.activeCardCount).toBe(1);
  });

  it('preserves existing cards and skips offline basic fallback when cards already exist', async () => {
    const { db, state } = createFakeDatabase(3);
    mockGetDatabase.mockResolvedValue(db);

    const preserved = await generateOfflineBasicCardsFallbackForSource('source-1');

    expect(preserved).toBe(3);
    expect(mockGenerateLocalBaselineCards).not.toHaveBeenCalled();
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.activeCardCount).toBe(3);
    expect(state.generationJobInsertCount).toBe(0);
  });

  it('aborts offline fallback before guide upsert or candidate insertion if cards appear concurrently', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    mockGenerateLocalBaselineCards.mockImplementationOnce(async () => {
      state.activeCardCount = 2;
      return {
        candidates: [localCandidate],
        provenance: {
          requestId: 'generation-request-offline-basic',
          generationMode: 'LOCAL_BASELINE',
          fallbackUsed: false,
          providerId: 'local-extractive',
          modelId: 'barion-extractive-rules',
          promptId: 'extractive-rules',
          promptVersion: 'extractive-v1',
          generatedAt: '2026-09-28T00:00:00.000Z',
          remoteCandidateCount: 0,
          durationMs: 1,
        },
      };
    });

    const result = await generateOfflineBasicCardsFallbackForSource('source-1');

    expect(result).toBe(2);
    expect(upsertSourceStudyGuide).not.toHaveBeenCalled();
    expect(state.candidateInsertAttempts).toBe(0);
    expect(state.candidates.size).toBe(0);
    expect(state.jobStatus).toBe('superseded');
    expect(state.sourceStatus).toBe('ready');
    expect(state.activeCardCount).toBe(2);
  });

  it('does not coalesce explicit offline fallback with an in-flight failing Cloud AI request', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    let markRemoteStarted!: () => void;
    const remoteStarted = new Promise<void>((resolve) => { markRemoteStarted = resolve; });
    let rejectRemote!: (reason: unknown) => void;
    mockRunBatchedGeneration.mockImplementationOnce(
      () => new Promise((_, reject) => {
        rejectRemote = reject;
        markRemoteStarted();
      }),
    );
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'generation-request-offline-basic',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const cloudPromise = enhanceDraftsForSource('source-1');
    const offlinePromise = generateOfflineBasicCardsFallbackForSource('source-1');
    expect(offlinePromise).not.toBe(cloudPromise);

    await remoteStarted;
    rejectRemote(new BarionAIError('provider_unavailable', 'Gateway unavailable', { recoverable: true }));

    await expect(cloudPromise).resolves.toBe(0);
    await expect(offlinePromise).resolves.toBe(1);
    expect(mockGenerateLocalBaselineCards).toHaveBeenCalledTimes(1);
    expect(state.activeCardCount).toBe(1);
    expect(state.sourceStatus).toBe('ready');
  });

  it('still completes explicit offline fallback when an in-flight Cloud AI request rejects terminally', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    let markRemoteStarted!: () => void;
    const remoteStarted = new Promise<void>((resolve) => { markRemoteStarted = resolve; });
    let rejectRemote!: (reason: unknown) => void;
    mockRunBatchedGeneration.mockImplementationOnce(
      () => new Promise((_, reject) => {
        rejectRemote = reject;
        markRemoteStarted();
      }),
    );
    mockGenerateLocalBaselineCards.mockResolvedValue({
      candidates: [localCandidate],
      provenance: {
        requestId: 'generation-request-offline-basic',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        promptId: 'extractive-rules',
        promptVersion: 'extractive-v1',
        generatedAt: '2026-09-28T00:00:00.000Z',
        remoteCandidateCount: 0,
        durationMs: 1,
      },
    });

    const cloudPromise = enhanceDraftsForSource('source-1');
    const offlinePromise = generateOfflineBasicCardsFallbackForSource('source-1');

    await remoteStarted;
    rejectRemote(new BarionAIError('configuration_error', 'Gateway rejected request', { recoverable: false }));

    await expect(cloudPromise).rejects.toMatchObject({ code: 'configuration_error' });
    await expect(offlinePromise).resolves.toBe(1);
    expect(mockGenerateLocalBaselineCards).toHaveBeenCalledTimes(1);
    expect(state.activeCardCount).toBe(1);
    expect(state.sourceStatus).toBe('ready');
  });

  it('skips offline fallback after an in-flight Cloud AI request succeeds with cards', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });

    let markRemoteStarted!: () => void;
    const remoteStarted = new Promise<void>((resolve) => { markRemoteStarted = resolve; });
    let resolveRemote!: (value: BatchGenerationSummary) => void;
    mockRunBatchedGeneration.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveRemote = resolve;
        markRemoteStarted();
      }),
    );

    const cloudPromise = enhanceDraftsForSource('source-1');
    const offlinePromise = generateOfflineBasicCardsFallbackForSource('source-1');

    await remoteStarted;
    resolveRemote(remoteBatch([localCandidate]));

    await expect(cloudPromise).resolves.toBe(1);
    await expect(offlinePromise).resolves.toBe(1);
    expect(mockGenerateLocalBaselineCards).not.toHaveBeenCalled();
    expect(state.activeCardCount).toBe(1);
  });

  it('does not restart superseded or stale queued jobs during resumeQueuedGenerationJobs', async () => {
    const { db, state } = createFakeDatabase(1);
    state.latestJobId = 'job-newer-completed';
    state.jobStatus = 'completed';
    state.jobPurpose = 'local-baseline';
    state.jobs.set('job-stale-queued', {
      id: 'job-stale-queued',
      status: 'superseded',
      purpose: 'smart-enhancement',
      generationKey: 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0',
      requestId: 'stale-request',
      attemptCount: 0,
      candidateCheckpointJson: null,
    });
    state.queuedJobs = [{
      jobId: 'job-stale-queued',
      sourceId: 'source-1',
      purpose: 'smart-enhancement',
    }];
    mockGetDatabase.mockResolvedValue(db);

    const completed = await resumeQueuedGenerationJobs();

    expect(completed).toBe(0);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.generationJobInsertCount).toBe(0);
    expect(state.activeCardCount).toBe(1);
  });

  it('handles terminal provider rejection in resumeQueuedGenerationJobs without an unhandled rejection', async () => {
    const { db, state } = createFakeDatabase(0);
    state.latestJobId = 'job-remote-terminal';
    state.jobStatus = 'queued';
    state.jobPurpose = 'smart-enhancement';
    state.jobGenerationKey = 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0';
    state.jobRequestId = 'terminal-request';
    state.jobAttemptCount = 0;
    state.queuedJobs = [{
      jobId: 'job-remote-terminal',
      sourceId: 'source-1',
      purpose: 'smart-enhancement',
    }];
    mockGetDatabase.mockResolvedValue(db);
    (cloudTransmissionAllowed as jest.Mock).mockResolvedValue(true);
    mockReadGatewayConfig.mockReturnValue({ gatewayUrl: 'http://127.0.0.1:8790' });
    mockCreateGatewayProvider.mockReturnValue({ id: 'gemini', model: 'flash', generate: jest.fn() });
    mockRunBatchedGeneration.mockRejectedValueOnce(
      new BarionAIError('configuration_error', 'Invalid gateway config', { recoverable: false }),
    );

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const completed = await resumeQueuedGenerationJobs();
      await new Promise((resolve) => setImmediate(resolve));

      expect(completed).toBe(0);
      expect(unhandled).toEqual([]);
      expect(state.jobStatus).toBe('failed');
      expect(state.failureReason).toBe('configuration_error');
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('honors next_attempt_at backoff when revalidating a queued job inside resumeQueuedGenerationJobs', async () => {
    const { db, state } = createFakeDatabase(0);
    state.latestJobId = 'job-backoff';
    state.jobStatus = 'queued';
    state.jobPurpose = 'smart-enhancement';
    state.jobs.set('job-backoff', {
      id: 'job-backoff',
      status: 'queued',
      purpose: 'smart-enhancement',
      generationKey: 'source-1:source-sha:smart-enhancement:grounded-card-generation:1.6.0',
      requestId: 'backoff-request',
      attemptCount: 1,
      nextAttemptAt: '2026-09-28T00:05:00.000Z',
      candidateCheckpointJson: null,
    });
    state.queuedJobs = [{
      jobId: 'job-backoff',
      sourceId: 'source-1',
      purpose: 'smart-enhancement',
    }];
    mockGetDatabase.mockResolvedValue(db);

    const completed = await resumeQueuedGenerationJobs();

    expect(completed).toBe(0);
    expect(mockRunBatchedGeneration).not.toHaveBeenCalled();
    expect(state.generationJobInsertCount).toBe(0);
    expect(state.jobStatus).toBe('queued');
  });

  it('returns preserved existing-card count when onlyWhenEmpty aborts publication with empty generatedDrafts', async () => {
    const { db, state } = createFakeDatabase(0);
    mockGetDatabase.mockResolvedValue(db);
    mockGenerateLocalBaselineCards.mockImplementationOnce(async () => {
      state.activeCardCount = 3;
      return {
        candidates: [],
        provenance: {
          requestId: 'generation-request-offline-basic',
          generationMode: 'LOCAL_BASELINE',
          fallbackUsed: false,
          providerId: 'local-extractive',
          modelId: 'barion-extractive-rules',
          promptId: 'extractive-rules',
          promptVersion: 'extractive-v1',
          generatedAt: '2026-09-28T00:00:00.000Z',
          remoteCandidateCount: 0,
          durationMs: 1,
        },
      };
    });

    const result = await generateOfflineBasicCardsFallbackForSource('source-1');

    expect(result).toBe(3);
    expect(upsertSourceStudyGuide).not.toHaveBeenCalled();
    expect(state.candidateInsertAttempts).toBe(0);
    expect(state.jobStatus).toBe('superseded');
    expect(state.sourceStatus).toBe('ready');
    expect(state.activeCardCount).toBe(3);
  });
});

function remoteBatch(candidates: GroundedCardCandidate[]): BatchGenerationSummary {
  return {
    allCandidates: candidates,
    allBatchResults: [{
      batchIndex: 0,
      candidates,
      conceptsAttempted: candidates.map((candidate) => candidate.targetId ?? candidate.question),
      conceptsCovered: candidates.map((candidate) => candidate.targetId).filter((value): value is string => Boolean(value)),
      generationResult: {
        candidates,
        provenance: {
          requestId: 'remote-request',
          providerRequestId: 'gemini-request-1',
          generationMode: 'REMOTE_AI' as const,
          fallbackUsed: false,
          providerId: 'gemini',
          modelId: 'flash',
          promptId: 'grounded-card-generation',
          promptVersion: '1.5.0',
          generatedAt: '2026-09-28T00:00:00.000Z',
          remoteCandidateCount: candidates.length,
          durationMs: 500,
        },
      },
    }],
    coverage: {
      coveredTargetIds: new Set(
        candidates.map((candidate) => candidate.targetId).filter((value): value is string => Boolean(value)),
      ),
      batchesCompleted: 1,
      totalCandidates: candidates.length,
      remoteCandidateCount: candidates.length,
      fallbackCandidateCount: 0,
      remoteAIUsed: true,
      anyFallback: false,
    },
    batchMetadata: {
      totalBatches: 1,
      batchesCompleted: 1,
      totalConcepts: candidates.length,
      criticalConceptCount: 0,
      highConceptCount: 0,
      coveredConceptCount: candidates.length,
      uncoveredCriticalCount: 0,
      uncoveredHighCount: 0,
      gapBatchUsed: false,
      repairAttemptedTargetCount: 0,
      repairedTargetCount: 0,
      missingTargetIds: [],
      batchDiagnostics: [],
      stoppedReason: 'all_concepts_covered' as const,
    },
  };
}
