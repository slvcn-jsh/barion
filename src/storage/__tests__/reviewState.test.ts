import { createInitialFsrsCard } from '@/scheduler/fsrs';
import type { StudyCard } from '@/domain/types';
import { writeReviewState } from '@/storage/repositories/shared';

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}_fixed`,
  nowIso: () => '2026-01-02T08:00:00.000Z',
}));

type FakeDb = {
  getFirstAsync: jest.Mock;
  runAsync: jest.Mock;
};

function createCard(fsrsCardJson: string): StudyCard {
  return {
    id: 'card-1',
    deckId: 'deck-1',
    deckTitle: 'Test deck',
    prompt: 'What is beta-1 activation?',
    answer: 'It increases heart rate and contractility.',
    cardType: 'mechanism',
    status: 'verified',
    isStarred: false,
    dueAt: '2026-01-01T08:00:00.000Z',
    fsrsCardJson,
  };
}

describe('production review state persistence', () => {
  it('writes one review event and advances durable FSRS memory atomically', async () => {
    const reviewedAt = '2026-01-02T08:00:00.000Z';
    const initial = createInitialFsrsCard(new Date('2026-01-01T08:00:00.000Z'));
    const db: FakeDb = {
      getFirstAsync: jest.fn().mockResolvedValue({ fsrsCardJson: initial }),
      runAsync: jest.fn().mockResolvedValue({ changes: 1 }),
    };

    await writeReviewState(
      db as never,
      createCard(initial),
      'good',
      1234.7,
      'scheduled',
      reviewedAt,
    );

    expect(db.getFirstAsync).toHaveBeenCalledWith(
      'SELECT fsrs_card_json AS fsrsCardJson FROM memory_states WHERE card_id = ?',
      'card-1',
    );
    expect(db.runAsync).toHaveBeenCalledTimes(2);

    const insertCall = db.runAsync.mock.calls[0];
    expect(insertCall[0]).toContain('INSERT INTO review_events');
    expect(insertCall.slice(1)).toEqual(
      expect.arrayContaining(['card-1', 'deck-1', reviewedAt, 'good', 1235]),
    );

    const updateCall = db.runAsync.mock.calls[1];
    expect(updateCall[0]).toContain('UPDATE memory_states');
    expect(updateCall[1]).not.toBe(initial);
    expect(updateCall[5]).toEqual(expect.any(String));
    expect(updateCall[6]).toBe(reviewedAt);
    expect(updateCall[8]).toBe('card-1');

    const persistedCard = JSON.parse(updateCall[1]) as { due: string };
    expect(Date.parse(persistedCard.due)).toBeGreaterThan(Date.parse(reviewedAt));
  });

  it('can force a review back to due-now without changing scheduler provenance', async () => {
    const reviewedAt = '2026-01-02T08:00:00.000Z';
    const initial = createInitialFsrsCard(new Date('2026-01-01T08:00:00.000Z'));
    const db: FakeDb = {
      getFirstAsync: jest.fn().mockResolvedValue({ fsrsCardJson: initial }),
      runAsync: jest.fn().mockResolvedValue({ changes: 1 }),
    };

    await writeReviewState(
      db as never,
      createCard(initial),
      'again',
      80,
      'scheduled',
      reviewedAt,
      true,
    );

    const updateCall = db.runAsync.mock.calls[1];
    const persistedCard = JSON.parse(updateCall[1]) as { due: string };
    expect(persistedCard.due).toBe(reviewedAt);
    expect(updateCall[5]).toBe(reviewedAt);
    expect(updateCall[7]).toMatch(/^ts-fsrs-/);
  });

  it('fails closed when durable memory state cannot be advanced', async () => {
    const reviewedAt = '2026-01-02T08:00:00.000Z';
    const initial = createInitialFsrsCard(new Date('2026-01-01T08:00:00.000Z'));
    const db: FakeDb = {
      getFirstAsync: jest.fn().mockResolvedValue({ fsrsCardJson: initial }),
      runAsync: jest.fn()
        .mockResolvedValueOnce({ changes: 1 })
        .mockResolvedValueOnce({ changes: 0 }),
    };

    await expect(writeReviewState(
      db as never,
      createCard(initial),
      'good',
      100,
      'scheduled',
      reviewedAt,
    )).rejects.toThrow('Card memory state is unavailable');
    expect(db.runAsync).toHaveBeenCalledTimes(2);
  });
});
