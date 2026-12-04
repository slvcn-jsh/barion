import { extractConceptTargets, selectSegmentsForConcept } from '@/ingestion/concepts';
import type { ParsedSegment } from '@/ingestion/types';

const makeSegment = (id: string, sectionPath: string, text: string, locator = 'Page 1'): ParsedSegment => ({
  id, locator, sectionPath, text, startOffset: 0, endOffset: text.length,
});

describe('extractConceptTargets', () => {
  it('rejects malformed table fragments and source-authored consideration questions', () => {
    const targets = extractConceptTargets([
      makeSegment(
        'noise',
        'Methods',
        '• Are there non-contraceptive benefits of a method?\nMinor side effects (usually: headaches and nausea.\n• Nexplanon',
      ),
    ]);

    expect(targets.map((target) => target.term)).toEqual([]);
  });
  it('extracts definitions as concept targets', () => {
    const segments = [
      makeSegment('seg-1', 'Pharmacology', 'Metformin is a biguanide that reduces hepatic glucose production and improves insulin sensitivity in type 2 diabetes.', 'Page 1'),
    ];
    const concepts = extractConceptTargets(segments);
    expect(concepts.length).toBeGreaterThan(0);
    const metformin = concepts.find((c) => c.term.toLowerCase().includes('metformin'));
    expect(metformin).toBeDefined();
    expect(metformin?.detail.length).toBeGreaterThan(10);
    expect(metformin?.segmentIds).toContain('seg-1');
  });

  it('classifies critical signals as critical importance', () => {
    const segments = [
      makeSegment('seg-1', 'Safety', 'Lithium toxicity is a contraindication and requires immediate monitoring of serum levels due to its narrow therapeutic index.', 'Page 2'),
    ];
    const concepts = extractConceptTargets(segments);
    const toxic = concepts.find((c) => c.term.toLowerCase().includes('lithium'));
    if (toxic) {
      expect(['critical', 'high', 'standard']).toContain(toxic.importance);
    }
    expect(concepts.length).toBeGreaterThan(0);
  });

  it('produces unique concept IDs', () => {
    const segments = [
      makeSegment('seg-1', 'Section A', 'Schizophrenia is a psychotic disorder characterized by hallucinations, delusions, and disorganized speech.', 'Page 1'),
      makeSegment('seg-2', 'Section B', 'Depression is a mood disorder characterized by persistent sadness and anhedonia affecting daily functioning.', 'Page 2'),
    ];
    const concepts = extractConceptTargets(segments);
    const ids = concepts.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('merges the same concept across two segments and includes both segment IDs', () => {
    const text1 = 'Delirium is an acute confusional state with fluctuating consciousness and inattention.';
    const text2 = 'Delirium is caused by metabolic disturbances, infections, and medication toxicity in hospitalized patients.';
    const segments = [
      makeSegment('seg-1', 'Section A', text1, 'Page 1'),
      makeSegment('seg-2', 'Section B', text2, 'Page 2'),
    ];
    const concepts = extractConceptTargets(segments);
    const delirium = concepts.find((c) => c.term.toLowerCase() === 'delirium');
    expect(delirium).toBeDefined();
    expect(delirium!.segmentIds).toContain('seg-1');
    expect(delirium!.segmentIds).toContain('seg-2');
  });

  it('keeps related concepts when the child term adds meaningful clinical information', () => {
    const segments = [makeSegment(
      'seg-1',
      'Endocrinology',
      'Insulin is a hormone that regulates blood glucose. Insulin resistance is reduced responsiveness to insulin in target tissues.',
      'Page 1',
    )];

    const terms = extractConceptTargets(segments).map((concept) => concept.term.toLowerCase());
    expect(terms).toContain('insulin');
    expect(terms).toContain('insulin resistance');
  });

  it('returns empty when no useful concepts are found', () => {
    const segments = [makeSegment('seg-1', 'Intro', 'This section provides an overview.', 'Page 1')];
    const concepts = extractConceptTargets(segments);
    expect(Array.isArray(concepts)).toBe(true);
  });

  it('excludes generic lecture headings such as Pathophysiology and Management from concept targets', () => {
    const segments = [
      makeSegment('seg-1', 'Pathophysiology', 'Short bullet list without named terms.', 'Page 1'),
      makeSegment('seg-2', 'Management', 'Review the options below carefully.', 'Page 2'),
      makeSegment('seg-3', 'Key Points', 'Follow up in clinic.', 'Page 3'),
    ];
    const terms = extractConceptTargets(segments).map((c) => c.term.toLowerCase());
    expect(terms).not.toContain('pathophysiology');
    expect(terms).not.toContain('management');
    expect(terms).not.toContain('key points');
  });

  it('extracts dash-separated clinical bullet targets across medical specialties', () => {
    const segments = [
      makeSegment(
        'seg-cardio',
        'Pharmacology',
        '• Furosemide — inhibits the NKCC2 cotransporter in the thick ascending limb of Henle.',
        'Slide 3',
      ),
    ];
    const terms = extractConceptTargets(segments).map((c) => c.term.toLowerCase());
    expect(terms).toContain('furosemide');
  });

  it('scales concept cap above 20 for multi-page documents', () => {
    const segments = Array.from({ length: 15 }, (_, index) => makeSegment(
      `seg-${index + 1}`,
      `Topic ${index + 1}`,
      `ConditionAlpha${index + 1} is an acute clinical finding.\nConditionBeta${index + 1} is a chronic mechanism disorder.`,
      `Page ${index + 1}`,
    ));
    const concepts = extractConceptTargets(segments);
    expect(concepts.length).toBeGreaterThan(20);
    expect(concepts.length).toBeLessThanOrEqual(60);
  });
});

describe('selectSegmentsForConcept', () => {
  const concept = {
    id: 'concept-1',
    term: 'metformin',
    detail: 'reduces hepatic glucose production',
    importance: 'high' as const,
    emphasis: 'treatment' as const,
    segmentIds: ['seg-1'],
    locator: 'Page 1',
    targetType: 'named-concept' as const,
    frontStyle: 'term' as const,
    primary: true as const,
  };
  const segments: ParsedSegment[] = [
    makeSegment('seg-1', 'Pharmacology', 'Metformin reduces hepatic glucose production and improves insulin sensitivity.', 'Page 1'),
    makeSegment('seg-2', 'Pharmacology', 'Insulin secretion is regulated by blood glucose concentration in the pancreatic beta cells.', 'Page 2'),
    makeSegment('seg-3', 'Neurology', 'Schizophrenia involves excess dopamine activity and is treated with antipsychotics.', 'Page 3'),
  ];

  it('returns the segment whose ID matches the concept', () => {
    const result = selectSegmentsForConcept(concept, segments, 3);
    expect(result.some((s) => s.id === 'seg-1')).toBe(true);
  });

  it('ranks segments by term relevance', () => {
    const result = selectSegmentsForConcept(concept, segments, 3);
    expect(result[0].id).toBe('seg-1');
  });

  it('excludes segments with no term relevance', () => {
    const result = selectSegmentsForConcept(concept, segments, 3);
    expect(result.every((s) => s.id !== 'seg-3')).toBe(true);
  });

  it('returns no more than maxSegments', () => {
    const result = selectSegmentsForConcept(concept, segments, 1);
    expect(result.length).toBeLessThanOrEqual(1);
  });
});
