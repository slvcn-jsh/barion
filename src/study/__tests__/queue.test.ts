import { CardState } from '../fsrs';
import { buildStudyQueue, buildSubtopicClusters, StudyCard } from '../queue';

describe('Study Queue and Subtopic Clustering', () => {
  const sampleCards: StudyCard[] = [
    {
      cardId: 'c1',
      deckId: 'd1',
      front: 'Q1',
      back: 'A1',
      cardType: 'concept',
      sectionPath: 'Cardiology > Arrhythmias',
      stability: 10,
      difficulty: 5,
      state: CardState.Review,
      reps: 3,
      lapses: 0,
      lastReviewAt: new Date(Date.now() - 5 * 86400000).toISOString(),
      dueAt: new Date(Date.now() - 1 * 86400000).toISOString(),
    },
    {
      cardId: 'c2',
      deckId: 'd1',
      front: 'Q2',
      back: 'A2',
      cardType: 'concept',
      sectionPath: 'Cardiology > Heart Failure',
      stability: 2,
      difficulty: 6,
      state: CardState.Learning,
      reps: 1,
      lapses: 1,
      lastReviewAt: new Date(Date.now() - 1 * 86400000).toISOString(),
      dueAt: new Date().toISOString(),
    },
    {
      cardId: 'c3',
      deckId: 'd1',
      front: 'Q3',
      back: 'A3',
      cardType: 'concept',
      sectionPath: 'Pulmonology > Asthma',
      stability: 0,
      difficulty: 0,
      state: CardState.New,
      reps: 0,
      lapses: 0,
      lastReviewAt: null,
      dueAt: null,
    },
  ];

  test('buildSubtopicClusters groups by top-level section', () => {
    const clusters = buildSubtopicClusters(sampleCards);
    expect(clusters.length).toBe(2);
    expect(clusters.map(c => c.name)).toContain('Cardiology');
    expect(clusters.map(c => c.name)).toContain('Pulmonology');

    const cardio = clusters.find(c => c.name === 'Cardiology');
    expect(cardio?.cardCount).toBe(2);
    expect(cardio?.dueCount).toBe(2);
  });

  test('buildStudyQueue places Learning cards before Reviews and caps New cards', () => {
    const queue = buildStudyQueue(sampleCards, {
      maxNewCardsPerDay: 5,
      interleaveRatio: 2,
    });

    expect(queue.length).toBe(3);
    expect(queue[0].cardId).toBe('c2');
    expect(queue[1].cardId).toBe('c1');
    expect(queue[2].cardId).toBe('c3');
  });
});
