export enum Rating {
  Again = 1,
  Hard = 2,
  Good = 3,
  Easy = 4,
}

export enum CardState {
  New = 0,
  Learning = 1,
  Review = 2,
  Relearning = 3,
}

export interface CardFSRSData {
  stability: number;
  difficulty: number;
  state: CardState;
  reps: number;
  lapses: number;
  lastReviewAt: string | null;
  dueAt: string | null;
}

export interface SchedulingDecision {
  nextState: CardState;
  nextStability: number;
  nextDifficulty: number;
  nextIntervalDays: number;
  nextDueAt: string;
  retrievability: number;
  elapsedDays: number;
}

export interface IntervalPreview {
  again: string;
  hard: string;
  good: string;
  easy: string;
}

export const DEFAULT_FSRS_WEIGHTS: number[] = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345,
  1.4604, 0.0046,
  1.54575, 0.1192, 1.01925,
  1.9395, 0.11, 0.29605, 0.2298,
  0.2615, 2.9498,
  0.48, 0.64,
];

export const RETENTION_TARGET_DEFAULT = 0.90;
export const FACTOR = 19 / 81;
export const DECAY = -0.5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function calculateRetrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0) return 0;
  if (elapsedDays <= 0) return 1.0;
  return Math.pow(1 + (FACTOR * elapsedDays) / stability, DECAY);
}

function initDifficulty(rating: Rating, w = DEFAULT_FSRS_WEIGHTS): number {
  const d = w[4] - Math.exp(w[5] * (rating - 1)) + 1;
  return clamp(d, 1, 10);
}

function nextDifficulty(currentD: number, rating: Rating, w = DEFAULT_FSRS_WEIGHTS): number {
  const d0Good = initDifficulty(Rating.Good, w);
  const rawD = currentD - w[6] * (rating - 3);
  const revertedD = w[7] * d0Good + (1 - w[7]) * rawD;
  return clamp(revertedD, 1, 10);
}

function nextRecallStability(
  d: number,
  s: number,
  r: number,
  rating: Rating,
  w = DEFAULT_FSRS_WEIGHTS
): number {
  let hardEasyMultiplier = 1.0;
  if (rating === Rating.Hard) hardEasyMultiplier = w[15];
  if (rating === Rating.Easy) hardEasyMultiplier = w[16];

  const factor =
    1 +
    Math.exp(w[8]) *
      (11 - d) *
      Math.pow(s, -w[9]) *
      (Math.exp(w[10] * (1 - r)) - 1) *
      hardEasyMultiplier;

  return Math.max(0.1, s * factor);
}

function nextForgetStability(
  d: number,
  s: number,
  r: number,
  w = DEFAULT_FSRS_WEIGHTS
): number {
  const factor =
    w[11] *
    Math.pow(d, -w[12]) *
    (Math.pow(s + 1, w[13]) - 1) *
    Math.exp(w[14] * (1 - r));

  return clamp(factor, 0.1, s);
}

export function calculateInterval(
  stability: number,
  targetRetention = RETENTION_TARGET_DEFAULT
): number {
  if (stability <= 0) return 1;
  const interval = (stability / FACTOR) * (Math.pow(targetRetention, 1 / DECAY) - 1);
  return Math.max(1, Math.round(interval));
}

export function applyIntervalFuzz(interval: number, seed: string): number {
  if (interval < 4) return interval;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  const delta = Math.floor(interval * 0.05);
  const offset = (Math.abs(hash) % (delta * 2 + 1)) - delta;
  return Math.max(1, interval + offset);
}

export function scheduleReview(
  card: CardFSRSData,
  rating: Rating,
  reviewDate = new Date(),
  targetRetention = RETENTION_TARGET_DEFAULT,
  weights = DEFAULT_FSRS_WEIGHTS
): SchedulingDecision {
  const lastReviewTime = card.lastReviewAt ? new Date(card.lastReviewAt).getTime() : reviewDate.getTime();
  const elapsedDays = Math.max(0, (reviewDate.getTime() - lastReviewTime) / 86400000);
  const r = card.state === CardState.New ? 1.0 : calculateRetrievability(elapsedDays, card.stability);

  let nextStab: number;
  let nextDiff: number;
  let nextSt: CardState;

  if (card.state === CardState.New) {
    nextStab = weights[rating - 1];
    nextDiff = initDifficulty(rating, weights);
    nextSt = rating === Rating.Again ? CardState.Learning : CardState.Review;
  } else {
    nextDiff = nextDifficulty(card.difficulty, rating, weights);
    if (rating === Rating.Again) {
      nextStab = nextForgetStability(nextDiff, card.stability, r, weights);
      nextSt = CardState.Relearning;
    } else {
      nextStab = nextRecallStability(nextDiff, card.stability, r, rating, weights);
      nextSt = CardState.Review;
    }
  }

  let intervalDays = calculateInterval(nextStab, targetRetention);
  if (nextSt === CardState.Learning || nextSt === CardState.Relearning) {
    intervalDays = 1;
  }

  const nextDue = new Date(reviewDate.getTime() + intervalDays * 86400000);

  return {
    nextState: nextSt,
    nextStability: Number(nextStab.toFixed(4)),
    nextDifficulty: Number(nextDiff.toFixed(2)),
    nextIntervalDays: intervalDays,
    nextDueAt: nextDue.toISOString(),
    retrievability: Number(r.toFixed(4)),
    elapsedDays: Number(elapsedDays.toFixed(2)),
  };
}

export function formatIntervalPreview(days: number): string {
  if (days <= 1) return '< 1d';
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

export function previewNextIntervals(
  card: CardFSRSData,
  now = new Date(),
  targetRetention = RETENTION_TARGET_DEFAULT
): IntervalPreview {
  const getDays = (r: Rating) => scheduleReview(card, r, now, targetRetention).nextIntervalDays;
  return {
    again: formatIntervalPreview(getDays(Rating.Again)),
    hard: formatIntervalPreview(getDays(Rating.Hard)),
    good: formatIntervalPreview(getDays(Rating.Good)),
    easy: formatIntervalPreview(getDays(Rating.Easy)),
  };
}
