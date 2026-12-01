import { createId, nowIso } from '@/domain/ids';
import { getDatabase } from '@/storage/database';
import { runWriteTransaction, upsertSearchIndex } from './shared';

export type TagSummary = {
  tag: string;
  cardCount: number;
};

export type TaggedCardItem = {
  cardId: string;
  deckId: string;
  deckTitle: string;
  prompt: string;
  answer: string;
  status: string;
  tags: string[];
};

export type DuplicateCardEntry = {
  id: string;
  deckId: string;
  deckTitle: string;
  prompt: string;
  answer: string;
  status: string;
  reviewCount: number;
  evidenceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type DuplicateCardGroup = {
  key: string;
  normalizedPrompt: string;
  exactAnswerMatch: boolean;
  cards: DuplicateCardEntry[];
};

export type CardReviewHistoryEntry = {
  id: string;
  reviewedAt: string;
  rating: string;
  responseTimeMs: number;
  studyMode: string;
  revertedAt: string | null;
};

export type CardRevisionEntry = {
  id: string;
  cardId: string;
  prompt: string;
  answer: string;
  status: string;
  qualityNotes: string;
  changeReason: string;
  createdAt: string;
};

export type CardHistoryDetail = {
  card: {
    id: string;
    deckId: string;
    deckTitle: string;
    prompt: string;
    answer: string;
    status: string;
    updatedAt: string;
  };
  tags: string[];
  reviews: CardReviewHistoryEntry[];
  revisions: CardRevisionEntry[];
};

export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function normalizePromptText(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export async function getCardTags(cardId: string): Promise<string[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ tag: string }>(
    'SELECT tag FROM card_tags WHERE card_id = ? ORDER BY tag ASC',
    cardId,
  );
  return rows.map((row) => row.tag);
}

export async function getTagsForCards(cardIds: string[]): Promise<Record<string, string[]>> {
  const uniqueIds = [...new Set(cardIds.filter(Boolean))];
  if (!uniqueIds.length) return {};
  const db = await getDatabase();
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = await db.getAllAsync<{ cardId: string; tag: string }>(
    `SELECT card_id AS cardId, tag FROM card_tags WHERE card_id IN (${placeholders}) ORDER BY tag ASC`,
    ...uniqueIds,
  );
  const byCard: Record<string, string[]> = {};
  for (const row of rows) {
    if (!byCard[row.cardId]) byCard[row.cardId] = [];
    byCard[row.cardId].push(row.tag);
  }
  return byCard;
}

export async function setCardTags(cardId: string, rawTags: string[]): Promise<string[]> {
  const normalized = [...new Set(rawTags.map(normalizeTag).filter(Boolean))];
  const db = await getDatabase();
  const card = await db.getFirstAsync<{ id: string }>(
    `SELECT cards.id
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     WHERE cards.id = ?
       AND cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL`,
    cardId,
  );
  if (!card) {
    throw new Error('This card is no longer available.');
  }

  const now = nowIso();
  await runWriteTransaction(db, async (txn) => {
    await txn.runAsync('DELETE FROM card_tags WHERE card_id = ?', cardId);
    for (const tag of normalized) {
      await txn.runAsync(
        'INSERT INTO card_tags (card_id, tag, created_at) VALUES (?, ?, ?)',
        cardId,
        tag,
        now,
      );
    }
  });
  return normalized.sort();
}

export async function addTagToCards(cardIds: string[], rawTag: string): Promise<number> {
  const tag = normalizeTag(rawTag);
  if (!tag) {
    throw new Error('Enter a valid tag name using letters or numbers.');
  }
  const uniqueIds = [...new Set(cardIds.filter(Boolean))];
  if (!uniqueIds.length) return 0;

  const db = await getDatabase();
  const placeholders = uniqueIds.map(() => '?').join(', ');
  const activeCards = await db.getAllAsync<{ id: string }>(
    `SELECT cards.id
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     WHERE cards.id IN (${placeholders})
       AND cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL`,
    ...uniqueIds,
  );
  if (!activeCards.length) return 0;

  const now = nowIso();
  let added = 0;
  await runWriteTransaction(db, async (txn) => {
    for (const card of activeCards) {
      const result = await txn.runAsync(
        `INSERT INTO card_tags (card_id, tag, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(card_id, tag) DO NOTHING`,
        card.id,
        tag,
        now,
      );
      added += result.changes;
    }
  });
  return added;
}

export async function listLibraryTags(): Promise<TagSummary[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ tag: string; cardCount: number }>(
    `SELECT card_tags.tag AS tag, COUNT(DISTINCT cards.id) AS cardCount
     FROM card_tags
     JOIN cards ON cards.id = card_tags.card_id
     JOIN decks ON decks.id = cards.deck_id
     WHERE cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL
     GROUP BY card_tags.tag
     ORDER BY cardCount DESC, card_tags.tag ASC`,
  );
  return rows.map((row) => ({
    tag: row.tag,
    cardCount: Number(row.cardCount ?? 0),
  }));
}

export async function getCardsByTag(rawTag: string): Promise<TaggedCardItem[]> {
  const tag = normalizeTag(rawTag);
  if (!tag) return [];
  const db = await getDatabase();
  const rows = await db.getAllAsync<{
    cardId: string;
    deckId: string;
    deckTitle: string;
    prompt: string;
    answer: string;
    status: string;
  }>(
    `SELECT cards.id AS cardId,
            cards.deck_id AS deckId,
            decks.title AS deckTitle,
            cards.prompt,
            cards.answer,
            cards.status
     FROM card_tags
     JOIN cards ON cards.id = card_tags.card_id
     JOIN decks ON decks.id = cards.deck_id
     WHERE card_tags.tag = ?
       AND cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL
     ORDER BY cards.updated_at DESC, cards.id ASC`,
    tag,
  );
  const tagsByCard = await getTagsForCards(rows.map((row) => row.cardId));
  return rows.map((row) => ({
    ...row,
    tags: tagsByCard[row.cardId] ?? [tag],
  }));
}

export async function moveCardsToDeck(
  cardIds: string[],
  targetDeckId: string,
): Promise<{ movedCount: number }> {
  const uniqueIds = [...new Set(cardIds.filter(Boolean))];
  if (!uniqueIds.length) return { movedCount: 0 };

  const db = await getDatabase();
  const targetDeck = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM decks WHERE id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
    targetDeckId,
  );
  if (!targetDeck) {
    throw new Error('Choose an active destination deck.');
  }

  const now = nowIso();
  let movedCount = 0;

  await runWriteTransaction(db, async (txn) => {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const cards = await txn.getAllAsync<{ id: string; deckId: string; noteId: string | null }>(
      `SELECT cards.id, cards.deck_id AS deckId, cards.note_id AS noteId
       FROM cards
       JOIN decks ON decks.id = cards.deck_id
       WHERE cards.id IN (${placeholders})
         AND cards.deleted_at IS NULL
         AND decks.deleted_at IS NULL
         AND decks.archived_at IS NULL`,
      ...uniqueIds,
    );

    const touchedDecks = new Set<string>();
    const movedNoteChecks = new Map<string, string>();

    for (const card of cards) {
      if (card.deckId === targetDeckId) continue;
      const updated = await txn.runAsync(
        'UPDATE cards SET deck_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        targetDeckId,
        now,
        card.id,
      );
      if (updated.changes > 0) {
        movedCount += 1;
        touchedDecks.add(card.deckId);
        touchedDecks.add(targetDeckId);
        if (card.noteId) {
          movedNoteChecks.set(card.noteId, card.deckId);
        }
        await upsertSearchIndex(txn, card.id);
      }
    }

    for (const [noteId, previousDeckId] of movedNoteChecks.entries()) {
      const remaining = await txn.getFirstAsync<{ count: number }>(
        `SELECT COUNT(*) AS count
         FROM cards
         WHERE note_id = ? AND deck_id = ? AND deleted_at IS NULL`,
        noteId,
        previousDeckId,
      );
      if (Number(remaining?.count ?? 0) === 0) {
        await txn.runAsync(
          'UPDATE notes SET deck_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
          targetDeckId,
          now,
          noteId,
        );
      }
    }

    for (const deckId of touchedDecks) {
      await txn.runAsync('UPDATE decks SET updated_at = ? WHERE id = ?', now, deckId);
    }
  });

  return { movedCount };
}

export async function findDuplicateCardGroups(): Promise<DuplicateCardGroup[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<DuplicateCardEntry>(
    `SELECT cards.id,
            cards.deck_id AS deckId,
            decks.title AS deckTitle,
            cards.prompt,
            cards.answer,
            cards.status,
            COUNT(DISTINCT CASE WHEN review_events.reverted_at IS NULL THEN review_events.id END) AS reviewCount,
            COUNT(DISTINCT card_evidence.id) AS evidenceCount,
            cards.created_at AS createdAt,
            cards.updated_at AS updatedAt
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     LEFT JOIN review_events ON review_events.card_id = cards.id
     LEFT JOIN card_evidence ON card_evidence.card_id = cards.id
     WHERE cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL
     GROUP BY cards.id, cards.deck_id, decks.title, cards.prompt, cards.answer, cards.status, cards.created_at, cards.updated_at
     ORDER BY cards.created_at ASC`,
  );

  const grouped = new Map<string, DuplicateCardEntry[]>();
  for (const row of rows) {
    const key = normalizePromptText(row.prompt);
    if (!key) continue;
    const entry: DuplicateCardEntry = {
      ...row,
      reviewCount: Number(row.reviewCount ?? 0),
      evidenceCount: Number(row.evidenceCount ?? 0),
    };
    const bucket = grouped.get(key);
    if (bucket) bucket.push(entry);
    else grouped.set(key, [entry]);
  }

  const duplicates: DuplicateCardGroup[] = [];
  for (const [key, entries] of grouped.entries()) {
    if (entries.length < 2) continue;
    const sorted = [...entries].sort((left, right) => {
      const leftReviewed = left.reviewCount > 0 ? 1 : 0;
      const rightReviewed = right.reviewCount > 0 ? 1 : 0;
      if (rightReviewed !== leftReviewed) return rightReviewed - leftReviewed;
      if (right.reviewCount !== left.reviewCount) return right.reviewCount - left.reviewCount;
      if (right.evidenceCount !== left.evidenceCount) return right.evidenceCount - left.evidenceCount;
      return left.createdAt.localeCompare(right.createdAt);
    });
    const normalizedAnswers = new Set(sorted.map((item) => normalizePromptText(item.answer)));
    duplicates.push({
      key,
      normalizedPrompt: key,
      exactAnswerMatch: normalizedAnswers.size === 1,
      cards: sorted,
    });
  }

  return duplicates.sort((left, right) => right.cards.length - left.cards.length || left.key.localeCompare(right.key));
}

export async function getCardHistory(cardId: string): Promise<CardHistoryDetail | null> {
  const db = await getDatabase();
  const card = await db.getFirstAsync<{
    id: string;
    deckId: string;
    deckTitle: string;
    prompt: string;
    answer: string;
    status: string;
    updatedAt: string;
  }>(
    `SELECT cards.id,
            cards.deck_id AS deckId,
            decks.title AS deckTitle,
            cards.prompt,
            cards.answer,
            cards.status,
            cards.updated_at AS updatedAt
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     WHERE cards.id = ?
       AND cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL`,
    cardId,
  );
  if (!card) return null;

  const [tags, reviews, revisions] = await Promise.all([
    getCardTags(cardId),
    db.getAllAsync<CardReviewHistoryEntry>(
      `SELECT id,
              reviewed_at AS reviewedAt,
              rating,
              response_time_ms AS responseTimeMs,
              study_mode AS studyMode,
              reverted_at AS revertedAt
       FROM review_events
       WHERE card_id = ?
       ORDER BY reviewed_at DESC, rowid DESC`,
      cardId,
    ),
    db.getAllAsync<CardRevisionEntry>(
      `SELECT id,
              card_id AS cardId,
              prompt,
              answer,
              status,
              quality_notes AS qualityNotes,
              change_reason AS changeReason,
              created_at AS createdAt
       FROM card_revisions
       WHERE card_id = ?
       ORDER BY created_at DESC, rowid DESC`,
      cardId,
    ),
  ]);

  return {
    card,
    tags,
    reviews: reviews.map((review) => ({
      ...review,
      responseTimeMs: Number(review.responseTimeMs ?? 0),
    })),
    revisions,
  };
}

export async function restoreCardRevision(cardId: string, revisionId: string): Promise<void> {
  const db = await getDatabase();
  const card = await db.getFirstAsync<{
    id: string;
    deckId: string;
    noteId: string | null;
    prompt: string;
    answer: string;
    status: string;
    qualityNotes: string;
    evidenceCount: number;
  }>(
    `SELECT cards.id,
            cards.deck_id AS deckId,
            cards.note_id AS noteId,
            cards.prompt,
            cards.answer,
            cards.status,
            COALESCE(card_quality.quality_notes, '') AS qualityNotes,
            COUNT(card_evidence.id) AS evidenceCount
     FROM cards
     JOIN decks ON decks.id = cards.deck_id
     LEFT JOIN card_quality ON card_quality.card_id = cards.id
     LEFT JOIN card_evidence ON card_evidence.card_id = cards.id
     WHERE cards.id = ?
       AND cards.deleted_at IS NULL
       AND decks.deleted_at IS NULL
       AND decks.archived_at IS NULL
     GROUP BY cards.id, cards.deck_id, cards.note_id, cards.prompt, cards.answer, cards.status, card_quality.quality_notes`,
    cardId,
  );
  if (!card) {
    throw new Error('This card is no longer available.');
  }

  const revision = await db.getFirstAsync<CardRevisionEntry>(
    `SELECT id,
            card_id AS cardId,
            prompt,
            answer,
            status,
            quality_notes AS qualityNotes,
            change_reason AS changeReason,
            created_at AS createdAt
     FROM card_revisions
     WHERE id = ? AND card_id = ?`,
    revisionId,
    cardId,
  );
  if (!revision) {
    throw new Error('The selected card revision could not be found.');
  }

  const sourceBacked = Number(card.evidenceCount ?? 0) > 0;
  const restoredStatus = sourceBacked && revision.status !== 'verified' && revision.status !== 'source_extracted'
    ? 'needs_review'
    : revision.status;
  const now = nowIso();

  await runWriteTransaction(db, async (txn) => {
    await txn.runAsync(
      `INSERT INTO card_revisions
       (id, card_id, prompt, answer, status, quality_notes, change_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'before-restore', ?)`,
      createId('rev'),
      cardId,
      card.prompt,
      card.answer,
      card.status,
      card.qualityNotes,
      now,
    );

    await txn.runAsync(
      'UPDATE cards SET prompt = ?, answer = ?, status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      revision.prompt,
      revision.answer,
      restoredStatus,
      now,
      cardId,
    );
    if (card.noteId) {
      await txn.runAsync(
        'UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        revision.prompt,
        revision.answer,
        now,
        card.noteId,
      );
    }
    await txn.runAsync(
      `INSERT INTO card_quality (card_id, learning_objective, quality_score, quality_notes, checked_at)
       VALUES (?, '', 0, 'Restored from saved revision.', ?)
       ON CONFLICT(card_id) DO UPDATE SET
         quality_notes = 'Restored from saved revision.',
         checked_at = excluded.checked_at`,
      cardId,
      now,
    );
    await txn.runAsync('UPDATE decks SET updated_at = ? WHERE id = ?', now, card.deckId);
    await upsertSearchIndex(txn, cardId);
  });
}
