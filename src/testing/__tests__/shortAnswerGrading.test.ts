import { evaluateShortAnswer } from '@/testing/shortAnswerGrading';

describe('evaluateShortAnswer', () => {
  it('recognizes strong semantic overlap with morphological inflection differences', () => {
    const result = evaluateShortAnswer(
      'Blocks angiotensin converting enzymes to reduce aldosterone secretion',
      'Answer: Block angiotensin converting enzyme to lower aldosterone secretion',
    );

    expect(result.verdict).toBe('strong-match');
    expect(result.suggestedOutcome).toBe('knew-it');
    expect(result.conceptCoverage).toBeGreaterThanOrEqual(0.75);
    expect(result.qualifierAlerts).toEqual([]);
  });

  it('lists matched and missing key terms on partial recall', () => {
    const result = evaluateShortAnswer(
      'Causes bronchodilation and increased heart rate',
      'Vasoconstriction, increased heart rate, and bronchodilation via sympathetic activation',
    );

    expect(result.verdict).toBe('partial-match');
    expect(result.suggestedOutcome).toBe('partly');
    expect(result.matchedTerms.length).toBeGreaterThanOrEqual(3);
    expect(result.missingTerms.join(' ').toLowerCase()).toContain('vasoconstriction');
  });

  it('flags polarity mismatch when safety negation is omitted or inverted', () => {
    const result = evaluateShortAnswer(
      'Safe to use ACE inhibitors during pregnancy',
      'Avoid ACE inhibitors in pregnancy due to teratogenicity',
    );

    expect(result.verdict).toBe('polarity-mismatch');
    expect(result.suggestedOutcome).toBe('missed');
    expect(result.qualifierAlerts.some((alert) => /Polarity check/i.test(alert))).toBe(true);
  });

  it('flags missing numeric thresholds in reference answer', () => {
    const result = evaluateShortAnswer(
      'Systolic blood pressure goal under mmHg',
      'Target systolic blood pressure < 140 mmHg',
    );

    expect(result.qualifierAlerts.some((alert) => alert.includes('140'))).toBe(true);
  });

  it('returns missing-key-concepts for blank or unrelated responses', () => {
    const blank = evaluateShortAnswer('   ', 'Loop diuretics inhibit Na-K-2Cl cotransporter');
    const unrelated = evaluateShortAnswer('Unrelated random guess about bones', 'Loop diuretics inhibit Na-K-2Cl cotransporter');

    expect(blank.verdict).toBe('missing-key-concepts');
    expect(blank.suggestedOutcome).toBe('missed');
    expect(blank.conceptCoverage).toBe(0);
    expect(unrelated.verdict).toBe('missing-key-concepts');
    expect(unrelated.suggestedOutcome).toBe('missed');
  });
});
