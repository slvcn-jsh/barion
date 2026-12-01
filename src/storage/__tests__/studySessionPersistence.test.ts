import { getDatabase } from '@/storage/database';
import type { StudyCard } from '@/domain/types';
import { createInitialFsrsCard } from '@/scheduler/fsrs';
import { recordCardReview } from '@/storage/repositories/reviewRepository';
import {
  getLatestActiveStudySession,
  startStudySession,
} from '@/storage/repositories/studyRepository';

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('@/storage/repositories/shared', () => ({
  runWriteTransaction: jest.fn(async (db: unknown, task: (txn: unknown) => Promise<void>) => task(db)),
  nextLocalDayIso: (value: string) => value,
}));

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}_fixed`,
  nowIso: () => '2026-01-05T08:00:00.000Z',
}));

function createCard(id = 'card-1'): StudyCard {
  return {
    id,
    deckId: 'deck-1',
    deckTitle: 'Test deck',
    prompt: 'What does beta-1 activation do?',
    answer: 'It increases heart rate and contractility.',
    cardType: 'mechanism',
    status: 'verified',
    isStarred: false,
    dueAt: '2026-01-05T08:00:00.000Z',
    fsrsCardJson: createInitialFsrsCard(new Date('2026-01-01T08:00:00.000Z')),
  };
}

function createDatabase() {
  return {
    getFirstAsync: jest.fn(),
    getAllAsync: jest.fn(),
    runAsync: jest.fn().mockResolvedValue({ changes: 1 }),
  };
}

describe('production study-session persistence', () => {
  beforeEach(() => jest.clearAllMocks());

  it('persists session metadata and card positions atomically', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    const cards = [createCard('card-1'), createCard('card-2')];

    await expect(startStudySession({
      cards,
      deckId: 'deck-1',
      focus: 'weak',
      mode: 'deck',
      planSize: 'normal',
      engineMode: 'fsrs',
      learningGoal: 'long-term',
    })).resolves.toMatchObject({
      id: 'study-session_fixed',
      totalCount: 2,
      completedCount: 0,
      cards,
    });

    expect(db.runAsync).toHaveBeenNthCalledWith(
      1,
      "UPDATE study_sessions SET status = 'abandoned', updated_at = ? WHERE status = 'active'",
      '2026-01-05T08:00:00.000Z',
    );
    expect(db.runAsync).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO study_sessions'),
      'study-session_fixed',
      'deck',
      'fsrs',
      'long-term',
      'deck-1',
      'weak',
      'normal',
      2,
      '2026-01-05T08:00:00.000Z',
      '2026-01-05T08:00:00.000Z',
    );
    expect(db.runAsync).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('INSERT INTO study_session_items'),
      'study-session_fixed',
      'card-1',
      0,
    );
    expect(db.runAsync).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('INSERT INTO study_session_items'),
      'study-session_fixed',
      'card-2',
      1,
    );
  });

  it('resumes only pending cards and closes empty sessions', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    db.getFirstAsync.mockResolvedValueOnce({
      id: 'session-1',
      mode: 'deck',
      engineMode: 'fsrs',
      learningGoal: 'long-term',
      deckId: 'deck-1',
      focus: null,
      planSize: 'normal',
      totalCount: 2,
      completedCount: 1,
      createdAt: '2026-01-05T07:00:00.000Z',
    });
    db.getAllAsync
      .mockResolvedValueOnce([createCard()])
      .mockResolvedValueOnce([]);

    const session = await getLatestActiveStudySession();
    expect(session?.cards).toHaveLength(1);
    expect(session?.cards[0].id).toBe('card-1');
    expect(session?.completedCount).toBe(1);
    const resumeQuery = db.getAllAsync.mock.calls[0][0] as string;
    expect(resumeQuery).toContain('study_session_items.status = \'pending\'');
    expect(resumeQuery).toContain("cards.status != 'needs_review'");
    expect(resumeQuery).toContain('COALESCE(card_learning_state.is_suspended, 0) = 0');

    db.getFirstAsync.mockResolvedValueOnce({
      id: 'session-empty',
      mode: 'deck',
      engineMode: 'fsrs',
      learningGoal: 'long-term',
      deckId: 'deck-1',
      focus: null,
      planSize: 'normal',
      totalCount: 1,
      completedCount: 1,
      createdAt: '2026-01-05T07:00:00.000Z',
    });
    db.getAllAsync.mockResolvedValueOnce([]);

    await expect(getLatestActiveStudySession()).resolves.toBeNull();
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'completed'"),
      '2026-01-05T08:00:00.000Z',
      '2026-01-05T08:00:00.000Z',
      'session-empty',
    );
  });

  it('records rating, activity, and session completion together', async () => {
    const db = createDatabase();
    const card = createCard();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    db.getFirstAsync
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ fsrsCardJson: card.fsrsCardJson });

    await recordCardReview(card, 'good', 850.2, 'scheduled', 'session-1');

    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO review_events'),
      expect.any(String),
      'card-1',
      'deck-1',
      '2026-01-05T08:00:00.000Z',
      'good',
      850,
      'scheduled',
      expect.stringMatching(/^ts-fsrs-/),
      'session-1',
    );
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO study_activity_events'),
      'activity_fixed',
      'session-1',
      'card-1',
      'fsrs',
      'good',
      850,
      '2026-01-05T08:00:00.000Z',
    );
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE study_session_items SET status = \'completed\''),
      '2026-01-05T08:00:00.000Z',
      'session-1',
      'card-1',
    );
    expect(db.runAsync).toHaveBeenCalledWith(
      expect.stringContaining('completed_count = completed_count + 1'),
      '2026-01-05T08:00:00.000Z',
      '2026-01-05T08:00:00.000Z',
      'session-1',
    );
  });

  it('does not write a second review for a completed session item', async () => {
    const db = createDatabase();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    db.getFirstAsync.mockResolvedValue({ status: 'completed' });

    await expect(recordCardReview(createCard(), 'good', 100, 'scheduled', 'session-1'))
      .rejects.toThrow('already been completed');
    expect(db.runAsync).not.toHaveBeenCalled();
  });

  it('fails closed when the pending item disappears during the review transaction', async () => {
    const db = createDatabase();
    const card = createCard();
    (getDatabase as jest.Mock).mockResolvedValue(db);
    db.getFirstAsync
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ fsrsCardJson: card.fsrsCardJson });
    db.runAsync
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 1 })
      .mockResolvedValueOnce({ changes: 0 });

    await expect(recordCardReview(card, 'good', 100, 'scheduled', 'session-1'))
      .rejects.toThrow('completed by another study action');
    expect(db.runAsync).toHaveBeenCalledTimes(5);
  });
});
