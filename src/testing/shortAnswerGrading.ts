import { learnerAnswer } from '@/cards/answerView';

export type ShortAnswerVerdict =
  | 'strong-match'
  | 'partial-match'
  | 'missing-key-concepts'
  | 'polarity-mismatch';

export type ShortAnswerSuggestedOutcome = 'knew-it' | 'partly' | 'missed';

export type ShortAnswerEvaluation = {
  verdict: ShortAnswerVerdict;
  suggestedOutcome: ShortAnswerSuggestedOutcome;
  conceptCoverage: number;
  matchedTerms: string[];
  missingTerms: string[];
  qualifierAlerts: string[];
  summary: string;
};

type ConceptEntry = {
  display: string;
  stem: string;
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'because', 'been', 'being',
  'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'due', 'during', 'each', 'for', 'from', 'had', 'has', 'have', 'having',
  'in', 'into', 'is', 'it', 'its', 'may', 'might', 'more', 'most', 'must',
  'of', 'on', 'or', 'other', 'our', 'out', 'over', 'should', 'so', 'some',
  'such', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'under', 'until', 'up', 'use',
  'used', 'using', 'usually', 'was', 'were', 'what', 'when', 'where',
  'which', 'while', 'who', 'will', 'with', 'would',
]);

const NEGATION_PATTERN = /\b(?:no|not|never|avoid|contraindicated|without|except|do\s+not|cannot|can't|shouldn't|mustn't)\b/gi;
const ONLY_QUALIFIER_PATTERN = /\bonly\b/i;
const NUMERIC_DETAIL_PATTERN = /(?:<=|>=|<|>)?\b\d+(?:\.\d+)?(?:\s*(?:%|mg|mcg|g|kg|ml|mmhg|bpm|meq|mmol|hr|hrs|hours?|days?|weeks?|months?|years?))?\b/gi;

function normalizeText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9.<>=%/-]+/g, ' ').trim();
}

function stemToken(token: string) {
  let clean = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (clean.length <= 4) return clean;
  if (clean.endsWith('ies') && clean.length > 5) {
    return `${clean.slice(0, -3)}y`;
  }
  if (/(?:ches|shes|sses|xes|zes)$/.test(clean) && clean.length > 6) {
    clean = clean.slice(0, -2);
  } else if (clean.endsWith('s') && !/(?:ss|us|is)$/.test(clean) && clean.length > 4) {
    clean = clean.slice(0, -1);
  }
  for (const suffix of ['ation', 'ition', 'ness', 'ment', 'able', 'ible', 'ing', 'ed', 'al', 'ic', 'ly']) {
    if (clean.endsWith(suffix) && clean.length - suffix.length >= 4) {
      clean = clean.slice(0, -suffix.length);
      break;
    }
  }
  return clean;
}

function extractConcepts(text: string): ConceptEntry[] {
  const seenStems = new Set<string>();
  const concepts: ConceptEntry[] = [];
  const rawTokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  for (const token of rawTokens) {
    if (token.length < 2 || STOPWORDS.has(token) || /^\d+$/.test(token)) continue;
    const stem = stemToken(token);
    if (!stem || seenStems.has(stem)) continue;
    seenStems.add(stem);
    concepts.push({ display: token, stem });
  }
  return concepts;
}

function extractNumericDetails(text: string): string[] {
  const matches = text.match(NUMERIC_DETAIL_PATTERN) ?? [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of matches) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase().replace(/\s+/g, '');
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

function extractNegations(text: string): string[] {
  return Array.from(new Set((text.match(NEGATION_PATTERN) ?? []).map((item) => item.toLowerCase())));
}

export function evaluateShortAnswer(response: string, referenceAnswer: string): ShortAnswerEvaluation {
  const reference = learnerAnswer(referenceAnswer).trim();
  const cleanResponse = response.trim();
  const normalizedResponse = normalizeText(cleanResponse);
  const normalizedReference = normalizeText(reference);

  if (!cleanResponse) {
    const refConcepts = extractConcepts(reference);
    return {
      verdict: 'missing-key-concepts',
      suggestedOutcome: 'missed',
      conceptCoverage: 0,
      matchedTerms: [],
      missingTerms: refConcepts.map((entry) => entry.display).slice(0, 6),
      qualifierAlerts: ['Write a short recall response before comparing concepts.'],
      summary: 'No written response to compare yet.',
    };
  }

  const refConcepts = extractConcepts(reference);
  const respConcepts = extractConcepts(cleanResponse);
  const respStems = new Set(respConcepts.map((entry) => entry.stem));

  const matchedTerms: string[] = [];
  const missingTerms: string[] = [];

  for (const entry of refConcepts) {
    if (respStems.has(entry.stem)) {
      matchedTerms.push(entry.display);
    } else {
      missingTerms.push(entry.display);
    }
  }

  const conceptCoverage = refConcepts.length
    ? Number((matchedTerms.length / refConcepts.length).toFixed(2))
    : normalizedResponse === normalizedReference
      ? 1
      : 0;

  const qualifierAlerts: string[] = [];
  const refNegations = extractNegations(reference);
  const respNegations = extractNegations(cleanResponse);
  let polarityMismatch = false;

  if (refNegations.length > 0 && respNegations.length === 0) {
    polarityMismatch = true;
    qualifierAlerts.push(`Polarity check: reference includes "${refNegations.join(' / ')}", which is missing from your recall.`);
  } else if (refNegations.length === 0 && respNegations.length > 0) {
    polarityMismatch = true;
    qualifierAlerts.push(`Polarity check: your recall includes "${respNegations.join(' / ')}", which is not in the source card.`);
  }

  if (ONLY_QUALIFIER_PATTERN.test(reference) && !ONLY_QUALIFIER_PATTERN.test(cleanResponse)) {
    qualifierAlerts.push('Qualifier check: reference specifies "only". Confirm boundary conditions.');
  }

  const refNumbers = extractNumericDetails(reference);
  const normalizedNoSpaceResp = cleanResponse.toLowerCase().replace(/\s+/g, '');
  for (const detail of refNumbers) {
    const detailKey = detail.toLowerCase().replace(/\s+/g, '');
    const numericCore = detailKey.replace(/[^0-9.]/g, '');
    const hasExactUnitMatch = normalizedNoSpaceResp.includes(detailKey);
    const hasBareNumber = numericCore ? new RegExp(`\\b${numericCore.replace('.', '\\.')}\\b`).test(cleanResponse) : false;
    if (!hasExactUnitMatch && !hasBareNumber) {
      qualifierAlerts.push(`Check numeric detail: "${detail}".`);
    } else if (!hasExactUnitMatch && detailKey !== numericCore) {
      qualifierAlerts.push(`Confirm unit or threshold for "${detail}".`);
    }
  }

  let verdict: ShortAnswerVerdict;
  let suggestedOutcome: ShortAnswerSuggestedOutcome;
  if (polarityMismatch) {
    verdict = 'polarity-mismatch';
    suggestedOutcome = 'missed';
  } else if (conceptCoverage >= 0.75 && qualifierAlerts.length === 0) {
    verdict = 'strong-match';
    suggestedOutcome = 'knew-it';
  } else if (conceptCoverage >= 0.4) {
    verdict = 'partial-match';
    suggestedOutcome = 'partly';
  } else {
    verdict = 'missing-key-concepts';
    suggestedOutcome = 'missed';
  }

  const pct = Math.round(conceptCoverage * 100);
  const summary =
    verdict === 'polarity-mismatch'
      ? `Safety or negation mismatch detected (${pct}% concept overlap).`
      : verdict === 'strong-match'
        ? `Strong concept overlap (${pct}%) with qualifiers intact.`
        : verdict === 'partial-match'
          ? `Partial concept overlap (${pct}%). Check missing terms before rating.`
          : `Low concept overlap (${pct}%). Review the reference answer carefully.`;

  return {
    verdict,
    suggestedOutcome,
    conceptCoverage,
    matchedTerms: matchedTerms.slice(0, 8),
    missingTerms: missingTerms.slice(0, 8),
    qualifierAlerts,
    summary,
  };
}
