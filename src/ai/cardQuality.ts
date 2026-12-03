import type { GroundedCardCandidate } from '@/ai/types';

const SUPPORTED_CARD_TYPES = new Set([
  'clinical-finding',
  'treatment-reasoning',
  'diagnostic-reasoning',
  'mechanism',
  'contraindication',
  'definition',
  'risk-factor',
  'comparison',
  'classification',
  'algorithm-step',
  'cloze-recall',
]);

const STRUCTURED_ANSWER_LABELS = [
  /^\s*(?:\d+[.)]\s*)?(?:[-•*]\s*)?(?:\*{1,2})?\s*answer\s*(?:\*{1,2})?\s*[:\-]\s*/im,
  /^\s*(?:\d+[.)]\s*)?(?:[-•*]\s*)?(?:\*{1,2})?\s*why\s+it\s+matters\s*(?:\*{1,2})?\s*[:\-]\s*/im,
  /^\s*(?:\d+[.)]\s*)?(?:[-•*]\s*)?(?:\*{1,2})?\s*study\s+note\s*(?:\*{1,2})?\s*[:\-]\s*/im,
];
const VAGUE_QUESTION = /\bwhat does\s+(?:page\s+\w+|the (?:text|section|author|document|source))\b|\baccording to\s+(?:page\s+\w+|the (?:text|section|document|source))\b|\bwhat (?:is|are) (?:mentioned|discussed|covered|described|stated|noted|important to know|the main points?)\b/i;
const COMPOUND_QUESTION = /\?[^\n?]{3,}\?|\b(?:what|how|why)\b.{5,60}\b(?:and\s+(?:what|how|why|how is it|what are))\b/i;
const MECHANICAL_TRANSFORM = /\bwhat (?:may|might|can) occur when\b|\bwhat is the result when\b/i;
const GENERIC_STUB_QUESTION = /^\s*(?:tell me about|talk about|describe|overview of|notes on|summary of)\s+[a-z0-9\s-]{2,40}[?.!]?\s*$/i;
const METADATA_QUESTION = /\b(?:benchmark purpose|controlled benchmark|test material|references? used to fact-check|mini-check statements?|original educational material|pdf_input|margin shorthand|student shorthand)\b/i;
const URL_QUESTION = /^\s*https?:\/\/\S+\s*$|^\s*https?$/i;
const HEADING_ONLY_QUESTION = /^\s*(?:(?:\d+[\.\)]|[A-Z][\.\)])\s*[A-Z][a-z0-9\s-]{2,40}|(?:overview|introduction|background|summary|conclusion|conclusions|objectives|learning objectives|references|discussion|key points|takeaways|pathophysiology|epidemiology|etiology|diagnosis|management|treatment|clinical features|presentation|prognosis|complications|pharmacology|mechanism|mechanism of action|side effects|adverse effects|contraindications|indications|classification|notes))\s*$/i;
const BROKEN_GRAMMAR_QUESTION = /(?:\bdoes\s+[a-z0-9\s-]+\s+prove\s+that\s+[a-z0-9-]+\s*\?\s*$|\bwhy should\s+.+\s+is avoided\b|\bbe avoided\s+by choosing\s+not\s+be avoided\b)/i;

const ANSWER_LEAKAGE_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into',
  'is', 'it', 'of', 'on', 'or', 'that', 'the', 'these', 'they', 'this', 'those',
  'to', 'was', 'were', 'with',
]);

function isBareTermPrompt(draft: GroundedCardCandidate): boolean {
  if (draft.cardType === 'cloze-recall') return false;
  const trimmed = draft.question.trim();
  if (!trimmed || trimmed.includes('?') || trimmed.includes('{{')) return false;
  return trimmed.split(/\s+/).length <= 3;
}

function hasClozePromptFormat(draft: GroundedCardCandidate): boolean {
  return draft.cardType === 'cloze-recall' && /\{\{c\d+::[^}]+\}\}/.test(draft.question);
}

function normalizedWordList(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function extractCoreAnswerBody(answer: string): string {
  return answer
    .replace(/^\s*(?:\*{1,2})?answer(?:\*{1,2})?\s*[:\-]\s*/i, '')
    .split(/\n\s*(?:\*{1,2})?(?:why\s+it\s+matters|study\s+note)(?:\*{1,2})?\s*[:\-]/i)[0]
    .replace(/^(?:it|they|this|that|the|a|an)\s+/i, '')
    .trim();
}

function hasAnswerLeakage(draft: GroundedCardCandidate): boolean {
  if (draft.cardType === 'cloze-recall') return false;
  const coreWords = normalizedWordList(extractCoreAnswerBody(draft.answer));
  const coreSignificant = coreWords.filter(
    (word) => !ANSWER_LEAKAGE_STOPWORDS.has(word) && (word.length > 2 || /^\d+$/.test(word)),
  );
  if (coreSignificant.length < 2) return false;

  const questionWords = normalizedWordList(draft.question);
  if (!questionWords.length) return false;
  const corePhrase = coreWords.join(' ');
  const questionPhrase = questionWords.join(' ');
  if (corePhrase.length >= 8 && questionPhrase.includes(corePhrase)) {
    return true;
  }

  if (coreSignificant.length >= 3) {
    const questionSet = new Set(questionWords);
    const matched = coreSignificant.filter((word) => questionSet.has(word)).length;
    if (matched / coreSignificant.length >= 0.85) {
      return true;
    }
  }
  return false;
}

export function evaluateGatewayCardQuality(draft: GroundedCardCandidate): number {
  const structuredLabelCount = STRUCTURED_ANSWER_LABELS.filter((pattern) => pattern.test(draft.answer)).length;
  const hasCoreAnswerLabel = STRUCTURED_ANSWER_LABELS[0].test(draft.answer);
  const safelySanitized = draft.evaluation?.sanitization?.finalDisposition === 'PUBLISH';
  const safelyGroundedCore = draft.evaluation?.publicationDisposition === 'PUBLISH'
    && draft.evaluation.sourceClaimSupported === 'supported'
    && structuredLabelCount >= 1;
  let score = 0.52;

  if (draft.question.length >= 15 && draft.question.length <= 250) score += 0.08;
  if (draft.question.trim().endsWith('?') || hasClozePromptFormat(draft)) score += 0.03;
  if (structuredLabelCount === STRUCTURED_ANSWER_LABELS.length) {
    score += 0.18;
  } else if (safelySanitized || safelyGroundedCore) {
    score += 0.15;
  } else if (hasCoreAnswerLabel && draft.answer.trim().length >= 12) {
    score += 0.12;
  } else {
    score += structuredLabelCount * 0.03;
    score -= 0.10;
  }
  if (draft.answer.length >= 12 && draft.answer.length <= 800) score += 0.06;
  if (draft.evidenceText.length >= 25 && draft.evidenceText.length <= 650) score += 0.06;
  if (draft.learningObjective.length >= 10 && draft.learningObjective.length <= 200) score += 0.04;
  if (SUPPORTED_CARD_TYPES.has(draft.cardType)) score += 0.04;
  if (VAGUE_QUESTION.test(draft.question)) score -= 0.25;
  if (COMPOUND_QUESTION.test(draft.question)) score -= 0.20;
  if (MECHANICAL_TRANSFORM.test(draft.question)) score -= 0.20;
  if (GENERIC_STUB_QUESTION.test(draft.question)) score -= 0.22;
  if (isBareTermPrompt(draft)) score -= 0.22;
  if (hasAnswerLeakage(draft)) score -= 0.22;
  if (METADATA_QUESTION.test(draft.question) || METADATA_QUESTION.test(draft.answer)) return 0.20;
  if (URL_QUESTION.test(draft.question) || URL_QUESTION.test(draft.answer)) return 0.20;
  if (HEADING_ONLY_QUESTION.test(draft.question)) return 0.25;
  if (BROKEN_GRAMMAR_QUESTION.test(draft.question)) return 0.20;

  return Math.max(0.50, Math.min(0.98, Number(score.toFixed(2))));
}

export function describeGatewayCardQuality(draft: GroundedCardCandidate, score: number): string {
  const issues: string[] = [];
  if (VAGUE_QUESTION.test(draft.question)) issues.push('question depends on source wording');
  if (COMPOUND_QUESTION.test(draft.question)) issues.push('question is compound rather than atomic');
  if (MECHANICAL_TRANSFORM.test(draft.question)) issues.push('question is mechanically transformed from source text');
  if (GENERIC_STUB_QUESTION.test(draft.question)) issues.push('question is a generic non-specific stub');
  if (isBareTermPrompt(draft)) issues.push('question is a bare term rather than an active-recall prompt');
  if (hasAnswerLeakage(draft)) issues.push('question gives away the core answer');
  if (METADATA_QUESTION.test(draft.question) || METADATA_QUESTION.test(draft.answer)) issues.push('card contains source or benchmark metadata');
  if (URL_QUESTION.test(draft.question) || URL_QUESTION.test(draft.answer)) issues.push('card contains a bare URL');
  if (HEADING_ONLY_QUESTION.test(draft.question)) issues.push('question is merely a section heading');
  if (BROKEN_GRAMMAR_QUESTION.test(draft.question)) issues.push('question has broken or truncated grammar');
  const safelySanitized = draft.evaluation?.sanitization?.finalDisposition === 'PUBLISH';
  const safelyGroundedCore = draft.evaluation?.publicationDisposition === 'PUBLISH'
    && draft.evaluation.sourceClaimSupported === 'supported'
    && STRUCTURED_ANSWER_LABELS[0].test(draft.answer);
  if (!safelySanitized && !safelyGroundedCore && !STRUCTURED_ANSWER_LABELS.every((pattern) => pattern.test(draft.answer))) {
    issues.push('structured answer is incomplete');
  }
  if (!SUPPORTED_CARD_TYPES.has(draft.cardType)) issues.push('card type is unsupported');
  if (draft.evidenceText.length < 25) issues.push('evidence excerpt is too short');

  const reviewReason = issues.length ? issues.join('; ') : 'AI-generated content requires user review';
  const typeLabel = draft.cardType.replace(/-/g, ' ');
  return `Automated check score ${Math.round(score * 100)}% · AI active recall · ${typeLabel} · held before publishing: ${reviewReason}.`;
}

export function shouldAutoPublishCandidate(qualityScore: number, _isLocalExtractive: boolean, threshold: number): boolean {
  return qualityScore >= threshold;
}
