import {
  GENERATION_CHECKPOINT_VERSION,
  restoreGenerationCheckpoint,
  serializeGenerationCheckpoint,
  restoreBatchProgress,
  serializeBatchProgress,
} from '@/ai/generationCheckpoint';
import type { BatchGenerationSummary } from '@/ai/batchGeneration';

const summary: BatchGenerationSummary = {
  allBatchResults: [],
  allCandidates: [],
  coverage: {
    coveredTargetIds: new Set(['target-1', 'target-2']),
    batchesCompleted: 1,
    totalCandidates: 0,
    remoteCandidateCount: 0,
    fallbackCandidateCount: 0,
    remoteAIUsed: true,
    anyFallback: false,
  },
  batchMetadata: {
    totalBatches: 1,
    batchesCompleted: 1,
    totalConcepts: 2,
    criticalConceptCount: 1,
    highConceptCount: 1,
    coveredConceptCount: 2,
    uncoveredCriticalCount: 0,
    uncoveredHighCount: 0,
    gapBatchUsed: false,
    repairAttemptedTargetCount: 0,
    repairedTargetCount: 0,
    missingTargetIds: [],
    batchDiagnostics: [],
    stoppedReason: 'all_concepts_covered',
  },
};

describe('generation checkpoint', () => {
  it('preserves frozen concept targets and source scope in interrupted progress', () => {
    const progress = {
      batches: [], requests: {}, sourceSegmentIds: ['seg-1', 'seg-2'],
      conceptTargets: [{
        id: 'target-1', term: 'Delirium', detail: 'Acute confusion', locator: 'Page 2',
        importance: 'high' as const, emphasis: 'clinical' as const, segmentIds: ['seg-2'],
        targetType: 'named-concept' as const, frontStyle: 'term' as const, primary: true as const,
      }],
    };
    expect(restoreBatchProgress(serializeBatchProgress(progress))).toEqual(progress);
    expect(restoreBatchProgress(serializeBatchProgress({ batches: [], requests: {} })))
      .toEqual({ batches: [], requests: {} });
  });

  it('rejects invalid saved concept scope before requests can resume', () => {
    expect(() => restoreBatchProgress(JSON.stringify({
      checkpointVersion: 2, kind: 'batch-progress', batches: [], requests: {},
      conceptTargets: [{ id: 'invalid' }],
    }))).toThrow(/progress/i);
    expect(() => restoreBatchProgress(JSON.stringify({
      checkpointVersion: 2, kind: 'batch-progress', batches: [], requests: {}, sourceSegmentIds: [7],
    }))).toThrow(/progress/i);
  });

  it('round-trips submission coverage separately from verified concept coverage', () => {
    const withCoverage = {
      ...summary,
      batchMetadata: {
        ...summary.batchMetadata,
        requestCount: 2,
        sourceCoverage: { totalSegments: 4, submittedSegments: 3, unsentSegmentIds: ['seg-4'] },
      },
    };
    expect(restoreGenerationCheckpoint(serializeGenerationCheckpoint(withCoverage)).batchMetadata.sourceCoverage)
      .toEqual(withCoverage.batchMetadata.sourceCoverage);
    const invalid = JSON.parse(serializeGenerationCheckpoint(withCoverage));
    invalid.batchMetadata.sourceCoverage.submittedSegments = 4;
    expect(() => restoreGenerationCheckpoint(JSON.stringify(invalid))).toThrow(/checkpoint/i);
  });

  it('round-trips validated batch state including covered target identity', () => {
    const serialized = serializeGenerationCheckpoint(summary);
    const restored = restoreGenerationCheckpoint(serialized);

    expect(JSON.parse(serialized).checkpointVersion).toBe(GENERATION_CHECKPOINT_VERSION);
    expect([...restored.coverage.coveredTargetIds]).toEqual(['target-1', 'target-2']);
    expect(restored.batchMetadata).toEqual(summary.batchMetadata);
  });

  it.each([
    'not-json',
    '{}',
    JSON.stringify({ checkpointVersion: GENERATION_CHECKPOINT_VERSION }),
    JSON.stringify({
      checkpointVersion: GENERATION_CHECKPOINT_VERSION,
      allBatchResults: [],
      allCandidates: [],
      coverage: { coveredTargetIds: [1] },
      batchMetadata: {},
    }),
  ])('rejects malformed or incompatible checkpoint %s', (serialized) => {
    expect(() => restoreGenerationCheckpoint(serialized)).toThrow(/checkpoint/i);
  });

  it('rejects nested candidates that are unsafe to persist', () => {
    const malformed = JSON.parse(serializeGenerationCheckpoint(summary));
    malformed.allCandidates = [{ question: 'Missing required fields' }];
    malformed.coverage.totalCandidates = 1;

    expect(() => restoreGenerationCheckpoint(JSON.stringify(malformed))).toThrow(/checkpoint/i);
  });

  it('rejects inconsistent candidate accounting', () => {
    const inconsistent = JSON.parse(serializeGenerationCheckpoint(summary));
    inconsistent.coverage.totalCandidates = 1;

    expect(() => restoreGenerationCheckpoint(JSON.stringify(inconsistent))).toThrow(/candidate counts/i);
  });
});
