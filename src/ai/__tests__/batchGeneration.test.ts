import {
  planConceptBatches,
  selectBatchSegments,
  computeCoveredTargets,
  isCompletionCriteria,
  buildGapBatch,
  runBatchedGeneration,
  type BatchResult,
} from '@/ai/batchGeneration';
import type { ConceptTarget } from '@/ingestion/concepts';
import type { ParsedSegment } from '@/ingestion/types';
import type { CardGenerationProvider, GroundedCardCandidate } from '@/ai/types';
import { generateGroundedCards } from '@/ai/generate';
import { restoreBatchProgress, serializeBatchProgress } from '@/ai/generationCheckpoint';

jest.mock('@/ai/generate', () => ({
  generateGroundedCards: jest.fn(),
}));

const mockedGenerateGroundedCards = jest.mocked(generateGroundedCards);

const makeConcept = (term: string, importance: 'critical' | 'high' | 'standard' = 'standard', segmentIds = ['s1']): ConceptTarget => ({
  id: `c-${term}`, term, detail: `${term} detail`, importance, emphasis: 'clinical', segmentIds, locator: 'Page 1',
  targetType: 'named-concept', frontStyle: 'term', primary: true,
});

const makeSegment = (id: string, text: string): ParsedSegment => ({
  id, locator: 'Page 1', sectionPath: 'Section', text, startOffset: 0, endOffset: text.length
});

const publishableEvaluation = {
  publicationDisposition: 'PUBLISH',
  reasonCodes: [],
} as unknown as NonNullable<GroundedCardCandidate['evaluation']>;

const candidateForCoverage = (
  overrides: Partial<GroundedCardCandidate> = {},
): GroundedCardCandidate => ({
  segmentId: 's1',
  locator: 'Page 1',
  cardType: 'definition',
  learningObjective: 'Recall abstinence.',
  question: 'What is abstinence?',
  answer: 'Answer: Abstinence prevents pregnancy.',
  evidenceText: 'Abstinence prevents pregnancy.',
  qualityScore: 0.95,
  evaluation: publishableEvaluation,
  ...overrides,
});

describe('planConceptBatches', () => {
  it('partitions concepts into bounded batches', () => {
    const concepts = Array.from({ length: 15 }, (_, i) => makeConcept(`term-${i}`));
    const plan = planConceptBatches(concepts, 5, 4);
    expect(plan.batches.length).toBe(3);
    expect(plan.batches[0].concepts.length).toBe(5);
    expect(plan.batches[2].concepts.length).toBe(5);
    expect(plan.totalConcepts).toBe(15);
  });

  it('prioritizes critical and high concepts into earlier batches', () => {
    const concepts = [
      makeConcept('std1', 'standard'),
      makeConcept('crit1', 'critical'),
      makeConcept('high1', 'high'),
      makeConcept('std2', 'standard'),
    ];
    const plan = planConceptBatches(concepts, 2, 4);
    expect(plan.batches[0].concepts.some((c) => c.importance === 'critical')).toBe(true);
    expect(plan.batches[0].concepts.some((c) => c.importance === 'high')).toBe(true);
  });
});

describe('selectBatchSegments', () => {
  it('honors character budget even across primary concept pages', () => {
    const segments = [makeSegment('a', 'Alpha primary'), makeSegment('b', 'Beta primary'), makeSegment('c', 'Gamma primary')];
    const concepts = [makeConcept('Alpha', 'high', ['a']), makeConcept('Beta', 'high', ['b']), makeConcept('Gamma', 'high', ['c'])];
    const selected = selectBatchSegments({ batchIndex: 0, concepts, segmentIds: ['a', 'b', 'c'] }, segments, 28);
    expect(selected.map((segment) => segment.id)).toEqual(['a', 'b']);
    expect(selected.reduce((total, segment) => total + segment.text.length, 0)).toBeLessThanOrEqual(28);
  });

  it('round-robins concepts so bounded request payloads cover breadth first', () => {
    const segments = [
      makeSegment('a1', 'Alpha primary'),
      makeSegment('a2', 'Alpha secondary'),
      makeSegment('b1', 'Beta primary'),
      makeSegment('b2', 'Beta secondary'),
    ];
    const batch = {
      batchIndex: 0,
      concepts: [makeConcept('Alpha', 'standard', ['a1', 'a2']), makeConcept('Beta', 'standard', ['b1', 'b2'])],
      segmentIds: ['a1', 'a2', 'b1', 'b2'],
    };

    expect(selectBatchSegments(batch, segments).slice(0, 2).map((segment) => segment.id))
      .toEqual(['a1', 'b1']);
  });
});

describe('computeCoveredTargets', () => {
  it('identifies one tested concept from a publishable card recall target', () => {
    const concepts = [makeConcept('Metformin'), makeConcept('Insulin')];
    const candidates: GroundedCardCandidate[] = [{
      segmentId: 's1', locator: 'Page 1', cardType: 'treatment',
      qualityScore: 0.95,
      learningObjective: 'Recall metformin mechanism',
      question: 'What is metformin?', answer: 'An oral biguanide.',
      evidenceText: 'Metformin decreases hepatic glucose output.',
      evaluation: publishableEvaluation,
    }];
    const covered = computeCoveredTargets(candidates, concepts);
    expect(covered).toContain('c-Metformin');
    expect(covered).not.toContain('c-Insulin');
  });

  it('does not treat broad evidence or rejected candidates as concept coverage', () => {
    const concepts = [makeConcept('Abstinence'), makeConcept('Withdrawal'), makeConcept('Fertility awareness')];
    const candidates: GroundedCardCandidate[] = [{
      segmentId: 's1', locator: 'Page 1', cardType: 'definition',
      qualityScore: 0.95,
      learningObjective: 'Recall abstinence effectiveness.',
      question: 'How effective is abstinence?',
      answer: 'Answer: Abstinence is 100% effective.',
      evidenceText: 'Abstinence is effective. Withdrawal can fail. Fertility awareness monitors body signs.',
      evaluation: publishableEvaluation,
    }, {
      segmentId: 's1', locator: 'Page 1', cardType: 'risk-factor',
      qualityScore: 0.95,
      learningObjective: 'Recall withdrawal failure.',
      question: 'How often does withdrawal fail?',
      answer: 'Answer: Withdrawal can fail.',
      evidenceText: 'Withdrawal can fail.',
      evaluation: { publicationDisposition: 'REJECT' } as NonNullable<GroundedCardCandidate['evaluation']>,
    }];

    expect(computeCoveredTargets(candidates, concepts)).toEqual(['c-Abstinence']);
  });

  it('does not treat a low-quality publishable candidate as completed coverage', () => {
    const concepts = [makeConcept('Abstinence')];
    const candidates: GroundedCardCandidate[] = [candidateForCoverage({
      targetId: concepts[0].id,
      qualityScore: 0.5,
    })];

    expect(computeCoveredTargets(candidates, concepts)).toEqual([]);
  });
});

describe('isCompletionCriteria', () => {
  it('returns true only when every planned concept is covered', () => {
    const concepts = [makeConcept('Crit', 'critical'), makeConcept('High', 'high'), makeConcept('Standard')];
    const plan = planConceptBatches(concepts, 3, 4);
    const coverage = {
      coveredTargetIds: new Set(['c-Crit', 'c-High', 'c-Standard']),
      batchesCompleted: 1, totalCandidates: 4,
      remoteCandidateCount: 4, fallbackCandidateCount: 0,
      remoteAIUsed: true, anyFallback: false
    };
    expect(isCompletionCriteria(coverage, plan, 4)).toBe(true);
  });

  it('does not stop before generating a standard-only plan', () => {
    const plan = planConceptBatches([makeConcept('Standard one'), makeConcept('Standard two')], 2, 4);
    const coverage = {
      coveredTargetIds: new Set<string>(),
      batchesCompleted: 0, totalCandidates: 0,
      remoteCandidateCount: 0, fallbackCandidateCount: 0,
      remoteAIUsed: false, anyFallback: false,
    };

    expect(isCompletionCriteria(coverage, plan, 4)).toBe(false);
  });

  it('returns false when some critical concepts remain uncovered', () => {
    const concepts = [makeConcept('Crit', 'critical'), makeConcept('High', 'high')];
    const plan = planConceptBatches(concepts, 2, 4);
    const coverage = {
      coveredTargetIds: new Set(['c-High']),
      batchesCompleted: 1, totalCandidates: 2,
      remoteCandidateCount: 2, fallbackCandidateCount: 0,
      remoteAIUsed: true, anyFallback: false
    };
    expect(isCompletionCriteria(coverage, plan, 4)).toBe(false);
  });

  it('returns true when max batches is reached regardless of uncovered concepts', () => {
    const concepts = [makeConcept('Crit', 'critical')];
    const plan = planConceptBatches(concepts, 1, 2);
    const coverage = {
      coveredTargetIds: new Set<string>(),
      batchesCompleted: 2, totalCandidates: 0,
      remoteCandidateCount: 0, fallbackCandidateCount: 0,
      remoteAIUsed: false, anyFallback: true
    };
    expect(isCompletionCriteria(coverage, plan, 2)).toBe(true);
  });
});

describe('buildGapBatch', () => {
  it('constructs a gap batch for every uncovered concept', () => {
    const concepts = [makeConcept('Crit', 'critical'), makeConcept('High', 'high'), makeConcept('Standard')];
    const coverage = {
      coveredTargetIds: new Set(['c-High']),
      batchesCompleted: 1, totalCandidates: 2,
      remoteCandidateCount: 2, fallbackCandidateCount: 0,
      remoteAIUsed: true, anyFallback: false
    };
    const segments = [makeSegment('s1', 'Crit text')];
    const gap = buildGapBatch(concepts, coverage, segments, 1);
    expect(gap).not.toBeNull();
    expect(gap?.concepts.map((c) => c.term)).toEqual(['Crit', 'Standard']);
  });

  it('returns null if all concepts are covered', () => {
    const concepts = [makeConcept('Crit', 'critical')];
    const coverage = {
      coveredTargetIds: new Set(['c-Crit']),
      batchesCompleted: 1, totalCandidates: 2,
      remoteCandidateCount: 2, fallbackCandidateCount: 0,
      remoteAIUsed: true, anyFallback: false
    };
    const gap = buildGapBatch(concepts, coverage, [], 1);
    expect(gap).toBeNull();
  });
});

describe('runBatchedGeneration', () => {
  it('retains provider provenance when no explicit concept inventory exists', async () => {
    const candidate = candidateForCoverage();
    const provider: CardGenerationProvider = { id: 'remote-test', model: 'remote-model', generate: jest.fn() };
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockResolvedValue(remoteResult('request-no-concepts', [candidate]));

    const result = await runBatchedGeneration(
      provider,
      'request-no-concepts',
      'source-1',
      'Source',
      [],
      [makeSegment('s1', 'Abstinence prevents pregnancy.')],
    );

    expect(result.allBatchResults).toHaveLength(1);
    expect(result.allBatchResults[0].generationResult.provenance).toEqual(expect.objectContaining({
      requestId: 'request-no-concepts',
      providerId: 'remote-test',
      modelId: 'remote-model',
    }));
  });

  it('fills coverage gaps with a second Smart Generation request', async () => {
    const concepts = [makeConcept('Alpha'), makeConcept('Beta'), makeConcept('Gamma')];
    const segments = [makeSegment('s1', 'Alpha source. Beta source. Gamma source.')];
    const provider: CardGenerationProvider = {
      id: 'remote-test',
      model: 'remote-model',
      generate: jest.fn(),
    };
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => (
      input.requestId.endsWith('-smart-repair')
        ? remoteResult(input.requestId, concepts.slice(1).map((concept) => (
          candidateForCoverage({
            targetId: concept.id,
            question: `What is the ${concept.term} concept?`,
            answer: `Answer: ${concept.term} source.`,
            learningObjective: `Recall ${concept.term}.`,
            evidenceText: `${concept.term} source evidence long enough for scoring.`,
          })
        )))
        : remoteResult(input.requestId, [candidateForCoverage({
        targetId: concepts[0].id,
        question: 'What is the Alpha concept?',
      })])
    ));

    const result = await runBatchedGeneration(
      provider,
      'request-coverage',
      'source-1',
      'Source',
      concepts,
      segments,
    );

    expect(result.allCandidates).toHaveLength(3);
    expect(result.coverage.coveredTargetIds).toEqual(new Set(concepts.map((concept) => concept.id)));
    expect(result.coverage.remoteCandidateCount).toBe(3);
    expect(result.coverage.fallbackCandidateCount).toBe(0);
    expect(result.coverage.remoteAIUsed).toBe(true);
    expect(result.coverage.anyFallback).toBe(false);
    expect(result.batchMetadata.missingTargetIds).toEqual([]);
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(2);
    expect(result.allBatchResults[0].generationResult.provenance).toEqual(expect.objectContaining({
      generationMode: 'REMOTE_AI',
      fallbackUsed: false,
    }));
  });

  it('does not spend another request when evaluation holds already generated targets', async () => {
    const concepts = [makeConcept('Alpha'), makeConcept('Beta')];
    const segments = [makeSegment('s1', 'Alpha source. Beta source.')];
    const provider: CardGenerationProvider = { id: 'remote-test', model: 'remote-model', generate: jest.fn() };
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockResolvedValue(remoteResult('request-held-b0', concepts.map((concept) => (
      candidateForCoverage({
        targetId: concept.id,
        question: concept.term,
        evaluation: { publicationDisposition: 'REVIEW' } as NonNullable<GroundedCardCandidate['evaluation']>,
      })
    ))));

    const result = await runBatchedGeneration(
      provider,
      'request-held',
      'source-1',
      'Source',
      concepts,
      segments,
    );

    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(1);
    expect(result.allCandidates).toHaveLength(2);
    expect(result.coverage.coveredTargetIds).toEqual(new Set());
    expect(result.batchMetadata.gapBatchUsed).toBe(false);
    expect(result.batchMetadata.missingTargetIds).toEqual(concepts.map((concept) => concept.id));
  });
});

function remoteResult(requestId: string, candidates: GroundedCardCandidate[]) {
  return {
    candidates,
    provenance: {
      requestId,
      generationMode: 'REMOTE_AI' as const,
      fallbackUsed: false,
      providerId: 'remote-test',
      modelId: 'remote-model',
      promptId: 'grounded-card-generation',
      promptVersion: '1.3.0',
      generatedAt: '2026-09-22T00:00:00.000Z',
      remoteCandidateCount: candidates.length,
      durationMs: 10,
    },
  };
}


describe('paid batch recovery', () => {
  test('completed primary response is reused after a repair interruption', async () => {
    const concepts = [makeConcept('Alpha'), makeConcept('Beta')];
    const segments = [makeSegment('s1', 'Alpha source. Beta source.')];
    const provider: CardGenerationProvider = { id: 'remote-test', model: 'remote-model', generate: jest.fn() };
    const saved: Record<string, Awaited<ReturnType<typeof generateGroundedCards>>> = {};
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => {
      if (input.requestId.endsWith('smart-repair')) throw new Error('connection interrupted');
      return remoteResult(input.requestId, [candidateForCoverage({ targetId: concepts[0].id, question: 'Alpha' })]);
    });
    await expect(runBatchedGeneration(provider, 'paid', 's', 'Source', concepts, segments, {
      completedRequests: saved,
      onRequestComplete: async (id, result) => { saved[id] = result; },
    })).rejects.toThrow('interrupted');
    expect(saved['paid-b0'].candidates).toHaveLength(1);
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => remoteResult(input.requestId, [
      candidateForCoverage({ targetId: concepts[1].id, question: 'Beta' }),
    ]));
    const result = await runBatchedGeneration(provider, 'paid', 's', 'Source', concepts, segments, { completedRequests: saved });
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(1);
    expect(mockedGenerateGroundedCards.mock.calls[0][1].requestId).toBe('paid-b0-smart-repair');
    expect(result.allCandidates).toHaveLength(2);
  });

  test('checkpoint failure stops before a repair can spend another request', async () => {
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockResolvedValue(remoteResult('disk-b0', [candidateForCoverage({ targetId: 'c-Alpha' })]));
    await expect(runBatchedGeneration({ id: 'p', model: 'm', generate: jest.fn() }, 'disk', 's', 'Source',
      [makeConcept('Alpha'), makeConcept('Beta')], [makeSegment('s1', 'Alpha Beta')], {
        onRequestComplete: async () => { throw new Error('disk full'); },
      })).rejects.toThrow('disk full');
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(1);
  });

  test('reuses saved resumeBatches without re-requesting completed batches', async () => {
    const concepts = Array.from({ length: 12 }, (_, index) => makeConcept(`Concept${index + 1}`));
    const segments = [makeSegment('s1', concepts.map((c) => `${c.term} clinical fact.`).join(' '))];
    const provider: CardGenerationProvider = { id: 'remote-test', model: 'remote-model', generate: jest.fn() };
    const plan = planConceptBatches(concepts, 6, 10);
    expect(plan.batches).toHaveLength(2);

    const batch0Candidates = plan.batches[0].concepts.map((concept) =>
      candidateForCoverage({ targetId: concept.id, question: `What is ${concept.term}?` }),
    );
    const savedBatches: BatchResult[] = [{
      batchIndex: 0,
      candidates: batch0Candidates,
      generationResult: remoteResult('resume-b0', batch0Candidates),
      conceptsAttempted: plan.batches[0].concepts.map((concept) => concept.term),
      conceptsCovered: plan.batches[0].concepts.map((concept) => concept.id),
    }];

    const checkpointed: number[] = [];
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => {
      const targetBatch = plan.batches[1];
      return remoteResult(input.requestId, targetBatch.concepts.map((concept) =>
        candidateForCoverage({ targetId: concept.id, question: `What is ${concept.term}?` }),
      ));
    });

    const result = await runBatchedGeneration(provider, 'resume', 's1', 'Source', concepts, segments, {
      batchSize: 6,
      resumeBatches: savedBatches,
      onBatchComplete: async (batch) => { checkpointed.push(batch.batchIndex); },
    });

    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(1);
    expect(mockedGenerateGroundedCards.mock.calls[0][1].requestId).toBe('resume-b1');
    expect(checkpointed).toEqual([1]);
    expect(result.allCandidates).toHaveLength(12);
    expect(result.coverage.coveredTargetIds).toEqual(new Set(concepts.map((c) => c.id)));
  });

  test('splits oversized single batches evenly and scopes repair calls to missing segments', async () => {
    const concepts = Array.from({ length: 20 }, (_, i) => makeConcept(`Concept${i + 1}`, 'standard', [`seg-${i + 1}`]));
    const balanced = planConceptBatches(concepts, 16, 8);
    expect(balanced.batches.map((b) => b.concepts.length)).toEqual([10, 10]);

    const pair = [makeConcept('Alpha', 'standard', ['seg-a']), makeConcept('Beta', 'standard', ['seg-b'])];
    const segs = [
      makeSegment('seg-a', 'Alpha clinical mechanism.'),
      makeSegment('seg-b', 'Beta clinical contraindication.'),
    ];
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards
      .mockResolvedValueOnce(remoteResult('scoped-b0', [candidateForCoverage({ targetId: 'c-Alpha', segmentId: 'seg-a', question: 'What is Alpha?' })]))
      .mockResolvedValueOnce(remoteResult('scoped-b0-smart-repair', [candidateForCoverage({ targetId: 'c-Beta', segmentId: 'seg-b', question: 'What is Beta?' })]));

    await runBatchedGeneration({ id: 'p', model: 'm', generate: jest.fn() }, 'scoped', 's1', 'Source', pair, segs);
    const repairCallInput = mockedGenerateGroundedCards.mock.calls[1][1];
    expect(repairCallInput.segments.map((s) => s.segmentId)).toEqual(['seg-b']);
  });

  test('runs planned batches in bounded concurrent waves while committing in order', async () => {
    const concepts = Array.from({ length: 4 }, (_, i) => makeConcept(`Concept${i + 1}`, 'standard', [`seg-${i + 1}`]));
    const segs = concepts.map((c, i) => makeSegment(`seg-${i + 1}`, `${c.term} mechanism details.`));

    let active = 0;
    let maxActive = 0;
    const committed: number[] = [];
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, input.requestId.endsWith('-b0') ? 30 : 5));
      active -= 1;
      return remoteResult(input.requestId, (input.conceptTargets ?? []).map((target) => (
        candidateForCoverage({ targetId: target.id, segmentId: target.segmentIds[0], question: `How does ${target.term} work?` })
      )));
    });

    const summary = await runBatchedGeneration(
      { id: 'p', model: 'm', generate: jest.fn() },
      'conc',
      's1',
      'Source',
      concepts,
      segs,
      {
        batchSize: 2,
        concurrency: 2,
        onBatchComplete: async (batch) => { committed.push(batch.batchIndex); },
      },
    );

    expect(maxActive).toBe(2);
    expect(committed).toEqual([0, 1]);
    expect(summary.allCandidates).toHaveLength(4);
  });

  test('sweeps substantive uncovered pages after concept waves while passing excludeTopics', async () => {
    const concepts = [makeConcept('Alpha', 'high', ['seg-1'])];
    const seg1 = makeSegment('seg-1', 'Alpha causes dopamine elevation in mesolimbic pathways.');
    const seg2: ParsedSegment = {
      id: 'seg-2',
      locator: 'Page 2',
      sectionPath: 'Cognitive Disorders',
      text: 'Delirium has sudden onset, altered level of consciousness, and reversible neuronal impairment. Dementia has gradual onset and irreversible neuronal death.',
      startOffset: 0,
      endOffset: 155,
    };
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards
      .mockResolvedValueOnce(remoteResult('sweep-b0', [
        candidateForCoverage({ targetId: 'c-Alpha', segmentId: 'seg-1', question: 'What neurotransmitter change causes positive signs?' }),
      ]))
      .mockResolvedValueOnce(remoteResult('sweep-sweep-0', [
        candidateForCoverage({ segmentId: 'seg-2', locator: 'Page 2', question: 'How does delirium differ from dementia in onset?' }),
      ]));

    const summary = await runBatchedGeneration(
      { id: 'p', model: 'm', generate: jest.fn() },
      'sweep',
      's1',
      'Psychiatric.pdf',
      concepts,
      [seg1, seg2],
    );

    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(2);
    const sweepCall = mockedGenerateGroundedCards.mock.calls[1][1];
    expect(sweepCall.requestId).toBe('sweep-sweep-0');
    expect(sweepCall.segments.map((segment) => segment.segmentId)).toEqual(['seg-2']);
    expect(sweepCall.excludeTopics).toContain('Recall abstinence.');
    expect(summary.allCandidates).toHaveLength(2);
  });
});

describe('document sweep coverage and recovery', () => {
  const provider: CardGenerationProvider = { id: 'remote-test', model: 'remote-model', generate: jest.fn() };
  const pages = (count: number, chars = 160) => Array.from({ length: count }, (_, index) => ({
    ...makeSegment(`page-${index + 1}`, `Topic ${index + 1}: ${'source material '.repeat(Math.ceil(chars / 16))}`),
    locator: `Page ${index + 1}`,
  }));
  const generatedResult = (input: Parameters<typeof generateGroundedCards>[1]) => remoteResult(input.requestId, [
    candidateForCoverage({
      targetId: input.conceptTargets?.[0]?.id,
      segmentId: input.segments[0].segmentId,
      locator: input.segments[0].locator,
      question: `Recall ${input.segments[0].segmentId}`,
    }),
  ]);

  beforeEach(() => mockedGenerateGroundedCards.mockReset());

  it('submits more than twelve uncovered pages without confusing submission with card coverage', async () => {
    const segments = pages(20);
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'breadth', 's', 'Source', [makeConcept('Alpha', 'high', ['page-1'])], segments);
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(5);
    expect(summary.batchMetadata.sourceCoverage).toEqual({ totalSegments: 20, submittedSegments: 20, unsentSegmentIds: [] });
    expect(summary.allCandidates).toHaveLength(5);
    expect(summary.batchMetadata.coveredConceptCount).toBe(1);
    expect(summary.batchMetadata.requestCount).toBe(5);
    expect(summary.batchMetadata.batchesCompleted).toBe(5);
    expect(new Set(summary.allBatchResults.map((batch) => batch.batchIndex)).size).toBe(5);
  });

  it('reports unsent pages when request budget is exhausted, even with all extracted concepts covered', async () => {
    const segments = pages(20);
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'bounded', 's', 'Source', [makeConcept('Alpha', 'high', ['page-1'])], segments, { maxBatches: 2 });
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(2);
    expect(summary.batchMetadata.requestCount).toBe(2);
    expect(summary.batchMetadata.sourceCoverage).toEqual({
      totalSegments: 20, submittedSegments: 7, unsentSegmentIds: segments.slice(7).map((segment) => segment.id),
    });
    expect(summary.batchMetadata.missingTargetIds).toEqual([]);
    expect(summary.batchMetadata.stoppedReason).toBe('max_batches_reached');
  });

  it('counts smart repair requests against shared request budget', async () => {
    const segments = pages(1);
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'repair-budget', 's', 'Source', [
      makeConcept('Alpha', 'high', ['page-1']), makeConcept('Beta', 'high', ['page-1']),
    ], segments, { maxBatches: 2 });
    expect(mockedGenerateGroundedCards.mock.calls.map(([, input]) => input.requestId)).toEqual([
      'repair-budget-b0', 'repair-budget-b0-smart-repair',
    ]);
    expect(summary.batchMetadata.requestCount).toBe(2);
    expect(summary.batchMetadata.sourceCoverage?.unsentSegmentIds).toHaveLength(0);
  });

  it('reserves unseen-page sweeps before optional repairs consume remaining budget', async () => {
    const segments = pages(9);
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => remoteResult(input.requestId, []));
    const summary = await runBatchedGeneration(provider, 'sweep-priority', 's', 'Source', [
      makeConcept('Alpha', 'high', ['page-1']), makeConcept('Beta', 'high', ['page-1']),
    ], segments, { maxBatches: 4, batchSize: 1 });
    expect(mockedGenerateGroundedCards.mock.calls.map(([, input]) => input.requestId)).toEqual([
      'sweep-priority-b0', 'sweep-priority-b1', 'sweep-priority-sweep-0', 'sweep-priority-sweep-1',
    ]);
    expect(summary.batchMetadata.requestCount).toBe(4);
    expect(summary.batchMetadata.sourceCoverage).toEqual({ totalSegments: 9, submittedSegments: 9, unsentSegmentIds: [] });
    expect(summary.batchMetadata.coveredConceptCount).toBe(0);
  });

  it('sweeps pages past initial input budget when no concepts were extracted', async () => {
    const segments = pages(10, 13_000);
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'no-targets', 's', 'Source', [], segments, {
      excludeTopics: ['Previously studied fact'],
    });
    expect(mockedGenerateGroundedCards).toHaveBeenCalledTimes(4);
    expect(summary.batchMetadata.sourceCoverage).toEqual({ totalSegments: 10, submittedSegments: 10, unsentSegmentIds: [] });
    expect(summary.batchMetadata.stoppedReason).toBe('no_concepts');
    expect(summary.coverage.batchesCompleted).toBe(4);
    for (const [, input] of mockedGenerateGroundedCards.mock.calls) {
      expect(input.excludeTopics).toContain('Previously studied fact');
    }
  });

  it.each([false, true])('resumes stable sweep scopes when first sweep is saved as batch: %s', async (commitSweepBatch) => {
    const segments = pages(15);
    const concepts = [makeConcept('Alpha', 'high', ['page-1'])];
    const progress = { batches: [] as BatchResult[], requests: {} as Record<string, Awaited<ReturnType<typeof generateGroundedCards>>> };
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => {
      if (input.requestId === 'resume-sweep-sweep-1') throw new Error('interrupted');
      return generatedResult(input);
    });
    await expect(runBatchedGeneration(provider, 'resume-sweep', 's', 'Source', concepts, segments, {
      onRequestComplete: async (id, result) => { progress.requests[id] = result; },
      onBatchComplete: async (batch) => {
        if (!commitSweepBatch && batch.requestId === 'resume-sweep-sweep-0') throw new Error('interrupted');
        progress.batches.push(batch);
      },
    })).rejects.toThrow('interrupted');
    const saved = restoreBatchProgress(serializeBatchProgress(progress))!;
    mockedGenerateGroundedCards.mockReset();
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'resume-sweep', 's', 'Source', concepts, segments, {
      resumeBatches: saved.batches,
      completedRequests: saved.requests,
    });
    expect(mockedGenerateGroundedCards.mock.calls.map(([, input]) => input.requestId)).toEqual([
      'resume-sweep-sweep-1', 'resume-sweep-sweep-2',
    ]);
    expect(mockedGenerateGroundedCards.mock.calls[0][1].segments.map((segment) => segment.segmentId))
      .toEqual(segments.slice(7, 13).map((segment) => segment.id));
    expect(summary.batchMetadata.sourceCoverage).toEqual({ totalSegments: 15, submittedSegments: 15, unsentSegmentIds: [] });
    expect(summary.allCandidates).toHaveLength(4);
    expect(new Set(summary.allBatchResults.map((batch) => batch.batchIndex)).size).toBe(4);
  });

  it('reconstructs legacy submitted scope from plan rather than candidate pages', async () => {
    const segments = pages(3);
    const concepts = [makeConcept('Alpha', 'high', ['page-1', 'page-2'])];
    const candidates = [candidateForCoverage({ targetId: concepts[0].id, segmentId: 'page-1' })];
    const legacy: BatchResult = {
      batchIndex: 0, candidates, generationResult: remoteResult('legacy-b0', candidates),
      conceptsAttempted: ['Alpha'], conceptsCovered: [concepts[0].id],
    };
    mockedGenerateGroundedCards.mockImplementation(async (_provider, input) => generatedResult(input));
    const summary = await runBatchedGeneration(provider, 'legacy', 's', 'Source', concepts, segments, { resumeBatches: [legacy] });
    expect(mockedGenerateGroundedCards.mock.calls[0][1].segments.map((segment) => segment.segmentId)).toEqual(['page-3']);
    expect(summary.batchMetadata.sourceCoverage?.submittedSegments).toBe(3);
  });
});
