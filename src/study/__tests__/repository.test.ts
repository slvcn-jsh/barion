import { getDatabase } from '@/storage/database';
import type { StudyCard } from '@/domain/types';
import { recordStudyActivity } from '@/study/repository';

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('@/storage/repositories/shared', () => ({
  runWriteTransaction: jest.fn(async (db: unknown, task: (txn: unknown) => Promise<void>) => task(db)),
}));

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}_fixed`,
  nowIso: () => '2026-01-05T08:00:00.000Z',
}));

function createCard(): StudyCard {
  return {
    id: 'card-1',
    deckId: 'deck-1',
    deckTitle: 'Test deck',
    prompt: 'What does beta-1 activation do?',
    answer: 'It increases heart rate and contractility.',
    cardType: 'mechanism',
    status: 'verified',
    isStarred: false,
    dueAt: '2026-01-05T08:00:00.000Z',
    fsrsCardJson: '{}',
  };
}

function createDatabase() {
  return {
    getFirstAsync: jest.fn().mockResolvedValue({ status: 'pending' }),
    runAsync: jest.fn().mockResolvedValue({ changes: 1 }),
  };
}

describe('production study activity persistence', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requeues misses only in repeat-capable short-term modes', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await recordStudyActivity({
      sessionId: 'session-1',
      card: createCard(),
      engineMode: 'loop-sort',
      learningGoal: 'long-term',
      outcome: 'learning',
      responseTimeMs: 1234.7,
    });

    expect(result.requeue).toBe(true);
    expect(result.nextDueAt).toBe('2026-01-05T08:01:00.000Z');
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO study_activity_events'),
      'activity_fixed',
      'session-1',
      'card-1',
      'loop-sort',
      'learning',
      1235,
      '2026-01-05T08:00:00.000Z',
    );
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE study_session_items\n         SET attempt_count"),
      'learning',
      '2026-01-05T08:01:00.000Z',
      'session-1',
      'session-1',
      'card-1',
    );
    expect(db.runAsync).not.toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'completed'"),
      expect.anything(),
    );
  });

  it('completes a card once in non-repeating modes and records short-term due state', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await recordStudyActivity({
      sessionId: 'session-1',
      card: createCard(),
      engineMode: 'basic-sort',
      learningGoal: 'long-term',
      outcome: 'known',
      responseTimeMs: -20,
    });

    expect(result.requeue).toBe(false);
    expect(result.nextDueAt).toBe('2026-01-05T08:10:00.000Z');
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'completed'"),
      'known',
      'known',
      '2026-01-05T08:10:00.000Z',
      '2026-01-05T08:00:00.000Z',
      'session-1',
      'card-1',
    );
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO card_mode_mastery'),
      'card-1',
      1,
      '2026-01-05T08:10:00.000Z',
      0,
      1,
      'known',
      '2026-01-05T08:00:00.000Z',
    );
  });

  it('does not mutate mastery when browsing and rejects already-completed items', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);

    const result = await recordStudyActivity({
      sessionId: 'session-1',
      card: createCard(),
      engineMode: 'browse',
      learningGoal: 'long-term',
      outcome: 'viewed',
      responseTimeMs: 40,
    });

    expect(result).toEqual({ requeue: false, nextDueAt: null });
    expect(db.runAsync).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO card_mode_mastery'), expect.anything());
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'completed'"),
      'known',
      'viewed',
      null,
      '2026-01-05T08:00:00.000Z',
      'session-1',
      'card-1',
    );

    db.getFirstAsync.mockResolvedValueOnce({ status: 'completed' });
    await expect(recordStudyActivity({
      sessionId: 'session-1',
      card: createCard(),
      engineMode: 'browse',
      learningGoal: 'long-term',
      outcome: 'viewed',
      responseTimeMs: 40,
    })).rejects.toThrow('already been completed');
  });

  it('fails closed when a short-term session item update affects no rows', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    db.runAsync
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 0 });

    await expect(recordStudyActivity({
      sessionId: 'session-1',
      card: createCard(),
      engineMode: 'basic-sort',
      learningGoal: 'long-term',
      outcome: 'known',
      responseTimeMs: 40,
    })).rejects.toThrow('completed by another study action');
    expect(db.runAsync).toHaveBeenCalledTimes(3);
  });
});
