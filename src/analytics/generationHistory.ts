export type GenerationJobHistoryItem = {
  id: string;
  sourceId: string | null;
  sourceTitle: string | null;
  status: string;
  purpose: string;
  providerId: string;
  modelId: string;
  generationMode: string | null;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  publishedCardCount: number;
  heldCandidateCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
  createdAt: string;
};

export type GenerationHistorySummary = {
  totalJobs: number;
  remoteJobs: number;
  fallbackJobs: number;
  fallbackRate: number;
  totalPublishedCards: number;
  totalHeldCandidates: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  recentJobs: GenerationJobHistoryItem[];
};

/** Summarize local Smart Generation and baseline job runs deterministically for UI display. */
export function summarizeGenerationHistory(
  jobs: GenerationJobHistoryItem[],
): GenerationHistorySummary {
  const totalJobs = jobs.length;
  let remoteJobs = 0;
  let fallbackJobs = 0;
  let totalPublishedCards = 0;
  let totalHeldCandidates = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const job of jobs) {
    if (job.generationMode === 'REMOTE_AI' || job.providerId === 'barion-gateway') {
      remoteJobs += 1;
    }
    if (job.fallbackUsed) {
      fallbackJobs += 1;
    }
    totalPublishedCards += Math.max(0, job.publishedCardCount || 0);
    totalHeldCandidates += Math.max(0, job.heldCandidateCount || 0);
    if (typeof job.inputTokens === 'number' && job.inputTokens > 0) {
      totalInputTokens += job.inputTokens;
    }
    if (typeof job.outputTokens === 'number' && job.outputTokens > 0) {
      totalOutputTokens += job.outputTokens;
    }
  }

  return {
    totalJobs,
    remoteJobs,
    fallbackJobs,
    fallbackRate: totalJobs > 0 ? Math.round((fallbackJobs / totalJobs) * 100) : 0,
    totalPublishedCards,
    totalHeldCandidates,
    totalInputTokens,
    totalOutputTokens,
    recentJobs: jobs,
  };
}
