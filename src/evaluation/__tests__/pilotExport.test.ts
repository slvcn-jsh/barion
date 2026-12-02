import {
  buildClinicalReviewPacket,
  CLINICAL_REVIEW_PACKET_VERSION,
  stripPotentialIdentifiers,
} from '@/evaluation/pilotExport';

describe('stripPotentialIdentifiers', () => {
  it('redacts emails, MRN/DOB IDs, patient names, and phone numbers while preserving clinical numbers', () => {
    const input = [
      'Patient Name: Juan Dela Cruz, MRN: 88412-B, DOB: 1988-04-12',
      'Contact dr.santos@hospital.example or (555) 234-5678.',
      'BP 120/80 mmHg, HbA1c 6.5%, Metformin 500 mg BID.',
    ].join(' ');

    const cleaned = stripPotentialIdentifiers(input);
    expect(cleaned).not.toContain('Juan Dela Cruz');
    expect(cleaned).not.toContain('88412-B');
    expect(cleaned).not.toContain('1988-04-12');
    expect(cleaned).not.toContain('dr.santos@hospital.example');
    expect(cleaned).not.toContain('(555) 234-5678');
    expect(cleaned).toContain('[REDACTED_NAME]');
    expect(cleaned).toContain('[REDACTED_ID]');
    expect(cleaned).toContain('[REDACTED_EMAIL]');
    expect(cleaned).toContain('[REDACTED_PHONE]');
    expect(cleaned).toContain('BP 120/80 mmHg, HbA1c 6.5%, Metformin 500 mg BID.');
  });
});

describe('buildClinicalReviewPacket', () => {
  it('strips raw card and deck identifiers, computes counts, and includes blank adjudication templates', () => {
    const packet = buildClinicalReviewPacket(
      [
        {
          cardId: 'card-secret-1',
          deckId: 'deck-secret-pharma',
          deckTitle: 'Ward 4 Clerkship Private Notes',
          cardType: 'basic',
          prompt: 'First-line oral agent for T2DM? (Email preceptor@med.example)',
          answer: 'Metformin',
          status: 'active',
          learningObjective: 'Identify first-line T2DM therapy',
          qualityScore: 0.94,
          qualityNotes: 'Accurate and concise',
          evidenceText: 'Metformin remains initial pharmacotherapy unless contraindicated.',
          supportScore: 0.96,
          verificationStatus: 'verified',
          locator: 'Page 4',
          sectionPath: 'Diabetes > Management',
          updatedAt: '2026-12-02T06:00:00.000Z',
        },
        {
          cardId: 'card-secret-2',
          deckId: 'deck-secret-pharma',
          deckTitle: 'Ward 4 Clerkship Private Notes',
          cardType: 'cloze',
          prompt: 'Contraindication check for MRN-99123: {{c1::eGFR < 30}}',
          answer: 'eGFR < 30',
          status: 'needs_review',
          learningObjective: 'Check renal cutoff',
          qualityScore: 0.72,
          qualityNotes: 'Needs reviewer check',
          evidenceText: null,
          supportScore: null,
          verificationStatus: null,
          locator: null,
          sectionPath: null,
          updatedAt: '2026-12-02T05:00:00.000Z',
        },
      ],
      '2026-12-02T06:30:00.000Z',
    );

    const serialized = JSON.stringify(packet);
    expect(packet.schemaVersion).toBe(CLINICAL_REVIEW_PACKET_VERSION);
    expect(packet.anonymizationPolicy).toBe('stripped-identifiers-and-opaque-refs');
    expect(packet.summary).toEqual({
      totalCards: 2,
      verifiedEvidenceCount: 1,
      needsReviewCount: 1,
    });
    expect(serialized).not.toContain('card-secret-1');
    expect(serialized).not.toContain('deck-secret-pharma');
    expect(serialized).not.toContain('Ward 4 Clerkship Private Notes');
    expect(serialized).not.toContain('preceptor@med.example');
    expect(packet.items[0].itemId).toBe('item-001');
    expect(packet.items[0].deckRef).toBe('deck-01');
    expect(packet.items[1].deckRef).toBe('deck-01');
    expect(packet.items[0].reviewerTemplate).toEqual({
      clinicalAccuracy: null,
      evidenceSupport: null,
      safetyHazard: false,
      reviewerNotes: '',
    });
  });
});
