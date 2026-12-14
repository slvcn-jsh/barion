import os
from unittest.mock import patch

import pytest

from services.ai_gateway.config import GatewaySettings
from services.ai_gateway.errors import GatewayError
from services.ai_gateway.main import create_app
from services.ai_gateway import main as gateway_main
from services.ai_gateway.providers.factory import build_task_provider


class RecordingProvider:
    id = "gemini"
    instances = []

    def __init__(self, _api_key, model, timeout_seconds, **configuration):
        self.model = model
        self.timeout_seconds = timeout_seconds
        self.configuration = configuration
        self.closed = False
        self.close_calls = 0
        self.instances.append(self)

    async def close(self):
        self.closed = True
        self.close_calls += 1


def _settings(**changes):
    values = {
        "auth_mode": "static",
        "auth_token": "test-token",
        "supabase_issuer": None,
        "supabase_jwks_url": None,
        "jwt_audience": "authenticated",
        "max_access_token_lifetime_seconds": 3600,
        "allowed_origins": ("http://localhost:8081",),
        "generation_provider": "gemini",
        "generation_model": "card-model",
        "gemini_api_key": "provider-secret",
        "provider_timeout_seconds": 20,
        "provider_max_attempts": 3,
        "provider_retry_base_delay_seconds": 1,
        "provider_retry_max_delay_seconds": 16,
        "max_request_bytes": 300_000,
        "max_input_characters": 180_000,
        "fallback_generation_model": "card-fallback",
        "chat_model": "chat-model",
        "fallback_chat_model": "chat-fallback",
        "chat_provider_timeout_seconds": 9,
        "chat_provider_max_attempts": 2,
        "chat_provider_retry_base_delay_seconds": .25,
        "chat_provider_retry_max_delay_seconds": 2,
    }
    values.update(changes)
    return GatewaySettings(**values)


def test_gateway_builds_independent_provider_chains_from_task_policies(monkeypatch):
    RecordingProvider.instances = []
    monkeypatch.setattr(gateway_main, "GeminiGenerationProvider", RecordingProvider)

    app = create_app(_settings())

    assert app.state.orchestrator.provider.model == "card-model"
    assert app.state.orchestrator.chat_provider.model == "chat-model"
    assert [provider.model for provider in app.state.orchestrator.provider.providers] == [
        "card-model",
        "card-fallback",
    ]
    assert [provider.model for provider in app.state.orchestrator.chat_provider.providers] == [
        "chat-model",
        "chat-fallback",
    ]
    card_primary, card_fallback, chat_primary, chat_fallback = RecordingProvider.instances
    assert card_primary.configuration["temperature"] == .2
    assert card_primary.configuration["thinking_level"] == "medium"
    assert card_fallback.configuration["max_attempts"] == 1
    assert chat_primary.configuration["temperature"] == .7
    assert chat_primary.timeout_seconds == 9
    assert chat_primary.configuration["max_attempts"] == 2
    assert chat_fallback.configuration["max_attempts"] == 1


def test_health_reports_effective_logical_and_physical_task_policy(monkeypatch):
    RecordingProvider.instances = []
    monkeypatch.setattr(gateway_main, "GeminiGenerationProvider", RecordingProvider)
    app = create_app(_settings(generation_model="gemini-3.8-flash", chat_model="custom-chat-model"))

    from fastapi.testclient import TestClient

    payload = TestClient(app).get("/v1/health").json()["aiPolicy"]

    assert payload["cardGeneration"]["logicalModelId"] == "gemini-3.8-flash/base"
    assert payload["cardGeneration"]["model"] == "gemini-3.8-flash"
    assert payload["cardGeneration"]["promptVersion"] == "1.6.0"
    assert payload["bariChat"]["logicalModelId"] == "gemini:custom-chat-model"
    assert payload["bariChat"]["model"] == "custom-chat-model"
    assert payload["bariChat"]["maxAttempts"] == 2


def test_environment_parses_card_and_chat_policies_independently(monkeypatch):
    monkeypatch.setenv("PRIMARY_GENERATION_MODEL", "card-model")
    monkeypatch.setenv("FALLBACK_GENERATION_MODEL", "card-fallback")
    monkeypatch.setenv("BARION_AI_PROVIDER_TIMEOUT_SECONDS", "18")
    monkeypatch.setenv("BARION_AI_PROVIDER_MAX_ATTEMPTS", "2")
    monkeypatch.setenv("BARION_AI_PROVIDER_RETRY_BASE_DELAY_SECONDS", "1")
    monkeypatch.setenv("BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS", "4")
    monkeypatch.setenv("BARI_CHAT_MODEL", "chat-model")
    monkeypatch.setenv("BARI_CHAT_FALLBACK_MODEL", "chat-fallback")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_TIMEOUT_SECONDS", "9")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_MAX_ATTEMPTS", "3")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_RETRY_BASE_DELAY_SECONDS", ".25")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS", "2")

    configured = GatewaySettings.from_env()

    card_policy = configured.card_generation_policy
    chat_policy = configured.bari_chat_policy
    assert (card_policy.model_id, card_policy.fallback_model_id) == (
        "card-model",
        "card-fallback",
    )
    assert (card_policy.timeout_seconds, card_policy.max_attempts) == (18, 2)
    assert (chat_policy.model_id, chat_policy.fallback_model_id) == (
        "chat-model",
        "chat-fallback",
    )
    assert (chat_policy.timeout_seconds, chat_policy.max_attempts) == (9, 3)
    assert (chat_policy.retry_base_delay_seconds, chat_policy.retry_max_delay_seconds) == (
        .25,
        2,
    )


def test_chat_deadline_is_validated_independently(monkeypatch):
    monkeypatch.setenv("FALLBACK_GENERATION_MODEL", "")
    monkeypatch.setenv("BARION_AI_PROVIDER_TIMEOUT_SECONDS", "20")
    monkeypatch.setenv("BARION_AI_PROVIDER_MAX_ATTEMPTS", "3")
    monkeypatch.setenv("BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS", "16")
    monkeypatch.setenv("BARI_CHAT_MODEL", "chat-model")
    monkeypatch.setenv("BARI_CHAT_FALLBACK_MODEL", "chat-fallback")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_TIMEOUT_SECONDS", "30")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_MAX_ATTEMPTS", "3")
    monkeypatch.setenv("BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS", "20")

    with pytest.raises(GatewayError, match="Bari Chat provider.*120-second"):
        GatewaySettings.from_env()


def test_gateway_closes_each_owned_task_provider_once(monkeypatch):
    RecordingProvider.instances = []
    monkeypatch.setattr(gateway_main, "GeminiGenerationProvider", RecordingProvider)
    app = create_app(_settings())

    from fastapi.testclient import TestClient

    with TestClient(app) as client:
        assert client.get("/v1/health").status_code == 200

    assert len(RecordingProvider.instances) == 4
    assert all(provider.closed for provider in RecordingProvider.instances)
    assert all(provider.close_calls == 1 for provider in RecordingProvider.instances)


def _policy_environment(generation_fallbacks, chat_fallback, chat_secondary, *, timeout="25", retry_max="5"):
    values = {
        "BARION_AI_AUTH_MODE": "static",
        "BARION_AI_GATEWAY_AUTH_TOKEN": "synthetic-token",
        "PRIMARY_GENERATION_PROVIDER": "gemini",
        "PRIMARY_GENERATION_MODEL": "gemini-3.8-flash",
        "BARION_AI_PROVIDER_TIMEOUT_SECONDS": "20",
        "BARION_AI_PROVIDER_MAX_ATTEMPTS": "2",
        "BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS": "3",
        "BARI_CHAT_PROVIDER_TIMEOUT_SECONDS": timeout,
        "BARI_CHAT_PROVIDER_MAX_ATTEMPTS": "2",
        "BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS": retry_max,
    }
    if generation_fallbacks:
        values["FALLBACK_GENERATION_MODEL"] = "gemini-3.5-flash-lite"
        values["SECONDARY_FALLBACK_GENERATION_MODEL"] = "gemini-2.5-flash"
    for key, mode, explicit in (
        ("BARI_CHAT_FALLBACK_MODEL", chat_fallback, "explicit-fallback"),
        ("BARI_CHAT_SECONDARY_FALLBACK_MODEL", chat_secondary, "explicit-secondary"),
    ):
        if mode != "absent":
            values[key] = "   " if mode == "blank" else explicit
    expected = tuple(
        explicit if mode == "explicit" else inherited
        for mode, explicit, inherited in (
            (chat_fallback, "explicit-fallback", "gemini-3.5-flash-lite" if generation_fallbacks else None),
            (chat_secondary, "explicit-secondary", "gemini-2.5-flash" if generation_fallbacks else None),
        )
        if mode == "explicit" or inherited is not None
    )
    return values, expected


@pytest.mark.parametrize("generation_fallbacks", [False, True])
@pytest.mark.parametrize("chat_fallback", ["absent", "blank", "explicit"])
@pytest.mark.parametrize("chat_secondary", ["absent", "blank", "explicit"])
def test_environment_to_factory_resolves_identical_models_attempts_and_budgets(
    generation_fallbacks, chat_fallback, chat_secondary,
):
    environment, expected_fallbacks = _policy_environment(generation_fallbacks, chat_fallback, chat_secondary)
    with patch.dict(os.environ, environment, clear=True):
        settings = GatewaySettings.from_env()

    assert settings.bari_chat_policy.fallback_model_ids == expected_fallbacks
    for policy, expected_timeout, expected_retry_max in (
        (settings.card_generation_policy, 20, 3),
        (settings.bari_chat_policy, 25, 5),
    ):
        RecordingProvider.instances = []
        built = build_task_provider("synthetic-key", policy, provider_type=RecordingProvider)
        members = built.providers if policy.fallback_model_ids else [built]
        assert [member.model for member in members] == [policy.model_id, *policy.fallback_model_ids]
        assert [member.configuration["max_attempts"] for member in members] == [2] + [1] * len(policy.fallback_model_ids)
        assert all(member.timeout_seconds == expected_timeout for member in members)
        assert all(member.configuration["retry_max_delay_seconds"] == expected_retry_max for member in members)
        actual_seconds = sum(
            member.timeout_seconds * member.configuration["max_attempts"]
            + member.configuration["retry_max_delay_seconds"] * (member.configuration["max_attempts"] - 1)
            for member in members
        )
        assert actual_seconds <= 115
        if policy.task_id == settings.bari_chat_policy.task_id and len(expected_fallbacks) == 2:
            assert sum(member.configuration["max_attempts"] for member in members) == 4
            assert actual_seconds == 105


@pytest.mark.parametrize("generation_fallbacks", [False, True])
@pytest.mark.parametrize("chat_fallback", ["absent", "blank", "explicit"])
@pytest.mark.parametrize("chat_secondary", ["absent", "blank", "explicit"])
def test_environment_rejects_effective_148_second_chain_including_inherited_fallbacks(
    generation_fallbacks, chat_fallback, chat_secondary,
):
    environment, expected_fallbacks = _policy_environment(
        generation_fallbacks, chat_fallback, chat_secondary, timeout="35", retry_max="8",
    )
    with patch.dict(os.environ, environment, clear=True):
        if len(expected_fallbacks) == 2:
            with pytest.raises(GatewayError, match="Bari Chat provider.*115 seconds"):
                GatewaySettings.from_env()
        else:
            settings = GatewaySettings.from_env()
            assert settings.bari_chat_policy.fallback_model_ids == expected_fallbacks
            assert settings.bari_chat_policy.timeout_seconds * (2 + len(expected_fallbacks)) + 8 <= 115


def test_reproduced_blank_chat_fallback_rejects_148_seconds_and_accepts_105_seconds():
    environment, _ = _policy_environment(True, "blank", "explicit", timeout="35", retry_max="8")
    environment.pop("SECONDARY_FALLBACK_GENERATION_MODEL")
    environment.update({
        "BARION_AI_PROVIDER_TIMEOUT_SECONDS": "35",
        "BARION_AI_PROVIDER_RETRY_MAX_DELAY_SECONDS": "8",
        "BARI_CHAT_FALLBACK_MODEL": "",
        "BARI_CHAT_SECONDARY_FALLBACK_MODEL": "gemini-2.5-flash",
    })
    with patch.dict(os.environ, environment, clear=True):
        with pytest.raises(GatewayError, match="Bari Chat provider.*115 seconds"):
            GatewaySettings.from_env()

    environment.update({
        "BARI_CHAT_PROVIDER_TIMEOUT_SECONDS": "25",
        "BARI_CHAT_PROVIDER_RETRY_MAX_DELAY_SECONDS": "5",
    })
    with patch.dict(os.environ, environment, clear=True):
        settings = GatewaySettings.from_env()
    RecordingProvider.instances = []
    built = build_task_provider("synthetic-key", settings.bari_chat_policy, provider_type=RecordingProvider)
    assert [member.model for member in built.providers] == [
        "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-2.5-flash",
    ]
    assert [member.configuration["max_attempts"] for member in built.providers] == [2, 1, 1]
    assert sum(
        member.timeout_seconds * member.configuration["max_attempts"]
        + member.configuration["retry_max_delay_seconds"] * (member.configuration["max_attempts"] - 1)
        for member in built.providers
    ) == 105
