"""Focused regression tests for LF text/JSON serialization in build-barion-avp.py."""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest


def load_builder_module():
    script_path = Path(__file__).resolve().parents[1] / "build-barion-avp.py"
    spec = importlib.util.spec_from_file_location("build_barion_avp", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Unable to load {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


BUILDER = load_builder_module()


class BuildBarionAvpTextHelpersTest(unittest.TestCase):
    def test_write_text_lf_strips_crlf_and_bom(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "sample.txt"
            BUILDER.write_text_lf(target, "line1\r\nline2\rline3\n")
            raw = target.read_bytes()
            self.assertNotIn(b"\r", raw)
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))
            self.assertEqual(raw, b"line1\nline2\nline3\n")

    def test_captions_transcript_and_metadata_emit_lf_and_exact_post_write_hashes(self) -> None:
        durations = [11.09, 9.37, 9.78, 9.41, 10.81, 10.4, 11.12, 12.42]
        fixed_ts = "2026-12-06T06:37:15.056268+00:00"

        def render_to(out_dir: Path) -> dict[str, bytes]:
            media_dir = out_dir / "media"
            media_dir.mkdir(parents=True, exist_ok=True)
            out_mp4 = media_dir / "barion-avp.mp4"
            poster = media_dir / "poster.jpg"
            out_mp4.write_bytes(b"\x00\x00\x00\x18ftypmp42dummy")
            poster.write_bytes(b"\xff\xd8\xff\xe0dummy-jpeg")

            vtt_path, css_path, transcript_path = BUILDER.write_captions_and_transcript(
                media_dir=media_dir,
                out_dir=out_dir,
                durations=durations,
                total_duration=81.27,
                live_url="https://barion-lemon.vercel.app",
                commit="0a86e2c",
                voice="Microsoft Zira Desktop",
                silent=False,
            )
            deliverables = {
                "/demos/barion/media/barion-avp.mp4": out_mp4,
                "/demos/barion/media/poster.jpg": poster,
                "/demos/barion/media/walkthrough.vtt": vtt_path,
                "/demos/barion/media/overview.css": css_path,
                "/demos/barion/transcript.html": transcript_path,
            }
            payload = BUILDER.build_metadata_payload(
                deliverables=deliverables,
                live_url="https://barion-lemon.vercel.app",
                source_commit="0a86e2c",
                total_duration=81.27,
                voice="Microsoft Zira Desktop",
                silent=False,
                chapter_durations=durations,
                generated_at=fixed_ts,
            )
            meta_path = media_dir / "metadata.json"
            BUILDER.write_json_lf(meta_path, payload)
            return {
                "vtt": vtt_path.read_bytes(),
                "css": css_path.read_bytes(),
                "html": transcript_path.read_bytes(),
                "meta": meta_path.read_bytes(),
            }

        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            first = render_to(Path(tmp1))
            second = render_to(Path(tmp2))

            for key, raw in first.items():
                self.assertNotIn(b"\r", raw, f"Unexpected CR byte in {key}")
                self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), f"Unexpected BOM in {key}")
                self.assertTrue(raw.endswith(b"\n"), f"Missing trailing LF in {key}")
                self.assertEqual(raw, second[key], f"Non-deterministic output in {key}")

            metadata = json.loads(first["meta"].decode("utf-8"))
            self.assertEqual(metadata["generatedAt"], fixed_ts)
            self.assertEqual(len(metadata["assets"]), 5)
            by_path = {entry["path"]: entry for entry in metadata["assets"]}

            vtt_entry = by_path["/demos/barion/media/walkthrough.vtt"]
            self.assertEqual(vtt_entry["bytes"], len(first["vtt"]))
            self.assertEqual(vtt_entry["sha256"], hashlib.sha256(first["vtt"]).hexdigest())

            # Negative check: CRLF conversion invalidates raw SHA-256 recorded in metadata.json
            crlf_vtt = first["vtt"].replace(b"\n", b"\r\n")
            self.assertNotEqual(hashlib.sha256(crlf_vtt).hexdigest(), vtt_entry["sha256"])


if __name__ == "__main__":
    unittest.main()
