import type { StudyCard } from '@/domain/types';
import { createInitialFsrsCard } from '@/scheduler/fsrs';
import { buildLocalClinicalVignette } from '@/testing/vignettes';
import { buildTestQuestions } from '@/testing/questions';

function clinicalCard(overrides: Partial<StudyCard> = {}): StudyCard {
  return {
    id: 'card-ace',
    deckId: 'deck-pharm',
    deckTitle: 'Cardiovascular pharm',
    prompt: 'Why should ACE inhibitors be avoided in pregnancy?',
    answer: 'Contraindicated in pregnancy due to fetal renal toxicity.',
    cardType: 'contraindication',
    status: 'source_extracted',
    isStarred: false,
    dueAt: '2026-04-01T00:00:00.000Z',
    fsrsCardJson: createInitialFsrsCard(new Date('2026-04-01T00:00:00.000Z')),
    evidence: {
      sourceTitle: 'Pharmacology Notes',
      locator: 'Sample PDF - page 42',
      text: 'ACE inhibitors and angiotensin receptor blockers are contraindicated in pregnancy due to fetal renal toxicity.',
      supportScore: 0.96,
      verificationStatus: 'verified',
    },
    ...overrides,
  };
}

describe('buildLocalClinicalVignette', () => {
  it('builds a source-grounded vignette with target answer redaction and MCQ distractors', () => {
    const card = clinicalCard();
    const result = buildLocalClinicalVignette({
      card,
      prompt: card.prompt,
      correctAnswer: card.answer,
      distractorAnswers: [
        'Safe to continue without monitoring',
        'Causes isolated mild dry cough only',
        'Increases vitamin D absorption rapidly',
      ],
      hashSeed: 7,
    });

    expect(result).not.toBeNull();
    expect(result?.type).toBe('clinical-vignette');
    expect(result?.vignette?.generationMode).toBe('local-grounded');
    expect(result?.vignette?.locator).toBe('Sample PDF - page 42');
    expect(result?.vignette?.stem).toContain('[clinical target]');
    expect(result?.options).toHaveLength(4);
    expect(result?.options.find((opt) => opt.id === result?.correctOptionId)?.label).toBe(card.answer);
  });

  it('returns null when evidence text is missing or card type is non-clinical', () => {
    expect(buildLocalClinicalVignette({
      card: clinicalCard({ evidence: undefined }),
      prompt: 'Prompt',
      correctAnswer: 'Answer text here',
      distractorAnswers: [],
      hashSeed: 1,
    })).toBeNull();

    expect(buildLocalClinicalVignette({
      card: clinicalCard({ cardType: 'definition' }),
      prompt: 'Prompt',
      correctAnswer: 'Answer text here',
      distractorAnswers: [],
      hashSeed: 1,
    })).toBeNull();
  });

  it('integrates local clinical vignettes into buildTestQuestions clinical format', () => {
    const cards = [
      clinicalCard({ id: 'c1' }),
      clinicalCard({ id: 'c2', prompt: 'Mechanism of metformin?', answer: 'Decreases hepatic gluconeogenesis.' }),
      clinicalCard({ id: 'c3', prompt: 'Risk with loop diuretics?', answer: 'Hypokalemia and ototoxicity.' }),
      clinicalCard({ id: 'c4', prompt: 'Beta blocker effect?', answer: 'Decreases heart rate and contractility.' }),
    ];

    const questions = buildTestQuestions(cards, 'clinical', 'standard', 'front-to-back');
    expect(questions[0].type).toBe('clinical-vignette');
    expect(questions[1].type).not.toBe('clinical-vignette');
    expect(questions[2].type).toBe('clinical-vignette');
  });
});
