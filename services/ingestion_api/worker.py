"""One PDF extraction per process. Stdin/stdout avoid durable source retention."""
from __future__ import annotations

import json
import os
import sys

import pymupdf

from .layout import extract_page_structured_text
from .ocr import is_ocr_available, run_tesseract_image

MAX_PDF_BYTES = 30 * 1024 * 1024
MAX_PDF_PAGES = 160
MAX_EXTRACTED_CHARACTERS = 2_000_000


def extract(content: bytes) -> dict[str, object]:
    if len(content) > MAX_PDF_BYTES:
        return {"status": 413, "error": "This PDF is larger than 30 MB."}
    try:
        with pymupdf.open(stream=content, filetype="pdf") as document:
            if document.needs_pass:
                return {"status": 422, "error": "This PDF is password protected. Remove the password and try again."}
            if document.page_count > MAX_PDF_PAGES:
                return {"status": 413, "error": f"Import a chapter of {MAX_PDF_PAGES} pages or fewer."}
            pages: list[dict[str, str]] = []
            characters = 0
            enable_ocr = os.getenv("BARION_ENABLE_OCR", "").strip() == "1" and is_ocr_available()
            for number, page in enumerate(document, 1):
                text = extract_page_structured_text(page).strip() or page.get_text("text", sort=True).strip()
                method = "text"
                if not text and enable_ocr:
                    try:
                        pixmap = page.get_pixmap(dpi=150)
                        text = run_tesseract_image(pixmap.tobytes("png")).strip()
                        if text:
                            method = "ocr"
                    except Exception:
                        text = ""
                characters += len(text)
                if characters > MAX_EXTRACTED_CHARACTERS:
                    return {"status": 413, "error": "Extracted text is too large. Import smaller chapters."}
                if text:
                    entry: dict[str, str] = {"locator": f"Page {number}", "text": text}
                    if method == "ocr":
                        entry["extractionMethod"] = "ocr"
                    pages.append(entry)
            if not pages:
                return {"status": 422, "error": "No selectable text was found. This appears to be a scanned PDF and needs OCR."}
            return {"pageCount": document.page_count, "pages": pages}
    except (RuntimeError, ValueError, TypeError):
        return {"status": 422, "error": "The PDF is damaged or is not a readable PDF file."}


def main() -> None:
    result = extract(sys.stdin.buffer.read(MAX_PDF_BYTES + 1))
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
