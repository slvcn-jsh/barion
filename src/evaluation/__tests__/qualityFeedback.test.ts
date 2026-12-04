import {
  exportCardQualityFeedbackDataset,
  getCardQualityFeedback,
  listCardQualityFeedback,
  recordCardQualityFeedback,
} from '@/evaluation/qualityFeedback';

const mockStore = new Map<string, string>();
const mockDb = {
  getFirstAsync: jest.fn(async (_sql: string, key: string) => {
    const value = mockStore.get(key);
    return value !== undefined ? { value } : null;
  }),
  runAsync: jest.fn(async (_sql: string, key: string, value: string) => {
    mockStore.set(key, value);
  }),
};

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(async () => mockDb),
}));

jest.mock('@/storage/transactions', () => ({
  runWriteTransaction: async (_db: unknown, work: (txn: unknown) => Promise<void>) => work(mockDb),
}));

describe('card quality feedback storage', () => {
  beforeEach(() => {
    mockStore.clear();
  });

  it('records, updates per card, and exports structured feedback dataset', async () => {
    await recordCardQualityFeedback({
      cardId: 'card-1',
      deckId: 'deck-1',
      rating: 'unclear',
      prompt: 'What causes positive signs?',
      answer: 'Answer: Increased dopamine.',
      cardType: 'mechanism',
    });

    const first = await getCardQualityFeedback('card-1');
    expect(first?.rating).toBe('unclear');

    await recordCardQualityFeedback({
      cardId: 'card-1',
      deckId: 'deck-1',
      rating: 'helpful',
      prompt: 'What causes positive signs?',
      answer: 'Answer: Increased dopamine.',
      cardType: 'mechanism',
    });

    const all = await listCardQualityFeedback();
    expect(all).toHaveLength(1);
    expect(all[0].rating).toBe('helpful');

    const dataset = await exportCardQualityFeedbackDataset();
    expect(dataset.version).toBe('1.0.0');
    expect(dataset.count).toBe(1);
    expect(dataset.items[0].prompt).toBe('What causes positive signs?');
  });
});
