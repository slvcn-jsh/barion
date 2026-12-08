"""Build a narrated, captioned HD AVP for Barion from live browser captures.

Requires Python 3.10+, Pillow, and ffmpeg/ffprobe on PATH.
On Windows, uses local System.Speech narration unless --silent is passed.
Intermediate assets live in tmp/barion-avp/work/; final deliverables land in
media/ and transcript.html under --out-dir.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from html import escape
import json
from pathlib import Path
import shutil
import subprocess
import textwrap

try:
    from PIL import Image, ImageDraw, ImageFont, ImageOps
except ImportError:  # pragma: no cover - optional for text/metadata-only helpers
    Image = None
    ImageDraw = None
    ImageFont = None
    ImageOps = None

SIZE = (1280, 720)
CROSSFADE_SECONDS = 0.45
LEAD_SILENCE_SECONDS = 0.35
TRAIL_SILENCE_SECONDS = 0.75

COLORS = {
    "canvas": "#F6F9FD",
    "stage": "#EEF6FF",
    "surface": "#FFFFFF",
    "chrome": "#F8FAFC",
    "ink": "#0F2D60",
    "ink_soft": "#35547D",
    "muted": "#64748B",
    "blue": "#1D5FD1",
    "teal": "#0F766E",
    "line": "#D8E4F2",
    "pill_bg": "#E2EEFF",
    "dot_red": "#E17055",
    "dot_amber": "#F0AA3C",
    "dot_teal": "#14B8A6",
}


@dataclass(frozen=True)
class Chapter:
    key: str
    screenshot: str
    eyebrow: str
    title: str
    body: str
    narration: str
    caption: str


CHAPTERS: tuple[Chapter, ...] = (
    Chapter(
        key="overview",
        screenshot="01-home.png",
        eyebrow="LIVE WEB APP · NO SIGNUP",
        title="From source material to the next review.",
        body=(
            "Barion opens directly in the browser with isolated SQLite storage "
            "and a built-in curated sample deck—ready to test without an account."
        ),
        narration=(
            "Barion is a local-first learning application running live in the browser. "
            "Visitors can open the built-in curated sample deck right away with isolated local SQLite storage and no signup."
        ),
        caption="Live dashboard at barion-lemon.vercel.app showing the built-in curated sample deck.",
    ),
    Chapter(
        key="recall",
        screenshot="02-study-front.png",
        eyebrow="ACTIVE RECALL",
        title="Recall first, then check the answer.",
        body=(
            "Each review card presents one focused prompt at a time with flip-card "
            "controls and keyboard shortcuts before revealing the explanation."
        ),
        narration=(
            "Study sessions start with active recall. "
            "Each card shows one focused prompt at a time so learners test their memory before revealing the explanation."
        ),
        caption="Front of the flip card with keyboard shortcut support and reveal control.",
    ),
    Chapter(
        key="provenance",
        screenshot="03-study-evidence.png",
        eyebrow="SOURCE PROVENANCE",
        title="Every answer linked to source text.",
        body=(
            "Revealing a card pairs the answer with an expandable source excerpt "
            "and four TS-FSRS ratings showing exact next-review intervals."
        ),
        narration=(
            "Revealing the card links the answer to an expandable source excerpt. "
            "Four TS-FSRS buttons show exact next-review intervals before you rate recall."
        ),
        caption="Expanded source provenance alongside Again, Hard, Good, and Easy scheduling intervals.",
    ),
    Chapter(
        key="scheduling",
        screenshot="04-study-undo.png",
        eyebrow="REPLAYABLE FSRS",
        title="Deterministic scheduling with instant undo.",
        body=(
            "Rating a card records the review locally, advances session progress, "
            "and keeps an immediate undo control if you misclick."
        ),
        narration=(
            "Rating a card updates local spaced-repetition state immediately, advances the session counter, "
            "and provides one-tap undo if you choose the wrong rating."
        ),
        caption="Updated session counter and Undo last rating control after grading a card.",
    ),
    Chapter(
        key="modes",
        screenshot="05-modes.png",
        eyebrow="STUDY MODES",
        title="Separate long-term recall from cramming.",
        body=(
            "Choose long-term FSRS review, short-term cramming, practice tests, "
            "or matching without corrupting spaced-repetition history."
        ),
        narration=(
            "Barion separates long-term spaced repetition from short-term cramming, practice tests, and matching games, "
            "so extra drills never corrupt your FSRS schedule."
        ),
        caption="Study mode selector comparing spaced repetition, cram loop, practice test, and match.",
    ),
    Chapter(
        key="sources",
        screenshot="06-source-detail.png",
        eyebrow="LOCAL SOURCES",
        title="Inspectable sources and review gates.",
        body=(
            "Import text or selectable-text PDFs locally, inspect extracted sections, "
            "and review held drafts before adding them to study."
        ),
        narration=(
            "In Sources, you can inspect extracted text sections, import notes or selectable-text PDFs locally, "
            "and review held drafts before they enter your study deck."
        ),
        caption="Source detail view with traceable text excerpts and held-draft review controls.",
    ),
    Chapter(
        key="bari",
        screenshot="07-bari-tutor.png",
        eyebrow="BARI TUTOR",
        title="Grounded tutor with clear AI boundaries.",
        body=(
            "Bari separates strict source quotes from broader explanations. "
            "Cloud AI generation and chat require sign-in; local study works free."
        ),
        narration=(
            "The Bari tutor modal separates strict source quotes from broader tutor explanations. "
            "Local study works without an account, while cloud AI calls require optional sign-in."
        ),
        caption="Bari tutor modal showing Strict quotes vs Smart Tutor mode and guest AI boundary.",
    ),
    Chapter(
        key="privacy",
        screenshot="08-data-privacy.png",
        eyebrow="PORTABLE & LOCAL-FIRST",
        title="Your library stays on your device.",
        body=(
            "Export portable JSON backups anytime, keep cloud sync strictly opt-in, "
            "and try Barion live—study aid only, not medical advice."
        ),
        narration=(
            "Your study library stays in local SQLite storage with portable backup export and opt-in cloud sync. "
            "Try the live web app directly from the portfolio—study aid only, not medical advice."
        ),
        caption="Offline data summary, portable backup export, and opt-in cloud sync controls.",
    ),
)


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, check=True, capture_output=True, text=True, encoding="utf-8")


def require_pillow() -> None:
    if Image is None or ImageDraw is None or ImageFont is None or ImageOps is None:
        raise RuntimeError("Pillow is required for AVP frame and poster rendering.")


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    require_pillow()
    candidates = (
        Path("C:/Windows/Fonts") / ("segoeuib.ttf" if bold else "segoeui.ttf"),
        Path("/usr/share/fonts/truetype/dejavu") / ("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"),
        Path("/Library/Fonts") / ("Arial Bold.ttf" if bold else "Arial.ttf"),
    )
    for candidate in candidates:
        if candidate.is_file():
            return ImageFont.truetype(str(candidate), size)
    raise RuntimeError("No supported local TrueType font found.")


def draw_wrapped(
    draw: ImageDraw.ImageDraw,
    text: str,
    x: int,
    y: int,
    width: int,
    size: int,
    color: str,
    bold: bool = False,
    spacing: int = 8,
) -> int:
    chosen = font(size, bold)
    lines: list[str] = []
    for paragraph in text.split("\n"):
        current = ""
        for word in paragraph.split():
            trial = f"{current} {word}".strip()
            if current and draw.textlength(trial, font=chosen) > width:
                lines.append(current)
                current = word
            else:
                current = trial
        if current:
            lines.append(current)
    line_height = size + spacing
    for line in lines:
        draw.text((x, y), line, font=chosen, fill=color)
        y += line_height
    return y


def render_frame(
    chapter: Chapter,
    index: int,
    captures_dir: Path,
    work_dir: Path,
    live_host: str,
    commit: str,
) -> Path:
    require_pillow()
    canvas = Image.new("RGB", SIZE, COLORS["canvas"])
    draw = ImageDraw.Draw(canvas)

    # Right showcase stage + divider
    stage_x = 516
    draw.rectangle((stage_x, 0, SIZE[0], SIZE[1]), fill=COLORS["stage"])
    draw.line((stage_x, 0, stage_x, SIZE[1]), fill=COLORS["line"], width=2)

    # Left accent bar
    draw.rectangle((0, 0, 8, SIZE[1]), fill=COLORS["blue"])

    # Header brand + live pill
    draw.rounded_rectangle((44, 38, 72, 66), radius=8, fill=COLORS["blue"])
    draw.text((52, 41), "B", font=font(18, True), fill="#FFFFFF")
    draw.text((82, 38), "Barion", font=font(24, True), fill=COLORS["ink"])
    draw.rounded_rectangle((344, 38, 476, 68), radius=15, fill=COLORS["pill_bg"])
    draw.text((361, 45), "LIVE WEB APP", font=font(13, True), fill=COLORS["blue"])

    # Chapter text block
    draw.text(
        (44, 114),
        f"{index + 1:02d} / {len(CHAPTERS):02d}  ·  {chapter.eyebrow}",
        font=font(14, True),
        fill=COLORS["teal"],
    )
    title_bottom = draw_wrapped(draw, chapter.title, 44, 148, 434, 38, COLORS["ink"], bold=True, spacing=8)
    body_bottom = draw_wrapped(
        draw,
        chapter.body,
        44,
        title_bottom + 22,
        434,
        20,
        COLORS["ink_soft"],
        bold=False,
        spacing=9,
    )
    if body_bottom > 544:
        raise ValueError(f"Chapter text overflows footer boundary ({body_bottom}px): {chapter.key}")

    # Footer metadata + chapter progress
    draw.line((44, 562, 476, 562), fill=COLORS["line"], width=2)
    draw.text(
        (44, 579),
        "BUILT-IN SAMPLE DECK · ISOLATED LOCAL SQLITE",
        font=font(13, True),
        fill=COLORS["teal"],
    )
    draw.text(
        (44, 604),
        "Study aid only, not medical advice. Cloud AI requires sign-in.",
        font=font(14),
        fill=COLORS["muted"],
    )
    draw.text(
        (44, 630),
        f"{live_host}  ·  commit {commit}",
        font=font(14),
        fill=COLORS["muted"],
    )

    seg_w = 46
    seg_gap = 9
    for idx in range(len(CHAPTERS)):
        sx = 44 + idx * (seg_w + seg_gap)
        fill = COLORS["blue"] if idx == index else COLORS["line"]
        draw.rounded_rectangle((sx, 672, sx + seg_w, 677), radius=3, fill=fill)

    # Browser mock frame on right stage
    shot_path = captures_dir / chapter.screenshot
    screenshot = Image.open(shot_path).convert("RGB")
    frame_x = stage_x + 28
    frame_w = SIZE[0] - frame_x - 28  # 708px
    chrome_h = 34
    fitted = ImageOps.contain(screenshot, (frame_w - 4, 480), Image.Resampling.LANCZOS)
    frame_h = chrome_h + fitted.height + 4
    frame_y = max(56, (612 - frame_h) // 2 + 24)

    draw.rounded_rectangle(
        (frame_x - 2, frame_y - 2, frame_x + frame_w + 2, frame_y + frame_h + 2),
        radius=16,
        fill=COLORS["surface"],
        outline=COLORS["line"],
        width=2,
    )
    draw.rounded_rectangle(
        (frame_x, frame_y, frame_x + frame_w, frame_y + chrome_h),
        radius=14,
        fill=COLORS["chrome"],
    )
    draw.rectangle(
        (frame_x, frame_y + chrome_h - 12, frame_x + frame_w, frame_y + chrome_h),
        fill=COLORS["chrome"],
    )
    draw.line((frame_x, frame_y + chrome_h, frame_x + frame_w, frame_y + chrome_h), fill=COLORS["line"], width=1)

    for dot_idx, dot_color in enumerate((COLORS["dot_red"], COLORS["dot_amber"], COLORS["dot_teal"])):
        dx = frame_x + 16 + dot_idx * 16
        dy = frame_y + 12
        draw.ellipse((dx, dy, dx + 10, dy + 10), fill=dot_color)
    draw.text((frame_x + 76, frame_y + 9), f"https://{live_host}", font=font(13), fill=COLORS["muted"])

    img_x = frame_x + (frame_w - fitted.width) // 2
    img_y = frame_y + chrome_h + 2
    canvas.paste(fitted, (img_x, img_y))

    draw_wrapped(
        draw,
        chapter.caption,
        frame_x + 4,
        frame_y + frame_h + 18,
        frame_w - 8,
        15,
        COLORS["muted"],
        spacing=4,
    )

    out_png = work_dir / f"{index:02d}-{chapter.key}.png"
    canvas.save(out_png)
    return out_png


def synthesize_narration(chapter: Chapter, work_dir: Path, voice: str, silent: bool) -> tuple[Path, float]:
    padded_wav = work_dir / f"{chapter.key}.wav"
    if silent:
        dur = 8.0
        run(
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            f"{dur:.3f}",
            "-c:a",
            "pcm_s16le",
            str(padded_wav),
        )
        return padded_wav, dur

    text_file = work_dir / f"{chapter.key}.txt"
    raw_wav = work_dir / f"{chapter.key}-raw.wav"
    ps_script = work_dir / "narrate.ps1"
    text_file.write_text(chapter.narration, encoding="utf-8-sig", newline="\n")
    if not ps_script.exists():
        ps_script.write_text(
            "param([string]$InputText,[string]$OutputAudio,[string]$VoiceName)\n"
            "$ErrorActionPreference = 'Stop'\n"
            "Add-Type -AssemblyName System.Speech\n"
            "$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer\n"
            "try {\n"
            "  $speaker.SelectVoice($VoiceName)\n"
            "  $speaker.Rate = 1\n"
            "  $speaker.SetOutputToWaveFile($OutputAudio)\n"
            "  $speaker.Speak([IO.File]::ReadAllText($InputText))\n"
            "} finally { $speaker.Dispose() }\n",
            encoding="utf-8",
            newline="\n",
        )
    run(
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-File",
        str(ps_script),
        "-InputText",
        str(text_file),
        "-OutputAudio",
        str(raw_wav),
        "-VoiceName",
        voice,
    )
    lead_ms = round(LEAD_SILENCE_SECONDS * 1000)
    run(
        "ffmpeg",
        "-y",
        "-i",
        str(raw_wav),
        "-af",
        f"adelay={lead_ms}|{lead_ms},apad=pad_dur={TRAIL_SILENCE_SECONDS}",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(padded_wav),
    )
    dur = float(
        run(
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(padded_wav),
        ).stdout.strip()
    )
    return padded_wav, dur


def format_vtt_ts(seconds: float) -> str:
    ms = round(seconds * 1000)
    hours, ms = divmod(ms, 3_600_000)
    minutes, ms = divmod(ms, 60_000)
    secs, ms = divmod(ms, 1000)
    return f"{hours:02}:{minutes:02}:{secs:02}.{ms:03}"


def format_mmss(seconds: float) -> str:
    total = round(seconds)
    minutes, secs = divmod(total, 60)
    return f"{minutes:02}:{secs:02}"


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_text_lf(path: Path, content: str) -> Path:
    normalized = content.replace("\r\n", "\n").replace("\r", "\n")
    path.write_text(normalized, encoding="utf-8", newline="\n")
    return path


def write_json_lf(path: Path, payload: dict[str, object]) -> Path:
    return write_text_lf(path, json.dumps(payload, indent=2) + "\n")


def build_metadata_payload(
    deliverables: dict[str, Path],
    live_url: str,
    source_commit: str,
    total_duration: float,
    voice: str,
    silent: bool,
    chapter_durations: list[float],
    generated_at: str | None = None,
    resolution: tuple[int, int] = SIZE,
) -> dict[str, object]:
    return {
        "generatedAt": generated_at if generated_at is not None else datetime.now(timezone.utc).isoformat(),
        "liveUrl": live_url,
        "sourceCommit": source_commit,
        "resolution": f"{resolution[0]}x{resolution[1]}",
        "durationSeconds": round(total_duration, 2),
        "narration": "silent" if silent else voice,
        "chapters": [
            {
                "key": ch.key,
                "title": ch.title,
                "screenshot": ch.screenshot,
                "clipSeconds": round(dur, 2),
            }
            for ch, dur in zip(CHAPTERS, chapter_durations)
        ],
        "assets": [
            {
                "path": public_path,
                "bytes": file_path.stat().st_size,
                "sha256": sha256_file(file_path),
            }
            for public_path, file_path in deliverables.items()
        ],
    }


def assemble_video(
    frames: list[Path],
    audio_clips: list[tuple[Path, float]],
    out_mp4: Path,
) -> float:
    n = len(frames)
    cmd = ["ffmpeg", "-y"]
    for idx, (frame_path, (_, dur)) in enumerate(zip(frames, audio_clips)):
        cmd.extend(["-loop", "1", "-t", f"{dur:.4f}", "-framerate", "30", "-i", str(frame_path)])
    for audio_path, _ in audio_clips:
        cmd.extend(["-i", str(audio_path)])

    filter_parts: list[str] = []
    # Normalize video timebase and sar for xfade
    for idx in range(n):
        filter_parts.append(f"[{idx}:v]format=yuv420p,setsar=1[v{idx}]")

    cum = audio_clips[0][1]
    prev_v = "v0"
    for idx in range(1, n):
        offset = cum - CROSSFADE_SECONDS
        next_label = f"vx{idx}" if idx < n - 1 else "vout"
        filter_parts.append(
            f"[{prev_v}][v{idx}]xfade=transition=fade:duration={CROSSFADE_SECONDS:.2f}:offset={offset:.4f}[{next_label}]"
        )
        prev_v = next_label
        cum = offset + audio_clips[idx][1]

    prev_a = f"{n}:a"
    for idx in range(1, n):
        next_a = f"ax{idx}" if idx < n - 1 else "aout"
        filter_parts.append(
            f"[{prev_a}][{n + idx}:a]acrossfade=d={CROSSFADE_SECONDS:.2f}:c1=tri:c2=tri[{next_a}]"
        )
        prev_a = next_a

    cmd.extend(
        [
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-crf",
            "22",
            "-preset",
            "medium",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "48000",
            "-ac",
            "2",
            str(out_mp4),
        ]
    )
    run(*cmd)
    actual_dur = float(
        run(
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(out_mp4),
        ).stdout.strip()
    )
    return actual_dur


def write_captions_and_transcript(
    media_dir: Path,
    out_dir: Path,
    durations: list[float],
    total_duration: float,
    live_url: str,
    commit: str,
    voice: str,
    silent: bool,
) -> tuple[Path, Path, Path]:
    vtt_lines = [
        "WEBVTT",
        "",
        "NOTE Automated Barion walkthrough from live browser captures; study aid only.",
        "",
    ]
    articles: list[str] = []
    cursor = 0.0
    for idx, (chapter, dur) in enumerate(zip(CHAPTERS, durations)):
        start = cursor
        end = start + dur
        spoken_start = start + (0.15 if silent else LEAD_SILENCE_SECONDS)
        spoken_end = max(spoken_start + 1.0, end - (0.3 if silent else TRAIL_SILENCE_SECONDS))
        sentences = [s.strip() for s in chapter.narration.split(". ") if s.strip()]
        sentences = [s if s.endswith(".") else f"{s}." for s in sentences]
        total_chars = sum(len(s) for s in sentences)
        cue_cursor = spoken_start
        for sent in sentences:
            seg_len = (spoken_end - spoken_start) * (len(sent) / total_chars)
            vtt_lines.extend(
                [
                    f"{format_vtt_ts(cue_cursor)} --> {format_vtt_ts(cue_cursor + seg_len)}",
                    "\n".join(textwrap.wrap(sent, 68)),
                    "",
                ]
            )
            cue_cursor += seg_len

        articles.append(
            f"""    <article id="{escape(chapter.key)}">
      <p class="eyebrow">{format_mmss(start)}–{format_mmss(end)} · {escape(chapter.eyebrow)}</p>
      <h2>{escape(chapter.title)}</h2>
      <p>{escape(chapter.narration)}</p>
      <p class="caption-source">Capture: <code>{escape(chapter.screenshot)}</code> — {escape(chapter.caption)}</p>
    </article>"""
        )
        cursor = end - CROSSFADE_SECONDS if idx < len(CHAPTERS) - 1 else end

    vtt_path = media_dir / "walkthrough.vtt"
    write_text_lf(vtt_path, "\n".join(vtt_lines))

    css_path = media_dir / "overview.css"
    write_text_lf(
        css_path,
        """* { box-sizing: border-box; }
:root {
  color-scheme: light;
  --bg: #f6f9fd;
  --surface: #ffffff;
  --ink: #0f2d60;
  --muted: #4b5e7a;
  --accent: #1d5fd1;
  --line: #d8e4f2;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
  line-height: 1.65;
}
.wrap {
  max-width: 780px;
  margin-inline: auto;
  padding-inline: 20px;
}
.skip {
  position: absolute;
  left: -9999px;
}
.skip:focus {
  position: static;
  display: inline-block;
  margin: 12px 20px;
  padding: 10px 14px;
  background: var(--accent);
  color: #fff;
  border-radius: 8px;
}
.site-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding-block: 20px;
  border-bottom: 1px solid var(--line);
}
.site-header a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--accent);
  font-weight: 600;
  text-underline-offset: 4px;
}
.status {
  font-size: 0.875rem;
  color: var(--muted);
}
.transcript {
  padding-block: 32px 48px;
}
.eyebrow {
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 6px;
}
h1 {
  font-size: clamp(1.75rem, 3vw, 2.35rem);
  line-height: 1.2;
  margin: 0 0 14px;
}
h2 {
  font-size: 1.2rem;
  margin: 0 0 8px;
}
.muted {
  color: var(--muted);
  font-size: 0.92rem;
}
article {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 20px 22px;
  margin-top: 18px;
}
.caption-source {
  font-size: 0.85rem;
  color: var(--muted);
  margin-bottom: 0;
}
footer {
  padding-block: 20px 36px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 0.875rem;
}
a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
""",
    )

    narration_note = (
        "Silent walkthrough mode (--silent)."
        if silent
        else f"Automated local narration ({voice}) with English WebVTT captions."
    )
    transcript_path = out_dir / "transcript.html"
    write_text_lf(
        transcript_path,
        f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="description" content="Timed transcript of the Barion live web walkthrough showing active recall, source provenance, FSRS scheduling, and local-first privacy.">
  <title>Barion · AVP Walkthrough Transcript</title>
  <link rel="stylesheet" href="/demos/barion/media/overview.css">
</head>
<body>
  <a href="#main" class="skip">Skip to transcript</a>
  <header class="site-header wrap">
    <a href="/projects/barion#product">← Back to Barion showcase</a>
    <span class="status">Barion · Live web demo · Study aid only</span>
  </header>
  <main id="main" class="wrap transcript">
    <p class="eyebrow">AVP Walkthrough Transcript</p>
    <h1>Barion live web walkthrough</h1>
    <p>This transcript accompanies the narrated Barion audiovisual presentation captured from the live web deployment using the built-in curated sample deck and isolated browser SQLite storage.</p>
    <p class="muted">{round(total_duration)} seconds · Live app {escape(live_url)} · Source commit {escape(commit)} · {escape(narration_note)}</p>
{chr(10).join(articles)}
  </main>
  <footer class="wrap">
    <p>Barion is a study aid, not medical advice. Cloud AI features require optional sign-in; local study and note import run offline in the browser.</p>
  </footer>
</body>
</html>
""",
    )
    return vtt_path, css_path, transcript_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build narrated Barion AVP from live captures.")
    parser.add_argument("--captures-dir", type=Path, default=Path("tmp/barion-avp/captures"))
    parser.add_argument("--out-dir", type=Path, default=Path("tmp/barion-avp"))
    parser.add_argument("--voice", default="Microsoft Zira Desktop")
    parser.add_argument("--commit", default="0a86e2c")
    parser.add_argument("--live-url", default="https://barion-lemon.vercel.app")
    parser.add_argument("--generated-at", default=None)
    parser.add_argument("--silent", action="store_true")
    args = parser.parse_args()

    require_pillow()
    captures_dir = args.captures_dir.resolve()
    out_dir = args.out_dir.resolve()
    media_dir = out_dir / "media"
    work_dir = out_dir / "work"
    if work_dir.exists():
        shutil.rmtree(work_dir)
    media_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)

    live_host = args.live_url.replace("https://", "").replace("http://", "").rstrip("/")
    frames: list[Path] = []
    audio_clips: list[tuple[Path, float]] = []

    for idx, chapter in enumerate(CHAPTERS):
        shot = captures_dir / chapter.screenshot
        if not shot.is_file():
            raise FileNotFoundError(f"Missing live capture: {shot}")
        frames.append(render_frame(chapter, idx, captures_dir, work_dir, live_host, args.commit))
        audio_clips.append(synthesize_narration(chapter, work_dir, args.voice, args.silent))

    poster_path = media_dir / "poster.jpg"
    Image.open(frames[0]).convert("RGB").save(poster_path, format="JPEG", quality=88, optimize=True)

    out_mp4 = media_dir / "barion-avp.mp4"
    total_duration = assemble_video(frames, audio_clips, out_mp4)
    vtt_path, css_path, transcript_path = write_captions_and_transcript(
        media_dir,
        out_dir,
        [dur for _, dur in audio_clips],
        total_duration,
        args.live_url,
        args.commit,
        args.voice,
        args.silent,
    )

    deliverables = {
        "/demos/barion/media/barion-avp.mp4": out_mp4,
        "/demos/barion/media/poster.jpg": poster_path,
        "/demos/barion/media/walkthrough.vtt": vtt_path,
        "/demos/barion/media/overview.css": css_path,
        "/demos/barion/transcript.html": transcript_path,
    }
    metadata = build_metadata_payload(
        deliverables=deliverables,
        live_url=args.live_url,
        source_commit=args.commit,
        total_duration=total_duration,
        voice=args.voice,
        silent=args.silent,
        chapter_durations=[dur for _, dur in audio_clips],
        generated_at=args.generated_at,
    )
    write_json_lf(media_dir / "metadata.json", metadata)
    print(f"Built Barion AVP ({round(total_duration, 1)}s, {out_mp4.stat().st_size} bytes) at {out_mp4}")


if __name__ == "__main__":
    main()
