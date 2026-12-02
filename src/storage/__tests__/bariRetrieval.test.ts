import { getDatabase } from '@/storage/database';
import { searchLocalLibraryEvidence } from '@/storage/repositories/bariRepository';

jest.mock('@/storage/database', () => ({
  getDatabase: jest.fn(),
}));

const mockedGetDatabase = getDatabase as jest.MockedFunction<typeof getDatabase>;

describe('searchLocalLibraryEvidence', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('ranks topic-matching active segments above partial matches and excludes unrelated segments', async () => {
    mockedGetDatabase.mockResolvedValue({
      getAllAsync: jest.fn(async () => [
        {
          segmentId: 'seg-cardio',
          locator: 'Page 1',
          sectionPath: 'Heart Failure',
          sourceTitle: 'Cardiology Notes',
          text: 'Furosemide acts on the renal thick ascending limb to inhibit NKCC2.',
        },
        {
          segmentId: 'seg-neuro',
          locator: 'Page 2',
          sectionPath: 'Neurology',
          sourceTitle: 'Neurology Notes',
          text: 'Levodopa crosses the blood-brain barrier via LAT1.',
        },
        {
          segmentId: 'seg-endo',
          locator: 'Slide 4',
          sectionPath: 'Renal Contraindications',
          sourceTitle: 'Diabetes Pharmacology',
          text: 'Metformin is contraindicated when eGFR falls below 30 mL/min.',
        },
      ]),
    } as never);

    const results = await searchLocalLibraryEvidence('Is metformin contraindicated in renal impairment?', 2);

    expect(results.map((r) => r.segmentId)).toEqual(['seg-endo', 'seg-cardio']);
    expect(results[0].locator).toBe('Diabetes Pharmacology · Slide 4');
    expect(results[0].sectionPath).toBe('Renal Contraindications');
  });

  it('returns an empty array when the local source library has no segments', async () => {
    mockedGetDatabase.mockResolvedValue({
      getAllAsync: jest.fn(async () => []),
    } as never);

    await expect(searchLocalLibraryEvidence('Any clinical topic')).resolves.toEqual([]);
  });
});
