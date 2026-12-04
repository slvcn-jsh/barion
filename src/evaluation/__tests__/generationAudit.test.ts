/// <reference types="node" />
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { exportSourceGenerationAudit, GENERATION_AUDIT_VERSION } from '@/evaluation/generationAudit';
import { initializeDatabase } from '@/storage/database';

let mockSqlite: DatabaseSync;
const mockDb = {
  getFirstAsync: jest.fn(async (sql: string, ...args: SQLInputValue[]) => mockSqlite.prepare(sql).get(...args) ?? null),
  getAllAsync: jest.fn(async (sql: string, ...args: SQLInputValue[]) => mockSqlite.prepare(sql).all(...args)),
  execAsync: jest.fn(async (sql: string) => { mockSqlite.exec(sql); }),
  runAsync: jest.fn(async (sql: string, ...args: SQLInputValue[]) => mockSqlite.prepare(sql).run(...args)),
  withTransactionAsync: async (task: () => Promise<void>) => task(),
  withExclusiveTransactionAsync: async (task: (db: unknown) => Promise<void>): Promise<void> => task(mockDb),
};

jest.mock('expo-sqlite', () => ({ openDatabaseAsync: jest.fn(async () => mockDb) }));
jest.mock('@/storage/seed', () => ({ seedDatabaseIfNeeded: jest.fn(async () => undefined) }));
jest.mock('@/domain/ids', () => ({ nowIso: () => '2026-12-04T09:00:00.000Z' }));

beforeAll(async () => {
  mockSqlite = new DatabaseSync(':memory:');
  await initializeDatabase();
});
afterAll(() => mockSqlite.close());

beforeEach(() => {
  mockSqlite.exec(`
    DELETE FROM generated_candidates; DELETE FROM generation_jobs; DELETE FROM card_evidence;
    DELETE FROM card_quality; DELETE FROM cards; DELETE FROM notes; DELETE FROM source_segments;
    DELETE FROM sources; DELETE FROM decks; DELETE FROM workspace_preferences;
    INSERT INTO decks (id,title,color,icon,created_at,updated_at)
      VALUES ('private-deck','Private deck','#000','book','2026-12-01','2026-12-01');
    INSERT INTO sources (id,title,filename,mime_type,sha256,local_uri,status,default_deck_id,created_at)
      VALUES ('private-source','Private document title','private-file.pdf','application/pdf','hash','local','ready','private-deck','2026-12-01'),
             ('other-source','Other document','other.pdf','application/pdf','hash2','local','ready','private-deck','2026-12-01');
    INSERT INTO source_segments (id,source_id,locator,section_path,text,created_at)
      VALUES ('private-segment','private-source','Page 2','Psychiatry','Reference text','2026-12-01'),
             ('other-segment','other-source','Page 9','Other','Other reference','2026-12-01');
    INSERT INTO notes (id,deck_id,title,body,source_id,created_at,updated_at)
      VALUES ('note-current','private-deck','Current','','private-source','2026-12-01','2026-12-01'),
             ('note-deleted','private-deck','Deleted','','private-source','2026-12-01','2026-12-01'),
             ('note-other','private-deck','Other','','other-source','2026-12-01','2026-12-01');
    INSERT INTO cards (id,deck_id,note_id,card_type,prompt,answer,status,created_at,updated_at,deleted_at)
      VALUES ('private-card','private-deck','note-current','qa','Which sign?','Positive symptoms','verified','2026-12-01','2026-12-01',NULL),
             ('deleted-card','private-deck','note-deleted','qa','Deleted secret question','Deleted secret answer','verified','2026-12-01','2026-12-01','2026-12-02'),
             ('other-card','private-deck','note-other','qa','Other secret question','Other secret answer','verified','2026-12-01','2026-12-01',NULL);
    INSERT INTO card_evidence (id,card_id,segment_id,evidence_text,support_score,verification_status,created_at)
      VALUES ('e-current','private-card','private-segment','Patient Name: Alice Example, MRN: 88312. BP 120/80 mmHg.',0.95,'policy-published','2026-12-01'),
             ('e-other','other-card','other-segment','Other secret evidence',0.9,'policy-published','2026-12-01'),
             ('e-cross','private-card','other-segment','Cross-source secret evidence',0.9,'policy-published','2026-12-01');
    INSERT INTO card_quality (card_id,quality_score,learning_objective,quality_notes,checked_at)
      VALUES ('private-card',0.94,'Recognize positive symptoms','Source checked','2026-12-01');
    INSERT INTO generation_jobs (id,source_id,deck_id,status,summary,created_at)
      VALUES ('private-old-job','private-source','private-deck','completed','Earlier batch','2026-12-01'),
             ('private-latest-job','private-source','private-deck','completed','Private document title: private-source','2026-12-02'),
             ('other-job','other-source','private-deck','failed','Other secret summary','2026-12-03');
  `);

  for (const [id, status, disposition, publishedCardId, jobId, segmentId, question] of [
    ['private-approved', 'approved', 'PUBLISH', 'private-card', 'private-old-job', 'private-segment', 'Approved candidate'],
    ['private-held', 'pending', 'REVIEW', null, 'private-latest-job', 'private-segment', 'Held candidate'],
    ['private-rejected', 'rejected', 'REJECT', null, 'private-latest-job', 'private-segment', 'Rejected candidate'],
    ['candidate-deleted', 'approved', 'PUBLISH', 'deleted-card', 'private-old-job', 'private-segment', 'Deleted candidate secret'],
    ['candidate-other', 'pending', 'REVIEW', null, 'other-job', 'other-segment', 'Other candidate secret'],
    ['candidate-cross', 'pending', 'REVIEW', null, 'private-latest-job', 'other-segment', 'Cross-source candidate secret'],
  ]) {
    mockSqlite.prepare(`INSERT INTO generated_candidates
      (id,job_id,segment_id,card_type,question,answer,evidence_text,verification_status,support_score,status,
       publication_disposition,published_card_id,quality_notes,evaluation_json,original_candidate_json,created_at)
      VALUES (?,?,?,'qa',?,'Answer','Reference text','source-supported',0.9,?,?,?, ?,?,?, '2026-12-02')`)
      .run(id, jobId, segmentId, question, status, disposition, publishedCardId,
        status === 'rejected' ? 'Omitted automatically: unsafe.' : 'Checked by automatic evaluator.',
        JSON.stringify({ reasonCodes: status === 'rejected' ? ['UNSUPPORTED_CLAIM'] : [], sourceId: 'private-source', accountId: 'private-account' }),
        JSON.stringify({ question, answer: 'Original answer', sourceId: 'private-source', accountId: 'private-account' }));
  }
  mockSqlite.prepare('UPDATE generation_jobs SET batch_metadata_json = ?, remote_candidate_count = 12, published_card_count = 1 WHERE id = ?')
    .run(JSON.stringify({
      totalBatches: 2, batchesCompleted: 2, totalConcepts: 8, coveredConceptCount: 6,
      missingTargetIds: ['private-target'], stoppedReason: 'max_batches_reached',
      sourceCoverage: { totalSegments: 17, submittedSegments: 15, unsentSegmentIds: ['private-unsent'] },
      selection: { rawCandidateCount: 12, selectedCandidateCount: 1, droppedUnsafeCount: 2,
        dispositionCounts: { PUBLISH: 1, REVIEW: 1, REJECT: 2 }, reasonCodeCounts: { UNSUPPORTED_CLAIM: 2 } },
      accountId: 'private-account', providerRequestId: 'private-provider-request',
    }), 'private-latest-job');
  mockSqlite.prepare('INSERT INTO workspace_preferences (key,value) VALUES (?,?)').run('card-quality-feedback-v1', JSON.stringify([
    { cardId: 'private-card', deckId: 'private-deck', rating: 'unclear', prompt: 'Stale private prompt', answer: 'Stale private answer', createdAt: '2026-12-03' },
    { cardId: 'other-card', deckId: 'private-deck', rating: 'helpful', prompt: 'Other feedback secret', answer: 'Other answer', createdAt: '2026-12-03' },
    { cardId: 'deleted-card', deckId: 'private-deck', rating: 'helpful', prompt: 'Deleted feedback secret', answer: 'Deleted answer', createdAt: '2026-12-03' },
  ]));
  jest.clearAllMocks();
});

it('exports actual source-scoped SQL rows, all candidate statuses, latest coverage and opaque references', async () => {
  const report = await exportSourceGenerationAudit('private-source');
  expect(report.schemaVersion).toBe(GENERATION_AUDIT_VERSION);
  expect(report.summary).toEqual({ currentCardCount: 1, candidateCount: 3,
    dispositionCounts: { PUBLISH: 1, REVIEW: 1, REJECT: 1 }, candidateStatusCounts: { approved: 1, pending: 1, rejected: 1 } });
  expect(report.cards[0]).toMatchObject({ itemRef: 'card-001', prompt: 'Which sign?', qualityScore: 0.94,
    evidence: [{ locator: 'Page 2', text: expect.stringContaining('BP 120/80 mmHg.') }] });
  expect(report.candidates[0]).toMatchObject({ itemRef: 'candidate-001', jobRef: 'job-001', publishedCardRef: 'card-001' });
  expect(report.candidates[2]).toMatchObject({ status: 'rejected', dropReason: 'unsafe', reasonCodes: ['UNSUPPORTED_CLAIM'] });
  expect(report.latestJob).toMatchObject({ itemRef: 'job-002', remoteCandidateCount: 12, publishedCardCount: 1,
    coverage: { totalConcepts: 8, coveredConceptCount: 6, missingTargetCount: 1,
      sourceCoverage: { totalSegments: 17, submittedSegments: 15, unsentSegmentCount: 1 } },
    selection: { rawCandidateCount: 12, selectedCandidateCount: 1, droppedUnsafeCount: 2 } });
  const serialized = JSON.stringify(report);
  for (const excluded of ['private-source', 'private-deck', 'Private document title', 'private-file.pdf', 'private-account',
    'private-provider-request', 'private-latest-job', 'private-segment', 'private-card', 'private-held', 'private-target', 'private-unsent',
    'Other secret', 'Other candidate secret', 'Cross-source', 'Deleted secret', 'Deleted candidate secret', 'Alice Example', '88312']) {
    expect(serialized).not.toContain(excluded);
  }
  expect(report.cards[0]).not.toHaveProperty('qualityFeedback');
  expect(report.privacy.identifierRemoval).toBe('best-effort');
  expect(report.interpretation.sourceSupport).toContain('does not establish clinical truth');
  expect(mockDb.runAsync).not.toHaveBeenCalled();
  expect(mockDb.execAsync).not.toHaveBeenCalled();
});

it('includes only local ratings for current exported cards when explicitly requested', async () => {
  const report = await exportSourceGenerationAudit('private-source', { includeQualityFeedback: true });
  expect(report.cards[0].qualityFeedback).toEqual([{ rating: 'unclear' }]);
  expect(report.privacy.qualityFeedbackIncluded).toBe(true);
  expect(JSON.stringify(report)).not.toMatch(/Stale private|feedback secret/);
});

it.each(['deleted_at', 'archived_at'])('refuses %s sources before reading candidate or feedback content', async (column) => {
  mockSqlite.exec(`UPDATE sources SET ${column} = '2026-12-04' WHERE id = 'private-source'`);
  await expect(exportSourceGenerationAudit('private-source', { includeQualityFeedback: true })).rejects.toThrow('unavailable');
  expect(mockDb.getAllAsync).not.toHaveBeenCalled();
});

it('does not leak soft-deleted notes and their approved candidates', async () => {
  mockSqlite.exec("UPDATE notes SET deleted_at = '2026-12-04' WHERE id = 'note-current'");
  const report = await exportSourceGenerationAudit('private-source');
  expect(report.cards).toEqual([]);
  expect(report.candidates).toHaveLength(2);
  expect(JSON.stringify(report)).not.toContain('Approved candidate');
});

it('does not resurrect approved candidate text after its published card is permanently removed', async () => {
  mockSqlite.exec("DELETE FROM cards WHERE id = 'deleted-card'");
  const report = await exportSourceGenerationAudit('private-source');
  expect(report.candidates).toHaveLength(3);
  expect(JSON.stringify(report)).not.toContain('Deleted candidate secret');
});

it('handles absent jobs and malformed saved metadata without returning unfiltered JSON', async () => {
  mockSqlite.exec("UPDATE generation_jobs SET batch_metadata_json = 'invalid JSON' WHERE id = 'private-latest-job'; UPDATE generated_candidates SET evaluation_json = 'invalid JSON', original_candidate_json = '[]'");
  const malformed = await exportSourceGenerationAudit('private-source');
  expect(malformed.latestJob).toMatchObject({ metadataAvailable: false, coverage: null, selection: null });
  expect(malformed.candidates[0]).toMatchObject({ reasonCodes: [], originalCandidate: null });
  mockSqlite.exec("UPDATE generation_jobs SET batch_metadata_json = '{}' WHERE id = 'private-latest-job'");
  const unknownCoverage = await exportSourceGenerationAudit('private-source');
  expect(unknownCoverage.latestJob?.coverage).toMatchObject({ missingTargetCount: null, gapBatchUsed: null });
  const empty = await exportSourceGenerationAudit('other-source');
  expect(empty.latestJob?.coverage).toBeNull();
  mockSqlite.exec("DELETE FROM generation_jobs WHERE source_id = 'other-source'");
  const noJob = await exportSourceGenerationAudit('other-source');
  expect(noJob.latestJob).toBeNull();
  expect(noJob.candidates).toEqual([]);
});
