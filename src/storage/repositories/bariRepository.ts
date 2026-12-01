import { runWriteTransaction } from '@/storage/transactions';
import { createId, nowIso } from '@/domain/ids';
import type { BariStoredMessage, SourceSegment } from '@/domain/types';
import { getDatabase } from '@/storage/database';

export async function getOrCreateBariConversation(
  contextType: 'card' | 'deck' | 'general',
  contextId?: string,
  title = 'Study Assistant',
): Promise<{ id: string; title: string; messages: BariStoredMessage[]; hasMore: boolean; nextCursor?: string }> {
  const db = await getDatabase();
  let conversation = await db.getFirstAsync<{ id: string; title: string }>(
    'SELECT id, title FROM bari_conversations WHERE context_type = ? AND (context_id = ? OR (context_id IS NULL AND ? IS NULL)) ORDER BY updated_at DESC LIMIT 1',
    contextType,
    contextId ?? null,
    contextId ?? null,
  );

  if (!conversation) {
    const newId = createId('conv');
    const timestamp = nowIso();
    await db.runAsync(
      'INSERT INTO bari_conversations (id, context_type, context_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      newId,
      contextType,
      contextId ?? null,
      title,
      timestamp,
      timestamp,
    );
    conversation = { id: newId, title };
  }

  const page = await getBariConversationMessages(conversation.id);
  return { id: conversation.id, title: conversation.title, ...page };
}

export async function getBariConversationMessages(
  conversationId: string,
  options: { before?: string; limit?: number } = {},
): Promise<{ messages: BariStoredMessage[]; hasMore: boolean; nextCursor?: string }> {
  const db = await getDatabase();
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 50) || 50));
  const separator = options.before?.lastIndexOf('|') ?? -1;
  if (options.before && separator < 1) throw new Error('Invalid message page.');
  const beforeTime = options.before?.slice(0, separator) ?? null;
  const beforeId = options.before?.slice(separator + 1) ?? null;
  const rows = await db.getAllAsync<{
    id: string; conversation_id: string; role: 'user' | 'bari'; text: string;
    citations_json: string | null; evidence_json: string | null; created_at: string;
  }>(`SELECT id, conversation_id, role, text, citations_json, evidence_json, created_at
      FROM bari_messages WHERE conversation_id = ?
      AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
      ORDER BY created_at DESC, id DESC LIMIT ?`, conversationId, beforeTime, beforeTime, beforeTime, beforeId, limit + 1);
  const hasMore = rows.length > limit;
  const selected = rows.slice(0, limit).reverse();
  const array = (value: string | null) => { try { const parsed = JSON.parse(value ?? '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; } };
  return {
    messages: selected.map((m) => ({ id: m.id, conversationId: m.conversation_id, role: m.role, text: m.text,
      citations: array(m.citations_json), evidence: array(m.evidence_json), createdAt: m.created_at })),
    hasMore,
    nextCursor: hasMore && selected.length ? `${selected[0].created_at}|${selected[0].id}` : undefined,
  };
}

export async function saveBariMessage(
  conversationId: string,
  role: 'user' | 'bari',
  text: string,
  citations: { segmentId?: string; locator?: string; sectionPath?: string; text?: string }[] = [],
  evidence: { segmentId: string; locator: string; sectionPath: string; text: string }[] = [],
  messageId?: string,
  createdAt?: string,
): Promise<void> {
  const db = await getDatabase();
  const id = messageId || createId('msg');
  const timestamp = createdAt || nowIso();

  await runWriteTransaction(db, async (txn) => {
  await txn.runAsync(
    'INSERT INTO bari_messages (id, conversation_id, role, text, citations_json, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text, citations_json = excluded.citations_json, evidence_json = excluded.evidence_json WHERE bari_messages.conversation_id = excluded.conversation_id',
    id,
    conversationId,
    role,
    text,
    citations.length ? JSON.stringify(citations) : null,
    evidence.length ? JSON.stringify(evidence) : null,
    timestamp,
  );

  await txn.runAsync(
    'UPDATE bari_conversations SET updated_at = ? WHERE id = ?',
    timestamp,
    conversationId,
  );
  });
}

export async function clearBariConversation(conversationId: string): Promise<void> {
  const db = await getDatabase();
  await runWriteTransaction(db, async (txn) => {
    await txn.runAsync('DELETE FROM bari_messages WHERE conversation_id = ?', conversationId);
    await txn.runAsync('UPDATE bari_conversations SET updated_at = ? WHERE id = ?', nowIso(), conversationId);
  });
}

export async function getSourceSegmentsForDeck(deckId: string): Promise<SourceSegment[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{
    id: string;
    sourceId: string;
    locator: string;
    sectionPath: string;
    text: string;
    createdAt: string;
  }>(
    `
    SELECT DISTINCT
      source_segments.id,
      source_segments.source_id AS sourceId,
      source_segments.locator,
      source_segments.section_path AS sectionPath,
      source_segments.text,
      source_segments.created_at AS createdAt
    FROM source_segments
    JOIN card_evidence ON card_evidence.segment_id = source_segments.id
    JOIN cards ON cards.id = card_evidence.card_id
    WHERE cards.deck_id = ? AND cards.deleted_at IS NULL
    UNION
    SELECT DISTINCT
      source_segments.id,
      source_segments.source_id AS sourceId,
      source_segments.locator,
      source_segments.section_path AS sectionPath,
      source_segments.text,
      source_segments.created_at AS createdAt
    FROM source_segments
    JOIN sources ON sources.id = source_segments.source_id
    WHERE sources.default_deck_id = ? AND sources.deleted_at IS NULL AND sources.archived_at IS NULL
    ORDER BY createdAt ASC
    `,
    deckId,
    deckId,
  );
  return rows;
}

export type { BariStoredMessage };
