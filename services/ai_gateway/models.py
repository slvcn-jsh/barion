from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from services.source_span import BOUNDARY_CONVENTION, OFFSET_ENCODING, SOURCE_SPAN_VERSION
from services.card_evaluation.policy import POLICY_VERSION


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SourceSegment(StrictModel):
    segmentId: str = Field(min_length=1, max_length=200)
    locator: str = Field(min_length=1, max_length=300)
    sectionPath: str = Field(max_length=500)
    text: str = Field(min_length=1, max_length=16_000)


class CardGenerationRequest(StrictModel):
    requestId: str = Field(min_length=1, max_length=200)
    promptId: Literal["grounded-card-generation"]
    promptVersion: Literal["1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.4.0", "1.5.0", "1.6.0"]
    systemPrompt: str = Field(min_length=1, max_length=8_000)
    userPrompt: str = Field(min_length=1, max_length=200_000)
    minCandidates: int = Field(default=1, ge=1, le=100)
    maxCandidates: int = Field(ge=1, le=100)
    model: str = Field(min_length=1, max_length=200)

    def model_post_init(self, __context: object) -> None:
        if self.minCandidates > self.maxCandidates:
            raise ValueError("minCandidates must not exceed maxCandidates.")


class EvidenceSpan(StrictModel):
    version: Literal[SOURCE_SPAN_VERSION] = SOURCE_SPAN_VERSION
    offsetEncoding: Literal[OFFSET_ENCODING] = OFFSET_ENCODING
    boundaryConvention: Literal[BOUNDARY_CONVENTION] = BOUNDARY_CONVENTION
    status: Literal["exact", "normalized", "context-disambiguated", "ambiguous", "not-found", "invalid", "stale-source"]
    startOffset: int | None = Field(default=None, ge=0)
    endOffset: int | None = Field(default=None, ge=0)
    evidenceTextSha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    sourceTextSha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    matchCount: int = Field(ge=0)

    @model_validator(mode="after")
    def validate_boundaries(self) -> "EvidenceSpan":
        resolved = self.status in {"exact", "normalized", "context-disambiguated"}
        if resolved != (self.startOffset is not None and self.endOffset is not None):
            raise ValueError("Resolved evidence spans require both offsets; unresolved spans require neither.")
        if self.startOffset is not None and self.endOffset is not None and self.endOffset < self.startOffset:
            raise ValueError("endOffset must not precede startOffset.")
        return self


class CandidateEvaluation(StrictModel):
    contractVersion: Literal["1.0.0"] = "1.0.0"
    evaluationVersion: Literal["2.0.0"] = "2.0.0"
    policyVersion: Literal[POLICY_VERSION] = POLICY_VERSION
    sourceSpan: EvidenceSpan
    evidenceSpanVerified: bool
    sourceClaimSupported: Literal["not_evaluated", "supported", "unsupported", "contradicted", "uncertain"]
    citationStatus: Literal["exact", "sufficient", "partial", "wrong_segment", "missing", "overbroad", "uncertain", "stale"]
    medicalRisk: Literal["critical", "high", "moderate", "low", "none"]
    medicalVerificationStatus: Literal["verified", "likely_correct", "conflict", "incorrect", "outdated", "uncertain", "verification_not_required", "not_performed_offline", "authority_unavailable"]
    pedagogyStatus: Literal["not_evaluated", "acceptable", "review"]
    publicationDisposition: Literal["PUBLISH", "SANITIZE", "REVIEW", "REJECT"]
    reasonCodes: list[str]
    validationCodes: list[str] = Field(default_factory=list)
    claimResults: list["ClaimEvaluation"]
    originalCandidate: "OriginalCandidate"
    sanitization: "SanitizationResult | None" = None
    validatorVersion: str = Field(min_length=1, max_length=80)


class ClaimEvidence(StrictModel):
    segmentId: str
    locator: str
    text: str
    tier: Literal["citation", "segment", "document"]


class ClaimEvaluation(StrictModel):
    claimId: str
    field: Literal["question", "core_answer", "explanation", "study_note", "learning_objective"]
    claimText: str
    claimType: str
    removable: bool
    riskLevel: Literal["critical", "high", "moderate", "low"]
    requiresVerification: bool
    sourceSupport: Literal[
        "supported_by_citation", "supported_by_segment", "supported_elsewhere_in_source",
        "externally_supported_only", "unsupported", "contradicted", "uncertain",
    ]
    sourceFidelity: Literal[
        "fully_grounded", "partially_grounded", "unsupported", "contradicted_by_source",
        "source_not_found", "insufficient_evidence", "source_conflict", "uncertain",
    ]
    citationStatus: Literal["exact", "sufficient", "partial", "wrong_segment", "missing", "overbroad", "uncertain", "stale"]
    verificationStatus: Literal["verified", "likely_correct", "conflict", "incorrect", "outdated", "uncertain", "verification_not_required", "not_performed_offline", "authority_unavailable"]
    supportingEvidence: list[ClaimEvidence]
    contradictionEvidence: list[str]
    reasonCodes: list[str]


class OriginalCandidate(StrictModel):
    segmentId: str
    locator: str
    cardType: str
    question: str
    answer: str
    learningObjective: str
    evidenceText: str
    evidenceSpan: EvidenceSpan


class RemovedContent(StrictModel):
    field: Literal["explanation", "study_note"]
    text: str


class SanitizationResult(StrictModel):
    version: Literal["1.0.0"]
    initialDisposition: Literal["SANITIZE"]
    finalDisposition: Literal["PUBLISH", "REVIEW", "REJECT"]
    removedContent: list[RemovedContent]
    reason: str
    reevaluated: Literal[True]


class GeneratedCard(StrictModel):
    targetId: str | None = Field(default=None, min_length=1, max_length=200)
    frontStyle: Literal["term", "question"] | None = None
    segmentId: str = Field(min_length=1, max_length=200)
    cardType: str = Field(min_length=1, max_length=80)
    learningObjective: str = Field(min_length=3, max_length=300)
    question: str = Field(min_length=3, max_length=500)
    answer: str = Field(min_length=1, max_length=2_000)
    evidenceText: str = Field(min_length=1, max_length=4_000)
    evidenceSpan: EvidenceSpan | None = None
    evaluation: CandidateEvaluation | None = None


class GeneratedCardOutput(StrictModel):
    candidates: list[GeneratedCard]


class ProviderUsage(StrictModel):
    inputTokens: int | None = Field(default=None, ge=0)
    outputTokens: int | None = Field(default=None, ge=0)


class CardGenerationResponse(StrictModel):
    requestId: str
    providerRequestId: str | None = None
    provider: str
    model: str
    output: GeneratedCardOutput
    usage: ProviderUsage | None = None


class BariChatMessagePayload(StrictModel):
    role: Literal["user", "bari", "model", "assistant"]
    text: str = Field(min_length=1, max_length=8_000)


class BariChatRequest(StrictModel):
    requestId: str | None = Field(default=None, max_length=200)
    conversationId: str | None = Field(default=None, max_length=200)
    message: str = Field(min_length=1, max_length=8_000)
    mode: Literal["source-strict", "explain"] = "source-strict"
    sourceScope: dict[str, object] = Field(default_factory=dict)
    courseId: str | None = Field(default=None, max_length=200)
    deckId: str | None = Field(default=None, max_length=200)
    documentIds: list[str] = Field(default_factory=list, max_length=100)
    evidence: list[SourceSegment] = Field(default_factory=list, max_length=20)
    history: list[BariChatMessagePayload] = Field(default_factory=list, max_length=50)


class BariGeneration(StrictModel):
    provider: str | None = None
    model: str | None = None
    requestId: str
    providerRequestId: str | None = None


class BariChatResponse(StrictModel):
    message: str
    citations: list[dict[str, object]] = Field(default_factory=list)
    evidence: list[SourceSegment] = Field(default_factory=list)
    actions: list[dict[str, object]] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    generation: BariGeneration


class BariSourceQuote(StrictModel):
    segmentId: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=2_000)


class BariGroundedAnswer(StrictModel):
    quotes: list[BariSourceQuote] = Field(max_length=5)
    cannotAnswer: bool


class VignetteCardInput(StrictModel):
    cardId: str = Field(min_length=1, max_length=200)
    cardType: str = Field(min_length=1, max_length=80)
    prompt: str = Field(min_length=1, max_length=800)
    answer: str = Field(min_length=1, max_length=2_000)
    evidenceText: str = Field(min_length=10, max_length=6_000)
    locator: str = Field(min_length=1, max_length=300)
    sourceTitle: str | None = Field(default=None, max_length=300)
    distractors: list[str] = Field(default_factory=list, max_length=3)


class ClinicalVignetteRequest(StrictModel):
    requestId: str = Field(min_length=1, max_length=200)
    cards: list[VignetteCardInput] = Field(min_length=1, max_length=10)
    difficulty: Literal["foundation", "standard", "challenging"] = "standard"


class GeneratedVignette(StrictModel):
    cardId: str = Field(min_length=1, max_length=200)
    vignetteStem: str = Field(min_length=20, max_length=900)
    leadInQuestion: str = Field(min_length=10, max_length=300)
    correctAnswer: str = Field(min_length=1, max_length=500)
    distractors: list[str] = Field(default_factory=list, max_length=3)
    evidenceQuote: str = Field(min_length=10, max_length=2_000)
    locator: str = Field(min_length=1, max_length=300)
    sourceTitle: str | None = Field(default=None, max_length=300)
    rationale: str = Field(min_length=10, max_length=600)


class ClinicalVignetteOutput(StrictModel):
    vignettes: list[GeneratedVignette]


class ClinicalVignetteResponse(StrictModel):
    requestId: str
    providerRequestId: str | None = None
    provider: str
    model: str
    vignettes: list[GeneratedVignette]
    rejectedCardIds: list[str] = Field(default_factory=list)
    usage: ProviderUsage | None = None


class StudyGuideRequest(StrictModel):
    requestId: str = Field(min_length=1, max_length=200)
    sourceTitle: str = Field(min_length=1, max_length=300)
    segments: list[SourceSegment] = Field(min_length=1, max_length=40)


class StudyGuideCitation(StrictModel):
    segmentId: str = Field(min_length=1, max_length=200)
    evidenceText: str = Field(min_length=3, max_length=4_000)
    locator: str = Field(min_length=1, max_length=300)


class StudyGuideOutlineSection(StudyGuideCitation):
    id: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=200)
    bullets: list[str] = Field(min_length=1, max_length=8)
    emphasis: Literal["overview", "definition", "clinical", "treatment", "safety"]


class StudyGuideQuickReference(StudyGuideCitation):
    id: str = Field(min_length=1, max_length=80)
    term: str = Field(min_length=1, max_length=160)
    detail: str = Field(min_length=3, max_length=600)


class StudyGuideDiscussionQuestion(StudyGuideCitation):
    id: str = Field(min_length=1, max_length=80)
    prompt: str = Field(min_length=5, max_length=400)
    answer: str = Field(min_length=5, max_length=1_000)
    difficulty: Literal["Easy", "Medium", "Hard"]


class StudyGuideOutput(StrictModel):
    title: str = Field(min_length=1, max_length=240)
    overview: str = Field(min_length=10, max_length=1_500)
    outline: list[StudyGuideOutlineSection] = Field(min_length=1, max_length=20)
    quickReference: list[StudyGuideQuickReference] = Field(default_factory=list, max_length=40)
    discussionQuestions: list[StudyGuideDiscussionQuestion] = Field(default_factory=list, max_length=12)


class StudyGuideCitationIssue(StrictModel):
    collection: Literal["outline", "quickReference", "discussionQuestions"]
    index: int = Field(ge=0)
    reason: Literal["duplicate_id", "unknown_segment", "locator_mismatch", "unresolved_excerpt", "ambiguous_excerpt"]


class StudyGuideResponse(StrictModel):
    requestId: str
    providerRequestId: str | None = None
    provider: str
    model: str
    guide: StudyGuideOutput
    usage: ProviderUsage | None = None
    omittedItemCount: int = Field(default=0, ge=0, le=72)
    citationIssues: list[StudyGuideCitationIssue] = Field(default_factory=list, max_length=72)
