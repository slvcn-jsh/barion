import type { StudyCard, TestOption, TestQuestion } from '@/domain/types';

export const CLINICAL_CARD_TYPES = /clinical|contraindication|treatment|risk|diagnostic|mechanism|finding|safety/i;

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactAnswerFromExcerpt(excerpt: string, correctAnswer: string) {
  const words = correctAnswer.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return excerpt;
  const pattern = new RegExp(escapeRegex(correctAnswer.trim()), 'gi');
  return excerpt.replace(pattern, '[clinical target]');
}

export function buildLocalClinicalVignette({
  card,
  prompt,
  correctAnswer,
  distractorAnswers,
  hashSeed,
}: {
  card: StudyCard;
  prompt: string;
  correctAnswer: string;
  distractorAnswers: string[];
  hashSeed: number;
}): TestQuestion | null {
  if (!CLINICAL_CARD_TYPES.test(card.cardType)) return null;
  const evidenceText = card.evidence?.text?.trim();
  if (!evidenceText || evidenceText.length < 24) return null;

  const framedExcerpt = redactAnswerFromExcerpt(evidenceText, correctAnswer);
  const sourcePrefix = card.evidence?.sourceTitle
    ? `${card.evidence.sourceTitle} · ${card.evidence.locator}`
    : card.evidence?.locator || 'Saved source';
  const stem = `Case context (${sourcePrefix}): ${framedExcerpt}`;

  let options: TestOption[] = [];
  let correctOptionId: string | undefined;
  if (distractorAnswers.length >= 3) {
    const picked = distractorAnswers.slice(0, 3);
    const correctIndex = Math.abs(hashSeed) % 4;
    const labels = [...picked];
    labels.splice(correctIndex, 0, correctAnswer);
    options = labels.map((label, optionIndex) => ({
      id: `${card.id}-vig-${optionIndex}`,
      label,
    }));
    correctOptionId = options[correctIndex].id;
  }

  return {
    id: `question-${card.id}-vignette`,
    card,
    type: 'clinical-vignette',
    prompt,
    options,
    correctOptionId,
    correctAnswer,
    direction: 'front-to-back',
    vignette: {
      stem,
      evidenceQuote: evidenceText,
      locator: card.evidence?.locator || 'Source excerpt',
      sourceTitle: card.evidence?.sourceTitle,
      generationMode: 'local-grounded',
    },
  };
}
