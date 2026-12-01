/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';
import {
  classifyCardMastery,
  computeRetentionSummary,
  projectDailyWorkload,
} from '@/analytics/mastery';

let mockDatabase: ReturnType<typeof createInMemoryDb>;

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));

function createInMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  const params = (args: unknown[]): SQLInputValue[] => (Array.isArray(args[0]) ? args[0] : args) as SQLInputValue[];
  const db = {
    sqlite,
    execAsync: jest.fn(async (sql: string) => { sqlite.exec(sql); }),
    getFirstAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).get(...params(args)) ?? null),
    getAllAsync: jest.fn(async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).all(...params(args))),
    runAsync: jest.fn(async (sql: string, ...args: unknown[]) => {
      const result = sqlite.prepare(sql).run(...params(args));
      return { ...result, changes: Number(result.changes) };
    }),
    withTransactionAsync: async (task: () => Promise<void>) => tx(task),
    withExclusiveTransactionAsync: async (task: (txn: SQLite.SQLiteDatabase) => Promise<void>) =>
      tx(() => task(db as unknown as SQLite.SQLiteDatabase)),
  };
  async function tx(task: () => Promise<void>) {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      await task();
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  return db;
}

describe('mastery classification, retention, and workload projection', () => {
  it('classifies cards across all six mastery buckets deterministically', () => {
    expect(classifyCardMastery({
      lastReviewedAt: '2026-04-01T10:00:00.000Z',
      stability: 30,
      fsrsCardJson: JSON.stringify({ reps: 4 }),
      isSuspended: true,
      isLeech: true,
    })).toBe('suspended');

    expect(classifyCardMastery({
      lastReviewedAt: '2026-04-01T10:00:00.000Z',
      stability: 30,
      fsrsCardJson: JSON.stringify({ reps: 4 }),
      isSuspended: false,
      isLeech: true,
    })).toBe('leech');

    expect(classifyCardMastery({
      lastReviewedAt: null,
      stability: null,
      fsrsCardJson: null,
      isSuspended: false,
      isLeech: false,
    })).toBe('new');

    expect(classifyCardMastery({
      lastReviewedAt: '2026-04-01T10:00:00.000Z',
      stability: 3.5,
      fsrsCardJson: JSON.stringify({ reps: 1 }),
      isSuspended: false,
      isLeech: false,
    })).toBe('learning');

    expect(classifyCardMastery({
      lastReviewedAt: '2026-04-01T10:00:00.000Z',
      stability: 12,
      fsrsCardJson: JSON.stringify({ reps: 3 }),
      isSuspended: false,
      isLeech: false,
    })).toBe('review');

    expect(classifyCardMastery({
      lastReviewedAt: '2026-04-01T10:00:00.000Z',
      stability: 24,
      fsrsCardJson: JSON.stringify({ reps: 2 }),
      isSuspended: false,
      isLeech: false,
    })).toBe('mastered');
  });

  it('computes retention summary ignoring reverted and out-of-window events', () => {
    const now = new Date('2026-04-20T12:00:00.000Z');
    const summary = computeRetentionSummary([
      { rating: 'good', reviewedAt: '2026-04-20T09:00:00.000Z', responseTimeMs: 1000, revertedAt: null },
      { rating: 'easy', reviewedAt: '2026-04-19T09:00:00.000Z', responseTimeMs: 2000, revertedAt: null },
      { rating: 'again', reviewedAt: '2026-04-19T10:00:00.000Z', responseTimeMs: 3000, revertedAt: null },
      { rating: 'again', reviewedAt: '2026-04-18T10:00:00.000Z', responseTimeMs: 9000, revertedAt: '2026-04-18T10:01:00.000Z' },
      { rating: 'again', reviewedAt: '2026-02-01T10:00:00.000Z', responseTimeMs: 5000, revertedAt: null },
    ], now, 30);

    expect(summary).toEqual({
      windowDays: 30,
      totalReviews: 3,
      passedReviews: 2,
      lapsedReviews: 1,
      retentionRate: 66.7,
      averageResponseMs: 2000,
      activeDays: 2,
    });
  });

  it('projects daily workload with overdue rollover, new-card allocation, and limit alerts', () => {
    const now = new Date(2026, 3, 10, 12, 0, 0); // Apr 10 local noon
    const d0 = new Date(2026, 3, 10, 15, 0, 0).toISOString();
    const d1 = new Date(2026, 3, 11, 9, 0, 0).toISOString();
    const past = new Date(2026, 3, 8, 9, 0, 0).toISOString();

    const forecast = projectDailyWorkload({
      dueDates: [past, past, d0, d1],
      now,
      days: 3,
      dailyReviewLimit: 2,
      dailyNewLimit: 3,
      newCardCount: 4,
    });

    expect(forecast.overdueCount).toBe(2);
    expect(forecast.days[0]).toMatchObject({ label: 'Today', dueCount: 3, estimatedNewCount: 3, totalLoad: 6, overLimit: true });
    expect(forecast.days[1]).toMatchObject({ label: 'Tomorrow', dueCount: 1, estimatedNewCount: 1, totalLoad: 2, overLimit: false });
    expect(forecast.days[2]).toMatchObject({ dueCount: 0, estimatedNewCount: 0, totalLoad: 0, overLimit: false });
    expect(forecast.peakDay?.label).toBe('Today');
  });
});

describe('getMasteryAnalytics SQLite integration', () => {
  beforeEach(() => {
    jest.resetModules();
    mockDatabase = createInMemoryDb();
  });

  afterEach(() => {
    mockDatabase.sqlite.close();
  });

  it('aggregates mastery totals, deck breakdown, retention, and weak hotspots', async () => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();

    const now = new Date();
    const recentIso = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const dueNowIso = new Date(now.getTime() - 60 * 1000).toISOString();

    await mockDatabase.execAsync(`
      INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
      VALUES ('deck-1', 'Renal', '', '#1d4ed8', 'water', '${recentIso}', '${recentIso}');
      INSERT INTO cards (id, deck_id, note_id, card_type, prompt, answer, status, created_at, updated_at)
      VALUES
        ('c-mastered', 'deck-1', NULL, 'basic', 'Mastered Q', 'A', 'verified', '${recentIso}', '${recentIso}'),
        ('c-weak', 'deck-1', NULL, 'basic', 'Weak Q', 'A', 'verified', '${recentIso}', '${recentIso}'),
        ('c-new', 'deck-1', NULL, 'basic', 'New Q', 'A', 'verified', '${recentIso}', '${recentIso}');
      INSERT INTO memory_states (card_id, initial_fsrs_card_json, fsrs_card_json, stability, due_at, last_reviewed_at, scheduler_version)
      VALUES
        ('c-mastered', '{}', '{"reps":3}', 28, '${dueNowIso}', '${recentIso}', 'ts-fsrs-5'),
        ('c-weak', '{}', '{"reps":2}', 2, '${dueNowIso}', '${recentIso}', 'ts-fsrs-5'),
        ('c-new', '{}', '{"reps":0}', NULL, '${dueNowIso}', NULL, 'ts-fsrs-5');
      INSERT INTO card_learning_state (card_id, weak_score, lapse_count, is_leech, is_suspended)
      VALUES ('c-weak', 6, 3, 0, 0);
      INSERT INTO review_events (id, card_id, deck_id, reviewed_at, rating, response_time_ms, study_mode, scheduler_version)
      VALUES
        ('r-1', 'c-mastered', 'deck-1', '${recentIso}', 'good', 1200, 'scheduled', 'ts-fsrs-5'),
        ('r-2', 'c-weak', 'deck-1', '${recentIso}', 'again', 2400, 'scheduled', 'ts-fsrs-5');
    `);

    const { getMasteryAnalytics } = jest.requireActual<typeof import('@/storage/repositories/analyticsRepository')>('@/storage/repositories/analyticsRepository');
    const report = await getMasteryAnalytics(14);

    expect(report.totals).toEqual({
      totalCards: 3,
      newCount: 1,
      learningCount: 1,
      reviewCount: 0,
      masteredCount: 1,
      leechCount: 0,
      suspendedCount: 0,
      weakCount: 1,
    });
    expect(report.retention30d.retentionRate).toBe(50);
    expect(report.retention30d.averageResponseMs).toBe(1800);
    expect(report.deckBreakdown).toEqual([
      {
        deckId: 'deck-1',
        title: 'Renal',
        totalCards: 3,
        masteredCount: 1,
        weakCount: 1,
        dueCount: 3,
        retentionRate: 50,
      },
    ]);
    expect(report.weakHotspots).toHaveLength(1);
    expect(report.weakHotspots[0]).toMatchObject({
      cardId: 'c-weak',
      weakScore: 6,
      lapseCount: 3,
    });
  });
});
