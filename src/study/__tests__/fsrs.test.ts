import {
  Rating,
  CardState,
  CardFSRSData,
  scheduleReview,
  calculateRetrievability,
  calculateInterval,
  DEFAULT_FSRS_WEIGHTS,
} from '../fsrs';

describe('FSRS v5 Engine Mathematical Invariants', () => {
  const newCard = {
    stability: 0,
    difficulty: 0,
    state: CardState.New,
    reps: 0,
    lapses: 0,
    lastReviewAt: null,
    dueAt: null,
  };

  test('Initial review generates strictly ascending stability across ratings', () => {
    const again = scheduleReview(newCard, Rating.Again);
    const hard = scheduleReview(newCard, Rating.Hard);
    const good = scheduleReview(newCard, Rating.Good);
    const easy = scheduleReview(newCard, Rating.Easy);

    expect(again.nextStability).toBeCloseTo(DEFAULT_FSRS_WEIGHTS[0], 3);
    expect(hard.nextStability).toBeCloseTo(DEFAULT_FSRS_WEIGHTS[1], 3);
    expect(good.nextStability).toBeCloseTo(DEFAULT_FSRS_WEIGHTS[2], 3);
    expect(easy.nextStability).toBeCloseTo(DEFAULT_FSRS_WEIGHTS[3], 3);

    expect(again.nextStability).toBeLessThan(hard.nextStability);
    expect(hard.nextStability).toBeLessThan(good.nextStability);
    expect(good.nextStability).toBeLessThan(easy.nextStability);
  });

  test('Difficulty clamps strictly between 1.0 and 10.0', () => {
    let card: CardFSRSData = { ...newCard };
    for (let i = 0; i < 15; i++) {
      const decision = scheduleReview(card, Rating.Again);
      card = {
        ...card,
        stability: decision.nextStability,
        difficulty: decision.nextDifficulty,
        state: decision.nextState,
        lastReviewAt: new Date().toISOString(),
      };
      expect(decision.nextDifficulty).toBeLessThanOrEqual(10.0);
      expect(decision.nextDifficulty).toBeGreaterThanOrEqual(1.0);
    }
    expect(card.difficulty).toBe(10.0);

    for (let i = 0; i < 25; i++) {
      const decision = scheduleReview(card, Rating.Easy);
      card = {
        ...card,
        stability: decision.nextStability,
        difficulty: decision.nextDifficulty,
        state: decision.nextState,
        lastReviewAt: new Date().toISOString(),
      };
      expect(decision.nextDifficulty).toBeLessThanOrEqual(10.0);
      expect(decision.nextDifficulty).toBeGreaterThanOrEqual(1.0);
    }
    expect(card.difficulty).toBe(1.0);
  });

  test('Lapse transition drops stability and sets Relearning state', () => {
    const matureCard = {
      stability: 45.0,
      difficulty: 4.5,
      state: CardState.Review,
      reps: 8,
      lapses: 0,
      lastReviewAt: new Date(Date.now() - 40 * 86400000).toISOString(),
      dueAt: new Date().toISOString(),
    };

    const lapseDecision = scheduleReview(matureCard, Rating.Again);
    expect(lapseDecision.nextState).toBe(CardState.Relearning);
    expect(lapseDecision.nextStability).toBeLessThan(matureCard.stability);
    expect(lapseDecision.nextIntervalDays).toBe(1);
  });

  test('Retrievability decays strictly with time', () => {
    const stability = 10.0;
    const r1 = calculateRetrievability(1, stability);
    const r5 = calculateRetrievability(5, stability);
    const r10 = calculateRetrievability(10, stability);
    const r30 = calculateRetrievability(30, stability);

    expect(r1).toBeGreaterThan(r5);
    expect(r5).toBeGreaterThan(r10);
    expect(r10).toBeGreaterThan(r30);
    expect(calculateRetrievability(0, stability)).toBe(1.0);
  });

  test('calculateInterval respects target retention rate', () => {
    const stability = 20.0;
    const int90 = calculateInterval(stability, 0.90);
    const int80 = calculateInterval(stability, 0.80);
    const int70 = calculateInterval(stability, 0.70);

    expect(int90).toBeLessThan(int80);
    expect(int80).toBeLessThan(int70);
  });
});
