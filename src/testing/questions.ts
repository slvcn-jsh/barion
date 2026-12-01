import { learnerAnswer } from '@/cards/answerView';
import type { StudyCard, StudyDifficulty, TestDirection, TestFormat, TestOption, TestQuestion } from '@/domain/types';
import { buildLocalClinicalVignette } from '@/testing/vignettes';

const CLINICAL_TYPES = /clinical|contraindication|treatment|risk|diagnostic|mechanism/i;
const LIST_PATTERN = /[,;]|\band\b/i;
const NUMBER_PATTERN = /\b\d+(?:\.\d+)?\s*(?:%|mg|mcg|g|ml|mmhg|bpm|days?|weeks?|months?|years?)?\b/i;
const NEGATION_PATTERN = /\b(?:no|not|never|avoid|contraindicated|without)\b/i;

type AnswerShape = 'number' | 'list' | 'phrase' | 'sentence';

type AnswerCandidate = {
  answer: string;
  card: StudyCard;
  shape: AnswerShape;
};

export function buildTestQuestions(
  cards: StudyCard[],
  format: TestFormat,
  difficulty: StudyDifficulty,
  direction: TestDirection = 'front-to-back',
): TestQuestion[] {
  const ordered = [...cards].sort((left, right) => {
    if (format === 'adaptive') return (right.weakScore ?? 0) - (left.weakScore ?? 0);
    if (format === 'clinical') {
      return Number(CLINICAL_TYPES.test(right.cardType)) - Number(CLINICAL_TYPES.test(left.cardType));
    }
    return 0;
  });
  return ordered.map((card, index) => {
    const reverse = shouldReverse(direction, card, index);
    const correctAnswer = reverse ? card.prompt.trim() : directAnswer(card.answer);
    const prompt = reverse ? directAnswer(card.answer) : card.prompt;
    const correct: AnswerCandidate = { answer: correctAnswer, card, shape: answerShape(correctAnswer) };
    const answerPool = uniqueCandidates(
      ordered.map((candidateCard) => {
        const answer = reverse ? candidateCard.prompt.trim() : directAnswer(candidateCard.answer);
        return { answer, card: candidateCard, shape: answerShape(answer) };
      }),
    );
    const compatiblePool = answerPool.filter((candidate) => isCompatibleDistractor(correct, candidate));
    const distractors = deterministicPick(compatiblePool, 3, hash(`${card.id}:${index}`));
    const challengingWrittenTurn = difficulty === 'challenging' && index % 2 === 0;
    if (!reverse && !challengingWrittenTurn) {
      const sequencing = maybeSequencingQuestion(card, prompt, correctAnswer);
      if (sequencing) return sequencing;

      const matching = maybeMatchingQuestion(card, prompt, correctAnswer);
      if (matching) return matching;

      const selectAll = maybeSelectAllQuestion(card, prompt, correctAnswer, compatiblePool);
      if (selectAll) return selectAll;

      if (format === 'clinical' && index % 3 !== 1) {
        const vignette = buildLocalClinicalVignette({
          card,
          prompt,
          correctAnswer,
          distractorAnswers: distractors.map((candidate) => candidate.answer),
          hashSeed: hash(card.id),
        });
        if (vignette) return vignette;
      }
    }

    const trueFalse = maybeTrueFalseQuestion(card, prompt, correctAnswer, reverse, format, difficulty, index, compatiblePool);
    if (trueFalse) return trueFalse;

    // Recognition is only useful when every option is the same kind of answer.
    // Otherwise Barion uses written recall instead of producing a misleading medical MCQ.
    if (distractors.length < 3 || challengingWrittenTurn) {
      return writtenQuestion(card, prompt, correctAnswer, reverse);
    }

    const correctIndex = hash(card.id) % 4;
    const labels = distractors.map((candidate) => candidate.answer);
    labels.splice(correctIndex, 0, correctAnswer);
    const options = labels.map((label, optionIndex) => ({ id: `${card.id}-${optionIndex}`, label }));

    return {
      id: `question-${card.id}`,
      card,
      type: 'multiple-choice',
      prompt,
      options,
      correctOptionId: options[correctIndex].id,
      correctAnswer,
      direction: reverse ? 'back-to-front' : 'front-to-back',
    };
  });
}

function maybeTrueFalseQuestion(
  card: StudyCard,
  prompt: string,
  correctAnswer: string,
  reverse: boolean,
  format: TestFormat,
  difficulty: StudyDifficulty,
  index: number,
  compatiblePool: AnswerCandidate[],
): TestQuestion | null {
  if (format !== 'clinical' || difficulty === 'challenging' || reverse) return null;
  if (!CLINICAL_TYPES.test(card.cardType) || index % 3 !== 1) return null;

  const falseCandidate = deterministicPick(compatiblePool, 1, hash(`${card.id}:${index}:true-false`))[0];
  const useCorrectProposal = !falseCandidate || hash(`${card.id}:truth`) % 2 === 0;
  const proposedAnswer = useCorrectProposal ? correctAnswer : falseCandidate.answer;
  const correctOptionId = useCorrectProposal ? `${card.id}-tf-correct` : `${card.id}-tf-not-correct`;

  return {
    id: `question-${card.id}-true-false`,
    card,
    type: 'true-false',
    prompt,
    proposedAnswer,
    options: [
      { id: `${card.id}-tf-correct`, label: 'Correct' },
      { id: `${card.id}-tf-not-correct`, label: 'Not correct' },
    ],
    correctOptionId,
    correctAnswer,
    direction: 'front-to-back',
  };
}

function maybeSequencingQuestion(card: StudyCard, prompt: string, correctAnswer: string): TestQuestion | null {
  let rawSteps: string[] = [];
  if (/(?:->|→|=>)/.test(correctAnswer)) {
    rawSteps = correctAnswer
      .split(/\s*(?:->|→|=>)\s*/)
      .map((part) => part.replace(/^\d+[.)]\s*/, '').trim())
      .filter(Boolean);
  } else if (/^\s*1[.)]\s+/.test(correctAnswer)) {
    rawSteps = [...correctAnswer.trim().matchAll(/(?:^|\s)\d+[.)]\s+(.+?)(?=(?:\s+\d+[.)]\s)|$)/gs)]
      .map((match) => match[1].replace(/[;\s]+$/, '').trim())
      .filter(Boolean);
  }

  if (rawSteps.length < 3 || rawSteps.length > 5) return null;
  if (!hasUniqueNormalizedValues(rawSteps)) return null;

  const orderedOptions: TestOption[] = rawSteps.map((label, stepIndex) => ({
    id: `${card.id}-step-${stepIndex}`,
    label,
  }));
  const correctSequenceIds = orderedOptions.map((option) => option.id);
  const sequenceItems = ensureNonIdentityOrder(
    deterministicShuffle(orderedOptions, hash(`${card.id}:sequence`)),
    correctSequenceIds,
  );

  return {
    id: `question-${card.id}-sequencing`,
    card,
    type: 'sequencing',
    prompt,
    options: [],
    sequenceItems,
    correctSequenceIds,
    correctAnswer,
    direction: 'front-to-back',
  };
}

function maybeMatchingQuestion(card: StudyCard, prompt: string, correctAnswer: string): TestQuestion | null {
  const segments = correctAnswer
    .split(/\s*[;\n]+\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);
  if (segments.length < 3 || segments.length > 4) return null;

  const parsed: { left: string; right: string }[] = [];
  for (const segment of segments) {
    const match = segment.match(/^(.+?)\s*(?::|—|\s-\s)\s*(.+)$/);
    if (!match) return null;
    const left = match[1].replace(/^[-•*\s]+/, '').trim();
    const right = match[2].replace(/[.\s]+$/, '').trim();
    const leftWords = wordCount(left);
    if (!left || !right || leftWords < 1 || leftWords > 6) return null;
    parsed.push({ left, right });
  }

  if (!hasUniqueNormalizedValues(parsed.map((pair) => pair.left))) return null;
  if (!hasUniqueNormalizedValues(parsed.map((pair) => pair.right))) return null;

  const matchingPairs = parsed.map((pair, pairIndex) => ({
    id: `${card.id}-pair-${pairIndex}`,
    left: pair.left,
    right: pair.right,
  }));
  const orderedChoices: TestOption[] = parsed.map((pair, pairIndex) => ({
    id: `${card.id}-choice-${pairIndex}`,
    label: pair.right,
  }));
  const matchingChoices = ensureNonIdentityOrder(
    deterministicShuffle(orderedChoices, hash(`${card.id}:match`)),
    orderedChoices.map((choice) => choice.id),
  );

  return {
    id: `question-${card.id}-matching`,
    card,
    type: 'matching',
    prompt,
    options: [],
    matchingPairs,
    matchingChoices,
    correctAnswer,
    direction: 'front-to-back',
  };
}

function maybeSelectAllQuestion(
  card: StudyCard,
  prompt: string,
  correctAnswer: string,
  compatiblePool: AnswerCandidate[],
): TestQuestion | null {
  if (/(?:->|→|=>|:)/.test(correctAnswer)) return null;
  const items = extractListItems(correctAnswer);
  if (items.length < 3 || items.length > 5) return null;
  if (!hasUniqueNormalizedValues(items)) return null;
  if (items.some((item) => wordCount(item) < 1 || wordCount(item) > 7 || NEGATION_PATTERN.test(item))) return null;

  const distractorPool: string[] = [];
  const seenDistractors = new Set<string>();
  const normalizedCardType = normalizeCardType(card.cardType);

  for (const candidate of compatiblePool) {
    if (normalizeCardType(candidate.card.cardType) !== normalizedCardType) continue;
    if (/(?:->|→|=>|:)/.test(candidate.answer)) continue;
    const candidateItems = extractListItems(candidate.answer);
    const pieces = candidateItems.length >= 2 ? candidateItems : [candidate.answer.trim()];
    for (const piece of pieces) {
      const clean = piece.replace(/^[-•*\s]+|[.\s]+$/g, '').trim();
      const key = normalize(clean);
      if (!key || seenDistractors.has(key)) continue;
      if (wordCount(clean) < 1 || wordCount(clean) > 7 || NEGATION_PATTERN.test(clean)) continue;
      if (items.some((correctItem) => normalize(correctItem) === key || tokenSimilarity(correctItem, clean) >= 0.65)) {
        continue;
      }
      seenDistractors.add(key);
      distractorPool.push(clean);
    }
  }

  if (distractorPool.length < 2) return null;

  const distractors = deterministicShuffle(distractorPool, hash(`${card.id}:sa-distractors`)).slice(0, 3);
  const correctOptions: TestOption[] = items.map((label, itemIndex) => ({
    id: `${card.id}-sa-correct-${itemIndex}`,
    label,
  }));
  const distractorOptions: TestOption[] = distractors.map((label, itemIndex) => ({
    id: `${card.id}-sa-distractor-${itemIndex}`,
    label,
  }));
  const options = deterministicShuffle([...correctOptions, ...distractorOptions], hash(`${card.id}:sa-options`));

  return {
    id: `question-${card.id}-select-all`,
    card,
    type: 'select-all',
    prompt,
    options,
    correctOptionIds: correctOptions.map((option) => option.id),
    correctAnswer,
    direction: 'front-to-back',
  };
}

function extractListItems(value: string): string[] {
  const parts = value
    .split(/\s*(?:;|,(?!\s*\d)|\n[-•*]?\s*)\s*/)
    .map((part) => part.replace(/^[-•*\s]+|[.\s]+$/g, '').replace(/^(?:and|or)\s+/i, '').trim())
    .filter(Boolean);
  return parts;
}

function hasUniqueNormalizedValues(values: string[]) {
  const normalized = values.map((item) => normalize(item)).filter(Boolean);
  return normalized.length === values.length && new Set(normalized).size === values.length;
}

function deterministicShuffle<T>(values: T[], seed: number): T[] {
  if (values.length <= 1) return [...values];
  const remaining = [...values];
  const result: T[] = [];
  let cursor = seed;
  while (remaining.length) {
    cursor = (cursor * 1664525 + 1013904223) >>> 0;
    result.push(remaining.splice(cursor % remaining.length, 1)[0]);
  }
  return result;
}

function ensureNonIdentityOrder(items: TestOption[], orderedIds: string[]): TestOption[] {
  if (items.length <= 1) return items;
  const sameOrder = items.every((item, idx) => item.id === orderedIds[idx]);
  if (!sameOrder) return items;
  return [...items.slice(1), items[0]];
}

function writtenQuestion(card: StudyCard, prompt: string, correctAnswer: string, reverse: boolean): TestQuestion {
  return {
    id: `question-${card.id}-${reverse ? 'reverse' : 'forward'}`,
    card,
    type: 'written-recall',
    prompt,
    options: [],
    correctAnswer,
    direction: reverse ? 'back-to-front' : 'front-to-back',
  };
}

function shouldReverse(direction: TestDirection, card: StudyCard, index: number) {
  if (direction === 'back-to-front') return true;
  if (direction === 'front-to-back') return false;
  const suitable = /definition|term|classification|anatomy|cloze/i.test(card.cardType)
    || (wordCount(card.prompt) <= 12 && wordCount(directAnswer(card.answer)) <= 14);
  return suitable && (hash(`${card.id}:${index}:direction`) % 2 === 1);
}

function isCompatibleDistractor(correct: AnswerCandidate, candidate: AnswerCandidate) {
  if (candidate.card.id === correct.card.id) return false;
  if (normalize(candidate.answer) === normalize(correct.answer)) return false;
  if (normalizeCardType(candidate.card.cardType) !== normalizeCardType(correct.card.cardType)) return false;
  if (candidate.shape !== correct.shape) return false;
  if (NEGATION_PATTERN.test(candidate.answer) !== NEGATION_PATTERN.test(correct.answer)) return false;

  const correctWords = wordCount(correct.answer);
  const candidateWords = wordCount(candidate.answer);
  const lengthRatio = Math.max(correctWords, candidateWords) / Math.max(1, Math.min(correctWords, candidateWords));
  if (lengthRatio > 2.25) return false;

  // Near-duplicate options can both appear correct, so they are never safe distractors.
  return tokenSimilarity(correct.answer, candidate.answer) < 0.72;
}

function answerShape(answer: string): AnswerShape {
  if (NUMBER_PATTERN.test(answer)) return 'number';
  if (LIST_PATTERN.test(answer)) return 'list';
  const words = wordCount(answer);
  if (words <= 8 && !/[.!?]$/.test(answer)) return 'phrase';
  return 'sentence';
}

function normalizeCardType(value: string) {
  const normalized = normalize(value);
  if (/clinical finding|sign|symptom/.test(normalized)) return 'clinical-finding';
  if (/contraindication|safety|adverse/.test(normalized)) return 'safety';
  if (/diagnostic|diagnosis/.test(normalized)) return 'diagnostic';
  if (/treatment|management|therapy/.test(normalized)) return 'treatment';
  if (/mechanism|action/.test(normalized)) return 'mechanism';
  if (/risk/.test(normalized)) return 'risk-factor';
  if (/definition/.test(normalized)) return 'definition';
  if (/classification/.test(normalized)) return 'classification';
  if (/comparison/.test(normalized)) return 'comparison';
  if (/algorithm/.test(normalized)) return 'algorithm';
  if (/cloze/.test(normalized)) return 'cloze';
  return normalized;
}

function directAnswer(answer: string) {
  return learnerAnswer(answer);
}

function deterministicPick(values: AnswerCandidate[], count: number, seed: number) {
  if (values.length <= count) return values;
  const result: AnswerCandidate[] = [];
  let cursor = seed;
  const remaining = [...values];
  while (result.length < count && remaining.length) {
    cursor = (cursor * 1664525 + 1013904223) >>> 0;
    result.push(remaining.splice(cursor % remaining.length, 1)[0]);
  }
  return result;
}

function uniqueCandidates(values: AnswerCandidate[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = normalize(value.answer);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function tokenSimilarity(left: string, right: string) {
  const leftTokens = new Set(normalize(left).split(' ').filter((token) => token.length > 2));
  const rightTokens = new Set(normalize(right).split(' ').filter((token) => token.length > 2));
  if (!leftTokens.size || !rightTokens.size) return 0;
  let overlap = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) overlap += 1;
  return overlap / Math.min(leftTokens.size, rightTokens.size);
}

function wordCount(value: string) {
  return normalize(value).split(' ').filter(Boolean).length;
}

function normalize(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function hash(value: string) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}
