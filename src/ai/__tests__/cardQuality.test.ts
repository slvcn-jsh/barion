import {
  describeGatewayCardQuality,
  evaluateGatewayCardQuality,
  shouldAutoPublishCandidate,
} from '@/ai/cardQuality';
import type { GroundedCardCandidate } from '@/ai/types';

const strongCard: GroundedCardCandidate = {
  segmentId: 'segment-1',
  locator: 'Page 4',
  cardType: 'mechanism',
  learningObjective: 'Explain how metformin changes hepatic glucose handling.',
  question: 'How does metformin affect hepatic glucose production?',
  answer: [
    'Answer: It reduces hepatic glucose production.',
    'Why it matters: This action improves glucose handling.',
    'Study note: Link metformin with reduced hepatic glucose output.',
  ].join('\n'),
  evidenceText: 'Metformin reduces hepatic glucose production and improves insulin sensitivity.',
};

describe('gateway card quality', () => {
  it('rewards complete active-recall cards and clamps scores to the upper bound', () => {
    expect(evaluateGatewayCardQuality(strongCard)).toBe(0.98);
    expect(describeGatewayCardQuality(strongCard, 0.98)).toContain('Automated check score 98%');
    expect(describeGatewayCardQuality(strongCard, 0.98)).not.toContain('% quality');
  });

  it('penalizes vague source-dependent questions below the publishing threshold', () => {
    const vagueCard = { ...strongCard, question: 'What does the text say about metformin?' };

    expect(evaluateGatewayCardQuality(vagueCard)).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(vagueCard, evaluateGatewayCardQuality(vagueCard)))
      .toContain('question depends on source wording');
  });

  it('penalizes multi-part compound kitchen-sink questions for violating atomicity', () => {
    const compoundCard = {
      ...strongCard,
      question: 'What is lithium toxicity, what causes it, and how is it treated?',
    };
    const score = evaluateGatewayCardQuality(compoundCard);
    expect(score).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(compoundCard, score))
      .toContain('question is compound rather than atomic');
  });

  it('penalizes mechanically transformed questions that copy sentence structures', () => {
    const mechanicalCard = {
      ...strongCard,
      question: 'What may occur when serum levels become elevated?',
    };
    const score = evaluateGatewayCardQuality(mechanicalCard);
    expect(score).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(mechanicalCard, score))
      .toContain('question is mechanically transformed from source text');
  });

  it('penalizes answers missing required structure and reports the reason', () => {
    const unstructuredCard = { ...strongCard, answer: 'It reduces hepatic glucose production.' };
    const score = evaluateGatewayCardQuality(unstructuredCard);

    expect(score).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(unstructuredCard, score)).toContain('structured answer is incomplete');
  });

  it('does not punish a publishable card after unsupported optional sections were sanitized', () => {
    const sanitizedCard: GroundedCardCandidate = {
      ...strongCard,
      answer: 'Answer: It reduces hepatic glucose production.',
      evaluation: {
        sanitization: { finalDisposition: 'PUBLISH' },
      } as NonNullable<GroundedCardCandidate['evaluation']>,
    };

    expect(evaluateGatewayCardQuality(sanitizedCard)).toBeGreaterThanOrEqual(0.82);
    expect(describeGatewayCardQuality(sanitizedCard, evaluateGatewayCardQuality(sanitizedCard)))
      .not.toContain('structured answer is incomplete');
  });

  it('keeps every score within the documented bounds', () => {
    const minimalCard: GroundedCardCandidate = {
      segmentId: 's',
      locator: 'p',
      cardType: '',
      learningObjective: '',
      question: 'What does page 1 say?',
      answer: 'x',
      evidenceText: 'x',
    };

    expect(evaluateGatewayCardQuality(minimalCard)).toBe(0.50);
    expect(evaluateGatewayCardQuality(strongCard)).toBeLessThanOrEqual(0.98);
  });

  it('allows any evaluated threshold-passing candidate into publication', () => {
    expect(shouldAutoPublishCandidate(0.82, true, 0.82)).toBe(true);
    expect(shouldAutoPublishCandidate(0.81, true, 0.82)).toBe(false);
    expect(shouldAutoPublishCandidate(0.98, false, 0.82)).toBe(true);
  });

  it('penalizes vague filler questions and bare section heading fronts', () => {
    const filler = { ...strongCard, question: 'What is mentioned about metformin?' };
    const fillerScore = evaluateGatewayCardQuality(filler);
    expect(fillerScore).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(filler, fillerScore)).toContain('question depends on source wording');

    const bareHeading = { ...strongCard, question: 'Pathophysiology' };
    const headingScore = evaluateGatewayCardQuality(bareHeading);
    expect(headingScore).toBe(0.25);
    expect(describeGatewayCardQuality(bareHeading, headingScore)).toContain('merely a section heading');
  });

  it('accepts cloze-recall card type cleanly', () => {
    const clozeCandidate: GroundedCardCandidate = {
      segmentId: 'seg-cloze-1',
      locator: 'Renal · Page 4',
      cardType: 'cloze-recall',
      learningObjective: 'Recall loop diuretic inhibition site in the nephron.',
      question: 'Loop diuretics act on the {{c1::NKCC2}} cotransporter in the thick ascending limb.',
      answer: 'Answer: NKCC2\nWhy it matters: Blocking NKCC2 reduces NaCl reabsorption and relieves fluid overload.\nStudy note: Acts in the thick ascending limb of the loop of Henle.',
      evidenceText: 'Loop diuretics inhibit the NKCC2 cotransporter in the thick ascending limb of the loop of Henle.',
    };

    const score = evaluateGatewayCardQuality(clozeCandidate);
    expect(score).toBeGreaterThanOrEqual(0.82);
    expect(describeGatewayCardQuality(clozeCandidate, score)).not.toContain('card type is unsupported');
  });

  it('rewards crisp short Quizlet answers and longer grounded evidence spans', () => {
    const crispCard: GroundedCardCandidate = {
      segmentId: 'seg-crisp-1',
      locator: 'Toxicology · Page 2',
      cardType: 'treatment-reasoning',
      learningObjective: 'Identify the specific antidote for acute opioid overdose.',
      question: 'Which medication is the competitive antagonist used to reverse acute opioid overdose?',
      answer: 'Answer: Naloxone.',
      evidenceText: `${'Naloxone is a competitive opioid receptor antagonist used to reverse respiratory depression in acute opioid overdose. '.repeat(5).trim()}`.slice(0, 640),
    };

    const score = evaluateGatewayCardQuality(crispCard);
    expect(score).toBeGreaterThanOrEqual(0.82);
  });

  it('penalizes self-answering questions that give away the core answer verbatim', () => {
    const leakyCard: GroundedCardCandidate = {
      ...strongCard,
      question: 'Why does metformin cause lactic acidosis in severe renal failure?',
      answer: 'Answer: Metformin causes lactic acidosis in severe renal failure.\nWhy it matters: Accumulation impairs lactate clearance.\nStudy note: Check eGFR before starting metformin.',
      evidenceText: 'Metformin causes lactic acidosis in severe renal failure because reduced renal clearance leads to drug accumulation.',
    };

    const score = evaluateGatewayCardQuality(leakyCard);
    expect(score).toBeLessThan(0.82);
    expect(describeGatewayCardQuality(leakyCard, score)).toContain('question gives away the core answer');
  });
});
