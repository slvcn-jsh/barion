import { CardFSRSData, CardState, calculateRetrievability } from './fsrs';

export interface StudyCard extends CardFSRSData {
  cardId: string;
  deckId: string;
  front: string;
  back: string;
  cardType: string;
  sectionPath?: string;
  subtopicId?: string;
}

export interface SubtopicCluster {
  subtopicId: string;
  name: string;
  cardCount: number;
  dueCount: number;
  averageStability: number;
  masteryRate: number;
  cards: StudyCard[];
}

export function buildSubtopicClusters(cards: StudyCard[], now = new Date()): SubtopicCluster[] {
  const groups = new Map<string, StudyCard[]>();

  for (const card of cards) {
    const section = (card.sectionPath || 'General Clinical Knowledge').split(' > ')[0].trim();
    if (!groups.has(section)) {
      groups.set(section, []);
    }
    groups.get(section)!.push(card);
  }

  const clusters: SubtopicCluster[] = [];

  for (const [name, clusterCards] of groups.entries()) {
    const due = clusterCards.filter(c => !c.dueAt || new Date(c.dueAt) <= now);
    const totalStab = clusterCards.reduce((acc, c) => acc + (c.stability || 0), 0);
    const mastered = clusterCards.filter(c => {
      if (c.state === CardState.New) return false;
      const elapsed = c.lastReviewAt ? (now.getTime() - new Date(c.lastReviewAt).getTime()) / 86400000 : 0;
      return calculateRetrievability(elapsed, c.stability) >= 0.85;
    });

    clusters.push({
      subtopicId: `sub-${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
      name,
      cardCount: clusterCards.length,
      dueCount: due.length,
      averageStability: Number((totalStab / clusterCards.length).toFixed(2)),
      masteryRate: Number((mastered.length / clusterCards.length).toFixed(2)),
      cards: clusterCards,
    });
  }

  return clusters.sort((a, b) => b.dueCount - a.dueCount || a.name.localeCompare(b.name));
}

export interface StudyQueueConfig {
  maxNewCardsPerDay: number;
  interleaveRatio: number;
  subtopicFilter?: string;
}

export function buildStudyQueue(
  allCards: StudyCard[],
  config: StudyQueueConfig,
  now = new Date()
): StudyCard[] {
  const filtered = config.subtopicFilter
    ? allCards.filter(c => c.subtopicId === config.subtopicFilter)
    : [...allCards];

  const learningOrRelearning: StudyCard[] = [];
  const dueReviews: StudyCard[] = [];
  const newCards: StudyCard[] = [];

  for (const card of filtered) {
    if (card.state === CardState.Learning || card.state === CardState.Relearning) {
      learningOrRelearning.push(card);
    } else if (card.state === CardState.Review) {
      if (!card.dueAt || new Date(card.dueAt) <= now) {
        dueReviews.push(card);
      }
    } else if (card.state === CardState.New) {
      newCards.push(card);
    }
  }

  dueReviews.sort((a, b) => {
    const elapsedA = a.lastReviewAt ? (now.getTime() - new Date(a.lastReviewAt).getTime()) / 86400000 : 0;
    const elapsedB = b.lastReviewAt ? (now.getTime() - new Date(b.lastReviewAt).getTime()) / 86400000 : 0;
    return calculateRetrievability(elapsedA, a.stability) - calculateRetrievability(elapsedB, b.stability);
  });

  const cappedNew = newCards.slice(0, config.maxNewCardsPerDay);
  const queue: StudyCard[] = [...learningOrRelearning];
  let rIdx = 0;
  let nIdx = 0;

  while (rIdx < dueReviews.length || nIdx < cappedNew.length) {
    for (let i = 0; i < config.interleaveRatio && rIdx < dueReviews.length; i++) {
      queue.push(dueReviews[rIdx++]);
    }
    if (nIdx < cappedNew.length) {
      queue.push(cappedNew[nIdx++]);
    }
  }

  return queue;
}
