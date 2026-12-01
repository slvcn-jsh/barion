from __future__ import annotations

from dataclasses import replace

from fastapi.testclient import TestClient

from ..main import create_app
from ..models import ClinicalVignetteOutput, GeneratedVignette, ProviderUsage
from ..orchestration import GenerationOrchestrator
from ..providers.base import VignetteResult
from .test_gateway import FakeProvider, settings


class VignetteFakeProvider(FakeProvider):
    def __init__(self, output: ClinicalVignetteOutput) -> None:
        self._output = output

    async def generate_vignettes(self, request):
        return VignetteResult(
            request_id="prov-vig-1",
            output=self._output,
            usage=ProviderUsage(inputTokens=120, outputTokens=90),
            provider_id="fake",
            model_id="test-model",
        )


def _sample_request():
    return {
        "requestId": "vig-req-1",
        "difficulty": "standard",
        "cards": [
            {
                "cardId": "card-ace",
                "cardType": "contraindication",
                "prompt": "Why should ACE inhibitors be avoided during pregnancy?",
                "answer": "They can harm fetal renal development and are contraindicated in pregnancy.",
                "evidenceText": "ACE inhibitors and angiotensin receptor blockers are contraindicated in pregnancy because of fetal renal toxicity.",
                "locator": "Sample PDF - page 42",
                "sourceTitle": "Pharmacology Notes",
                "distractors": ["They cause benign cough", "They are safe in all trimesters"],
            }
        ],
    }


def test_clinical_vignettes_accepts_strictly_grounded_output_and_sets_headers():
    provider = VignetteFakeProvider(
        ClinicalVignetteOutput(
            vignettes=[
                GeneratedVignette(
                    cardId="card-ace",
                    vignetteStem="A pregnant patient presents for blood pressure management counseling regarding antihypertensive therapy.",
                    leadInQuestion="Why should ACE inhibitors be avoided in this patient?",
                    correctAnswer="They are contraindicated in pregnancy due to fetal renal toxicity.",
                    distractors=["Benign cough", "Mild hypokalemia"],
                    evidenceQuote="ACE inhibitors and angiotensin receptor blockers are contraindicated in pregnancy because of fetal renal toxicity.",
                    locator="wrong-locator-overridden",
                    rationale="Direct source warning against RAAS blockade in pregnancy due to fetal renal toxicity.",
                )
            ]
        )
    )
    client = TestClient(create_app(settings(), GenerationOrchestrator(provider)))
    response = client.post(
        "/v1/clinical-vignettes",
        headers={"Authorization": "Bearer test-token"},
        json=_sample_request(),
    )

    assert response.status_code == 200
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert payload["rejectedCardIds"] == []
    assert len(payload["vignettes"]) == 1
    assert payload["vignettes"][0]["locator"] == "Sample PDF - page 42"
    assert payload["vignettes"][0]["sourceTitle"] == "Pharmacology Notes"


def test_clinical_vignettes_rejects_hallucinated_numbers_and_fabricated_quotes():
    provider = VignetteFakeProvider(
        ClinicalVignetteOutput(
            vignettes=[
                GeneratedVignette(
                    cardId="card-ace",
                    vignetteStem="A 29-year-old patient with BP 165/95 presents for antihypertensive review.",
                    leadInQuestion="Which drug class must be avoided?",
                    correctAnswer="ACE inhibitors are contraindicated in pregnancy.",
                    distractors=[],
                    evidenceQuote="ACE inhibitors are contraindicated in pregnancy because of fetal renal toxicity.",
                    locator="Sample PDF - page 42",
                    rationale="Fetal renal toxicity risk.",
                )
            ]
        )
    )
    client = TestClient(create_app(settings(), GenerationOrchestrator(provider)))
    response = client.post(
        "/v1/clinical-vignettes",
        headers={"Authorization": "Bearer test-token"},
        json=_sample_request(),
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["vignettes"] == []
    assert payload["rejectedCardIds"] == ["card-ace"]


def test_clinical_vignettes_requires_auth_and_enforces_production_origin():
    prod_settings = replace(
        settings(),
        environment="production",
        allowed_origins=("https://barion.vercel.app",),
    )
    client = TestClient(create_app(prod_settings, GenerationOrchestrator(FakeProvider())))

    unauth = client.post("/v1/clinical-vignettes", json=_sample_request())
    assert unauth.status_code == 401

    forbidden = client.post(
        "/v1/clinical-vignettes",
        headers={"Authorization": "Bearer test-token", "Origin": "https://evil.example"},
        json=_sample_request(),
    )
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "origin_not_allowed"
