import { nowIso } from '@/domain/ids';
import { getDatabase } from '@/storage/database';
import { runWriteTransaction } from '@/storage/transactions';

const PREFERENCE_KEY = 'card-quality-feedback-v1';
const MAX_FEEDBACK_ENTRIES = 500;

export type CardQualityRating = 'helpful' | 'unclear' | 'too-vague';

export type CardQualityFeedbackEntry = {
  cardId: string;
  deckId: string;
  sourceId?: string | null;
  rating: CardQualityRating;
  prompt: string;
  answer: string;
  cardType?: string | null;
  createdAt: string;
};

export async function recordCardQualityFeedback(
  entry: Omit<CardQualityFeedbackEntry, 'createdAt'>,
): Promise<CardQualityFeedbackEntry> {
  const saved: CardQualityFeedbackEntry = {
    ...entry,
    prompt: entry.prompt.trim(),
    answer: entry.answer.trim(),
    createdAt: nowIso(),
  };
  const db = await getDatabase();
  await runWriteTransaction(db, async (txn) => {
    const row = await txn.getFirstAsync<{ value: string }>(
      'SELECT value FROM workspace_preferences WHERE key = ?',
      PREFERENCE_KEY,
    );
    const existing = parseEntries(row?.value);
    const filtered = existing.filter((item) => item.cardId !== saved.cardId);
    const next = [saved, ...filtered].slice(0, MAX_FEEDBACK_ENTRIES);
    await txn.runAsync(
      `INSERT INTO workspace_preferences (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      PREFERENCE_KEY,
      JSON.stringify(next),
    );
  });
  return saved;
}

export async function getCardQualityFeedback(cardId: string): Promise<CardQualityFeedbackEntry | null> {
  const entries = await listCardQualityFeedback();
  return entries.find((item) => item.cardId === cardId) ?? null;
}

export async function listCardQualityFeedback(): Promise<CardQualityFeedbackEntry[]> {
  try {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ value: string }>(
      'SELECT value FROM workspace_preferences WHERE key = ?',
      PREFERENCE_KEY,
    );
    return parseEntries(row?.value);
  } catch {
    return [];
  }
}

export async function exportCardQualityFeedbackDataset() {
  const items = await listCardQualityFeedback();
  return {
    version: '1.0.0' as const,
    exportedAt: nowIso(),
    count: items.length,
    items,
  };
}

function parseEntries(raw?: string | null): CardQualityFeedbackEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isValidFeedbackEntry) : [];
  } catch {
    return [];
  }
}

function isValidFeedbackEntry(value: unknown): value is CardQualityFeedbackEntry {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.cardId === 'string'
    && typeof record.deckId === 'string'
    && (record.rating === 'helpful' || record.rating === 'unclear' || record.rating === 'too-vague')
    && typeof record.prompt === 'string'
    && typeof record.answer === 'string'
    && typeof record.createdAt === 'string';
}
