import { readExpoPublicGatewayConfig } from '@/ai/config';
import type { GatewayAccessTokenProvider } from '@/ai/gatewayProvider';
import { createId } from '@/domain/ids';
import type { ConceptEmphasis, ConceptTarget } from '@/ingestion/concepts';
import type {
  GeneratedStudyGuide,
  StudyGuideDiscussionQuestion,
  StudyGuideOutlineSection,
  StudyGuideQuickReference,
  StudyGuideCoverage,
} from '@/ingestion/studyGuide';
import type { ParsedSegment } from '@/ingestion/types';
import { cloudTransmissionAllowed } from '@/privacy/preferences';

const MAX_STUDY_GUIDE_SEGMENTS = 40;
const MAX_STUDY_GUIDE_CHARS = 140_000;
const VALID_EMPHASES = new Set<ConceptEmphasis>(['overview', 'definition', 'clinical', 'treatment', 'safety']);

export type AiStudyGuide = GeneratedStudyGuide & {
  coverage: StudyGuideCoverage;
};

type GatewayStudyGuideResponse = {
  omittedItemCount?: unknown;
  guide?: {
    title?: unknown;
    overview?: unknown;
    outline?: unknown;
    quickReference?: unknown;
    discussionQuestions?: unknown;
  };
};

/** Synthesize a clean, Quizlet-grade AI study guide across supplied segments when Cloud AI is enabled. */
export async function generateAiStudyGuide(
  segments: ParsedSegment[],
  sourceTitle: string,
  options?: {
    fetchImpl?: typeof fetch;
    accessTokenProvider?: GatewayAccessTokenProvider;
    timeoutMs?: number;
  },
): Promise<AiStudyGuide | null> {
  if (!segments.length) return null;
  if (!await cloudTransmissionAllowed()) return null;

  let config;
  try {
    config = readExpoPublicGatewayConfig();
  } catch {
    return null;
  }
  if (!config?.gatewayUrl) return null;

  const substantive = segments.filter((segment) => segment.text.trim().length > 0);
  const sampled = sampleSegmentsForGuide(substantive);
  if (!sampled.length) return null;

  const fetchImpl = options?.fetchImpl ?? fetch;
  const accessTokenProvider = options?.accessTokenProvider ?? (
    config.accessToken?.trim()
      ? undefined
      : (await import('@/auth/sessionProvider')).createSupabaseAccessTokenProvider()
  );
  const configuredToken = config.accessToken?.trim() || null;
  const abortController = new AbortController();
  const timeout = setTimeout(
    () => abortController.abort(),
    Math.min(config.timeoutMs, options?.timeoutMs ?? config.timeoutMs),
  );

  try {
    const body = JSON.stringify({
      requestId: createId('study-guide'),
      sourceTitle: sourceTitle.trim().slice(0, 300) || 'Study Material',
      segments: sampled.map((segment) => ({
        segmentId: segment.id,
        locator: segment.locator || 'Section',
        sectionPath: segment.sectionPath || '',
        text: segment.text,
      })),
    });

    let token = configuredToken ?? (accessTokenProvider ? await accessTokenProvider(false).catch(() => null) : null);
    let response = await postStudyGuide(config.gatewayUrl, body, token, abortController.signal, fetchImpl);
    if (response.status === 401 && !configuredToken && accessTokenProvider) {
      token = await accessTokenProvider(true).catch(() => null);
      if (token) {
        response = await postStudyGuide(config.gatewayUrl, body, token, abortController.signal, fetchImpl);
      }
    }
    if (!response.ok) return null;

    const payload = (await response.json()) as GatewayStudyGuideResponse;
    const guide = normalizeAiStudyGuide(payload?.guide, sourceTitle, sampled);
    if (!guide) return null;
    const submittedIds = new Set(sampled.map((segment) => segment.id));
    const omittedSegmentIds = substantive.filter((segment) => !submittedIds.has(segment.id)).map((segment) => segment.id);
    const truncatedSegmentIds = sampled.filter((segment) => (
      substantive.find((original) => original.id === segment.id)?.text.length !== segment.text.length
    )).map((segment) => segment.id);
    const citedIds = new Set([...guide.outline, ...guide.quickReference, ...guide.discussionQuestions].map((item) => item.segmentId));
    const citedSegments = sampled.filter((segment) => citedIds.has(segment.id)).length;
    const serverOmittedItemCount = typeof payload.omittedItemCount === 'number'
      && Number.isSafeInteger(payload.omittedItemCount) && payload.omittedItemCount >= 0 && payload.omittedItemCount <= 72
      ? payload.omittedItemCount : 0;
    const returnedItemCount = [payload.guide?.outline, payload.guide?.quickReference, payload.guide?.discussionQuestions]
      .reduce<number>((total, items) => total + (Array.isArray(items) ? items.length : 0), 0);
    const retainedItemCount = guide.outline.length + guide.quickReference.length + guide.discussionQuestions.length;
    const omittedItemCount = serverOmittedItemCount + Math.max(0, returnedItemCount - retainedItemCount);
    const partial = omittedItemCount > 0 || omittedSegmentIds.length > 0 || truncatedSegmentIds.length > 0 || citedSegments < substantive.length;
    const omissionNotice = omittedItemCount > 0
      ? ` ${omittedItemCount} ${omittedItemCount === 1 ? 'item was' : 'items were'} omitted because source citations could not be resolved.`
      : '';
    const overviewBody = guide.overview.replace(
      /^Partial study guide: \d+ (?:item was|items were) omitted because source citations could not be resolved\.\s*/, '',
    );
    const overviewNotice = partial
      ? `Partial study guide: ${sampled.length} of ${substantive.length} source sections submitted; ${citedSegments} source sections cited.${omissionNotice}${truncatedSegmentIds.length ? ' Some source sections were shortened to fit request limits.' : ''} Submitted sections may contain additional uncovered topics.`
      : 'Source-linked AI draft notes. Citations do not establish complete topic coverage.';
    const overviewPrefix = `${overviewNotice}\nReview AI-written explanations against the original source.\n\n`;
    return {
      ...guide,
      overview: `${overviewPrefix}${overviewBody.slice(0, Math.max(0, 1500 - overviewPrefix.length))}`,
      coverage: { totalSegments: substantive.length, submittedSegments: sampled.length, citedSegments, omittedSegmentIds, truncatedSegmentIds, omittedItemCount, partial },
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function postStudyGuide(
  gatewayUrl: string,
  body: string,
  accessToken: string | null | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
) {
  return fetchImpl(`${gatewayUrl}/v1/study-guide`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body,
    signal,
  });
}

function sampleSegmentsForGuide(segments: ParsedSegment[]): ParsedSegment[] {
  const substantive = segments;
  const chosen: ParsedSegment[] = [];
  let chars = 0;
  if (substantive.length <= MAX_STUDY_GUIDE_SEGMENTS) {
    for (const seg of substantive) {
      const text = seg.text.slice(0, Math.min(16_000, MAX_STUDY_GUIDE_CHARS - chars));
      if (!text) break;
      chosen.push({ ...seg, text });
      chars += text.length;
    }
    return chosen;
  }

  for (let i = 0; i < MAX_STUDY_GUIDE_SEGMENTS; i += 1) {
    const idx = Math.floor((i * (substantive.length - 1)) / (MAX_STUDY_GUIDE_SEGMENTS - 1));
    const seg = substantive[idx];
    if (!seg || chosen.some((item) => item.id === seg.id)) continue;
    const text = seg.text.slice(0, Math.min(16_000, MAX_STUDY_GUIDE_CHARS - chars));
    if (!text) break;
    chosen.push({ ...seg, text });
    chars += text.length;
  }
  return chosen;
}

function normalizeAiStudyGuide(
  raw: GatewayStudyGuideResponse['guide'] | undefined,
  sourceTitle: string,
  segments: ParsedSegment[],
): GeneratedStudyGuide | null {
  if (!raw || typeof raw !== 'object') return null;
  const overview = typeof raw.overview === 'string' ? raw.overview.trim() : '';
  const outline = normalizeOutline(raw.outline, segments);
  const quickReference = normalizeQuickReference(raw.quickReference, segments);
  const discussionQuestions = normalizeDiscussionQuestions(raw.discussionQuestions, segments);
  if (!overview || !outline.length) return null;

  const title = typeof raw.title === 'string' && raw.title.trim()
    ? raw.title.trim()
    : `Study guide for ${sourceTitle}`;
  return { title, overview, outline, quickReference, discussionQuestions };
}

function normalizeOutline(value: unknown, segments: ParsedSegment[]): StudyGuideOutlineSection[] {
  if (!Array.isArray(value)) return [];
  const sections: StudyGuideOutlineSection[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const citation = normalizeCitation(item, segments);
    const bullets = Array.isArray(item.bullets)
      ? item.bullets.filter((b): b is string => typeof b === 'string' && b.trim().length > 0).map((b) => b.trim())
      : [];
    const emphasis = VALID_EMPHASES.has(item.emphasis as ConceptEmphasis)
      ? (item.emphasis as StudyGuideOutlineSection['emphasis'])
      : 'overview';
    if (!title || !bullets.length || !citation) continue;
    sections.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `outline-${index + 1}`,
      title,
      bullets,
      emphasis,
      ...citation,
    });
  }
  return sections;
}

function normalizeQuickReference(value: unknown, segments: ParsedSegment[]): StudyGuideQuickReference[] {
  if (!Array.isArray(value)) return [];
  const items: StudyGuideQuickReference[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const term = typeof item.term === 'string' ? item.term.trim() : '';
    const detail = typeof item.detail === 'string' ? item.detail.trim() : '';
    const citation = normalizeCitation(item, segments);
    if (!term || !detail || !citation) continue;
    items.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `quick-${index + 1}`,
      term,
      detail,
      ...citation,
    });
  }
  return items;
}

function normalizeDiscussionQuestions(value: unknown, segments: ParsedSegment[]): StudyGuideDiscussionQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions: StudyGuideDiscussionQuestion[] = [];
  for (const [index, raw] of value.entries()) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
    const answer = typeof item.answer === 'string' ? item.answer.trim() : '';
    const citation = normalizeCitation(item, segments);
    const difficulty = item.difficulty === 'Easy' || item.difficulty === 'Medium' || item.difficulty === 'Hard'
      ? item.difficulty
      : 'Medium';
    if (!prompt || !answer || !citation) continue;
    questions.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `discussion-${index + 1}`,
      prompt,
      answer,
      difficulty,
      ...citation,
    });
  }
  return questions;
}

function normalizeCitation(item: Record<string, unknown>, segments: ParsedSegment[]) {
  if (typeof item.segmentId !== 'string' || typeof item.evidenceText !== 'string') return null;
  const segment = segments.find((entry) => entry.id === item.segmentId);
  const evidenceText = item.evidenceText.trim();
  if (!segment || item.locator !== segment.locator || evidenceText.length < 3) return null;
  if (!segment.text.normalize('NFKC').replace(/\s+/g, ' ').includes(evidenceText.normalize('NFKC').replace(/\s+/g, ' '))) return null;
  return { segmentId: segment.id, locator: segment.locator, evidenceText };
}

/** Convert an AI Study Guide into priority concept targets linked back to source segments. */
export function extractStudyGuideConceptTargets(
  guide: GeneratedStudyGuide,
  segments: ParsedSegment[],
  limit = 50,
): ConceptTarget[] {
  if (!segments.length) return [];
  const targets: ConceptTarget[] = [];
  const seen = new Set<string>();

  for (const item of guide.quickReference) {
    const key = normalizeTopicKey(item.term);
    if (!key || seen.has(key)) continue;
    const matchedIds = matchSegmentsForEntry(item.term, item.detail, item.locator, segments, item.segmentId);
    if (!matchedIds.length) continue;
    seen.add(key);
    targets.push({
      id: `guide-${key.replace(/\s+/g, '-')}`,
      term: item.term,
      detail: item.evidenceText || item.detail,
      importance: /toxic|contraindicat|emergency|fatal|overdose|precaution/i.test(`${item.term} ${item.detail}`)
        ? 'critical'
        : 'high',
      emphasis: /treat|drug|dose|medication|therapy/i.test(`${item.term} ${item.detail}`) ? 'treatment' : 'definition',
      segmentIds: matchedIds,
      locator: item.locator || 'Source',
      targetType: 'named-concept',
      frontStyle: 'term',
      primary: true,
    });
    if (targets.length >= limit) return targets;
  }

  for (const section of guide.outline) {
    const key = normalizeTopicKey(section.title);
    if (!key || seen.has(key)) continue;
    const detail = section.evidenceText || section.bullets.slice(0, 2).join(' ');
    const matchedIds = matchSegmentsForEntry(section.title, detail, section.locator, segments, section.segmentId);
    if (!matchedIds.length) continue;
    seen.add(key);
    targets.push({
      id: `guide-sec-${key.replace(/\s+/g, '-')}`,
      term: section.title,
      detail,
      importance: section.emphasis === 'safety' ? 'critical' : 'high',
      emphasis: section.emphasis,
      segmentIds: matchedIds,
      locator: section.locator || 'Source',
      targetType: 'section',
      frontStyle: 'question',
      primary: true,
    });
    if (targets.length >= limit) return targets;
  }

  return targets;
}

/** Merge AI Study Guide targets ahead of regex concept targets without duplicate topics. */
export function mergeConceptTargets(
  guideTargets: ConceptTarget[],
  regexTargets: ConceptTarget[],
  limit = 60,
): ConceptTarget[] {
  const merged: ConceptTarget[] = [];
  const seen = new Set<string>();
  for (const target of [...guideTargets, ...regexTargets]) {
    const key = normalizeTopicKey(target.term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(target);
    if (merged.length >= limit) break;
  }
  return merged;
}

function matchSegmentsForEntry(term: string, detail: string, locator: string, segments: ParsedSegment[], citationSegmentId?: string): string[] {
  if (citationSegmentId) {
    const citedSegment = segments.find((segment) => segment.id === citationSegmentId && segment.locator === locator);
    return citedSegment ? [citedSegment.id] : [];
  }
  const normalizedLocator = locator.trim().toLowerCase();
  const locatorMatches = normalizedLocator
    ? segments.filter((segment) => segment.locator.trim().toLowerCase() === normalizedLocator)
    : [];
  // A supplied locator is an explicit citation; do not substitute another page
  // merely because one generic medical token occurs there.
  if (normalizedLocator && !locatorMatches.length) return [];
  const queryTokens = normalizeTopicKey(`${term} ${detail}`)
    .split(' ')
    .filter((token) => token.length > 3);
  const tokenMatches = queryTokens.length
    ? (locatorMatches.length ? locatorMatches : segments).filter((segment) => {
      const hay = segment.text.toLowerCase();
      return queryTokens.some((token) => hay.includes(token));
    })
    : [];
  const ids = new Set<string>();
  for (const seg of [...locatorMatches, ...tokenMatches]) {
    ids.add(seg.id);
    if (ids.size >= 3) break;
  }
  return [...ids];
}

function normalizeTopicKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
