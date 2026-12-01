/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';

let mockDatabase: ReturnType<typeof createInMemoryDb>;
let mockSequence = 0;

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/notifications/studyReminders', () => ({ reconcileStudyReminders: jest.fn(async () => 'disabled') }));
jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-${++mockSequence}`,
  nowIso: () => '2026-04-02T12:00:00.000Z',
}));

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

describe('testRepository rich question persistence', () => {
  beforeAll(() => {
    mockDatabase = createInMemoryDb();
  });

  afterAll(() => {
    mockDatabase?.sqlite.close();
  });

  it('persists and restores select-all, sequencing, and matching questions across active session reload', async () => {
    const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
    await database.initializeDatabase();

    await mockDatabase.execAsync(`
      INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
      VALUES ('deck-rich', 'Rich Deck', '', '#1d4ed8', 'school', '2026-04-02', '2026-04-02');
    `);

    const scheduler = jest.requireActual<typeof import('@/scheduler/fsrs')>('@/scheduler/fsrs');
    const initial = scheduler.createInitialFsrsCard(new Date('2026-04-02T10:00:00.000Z'));

    const cards = [
      {
        id: 'card-seq',
        deckId: 'deck-rich',
        deckTitle: 'Rich Deck',
        prompt: 'Order steps?',
        answer: 'Step 1 -> Step 2 -> Step 3',
        cardType: 'algorithm',
        status: 'manual' as const,
        isStarred: false,
        dueAt: '2026-04-02T10:00:00.000Z',
        fsrsCardJson: initial,
      },
      {
        id: 'card-match',
        deckId: 'deck-rich',
        deckTitle: 'Rich Deck',
        prompt: 'Match drugs?',
        answer: 'Loop: Furosemide; Thiazide: Hydrochlorothiazide; Potassium-sparing: Spironolactone',
        cardType: 'comparison',
        status: 'manual' as const,
        isStarred: false,
        dueAt: '2026-04-02T10:00:00.000Z',
        fsrsCardJson: initial,
      },
      {
        id: 'card-sa',
        deckId: 'deck-rich',
        deckTitle: 'Rich Deck',
        prompt: 'Triad items?',
        answer: 'Fever, rash, eosinophilia',
        cardType: 'clinical-finding',
        status: 'manual' as const,
        isStarred: false,
        dueAt: '2026-04-02T10:00:00.000Z',
        fsrsCardJson: initial,
      },
      {
        id: 'card-sa-pool',
        deckId: 'deck-rich',
        deckTitle: 'Rich Deck',
        prompt: 'Other finding?',
        answer: 'Bradycardia, hypothermia, dry skin',
        cardType: 'clinical-finding',
        status: 'manual' as const,
        isStarred: false,
        dueAt: '2026-04-02T10:00:00.000Z',
        fsrsCardJson: initial,
      },
    ];

    const { buildTestQuestions } = jest.requireActual<typeof import('@/testing/questions')>('@/testing/questions');
    const questions = buildTestQuestions(cards.slice(0, 3).concat(cards[3]), 'adaptive', 'standard', 'front-to-back');
    const { buildLocalClinicalVignette } = jest.requireActual<typeof import('@/testing/vignettes')>('@/testing/vignettes');
    const vignetteQuestion = buildLocalClinicalVignette({
      card: {
        id: 'card-vig',
        deckId: 'deck-rich',
        deckTitle: 'Rich Deck',
        prompt: 'Why avoid ACE inhibitors in pregnancy?',
        answer: 'Fetal renal toxicity and teratogenicity.',
        cardType: 'contraindication',
        status: 'source_extracted',
        isStarred: false,
        dueAt: '2026-04-02T10:00:00.000Z',
        fsrsCardJson: initial,
        evidence: {
          sourceTitle: 'Notes',
          locator: 'Page 42',
          text: 'ACE inhibitors are contraindicated in pregnancy due to fetal renal toxicity and teratogenicity.',
          supportScore: 0.95,
          verificationStatus: 'verified',
        },
      },
      prompt: 'Why avoid ACE inhibitors in pregnancy?',
      correctAnswer: 'Fetal renal toxicity and teratogenicity.',
      distractorAnswers: [],
      hashSeed: 1,
    });
    const combinedQuestions = vignetteQuestion ? [...questions, vignetteQuestion] : questions;

    const testRepo = jest.requireActual<typeof import('@/storage/repositories/testRepository')>('@/storage/repositories/testRepository');
    const sessionId = await testRepo.startTestSession({
      deckId: 'deck-rich',
      format: 'adaptive',
      direction: 'front-to-back',
      scope: 'all',
      questionLimit: 10,
      questions: combinedQuestions,
    });

    const resumed = await testRepo.getLatestActiveTestSession();
    expect(resumed?.id).toBe(sessionId);
    expect(resumed?.questions.map((q) => q.type)).toEqual(
      expect.arrayContaining(['sequencing', 'matching', 'select-all', 'clinical-vignette']),
    );
  });
});
