import { summarizeGenerationHistory, type GenerationJobHistoryItem } from '@/analytics/generationHistory';

describe('summarizeGenerationHistory', () => {
  it('returns zeroed totals for empty generation history', () => {
    expect(summarizeGenerationHistory([])).toEqual({
      totalJobs: 0,
      remoteJobs: 0,
      fallbackJobs: 0,
      fallbackRate: 0,
      totalPublishedCards: 0,
      totalHeldCandidates: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      recentJobs: [],
    });
  });

  it('aggregates remote runs, fallbacks, tokens, and published/held counts', () => {
    const jobs: GenerationJobHistoryItem[] = [
      {
        id: 'job-1',
        sourceId: 'src-1',
        sourceTitle: 'Renal Physiology',
        status: 'completed',
        purpose: 'smart-enhancement',
        providerId: 'barion-gateway',
        modelId: 'gemini-3.8-flash',
        generationMode: 'REMOTE_AI',
        fallbackUsed: false,
        fallbackReason: null,
        publishedCardCount: 6,
        heldCandidateCount: 2,
        inputTokens: 1200,
        outputTokens: 350,
        durationMs: 2400,
        createdAt: '2026-12-01T10:00:00.000Z',
      },
      {
        id: 'job-2',
        sourceId: 'src-2',
        sourceTitle: 'Cardio Notes',
        status: 'completed',
        purpose: 'smart-enhancement',
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        generationMode: 'LOCAL_FALLBACK',
        fallbackUsed: true,
        fallbackReason: 'provider_unavailable',
        publishedCardCount: 3,
        heldCandidateCount: 1,
        inputTokens: null,
        outputTokens: null,
        durationMs: 410,
        createdAt: '2026-12-01T09:00:00.000Z',
      },
      {
        id: 'job-3',
        sourceId: null,
        sourceTitle: null,
        status: 'completed',
        purpose: 'local-baseline',
        providerId: 'local-extractive',
        modelId: 'barion-extractive-rules',
        generationMode: 'LOCAL_BASELINE',
        fallbackUsed: false,
        fallbackReason: null,
        publishedCardCount: 4,
        heldCandidateCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 120,
        createdAt: '2026-12-01T08:00:00.000Z',
      },
    ];

    const summary = summarizeGenerationHistory(jobs);
    expect(summary.totalJobs).toBe(3);
    expect(summary.remoteJobs).toBe(1);
    expect(summary.fallbackJobs).toBe(1);
    expect(summary.fallbackRate).toBe(33);
    expect(summary.totalPublishedCards).toBe(13);
    expect(summary.totalHeldCandidates).toBe(3);
    expect(summary.totalInputTokens).toBe(1200);
    expect(summary.totalOutputTokens).toBe(350);
    expect(summary.recentJobs).toHaveLength(3);
  });
});
