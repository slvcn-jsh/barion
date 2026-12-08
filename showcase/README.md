# Barion Canonical Showcase Package (Schema v1)

Maintainer-only guide for Barion's standardized Phase 4 showcase export bundle. Never copy this file into portfolio `public/` routes.

## Package Structure & Role Mapping

| Role | Package Source (`showcase/`) | Portfolio Destination (`portfolio-v2/`) | Encoding |
| :--- | :--- | :--- | :--- |
| `avp` | `media/barion-avp.mp4` | `public/demos/barion/media/barion-avp.mp4` | `binary` |
| `poster` | `media/poster.jpg` | `public/demos/barion/media/poster.jpg` | `binary` |
| `captions` | `media/walkthrough.vtt` | `public/demos/barion/media/walkthrough.vtt` | `utf8-lf` |
| `stylesheet` | `media/overview.css` | `public/demos/barion/media/overview.css` | `utf8-lf` |
| `metadata` | `media/metadata.json` | `public/demos/barion/media/metadata.json` | `utf8-lf` |
| `transcript` | `transcript.html` | `public/demos/barion/transcript.html` | `utf8-lf` |
| `screenshot-home` | `captures/barion-current-home.webp` | `public/images/barion-current-home.webp` | `binary` |
| `screenshot-source` | `captures/barion-current-source.webp` | `public/images/barion-current-source.webp` | `binary` |
| `verification` | `evidence/verification.json` | `public/evidence/barion-verification.json` | `utf8-preserved` |

## Provenance Separation

- **`packageSource`:** Records the producer baseline commit (`baselineRevision`), working-tree state (`clean` or `modified`), and `changesSha256`. When `workingTree` is `modified`, `changesSha256` is the SHA-256 over sorted `<relative-path>:<sha256>\n` lines of the declared producer source inputs:
  - `.gitattributes`
  - `package.json`
  - `scripts/build-barion-avp.py`
  - `scripts/capture-barion-showcase.mjs`
  - `scripts/package-barion-showcase.mjs`
  - `scripts/verify-showcase-package.mjs`
- **AVP & Historical Test Record:** Retained `barion-avp.mp4` (81.27s, 1280x720, H.264/AAC), `poster.jpg`, `walkthrough.vtt` (13 cues), `overview.css`, `transcript.html`, and `evidence/verification.json` originate from the 2026-12-06 verification and live capture of commit `0a86e2c05c9d5531ca16a07f3d79b458e4abbae6` (`https://barion-lemon.vercel.app`). The AVP is a narrated live browser capture sequence (`narrated-live-browser-capture-sequence`) rendered from 8 Playwright screenshots with Windows `System.Speech` (`Microsoft Zira Desktop`) narration and FFmpeg crossfades.
- **Historical Static Screenshots:** `captures/barion-current-home.webp` (1366x900) and `captures/barion-current-source.webp` (390x844) are historical captures taken on `2026-11-15T16:40:52.004Z` (previously displayed as `2026-11-16`) from a modified local development tree on base `7e83b70917ff68b68bb5eaacaa458b2f096795a7`. They do not represent clean `0a86e2c` or `28e4070` captures.
- **Observed Deployment & Reset Semantics:** `observedDeployedRevision` and `observedDeployedAt` remain `null` because Barion's static web export exposes no unauthenticated build-revision endpoint. `demo.resetSupported` remains `false` because Privacy erasure sets `library-erased=true`, suppressing automatic sample-deck re-seeding.

## Line-Ending & Integrity Policy (`H01`)

- Root `.gitattributes` marks `showcase/** -text` so Git preserves exact raw bytes across Windows and Linux.
- Newly generated text deliverables (`manifest.json`, `README.md`, `media/metadata.json`, `media/walkthrough.vtt`, `media/overview.css`, `transcript.html`) must be UTF-8 without BOM using pure LF (`\n`).
- `evidence/verification.json` retains its exact historical bytes (`utf8-preserved`, including original CRLF pairs) so historical evidence hashes are never silently rewritten.
- `media/metadata.json` hashes only the five AVP deliverables (never itself or `manifest.json`), while `manifest.json` hashes all nine payload files without hashing itself.

## Maintainer Commands

- **Verify existing package:** `npm run showcase:verify -- --source showcase`
- **Re-assemble locally from retained package files:** `npm run showcase:package`
- **One-time read-only bootstrap from sibling portfolio workspace:** `npm run showcase:package -- --bootstrap <portfolio-root>`

Note on future authorized AVP regeneration: re-running `scripts/capture-barion-showcase.mjs` and `scripts/build-barion-avp.py` produces fresh media whose encoded bytes depend on host OS, fonts, Windows `System.Speech` voices, and FFmpeg versions. Always hash finalized post-write bytes rather than expecting bit-identical MP4 output across machines.
