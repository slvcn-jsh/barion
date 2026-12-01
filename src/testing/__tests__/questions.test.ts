import type { StudyCard } from '@/domain/types';
import { createInitialFsrsCard } from '@/scheduler/fsrs';
import { buildTestQuestions } from '@/testing/questions';

function card(id: string, cardType: string, answer: string, prompt = `Prompt ${id}`): StudyCard {
  return {
    id,
    deckId: 'deck-1',
    deckTitle: 'Clinical set',
    prompt,
    answer: `Answer: ${answer}`,
    cardType,
    status: 'source_extracted',
    isStarred: false,
    dueAt: '2026-01-01T00:00:00.000Z',
    fsrsCardJson: createInitialFsrsCard(new Date('2026-01-01T00:00:00.000Z')),
  };
}

describe('buildTestQuestions', () => {
  it('falls back to written recall instead of mixing unrelated answer types', () => {
    const cards = [
      card('definition', 'definition', 'A chronic endocrine disorder'),
      card('mechanism', 'mechanism', 'Blocks the angiotensin converting enzyme'),
      card('finding', 'clinical-finding', 'Irregular menses and hirsutism'),
      card('safety', 'contraindication', 'Avoid during pregnancy'),
    ];

    const questions = buildTestQuestions(cards, 'adaptive', 'standard');

    expect(questions).toHaveLength(cards.length);
    expect(questions.every((question) => question.type === 'written-recall')).toBe(true);
    expect(questions.every((question) => question.options.length === 0)).toBe(true);
  });

  it('builds deterministic MCQs only from compatible answer families', () => {
    const cards = [
      card('one', 'clinical-finding', 'Painless cervical lymphadenopathy'),
      card('two', 'clinical-finding', 'Progressive exertional dyspnea'),
      card('three', 'clinical-finding', 'Sudden unilateral leg swelling'),
      card('four', 'clinical-finding', 'Persistent resting tremor'),
    ];

    const first = buildTestQuestions(cards, 'rapid-recall', 'standard');
    const second = buildTestQuestions(cards, 'rapid-recall', 'standard');

    expect(first).toEqual(second);
    expect(first.every((question) => question.type === 'multiple-choice')).toBe(true);
    for (const question of first) {
      expect(question.options).toHaveLength(4);
      expect(new Set(question.options.map((option) => option.label)).size).toBe(4);
      expect(question.options.find((option) => option.id === question.correctOptionId)?.label).toBe(
        question.correctAnswer,
      );
    }
  });

  it('increases production effort in challenging mode with written recall', () => {
    const cards = [
      card('one', 'clinical-finding', 'Painless cervical lymphadenopathy'),
      card('two', 'clinical-finding', 'Progressive exertional dyspnea'),
      card('three', 'clinical-finding', 'Sudden unilateral leg swelling'),
      card('four', 'clinical-finding', 'Persistent resting tremor'),
    ];

    const questions = buildTestQuestions(cards, 'rapid-recall', 'challenging');

    expect(questions[0].type).toBe('written-recall');
    expect(questions[1].type).toBe('multiple-choice');
    expect(questions[2].type).toBe('written-recall');
  });

  it('reverses only the existing card sides without inventing medical content', () => {
    const cards = [
      card('one', 'definition', 'A persistent elevation in arterial pressure', 'What is hypertension?'),
      card('two', 'definition', 'A sustained elevation in blood glucose', 'What is diabetes mellitus?'),
      card('three', 'definition', 'Inflammation of the pericardial sac', 'What is pericarditis?'),
      card('four', 'definition', 'Inflammation of the pancreatic tissue', 'What is pancreatitis?'),
    ];

    const questions = buildTestQuestions(cards, 'rapid-recall', 'standard', 'back-to-front');

    expect(questions[0].prompt).toBe('A persistent elevation in arterial pressure');
    expect(questions[0].correctAnswer).toBe('What is hypertension?');
    expect(questions.every((question) => question.direction === 'back-to-front')).toBe(true);
  });

  it('adds proposed-answer checks to clinical practice without replacing the source answer', () => {
    const cards = [
      card('one', 'clinical-finding', 'Painless cervical lymphadenopathy'),
      card('two', 'clinical-finding', 'Progressive exertional dyspnea'),
      card('three', 'clinical-finding', 'Sudden unilateral leg swelling'),
      card('four', 'clinical-finding', 'Persistent resting tremor'),
      card('five', 'clinical-finding', 'Severe headache with visual changes'),
      card('six', 'clinical-finding', 'Crushing substernal chest pain'),
    ];

    const questions = buildTestQuestions(cards, 'clinical', 'standard', 'front-to-back');
    const proposed = questions.find((question) => question.type === 'true-false');

    expect(proposed).toBeDefined();
    expect(proposed?.proposedAnswer).toBeTruthy();
    expect(proposed?.options.map((option) => option.label)).toEqual(['Correct', 'Not correct']);
    expect(cards.map((item) => item.answer.replace(/^Answer:\s*/, ''))).toContain(proposed?.correctAnswer);
    expect(proposed?.correctAnswer).not.toBe('Correct');
    expect(proposed?.correctAnswer).not.toBe('Not correct');
  });

  it('builds deterministic scrambled sequencing questions from arrow or numbered steps', () => {
    const cards = [
      card('seq-arrow', 'algorithm', 'Preoxygenation -> Induction -> Paralysis -> Intubation', 'RSI sequence?'),
      card('seq-num', 'algorithm', '1. Airway 2. Breathing 3. Circulation 4. Disability', 'Primary trauma survey?'),
    ];

    const questions = buildTestQuestions(cards, 'adaptive', 'standard', 'front-to-back');

    expect(questions.every((question) => question.type === 'sequencing')).toBe(true);
    for (const question of questions) {
      expect(question.correctSequenceIds).toHaveLength(4);
      expect(question.sequenceItems).toHaveLength(4);
      expect(question.sequenceItems?.map((item) => item.id)).not.toEqual(question.correctSequenceIds);
    }
  });

  it('builds deterministic matching questions from Term: Detail comparison cards', () => {
    const cards = [
      card(
        'match-1',
        'comparison',
        'Alpha-1: Vasoconstriction; Beta-1: Increased heart rate; Beta-2: Bronchodilation',
        'Adrenergic receptors?',
      ),
    ];

    const questions = buildTestQuestions(cards, 'adaptive', 'standard', 'front-to-back');

    expect(questions).toHaveLength(1);
    expect(questions[0].type).toBe('matching');
    expect(questions[0].matchingPairs?.map((pair) => pair.left)).toEqual(['Alpha-1', 'Beta-1', 'Beta-2']);
    expect(questions[0].matchingChoices).toHaveLength(3);
  });

  it('builds select-all questions using source list items and distinct compatible distractors', () => {
    const cards = [
      card('sa-1', 'clinical-finding', 'Fever, hypotension, tachycardia, warm skin', 'Early septic shock signs?'),
      card('sa-2', 'clinical-finding', 'Bradycardia, hypertension, widened pulse pressure', 'Cushing triad?'),
      card('sa-3', 'clinical-finding', 'JVD, muffled heart sounds, distant pulse', 'Cardiac tamponade findings?'),
    ];

    const questions = buildTestQuestions(cards, 'adaptive', 'standard', 'front-to-back');
    const selectAll = questions[0];

    expect(selectAll.type).toBe('select-all');
    expect(selectAll.correctOptionIds).toHaveLength(4);
    expect(selectAll.options.length).toBeGreaterThanOrEqual(6);
    const correctLabels = new Set(
      selectAll.options
        .filter((option) => selectAll.correctOptionIds?.includes(option.id))
        .map((option) => option.label),
    );
    expect(correctLabels).toEqual(new Set(['Fever', 'hypotension', 'tachycardia', 'warm skin']));
  });
});
