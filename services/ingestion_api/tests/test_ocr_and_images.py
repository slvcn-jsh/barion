from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from services.ai_gateway.errors import GatewayError
from services.ingestion_api import ocr, service, worker

VALID_PNG_HEADER = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRfake-png-bytes"


def _auth_app(monkeypatch):
    monkeypatch.setenv("BARION_INGESTION_AUTH_MODE", "local")
    monkeypatch.setenv("BARION_ENV", "development")
    monkeypatch.setenv("BARION_INGESTION_RATE_LIMIT_REQUESTS", "10")
    monkeypatch.setenv("BARION_INGESTION_DAILY_REQUEST_LIMIT", "5")
    app = service.create_app()
    app.state.auth_mode = "supabase"

    class Authenticator:
        def authenticate(self, token):
            if token != "valid-session":
                raise GatewayError("authentication_error", "Invalid session.", 401)
            return SimpleNamespace(subject="ocr-user")

    app.state.authenticator = Authenticator()
    return app


def test_extract_image_requires_auth_validates_headers_and_returns_ocr_payload(monkeypatch):
    app = _auth_app(monkeypatch)
    client = TestClient(app, client=("192.0.2.5", 1234))

    unauth = client.post("/v1/extract-image", files={"file": ("slide.png", VALID_PNG_HEADER, "image/png")})
    assert unauth.status_code == 401
    assert unauth.headers["www-authenticate"] == "Bearer"

    bad_origin = client.post(
        "/v1/extract-image",
        headers={"Origin": "https://untrusted.example", "Authorization": "Bearer valid-session"},
        files={"file": ("slide.png", VALID_PNG_HEADER, "image/png")},
    )
    assert bad_origin.status_code == 403

    bad_magic = client.post(
        "/v1/extract-image",
        headers={"Authorization": "Bearer valid-session"},
        files={"file": ("fake.png", b"not-actually-a-png", "image/png")},
    )
    assert bad_magic.status_code == 415

    monkeypatch.setattr(ocr, "run_tesseract_image", lambda payload, timeout_seconds=20.0: "Beta-1 blockade decreases heart rate.")
    ok = client.post(
        "/v1/extract-image",
        headers={"Authorization": "Bearer valid-session", "X-Request-ID": "req-ocr-1"},
        files={"file": ("slide.png", VALID_PNG_HEADER, "image/png")},
    )
    assert ok.status_code == 200
    assert ok.headers["x-request-id"] == "req-ocr-1"
    assert int(ok.headers["x-ratelimit-remaining"]) >= 0
    assert ok.json() == {
        "filename": "slide.png",
        "pageCount": 1,
        "extractionMethod": "ocr",
        "pages": [{"locator": "Slide 1", "text": "Beta-1 blockade decreases heart rate."}],
    }


def test_extract_image_returns_503_when_tesseract_binary_missing(monkeypatch):
    app = _auth_app(monkeypatch)
    client = TestClient(app, client=("192.0.2.5", 1234))
    monkeypatch.setattr(ocr.shutil, "which", lambda _cmd: None)

    resp = client.post(
        "/v1/extract-image",
        headers={"Authorization": "Bearer valid-session"},
        files={"file": ("slide.png", VALID_PNG_HEADER, "image/png")},
    )
    assert resp.status_code == 503
    assert "OCR engine" in resp.json()["detail"]


def test_scanned_pdf_ocr_fallback_runs_only_when_opt_in_enabled(monkeypatch):
    class FakePixmap:
        def tobytes(self, _fmt):
            return VALID_PNG_HEADER

    class FakePage:
        def get_text(self, _mode, sort=False):
            return ""

        def get_pixmap(self, dpi=150):
            return FakePixmap()

    class FakeDoc:
        needs_pass = False
        page_count = 1

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def __iter__(self):
            return iter([FakePage()])

    monkeypatch.setattr(worker.pymupdf, "open", lambda stream=None, filetype=None: FakeDoc())
    monkeypatch.setattr(worker, "extract_page_structured_text", lambda _page: "")
    monkeypatch.setattr(worker, "is_ocr_available", lambda: True)
    monkeypatch.setattr(worker, "run_tesseract_image", lambda _bytes: "Scanned slide pharmacology text")

    monkeypatch.delenv("BARION_ENABLE_OCR", raising=False)
    without_opt_in = worker.extract(b"%PDF-1.4 fake")
    assert without_opt_in["status"] == 422

    monkeypatch.setenv("BARION_ENABLE_OCR", "1")
    with_opt_in = worker.extract(b"%PDF-1.4 fake")
    assert with_opt_in == {
        "pageCount": 1,
        "pages": [{"locator": "Page 1", "text": "Scanned slide pharmacology text", "extractionMethod": "ocr"}],
    }
