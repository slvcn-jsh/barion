import { getDatabase } from '@/storage/database';
import type { StudyCard, StudyProfile } from '@/domain/types';
import { getStudyQueueResult } from '@/storage/repositories/studyRepository';

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('@/storage/repositories/shared', () => ({
  hydrateCards: jest.fn(async (cards: StudyCard[]) => cards),
  localDayStartIso: () => '2026-01-05T00:00:00.000Z',
  parseWeeklyStudyDays: () => [1, 2, 3, 4, 5, 6],
  normalizeLimit: (value: number) => value,
  normalizeWeeklyStudyDays: (value: number[]) => value,
  runWriteTransaction: jest.fn(),
  upsertSearchIndex: jest.fn(),
}));

jest.mock('@/domain/ids', () => ({
  nowIso: () => '2026-01-05T08:00:00.000Z',
  createId: (prefix: string) => `${prefix}_fixed`,
}));

function createProfile(overrides: Partial<StudyProfile> = {}): StudyProfile {
  return {
    reviewStyle: 'concise',
    difficulty: 'standard',
    sessionLength: 10,
    feedbackTiming: 'immediate',
    evidenceDisplay: 'compact',
    dailyNewLimit: 1,
    dailyReviewLimit: 0,
    examGoal: 'source-mastery',
    workspaceMode: 'learner',
    weeklyStudyDays: [1, 2, 3, 4, 5, 6],
    reminderEnabled: false,
    reminderHour: 19,
    updatedAt: '2026-01-05T08:00:00.000Z',
    ...overrides,
  };
}

function createCard(id: string, lastReviewedAt: string | null): StudyCard {
  return {
    id,
    deckId: 'deck-1',
    deckTitle: 'Test deck',
    prompt: `Prompt ${id}`,
    answer: `Answer ${id}`,
    cardType: 'concept',
    status: 'verified',
    isStarred: false,
    dueAt: '2026-01-05T08:00:00.000Z',
    fsrsCardJson: '{}',
    lastReviewedAt,
    isSuspended: false,
  };
}

function createDatabase({
  cards = [],
  counts = {
    totalCount: 0,
    activeCount: 0,
    dueActiveCount: 0,
    dueReviewedCount: 0,
    dueNewCount: 0,
    notDueCount: 0,
    weakDueCount: 0,
    suspendedCount: 0,
    buriedCount: 0,
    needsReviewCount: 0,
  },
  profile = createProfile(),
  reviewedToday = 0,
  newReviewedToday = 0,
}: {
  cards?: StudyCard[];
  counts?: Record<string, number>;
  profile?: StudyProfile;
  reviewedToday?: number;
  newReviewedToday?: number;
} = {}) {
  const db = {
    getFirstAsync: jest.fn(async (sql: string) => {
      if (sql.includes('FROM study_profiles')) return profile;
      if (sql.includes('FROM review_events') && sql.includes('COUNT(*) AS count')) return { count: reviewedToday };
      if (sql.includes('SELECT card_id, MIN(reviewed_at)')) return { count: newReviewedToday };
      return counts;
    }),
    getAllAsync: jest.fn(async (sql: string) => {
      if (sql.includes('FROM cards')) return cards;
      return [];
    }),
  };
  return db;
}

describe('production study queue repository', () => {
  beforeEach(() => jest.clearAllMocks());

  it('enforces daily new-card limits after preserving due reviewed cards', async () => {
    const db = createDatabase({
      cards: [
        createCard('reviewed', '2026-01-01T08:00:00.000Z'),
        createCard('new-1', null),
        createCard('new-2', null),
      ],
      counts: {
        totalCount: 3,
        activeCount: 3,
        dueActiveCount: 3,
        dueReviewedCount: 1,
        dueNewCount: 2,
        notDueCount: 0,
        weakDueCount: 0,
        suspendedCount: 0,
        buriedCount: 0,
        needsReviewCount: 0,
      },
    });
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await getStudyQueueResult('deck-1');

    expect(result.cards.map((card) => card.id)).toEqual(['reviewed', 'new-1']);
    expect(result.availableNow).toBe(2);
    expect(result.excluded.dailyLimit).toBe(1);
    expect(result.emptyReason).toBe('ready');

    const queueQuery = db.getAllAsync.mock.calls.find(([sql]) => String(sql).includes('FROM cards'))?.[0] as string;
    expect(queueQuery).toContain('memory_states.due_at <= ?');
    expect(queueQuery).toContain("cards.status != 'needs_review'");
    expect(queueQuery).toContain('COALESCE(card_learning_state.is_suspended, 0) = 0');
    expect(queueQuery).toContain('(card_learning_state.buried_until IS NULL OR card_learning_state.buried_until <= ?)');
    expect(queueQuery).toContain('ORDER BY COALESCE(card_learning_state.weak_score, 0) DESC');
    expect(queueQuery).toContain('CASE WHEN memory_states.last_reviewed_at IS NULL THEN 1 ELSE 0 END');
    expect(queueQuery).toContain('cards.id ASC');
  });

  it.each([
    ['suspended', { totalCount: 1, activeCount: 0, suspendedCount: 1 }],
    ['buried', { totalCount: 1, activeCount: 1, buriedCount: 1 }],
    ['needs-review', { totalCount: 1, activeCount: 0, needsReviewCount: 1 }],
  ])('reports %s when no safe card is selectable', async (expectedReason, overrides) => {
    const db = createDatabase({
      counts: Object.assign({
        totalCount: 0,
        activeCount: 0,
        dueActiveCount: 0,
        dueReviewedCount: 0,
        dueNewCount: 0,
        notDueCount: 0,
        weakDueCount: 0,
        suspendedCount: 0,
        buriedCount: 0,
        needsReviewCount: 0,
      }, overrides as Record<string, number>),
    });
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await getStudyQueueResult('deck-1');

    expect(result.cards).toEqual([]);
    expect(result.emptyReason).toBe(expectedReason);
  });

  it('applies module scope through active course membership', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);

    await getStudyQueueResult(undefined, undefined, undefined, 'module-1');

    const queueCall = db.getAllAsync.mock.calls.find(([sql]) => String(sql).includes('FROM cards'));
    expect(queueCall?.[0]).toContain('module_decks.module_id = ?');
    const queueArgs = queueCall as unknown as [string, unknown];
    expect(queueArgs?.[1]).toEqual([
      '2026-01-05T08:00:00.000Z',
      '2026-01-05T08:00:00.000Z',
      'module-1',
    ]);
  });

  it('applies weak focus without widening the safe-card exclusions', async () => {
    const db = createDatabase({
      cards: [createCard('weak-card', '2026-01-01T08:00:00.000Z')],
      counts: {
        totalCount: 2,
        activeCount: 1,
        dueActiveCount: 1,
        dueReviewedCount: 1,
        dueNewCount: 0,
        notDueCount: 1,
        weakDueCount: 1,
        suspendedCount: 1,
        buriedCount: 1,
        needsReviewCount: 1,
      },
    });
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await getStudyQueueResult(undefined, 'weak');

    expect(result.emptyReason).toBe('ready');
    const queueQuery = db.getAllAsync.mock.calls.find(([sql]) => String(sql).includes('FROM cards'))?.[0] as string;
    expect(queueQuery).toContain('COALESCE(card_learning_state.weak_score, 0) > 0');
    expect(queueQuery).toContain("cards.status != 'needs_review'");
    expect(queueQuery).toContain('COALESCE(card_learning_state.is_suspended, 0) = 0');
    expect(queueQuery).toContain('(card_learning_state.buried_until IS NULL OR card_learning_state.buried_until <= ?)');
  });

  it('reports selected-card readiness even when aggregate counts are stale', async () => {
    const db = createDatabase({
      cards: [createCard('safe-card', '2026-01-01T08:00:00.000Z')],
      counts: {
        totalCount: 0,
        activeCount: 0,
        dueActiveCount: 0,
        dueReviewedCount: 0,
        dueNewCount: 0,
        notDueCount: 0,
        weakDueCount: 0,
        suspendedCount: 0,
        buriedCount: 0,
        needsReviewCount: 0,
      },
    });
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await getStudyQueueResult('deck-1');

    expect(result.availableNow).toBe(1);
    expect(result.totalActive).toBe(0);
    expect(result.emptyReason).toBe('ready');
  });
});
