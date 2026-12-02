"""Stateless OCR helpers for slide images and opt-in scanned PDF pages."""
from __future__ import annotations

import os
import shutil
import subprocess

MAX_IMAGE_BYTES = 15 * 1024 * 1024
ALLOWED_IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/webp"})
ALLOWED_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})


class OcrUnavailableError(RuntimeError):
    """Raised when the host OS or container does not provide the tesseract OCR binary."""


def is_ocr_available() -> bool:
    return shutil.which("tesseract") is not None


def detect_image_format(content: bytes) -> str | None:
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if content.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "webp"
    return None


def _clean_ocr_env() -> dict[str, str]:
    allowed = {
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "TEMP",
        "TMP",
        "LANG",
        "LC_ALL",
        "TESSDATA_PREFIX",
    }
    return {key: value for key, value in os.environ.items() if key.upper() in allowed}


def run_tesseract_image(image_bytes: bytes, timeout_seconds: float = 20.0) -> str:
    binary = shutil.which("tesseract")
    if not binary:
        raise OcrUnavailableError("OCR engine is not available in this deployment.")
    try:
        completed = subprocess.run(
            [binary, "stdin", "stdout", "--psm", "6"],
            input=image_bytes,
            capture_output=True,
            timeout=timeout_seconds,
            env=_clean_ocr_env(),
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise TimeoutError("Image OCR timed out. Crop the slide or upload a smaller image.") from error
    if completed.returncode != 0:
        raise ValueError("The image could not be processed safely by OCR.")
    return completed.stdout.decode("utf-8", errors="replace").strip()


def extract_image_text(
    content: bytes,
    filename: str = "slide.png",
    *,
    timeout_seconds: float = 20.0,
    ocr_runner=None,
) -> dict[str, object]:
    if not content:
        raise ValueError("Uploaded image file is empty.")
    if len(content) > MAX_IMAGE_BYTES:
        raise OverflowError("This image is larger than 15 MB. Upload a smaller image.")
    if detect_image_format(content) is None:
        raise TypeError("Only readable PNG, JPEG, or WEBP slide images are accepted.")

    runner = ocr_runner or (lambda payload: run_tesseract_image(payload, timeout_seconds=timeout_seconds))
    extracted = str(runner(content) or "").strip()
    if not extracted:
        raise ValueError("No readable text was detected in this image.")

    return {
        "filename": filename,
        "pageCount": 1,
        "extractionMethod": "ocr",
        "pages": [{"locator": "Slide 1", "text": extracted}],
    }
