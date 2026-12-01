/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type * as SQLite from 'expo-sqlite';

let mockDatabase: ReturnType<typeof createInMemoryDb>;
let mockSequence = 0;
let mockNow = '2026-04-01T10:00:00.000Z';

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDatabase) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/notifications/studyReminders', () => ({ reconcileStudyReminders: jest.fn(async () => 'disabled') }));
jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-${++mockSequence}`,
  nowIso: () => mockNow,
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

async function seedTestLibrary() {
  const database = jest.requireActual<typeof import('@/storage/database')>('@/storage/database');
  await database.initializeDatabase();
  const scheduler = jest.requireActual<typeof import('@/scheduler/fsrs')>('@/scheduler/fsrs');
  const initial = scheduler.createInitialFsrsCard(new Date('2026-04-01T08:00:00.000Z'));

  await mockDatabase.execAsync(`
    INSERT INTO decks (id, title, description, color, icon, created_at, updated_at)
    VALUES
      ('deck-a', 'Cardiology', '', '#1d4ed8', 'heart', '2026-04-01', '2026-04-01'),
      ('deck-b', 'Pharmacology', '', '#0f766e', 'medkit', '2026-04-01', '2026-04-01'),
      ('deck-archived', 'Archived Deck', '', '#64748b', 'archive', '2026-04-01', '2026-04-01');
    UPDATE decks SET archived_at = '2026-04-01' WHERE id = 'deck-archived';
    INSERT INTO sources (id, title, filename, mime_type, sha256, local_uri, size_bytes, status, default_deck_id, created_at)
    VALUES ('src-1', 'Cardio Notes', 'cardio.txt', 'text/plain', 'sha-1', 'seed://cardio', 50, 'ready', 'deck-a', '2026-04-01');
    INSERT INTO source_segments (id, source_id, locator, section_path, text, created_at)
    VALUES ('seg-1', 'src-1', 'Page 1', 'Antiarrhythmics', 'Amiodarone prolongs cardiac action potential.', '2026-04-01');
    INSERT INTO notes (id, deck_id, title, body, source_id, created_at, updated_at)
    VALUES
      ('note-single', 'deck-a', 'Amiodarone class?', 'Class III antiarrhythmic', 'src-1', '2026-04-01', '2026-04-01'),
      ('note-shared', 'deck-a', 'Shared note', 'Shared', NULL, '2026-04-01', '2026-04-01'),
      ('note-dup', 'deck-b', 'Amiodarone class?', 'Class III antiarrhythmic', NULL, '2026-04-01', '2026-04-01');
    INSERT INTO cards (id, deck_id, note_id, card_type, prompt, answer, status, created_at, updated_at)
    VALUES
      ('card-1', 'deck-a', 'note-single', 'basic', 'Amiodarone class?', 'Class III antiarrhythmic', 'verified', '2026-04-01', '2026-04-01'),
      ('card-shared-1', 'deck-a', 'note-shared', 'basic', 'Beta blocker suffix?', '-olol', 'verified', '2026-04-01', '2026-04-01'),
      ('card-shared-2', 'deck-a', 'note-shared', 'basic', 'ACE inhibitor suffix?', '-pril', 'verified', '2026-04-01', '2026-04-01'),
      ('card-dup', 'deck-b', 'note-dup', 'basic', 'Amiodarone  Class?!', 'Class III antiarrhythmic', 'verified', '2026-04-02', '2026-04-02'),
      ('card-arch', 'deck-archived', NULL, 'basic', 'Archived Q', 'Archived A', 'verified', '2026-04-01', '2026-04-01');
  `);

  for (const cardId of ['card-1', 'card-shared-1', 'card-shared-2', 'card-dup', 'card-arch']) {
    await mockDatabase.runAsync(
      `INSERT INTO memory_states (card_id, initial_fsrs_card_json, fsrs_card_json, due_at, scheduler_version)
       VALUES (?, ?, ?, '2026-04-01T08:00:00.000Z', ?)`,
      cardId,
      initial,
      initial,
      scheduler.schedulerVersion,
    );
  }
  await mockDatabase.runAsync(
    `INSERT INTO card_evidence (id, card_id, segment_id, evidence_text, support_score, verification_status, created_at)
     VALUES ('ev-1', 'card-1', 'seg-1', 'Amiodarone prolongs cardiac action potential.', 1, 'user-approved-held-candidate', '2026-04-01')`,
  );
  await mockDatabase.runAsync(
    `INSERT INTO review_events (id, card_id, deck_id, reviewed_at, rating, response_time_ms, study_mode, scheduler_version)
     VALUES ('rev-ev-1', 'card-1', 'deck-a', '2026-04-01T09:00:00.000Z', 'good', 450, 'scheduled', ?)`,
    scheduler.schedulerVersion,
  );
}

describe('library tools repository and v5 backup integration', () => {
  beforeEach(() => {
    jest.resetModules();
    mockSequence = 0;
    mockNow = '2026-04-01T10:00:00.000Z';
    mockDatabase = createInMemoryDb();
  });

  afterEach(() => {
    mockDatabase.sqlite.close();
  });

  it('normalizes tags, excludes archived/trashed cards from tag counts, and queries tagged cards', async () => {
    await seedTestLibrary();
    const tools = jest.requireActual<typeof import('@/storage/repositories/libraryToolsRepository')>('@/storage/repositories/libraryToolsRepository');

    expect(tools.normalizeTag('  Anti-Arrhythmics / III! ')).toBe('anti-arrhythmics--iii');
    await tools.setCardTags('card-1', ['Cardiology!!', 'High Yield', 'high yield']);
    await tools.addTagToCards(['card-shared-1', 'card-1'], 'High Yield');
    await mockDatabase.runAsync("INSERT INTO card_tags (card_id, tag, created_at) VALUES ('card-arch', 'high-yield', '2026-04-01')");

    expect(await tools.getCardTags('card-1')).toEqual(['cardiology', 'high-yield']);
    expect(await tools.listLibraryTags()).toEqual([
      { tag: 'high-yield', cardCount: 2 },
      { tag: 'cardiology', cardCount: 1 },
    ]);

    const tagged = await tools.getCardsByTag('HIGH YIELD');
    expect(tagged.map((item) => item.cardId).sort()).toEqual(['card-1', 'card-shared-1']);
  });

  it('moves cards transactionally while preserving FSRS state, evidence, tags, and shared notes', async () => {
    await seedTestLibrary();
    const tools = jest.requireActual<typeof import('@/storage/repositories/libraryToolsRepository')>('@/storage/repositories/libraryToolsRepository');
    await tools.setCardTags('card-1', ['arrhythmia']);

    await expect(tools.moveCardsToDeck(['card-1'], 'deck-archived')).rejects.toThrow('active destination deck');

    const singleMove = await tools.moveCardsToDeck(['card-1'], 'deck-b');
    expect(singleMove.movedCount).toBe(1);
    expect(mockDatabase.sqlite.prepare('SELECT deck_id FROM cards WHERE id = ?').get('card-1')).toEqual({ deck_id: 'deck-b' });
    expect(mockDatabase.sqlite.prepare('SELECT deck_id FROM notes WHERE id = ?').get('note-single')).toEqual({ deck_id: 'deck-b' });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM memory_states WHERE card_id = ?').get('card-1')).toEqual({ c: 1 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM review_events WHERE card_id = ?').get('card-1')).toEqual({ c: 1 });
    expect(mockDatabase.sqlite.prepare('SELECT COUNT(*) AS c FROM card_evidence WHERE card_id = ?').get('card-1')).toEqual({ c: 1 });
    expect(await tools.getCardTags('card-1')).toEqual(['arrhythmia']);

    // Moving one sibling from a shared note keeps the note in deck-a while the sibling stays there.
    const sharedMove = await tools.moveCardsToDeck(['card-shared-1'], 'deck-b');
    expect(sharedMove.movedCount).toBe(1);
    expect(mockDatabase.sqlite.prepare('SELECT deck_id FROM cards WHERE id = ?').get('card-shared-1')).toEqual({ deck_id: 'deck-b' });
    expect(mockDatabase.sqlite.prepare('SELECT deck_id FROM notes WHERE id = ?').get('note-shared')).toEqual({ deck_id: 'deck-a' });
  });

  it('detects duplicate card groups and ranks reviewed/evidenced copies first', async () => {
    await seedTestLibrary();
    const tools = jest.requireActual<typeof import('@/storage/repositories/libraryToolsRepository')>('@/storage/repositories/libraryToolsRepository');

    const groups = await tools.findDuplicateCardGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0].exactAnswerMatch).toBe(true);
    expect(groups[0].cards.map((card) => card.id)).toEqual(['card-1', 'card-dup']);
  });

  it('records revisions on manual edit, restores previous revisions non-destructively, and round-trips through backup v5', async () => {
    await seedTestLibrary();
    const studyRepo = jest.requireActual<typeof import('@/storage/repositories/studyRepository')>('@/storage/repositories/studyRepository');
    const tools = jest.requireActual<typeof import('@/storage/repositories/libraryToolsRepository')>('@/storage/repositories/libraryToolsRepository');
    const backup = jest.requireActual<typeof import('@/storage/backup')>('@/storage/backup');

    await tools.setCardTags('card-1', ['cardiology']);
    mockNow = '2026-04-02T10:00:00.000Z';
    await studyRepo.updateStudyCard('card-1', {
      prompt: 'Amiodarone class (edited)?',
      answer: 'Edited answer',
      qualityNotes: 'Manual update',
    });

    const historyAfterEdit = await tools.getCardHistory('card-1');
    expect(historyAfterEdit?.revisions).toHaveLength(1);
    expect(historyAfterEdit?.revisions[0]).toMatchObject({
      prompt: 'Amiodarone class?',
      answer: 'Class III antiarrhythmic',
      status: 'verified',
      changeReason: 'manual-edit',
    });
    expect(historyAfterEdit?.reviews).toHaveLength(1);

    mockNow = '2026-04-03T10:00:00.000Z';
    await tools.restoreCardRevision('card-1', historyAfterEdit!.revisions[0].id);

    const historyAfterRestore = await tools.getCardHistory('card-1');
    expect(historyAfterRestore?.card.prompt).toBe('Amiodarone class?');
    expect(historyAfterRestore?.card.answer).toBe('Class III antiarrhythmic');
    expect(historyAfterRestore?.card.status).toBe('verified');
    expect(historyAfterRestore?.revisions).toHaveLength(2);
    expect(historyAfterRestore?.revisions[0].changeReason).toBe('before-restore');

    const exported = (await backup.createBarionBackup()).serialized;
    const parsed = JSON.parse(exported);
    expect(parsed.formatVersion).toBe(5);
    expect(parsed.payload.tables.card_tags).toHaveLength(1);
    expect(parsed.payload.tables.card_revisions).toHaveLength(2);

    // Clear tables and merge-restore from backup v5 into clean state.
    mockDatabase.sqlite.exec(`
      DELETE FROM card_tags;
      DELETE FROM card_revisions;
      DELETE FROM review_events;
      DELETE FROM card_evidence;
      DELETE FROM memory_states;
      DELETE FROM cards;
      DELETE FROM notes;
      DELETE FROM sources;
      DELETE FROM decks;
    `);

    await backup.restoreBarionBackup(exported);
    const restoredHistory = await tools.getCardHistory('card-1');
    expect(restoredHistory?.tags).toEqual(['cardiology']);
    expect(restoredHistory?.revisions).toHaveLength(2);
  });
});
