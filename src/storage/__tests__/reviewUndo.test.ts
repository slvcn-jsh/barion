import { getDatabase } from '@/storage/database';
import { applyFsrsReview, createInitialFsrsCard, replayFsrsReviews } from '@/scheduler/fsrs';
import { undoLastReview } from '@/storage/repositories/reviewRepository';

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}_fixed`,
  nowIso: () => '2026-01-05T08:00:00.000Z',
}));


function createDatabase(overrides: Record<string, unknown> = {}) {
  const db: Record<string, unknown> = {
    getFirstAsync: jest.fn(),
    getAllAsync: jest.fn(),
    runAsync: jest.fn().mockResolvedValue({ changes: 1 }),
    withTransactionAsync: jest.fn(async (task: (txn: unknown) => Promise<void>) => task(db)),
    withExclusiveTransactionAsync: jest.fn(async (task: (txn: unknown) => Promise<void>) => task(db)),
    ...overrides,
  };
  return db;
}

describe('production review undo and FSRS replay', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reverts latest review and rebuilds memory from remaining history', async () => {
    const initialAt = new Date('2026-01-01T08:00:00.000Z');
    const firstAt = new Date('2026-01-02T08:00:00.000Z');
    const secondAt = new Date('2026-01-05T07:00:00.000Z');
    const initial = createInitialFsrsCard(initialAt);
    const afterFirst = applyFsrsReview(initial, 'good', firstAt);
    const afterSecond = applyFsrsReview(afterFirst.cardJson, 'again', secondAt);
    const expected = replayFsrsReviews(initial, [
      { rating: 'good', reviewedAt: firstAt.toISOString() },
    ]);
    const db = createDatabase();
    (db.getFirstAsync as jest.Mock)
      .mockResolvedValueOnce({ initialFsrsCardJson: initial, fsrsCardJson: afterSecond.cardJson })
      .mockResolvedValueOnce({ id: 'review-2', rating: 'again', reviewedAt: secondAt.toISOString(), studyMode: 'scheduled', studySessionId: null, responseTimeMs: 100 });
    (db.getAllAsync as jest.Mock).mockResolvedValue([
      { rating: 'good', reviewedAt: firstAt.toISOString() },
    ]);
    (getDatabase as jest.Mock).mockResolvedValue(db);

    await expect(undoLastReview('card-1')).resolves.toBe(true);

    expect(db.withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);
    expect(db.runAsync).toHaveBeenCalledWith(
      'UPDATE review_events SET reverted_at = ? WHERE id = ? AND reverted_at IS NULL',
      '2026-01-05T08:00:00.000Z',
      'review-2',
    );

    const memoryUpdate = (db.runAsync as jest.Mock).mock.calls.find(([sql]) =>
      String(sql).includes('UPDATE memory_states'),
    );
    expect(memoryUpdate).toBeDefined();
    expect(JSON.parse(memoryUpdate[1])).toEqual(JSON.parse(expected.cardJson));
    expect(memoryUpdate[6]).toBe(firstAt.toISOString());
    expect(memoryUpdate[7]).toMatch(/^ts-fsrs-/);
  });

  it('returns false and performs no write when review history is absent', async () => {
    const db = createDatabase({
      getFirstAsync: jest.fn().mockResolvedValueOnce(null),
    });
    (getDatabase as jest.Mock).mockResolvedValue(db);

    await expect(undoLastReview('missing-card')).resolves.toBe(false);

    expect(db.withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);
    expect(db.withTransactionAsync).not.toHaveBeenCalled();
    expect(db.runAsync).not.toHaveBeenCalled();
  });
});
