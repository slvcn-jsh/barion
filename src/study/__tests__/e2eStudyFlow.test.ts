import { scheduleReview, Rating, CardState } from '../fsrs';
import { buildStudyQueue, StudyCard } from '../queue';

describe('End-to-End Study Session Flow Simulation', () => {
  const cards: StudyCard[] = [
    {
      cardId: 'card-1',
      deckId: 'deck-ans',
      front: 'What receptor increases heart rate?',
      back: 'Beta-1 adrenergic receptor.',
      cardType: 'concept',
      sectionPath: 'Autonomic Nervous System',
      stability: 0,
      difficulty: 0,
      state: CardState.New,
      reps: 0,
      lapses: 0,
      lastReviewAt: null,
      dueAt: null,
    },
    {
      cardId: 'card-2',
      deckId: 'deck-ans',
      front: 'What is the primary neurotransmitter of parasympathetic postganglionic neurons?',
      back: 'Acetylcholine (ACh).',
      cardType: 'concept',
      sectionPath: 'Autonomic Nervous System',
      stability: 0,
      difficulty: 0,
      state: CardState.New,
      reps: 0,
      lapses: 0,
      lastReviewAt: null,
      dueAt: null,
    },
  ];

  test('Simulates complete active recall run with rating progression', () => {
    const queue = buildStudyQueue(cards, { maxNewCardsPerDay: 10, interleaveRatio: 2 });
    expect(queue.length).toBe(2);

    const now = new Date('2026-10-21T10:00:00Z');
    const decision1 = scheduleReview(queue[0], Rating.Good, now);

    expect(decision1.nextState).toBe(CardState.Review);
    expect(decision1.nextStability).toBeGreaterThan(3.0);
    expect(decision1.nextIntervalDays).toBeGreaterThanOrEqual(3);

    const decision2 = scheduleReview(queue[1], Rating.Again, now);

    expect(decision2.nextState).toBe(CardState.Learning);
    expect(decision2.nextStability).toBeLessThan(1.0);
    expect(decision2.nextIntervalDays).toBe(1);
  });
});
