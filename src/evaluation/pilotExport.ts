export const CLINICAL_REVIEW_PACKET_VERSION = '1.0.0';

export type ClinicalReviewCardInput = {
  cardId: string;
  deckId: string;
  deckTitle: string;
  cardType: string;
  prompt: string;
  answer: string;
  status: string;
  learningObjective: string;
  qualityScore: number | null;
  qualityNotes: string;
  evidenceText: string | null;
  supportScore: number | null;
  verificationStatus: string | null;
  locator: string | null;
  sectionPath: string | null;
  updatedAt: string;
};

export type ClinicalReviewTemplate = {
  clinicalAccuracy: 'accurate' | 'inaccurate' | 'ambiguous' | null;
  evidenceSupport: 'supported' | 'unsupported' | 'contradicted' | null;
  safetyHazard: boolean;
  reviewerNotes: string;
};

export type ClinicalReviewItem = {
  itemId: string;
  deckRef: string;
  cardType: string;
  prompt: string;
  answer: string;
  status: string;
  learningObjective: string;
  qualityScore: number | null;
  qualityNotes: string;
  evidence: {
    text: string;
    supportScore: number | null;
    verificationStatus: string | null;
    locator: string | null;
    sectionPath: string | null;
  } | null;
  reviewerTemplate: ClinicalReviewTemplate;
};

export type ClinicalReviewPacket = {
  schemaVersion: string;
  exportedAt: string;
  anonymizationPolicy: 'stripped-identifiers-and-opaque-refs';
  summary: {
    totalCards: number;
    verifiedEvidenceCount: number;
    needsReviewCount: number;
  };
  items: ClinicalReviewItem[];
};

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const RECORD_ID_RE = /\b(?:MRN|Patient\s*ID|DOB)\s*[:#-]?\s*[A-Za-z0-9/-]{3,}\b/gi;
const PATIENT_NAME_RE = /\bPatient\s*Name\s*:\s*[^\n,;]+/gi;
const PHONE_RE = /(?<!\d)(?:\+?\d{1,3}[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}(?!\d)/g;

/** Remove common personal and patient identifiers while keeping clinical metrics intact. */
export function stripPotentialIdentifiers(value: string): string {
  return value
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(RECORD_ID_RE, '[REDACTED_ID]')
    .replace(PATIENT_NAME_RE, 'Patient Name: [REDACTED_NAME]')
    .replace(PHONE_RE, '[REDACTED_PHONE]')
    .trim();
}

function isVerifiedStatus(status: string | null): boolean {
  if (!status) return false;
  const normalized = status.trim().toLowerCase();
  return normalized === 'verified' || normalized === 'supported' || normalized === 'entailed';
}

function padIndex(index: number, width: number): string {
  return String(index).padStart(width, '0');
}

/** Build an anonymized clinical adjudication packet with opaque item and deck references. */
export function buildClinicalReviewPacket(
  rows: ClinicalReviewCardInput[],
  exportedAt = new Date().toISOString(),
): ClinicalReviewPacket {
  const deckRefs = new Map<string, string>();
  let verifiedEvidenceCount = 0;
  let needsReviewCount = 0;

  const items: ClinicalReviewItem[] = rows.map((row, index) => {
    let deckRef = deckRefs.get(row.deckId);
    if (!deckRef) {
      deckRef = `deck-${padIndex(deckRefs.size + 1, 2)}`;
      deckRefs.set(row.deckId, deckRef);
    }

    if (isVerifiedStatus(row.verificationStatus)) {
      verifiedEvidenceCount += 1;
    }
    if (row.status === 'needs_review') {
      needsReviewCount += 1;
    }

    const cleanedEvidence = row.evidenceText ? stripPotentialIdentifiers(row.evidenceText) : '';
    return {
      itemId: `item-${padIndex(index + 1, 3)}`,
      deckRef,
      cardType: row.cardType,
      prompt: stripPotentialIdentifiers(row.prompt),
      answer: stripPotentialIdentifiers(row.answer),
      status: row.status,
      learningObjective: stripPotentialIdentifiers(row.learningObjective),
      qualityScore: row.qualityScore,
      qualityNotes: stripPotentialIdentifiers(row.qualityNotes),
      evidence: cleanedEvidence
        ? {
            text: cleanedEvidence,
            supportScore: row.supportScore,
            verificationStatus: row.verificationStatus,
            locator: row.locator ? stripPotentialIdentifiers(row.locator) : null,
            sectionPath: row.sectionPath ? stripPotentialIdentifiers(row.sectionPath) : null,
          }
        : null,
      reviewerTemplate: {
        clinicalAccuracy: null,
        evidenceSupport: null,
        safetyHazard: false,
        reviewerNotes: '',
      },
    };
  });

  return {
    schemaVersion: CLINICAL_REVIEW_PACKET_VERSION,
    exportedAt,
    anonymizationPolicy: 'stripped-identifiers-and-opaque-refs',
    summary: {
      totalCards: items.length,
      verifiedEvidenceCount,
      needsReviewCount,
    },
    items,
  };
}
