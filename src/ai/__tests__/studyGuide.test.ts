import {
  extractStudyGuideConceptTargets,
  generateAiStudyGuide,
  mergeConceptTargets,
} from '@/ai/studyGuide';
import type { GeneratedStudyGuide } from '@/ingestion/studyGuide';
import type { ParsedSegment } from '@/ingestion/types';
import { cloudTransmissionAllowed } from '@/privacy/preferences';
import { readExpoPublicGatewayConfig } from '@/ai/config';

jest.mock('@/privacy/preferences', () => ({
  cloudTransmissionAllowed: jest.fn(async () => true),
}));

jest.mock('@/ai/config', () => ({
  readExpoPublicGatewayConfig: jest.fn(),
}));

jest.mock('@/domain/ids', () => ({
  createId: (prefix: string) => `${prefix}-test-1`,
}));

const mockedCloudAllowed = jest.mocked(cloudTransmissionAllowed);
const mockedConfig = jest.mocked(readExpoPublicGatewayConfig);

const segments: ParsedSegment[] = [
  {
    id: 'seg-2',
    locator: 'Page 2',
    sectionPath: 'Psychosis',
    text: 'POSITIVE Signs (cause: ↑DOPAMINE): Hallucinations and grandiose delusions.',
    startOffset: 0,
    endOffset: 74,
  },
  {
    id: 'seg-11',
    locator: 'Page 11',
    sectionPath: 'Cognitive Disorders',
    text: 'Delirium causes reversible neuronal impairment with sudden onset; dementia causes irreversible neuronal death.',
    startOffset: 0,
    endOffset: 109,
  },
];

describe('AI study guide client', () => {
  it('uses verified excerpts as planning hints instead of unverified guide explanations', () => {
    const guide: GeneratedStudyGuide = {
      title: 'Named markers', overview: 'A review of supplied markers.',
      outline: [], discussionQuestions: [],
      quickReference: [{
        id: 'marker', term: 'Marker Q', detail: 'An invented definition absent from the notes.',
        locator: 'Page 1', segmentId: 'marker-page', evidenceText: 'Marker Q is listed without a definition.',
      }],
    };
    const targets = extractStudyGuideConceptTargets(guide, [{
      id: 'marker-page', locator: 'Page 1', sectionPath: '',
      text: 'Marker Q is listed without a definition.', startOffset: 0, endOffset: 40,
    }]);
    expect(targets[0].detail).toBe('Marker Q is listed without a definition.');
    expect(targets[0].detail).not.toContain('invented');
  });

  beforeEach(() => {
    mockedCloudAllowed.mockResolvedValue(true);
    mockedConfig.mockReturnValue({
      gatewayUrl: 'https://barion.onrender.com',
      model: 'gemini-3.8-flash',
      timeoutMs: 120_000,
    });
  });

  it('returns null when cloud sharing is off', async () => {
    mockedCloudAllowed.mockResolvedValueOnce(false);
    const fetchSpy = jest.fn();
    const guide = await generateAiStudyGuide(segments, 'Psychiatric.pdf', { fetchImpl: fetchSpy as unknown as typeof fetch });
    expect(guide).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls /v1/study-guide and normalizes structured sections', async () => {
    const fetchSpy = jest.fn(async () => new Response(JSON.stringify({
      requestId: 'sg-1',
      provider: 'gemini',
      model: 'gemini-3.8-flash',
      guide: {
        title: 'Psychiatric Nursing Study Guide',
        overview: 'Structured review covering psychosis and global cognitive disorders.',
        outline: [
          {
            id: 'sec-1',
            title: 'Psychotic Disorders',
            bullets: ['Positive signs stem from elevated dopamine activity.'],
            emphasis: 'clinical',
            locator: 'Page 2',
            segmentId: 'seg-2',
            evidenceText: segments[0].text,
          },
        ],
        quickReference: [
          { id: 'qr-1', term: 'Delirium', detail: 'Sudden onset reversible neuronal impairment.', locator: 'Page 11', segmentId: 'seg-11', evidenceText: segments[1].text },
        ],
        discussionQuestions: [
          { id: 'dq-1', prompt: 'How do delirium and dementia differ?', answer: 'Delirium is sudden and reversible.', difficulty: 'Medium', locator: 'Page 11', segmentId: 'seg-11', evidenceText: segments[1].text },
        ],
      },
    }), { status: 200 }));

    const guide = await generateAiStudyGuide(segments, 'Psychiatric.pdf', {
      fetchImpl: fetchSpy as unknown as typeof fetch,
      accessTokenProvider: async () => 'jwt-token',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://barion.onrender.com/v1/study-guide',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(guide?.outline[0].title).toBe('Psychotic Disorders');
    expect(guide?.quickReference[0].term).toBe('Delirium');
    expect(guide?.coverage.partial).toBe(false);

    const guideTargets = extractStudyGuideConceptTargets(guide as GeneratedStudyGuide, segments);
    expect(guideTargets.map((target) => target.term)).toEqual(['Delirium', 'Psychotic Disorders']);
    expect(guideTargets[0].segmentIds).toContain('seg-11');

    const merged = mergeConceptTargets(guideTargets, [
      ...guideTargets,
      {
        id: 'regex-1',
        term: 'Hallucinations',
        detail: 'False sensory perception.',
        importance: 'high',
        emphasis: 'clinical',
        segmentIds: ['seg-2'],
        locator: 'Page 2',
        targetType: 'named-concept',
        frontStyle: 'term',
        primary: true,
      },
    ], 10);
    expect(merged.map((target) => target.term)).toEqual(['Delirium', 'Psychotic Disorders', 'Hallucinations']);
  });

  it('uses the configured gateway timeout instead of aborting at 25 seconds', async () => {
    const timerSpy = jest.spyOn(global, 'setTimeout');
    try {
      await generateAiStudyGuide(segments, 'Notes', { fetchImpl: jest.fn(async () => guideResponse()) as typeof fetch, accessTokenProvider: async () => 'token' });
      expect(timerSpy).toHaveBeenCalledWith(expect.any(Function), 120_000);
    } finally {
      timerSpy.mockRestore();
    }
  });

  it('refreshes an expired access token once before retrying the guide request', async () => {
    const accessTokenProvider = jest.fn(async (refresh?: boolean) => refresh ? 'fresh-token' : 'expired-token');
    const fetchSpy = jest.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(guideResponse());
    const guide = await generateAiStudyGuide(segments, 'Notes', { fetchImpl: fetchSpy as typeof fetch, accessTokenProvider });
    expect(guide).not.toBeNull();
    expect(accessTokenProvider.mock.calls).toEqual([[false], [true]]);
    expect(fetchSpy.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh-token');
  });

  it('drops invented page citations and unresolved excerpts', async () => {
    for (const override of [{ locator: 'Page 999' }, { segmentId: 'missing' }, { evidenceText: 'This excerpt is absent.' }]) {
      const guide = await generateAiStudyGuide(segments, 'Notes', {
        fetchImpl: jest.fn(async () => guideResponse(override)) as typeof fetch,
        accessTokenProvider: async () => 'token',
      });
      expect(guide).toBeNull();
    }
  });

  it('discloses omitted and shortened sections and enforces serialized input limits', async () => {
    const large = [segments[0], ...Array.from({ length: 40 }, (_, index) => ({
      ...segments[0], id: `large-${index}`, locator: `Page ${index + 100}`, text: 'Clinical source detail. '.repeat(1000),
    }))];
    const fetchSpy = jest.fn(async () => guideResponse());
    const guide = await generateAiStudyGuide(large, 'Large document', { fetchImpl: fetchSpy as typeof fetch, accessTokenProvider: async () => 'token' });
    const body = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.segments.length).toBeLessThanOrEqual(40);
    expect(body.segments.every((item: { text: string }) => item.text.length <= 16_000)).toBe(true);
    expect(body.segments.reduce((sum: number, item: { text: string }) => sum + item.text.length, 0)).toBeLessThanOrEqual(140_000);
    expect(guide?.coverage.partial).toBe(true);
    expect(guide?.coverage.omittedSegmentIds.length).toBeGreaterThan(0);
    expect(guide?.coverage.truncatedSegmentIds.length).toBeGreaterThan(0);
    expect(guide?.overview).toContain('Partial study guide');
  });

  it('includes the final section when sampling more than forty short sections', async () => {
    const many = [segments[0], ...Array.from({ length: 40 }, (_, index) => ({
      ...segments[0], id: `extra-${index}`, locator: `Page ${index + 100}`,
    }))];
    const fetchSpy = jest.fn(async () => guideResponse());
    await generateAiStudyGuide(many, 'Long document', { fetchImpl: fetchSpy as typeof fetch, accessTokenProvider: async () => 'token' });
    const body = JSON.parse((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.segments).toHaveLength(40);
    expect(body.segments[39].segmentId).toBe('extra-39');
  });

  it('marks a guide partial after server omissions even when every supplied section is cited', async () => {
    const payload = await guideResponse().json();
    payload.omittedItemCount = 1;
    payload.guide.overview = 'Partial study guide: 1 item was omitted because source citations could not be resolved.\n\n' + 'Review notes. '.repeat(110);
    const guide = await generateAiStudyGuide([segments[0]], 'Notes', {
      fetchImpl: jest.fn(async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch,
      accessTokenProvider: async () => 'token',
    });
    expect(guide?.coverage).toEqual(expect.objectContaining({ submittedSegments: 1, citedSegments: 1, omittedItemCount: 1, partial: true }));
    expect(guide?.overview).toContain('1 item was omitted because source citations could not be resolved.');
    expect(guide?.overview.match(/Partial study guide:/g)).toHaveLength(1);
    expect(guide!.overview.length).toBeLessThanOrEqual(1500);
  });

  it('counts locally omitted invalid entries from a response without omission metadata', async () => {
    const payload = await guideResponse().json();
    payload.guide.quickReference = [{
      id: 'invalid-ref', term: 'Unknown term', detail: 'Unsupported explanation.',
      locator: segments[0].locator, segmentId: segments[0].id, evidenceText: 'This quote is absent.',
    }];
    const guide = await generateAiStudyGuide([segments[0]], 'Notes', {
      fetchImpl: jest.fn(async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch,
      accessTokenProvider: async () => 'token',
    });
    expect(guide?.quickReference).toHaveLength(0);
    expect(guide?.coverage).toEqual(expect.objectContaining({ omittedItemCount: 1, partial: true }));
  });

  it('never grounds an unmatched guide target in the first source segment', () => {
    const guide: GeneratedStudyGuide = {
      title: 'Guide', overview: 'Review notes', outline: [], discussionQuestions: [],
      quickReference: [{ id: 'q', term: 'Unrelated astronomy', detail: 'Orbital velocity', locator: 'Page 999' }],
    };
    expect(extractStudyGuideConceptTargets(guide, segments)).toEqual([]);
  });
});

function guideResponse(overrides: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({ guide: {
    title: 'Review notes', overview: 'Source-linked psychiatric review notes.',
    outline: [{
      id: 'section-1', title: 'Psychosis', bullets: ['Positive signs involve elevated dopamine.'], emphasis: 'clinical',
      locator: segments[0].locator, segmentId: segments[0].id, evidenceText: segments[0].text,
      ...overrides,
    }],
    quickReference: [], discussionQuestions: [],
  } }), { status: 200 });
}
