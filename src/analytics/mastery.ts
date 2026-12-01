export type MasteryBucket = 'new' | 'learning' | 'review' | 'mastered' | 'leech' | 'suspended';

export type MasteryTotals = {
  totalCards: number;
  newCount: number;
  learningCount: number;
  reviewCount: number;
  masteredCount: number;
  leechCount: number;
  suspendedCount: number;
  weakCount: number;
};

export type RetentionSummary = {
  windowDays: number;
  totalReviews: number;
  passedReviews: number;
  lapsedReviews: number;
  retentionRate: number | null;
  averageResponseMs: number | null;
  activeDays: number;
};

export type DailyWorkloadDay = {
  date: string;
  label: string;
  dueCount: number;
  estimatedNewCount: number;
  totalLoad: number;
  overLimit: boolean;
};

export type WorkloadForecast = {
  overdueCount: number;
  dailyReviewLimit: number;
  dailyNewLimit: number;
  averageDuePerDay: number;
  peakDay: DailyWorkloadDay | null;
  days: DailyWorkloadDay[];
};

function parseReps(fsrsCardJson?: string | null): number {
  if (!fsrsCardJson) return 0;
  try {
    const parsed = JSON.parse(fsrsCardJson) as { reps?: unknown };
    return typeof parsed.reps === 'number' && Number.isFinite(parsed.reps) ? parsed.reps : 0;
  } catch {
    return 0;
  }
}

export function classifyCardMastery(input: {
  lastReviewedAt: string | null;
  stability: number | null;
  fsrsCardJson?: string | null;
  isSuspended: boolean;
  isLeech: boolean;
}): MasteryBucket {
  if (input.isSuspended) return 'suspended';
  if (input.isLeech) return 'leech';
  if (!input.lastReviewedAt) return 'new';

  const stability = input.stability ?? 0;
  const reps = parseReps(input.fsrsCardJson);
  if (stability >= 21 && reps >= 2) return 'mastered';
  if (stability < 7) return 'learning';
  return 'review';
}

function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDayLabel(date: Date): string {
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function computeRetentionSummary(
  reviews: {
    rating: string;
    reviewedAt: string;
    responseTimeMs: number;
    revertedAt: string | null;
  }[],
  now: Date,
  windowDays = 30,
): RetentionSummary {
  const cutoff = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000).getTime();
  const endMs = now.getTime();
  let totalReviews = 0;
  let passedReviews = 0;
  let lapsedReviews = 0;
  let responseSum = 0;
  let responseCount = 0;
  const activeDates = new Set<string>();

  for (const review of reviews) {
    if (review.revertedAt) continue;
    const reviewedDate = new Date(review.reviewedAt);
    const reviewedMs = reviewedDate.getTime();
    if (!Number.isFinite(reviewedMs) || reviewedMs < cutoff || reviewedMs > endMs) continue;

    totalReviews += 1;
    if (review.rating === 'again') lapsedReviews += 1;
    else passedReviews += 1;

    if (Number.isFinite(review.responseTimeMs) && review.responseTimeMs > 0) {
      responseSum += review.responseTimeMs;
      responseCount += 1;
    }
    activeDates.add(localDateKey(reviewedDate));
  }

  return {
    windowDays,
    totalReviews,
    passedReviews,
    lapsedReviews,
    retentionRate: totalReviews > 0 ? Math.round((passedReviews / totalReviews) * 1000) / 10 : null,
    averageResponseMs: responseCount > 0 ? Math.round(responseSum / responseCount) : null,
    activeDays: activeDates.size,
  };
}

export function projectDailyWorkload(input: {
  dueDates: string[];
  now: Date;
  days: number;
  dailyReviewLimit: number;
  dailyNewLimit: number;
  newCardCount: number;
}): WorkloadForecast {
  const horizon = Math.max(1, Math.min(30, Math.trunc(input.days) || 14));
  const dailyReviewLimit = Math.max(1, input.dailyReviewLimit);
  const dailyNewLimit = Math.max(0, input.dailyNewLimit);

  const startOfToday = new Date(input.now);
  startOfToday.setHours(0, 0, 0, 0);
  const dayKeys: string[] = [];
  const dayDates: Date[] = [];
  for (let offset = 0; offset < horizon; offset += 1) {
    const dayDate = new Date(startOfToday);
    dayDate.setDate(startOfToday.getDate() + offset);
    dayDates.push(dayDate);
    dayKeys.push(localDateKey(dayDate));
  }

  const todayKey = dayKeys[0];
  const countsByKey = new Map<string, number>();
  let overdueCount = 0;

  for (const rawDue of input.dueDates) {
    const parsed = new Date(rawDue);
    if (Number.isNaN(parsed.getTime())) continue;
    const key = localDateKey(parsed);
    if (key < todayKey) {
      overdueCount += 1;
    } else {
      countsByKey.set(key, (countsByKey.get(key) ?? 0) + 1);
    }
  }

  let remainingNew = Math.max(0, input.newCardCount);
  let totalDueAcrossHorizon = 0;
  let peakDay: DailyWorkloadDay | null = null;
  const days: DailyWorkloadDay[] = [];

  for (let index = 0; index < horizon; index += 1) {
    const key = dayKeys[index];
    const scheduledToday = countsByKey.get(key) ?? 0;
    const dueCount = index === 0 ? scheduledToday + overdueCount : scheduledToday;
    const estimatedNewCount = Math.min(remainingNew, dailyNewLimit);
    remainingNew -= estimatedNewCount;
    const totalLoad = dueCount + estimatedNewCount;
    const overLimit = dueCount > dailyReviewLimit;
    const entry: DailyWorkloadDay = {
      date: key,
      label: index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : formatDayLabel(dayDates[index]),
      dueCount,
      estimatedNewCount,
      totalLoad,
      overLimit,
    };
    totalDueAcrossHorizon += dueCount;
    if (!peakDay || entry.dueCount > peakDay.dueCount) {
      peakDay = entry;
    }
    days.push(entry);
  }

  return {
    overdueCount,
    dailyReviewLimit,
    dailyNewLimit,
    averageDuePerDay: Math.round((totalDueAcrossHorizon / horizon) * 10) / 10,
    peakDay,
    days,
  };
}
