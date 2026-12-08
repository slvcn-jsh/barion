# Barion

From source material to the next review — a local-first active-recall and spaced-repetition study application built with Expo, React Native Web, browser OPFS SQLite (`expo-sqlite`), and `ts-fsrs`.

- **Live Web App:** https://barion-lemon.vercel.app
- **Showcase Bundle Guide:** [showcase/README.md](showcase/README.md)

## Overview

Barion runs locally in the browser with per-visitor isolated OPFS SQLite storage and a built-in 5-card pharmacology sample deck (`built-in-curated-demo-v1`), requiring no account for local study:

- **Active Recall & Source Provenance:** Cards prompt for recall before revealing the answer and link explanations to underlying source excerpts and page locators.
- **Deterministic `ts-fsrs` Scheduling & Instant Undo:** Recall ratings (`Again`, `Hard`, `Good`, `Easy`) update spaced-repetition state transactionally with immediate undo support.
- **Study Modes:** Separates long-term `FSRS` review from short-term `Cram`, `Practice Test`, and matching modes without corrupting long-term scheduling state.
- **Local Source Import & Review Gates:** Supports local text and selectable-text PDF extraction with held-draft review gates before cards enter the active study deck.
- **Optional Bari 3D Tutor:** Separates `Strict quotes` (extractive) mode from `Smart Tutor` explanations.
- **Portable Backups:** Exports and imports format-4 JSON backups for local recovery.

## Privacy, Visitor Isolation & Safety Boundaries

- **Study Aid Only:** Built-in sample content and study tools are educational study aids, not medical advice.
- **Zero-Signup Local Study:** Core review, FSRS scheduling, backups, and extractive note import run locally in browser OPFS SQLite without an account.
- **Opt-In Cloud Boundaries:** Cloud AI generation/chat, remote OCR, and cross-device sync start disabled and require explicit account sign-in (`BARION_AI_AUTH_MODE=supabase`).
- **Required Isolation Headers:** `vercel.json` enforces `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`, and `X-Frame-Options: DENY` for OPFS SQLite isolation. Barion must open as an external launch (`target="_blank" rel="noopener noreferrer"`) and must not be embedded in an `<iframe>`.
- **Erasure & Reset Semantics:** Erasing local data in Privacy sets `library-erased=true` and suppresses automatic sample-deck re-seeding (`resetSupported: false`). Recover by importing a saved format-4 JSON backup, clearing browser site data, or opening a fresh private window.

## Repository Structure

- [`app/`](app/) — Expo Router screens (`study`, `modes`, `source`, `privacy`, `data`, etc.)
- [`src/`](src/) — FSRS scheduler, OPFS/SQLite storage, backup recovery, and UI components
- [`services/ai_gateway/`](services/ai_gateway/) — Non-root FastAPI AI gateway (card generation, grounding, Bari chat)
- [`services/ingestion_api/`](services/ingestion_api/) — Non-root FastAPI document/image extraction service
- [`supabase/`](supabase/) — Optional Supabase schema and configuration
- [`scripts/`](scripts/) — Development, deployment verification, AVP capture/build, and showcase packaging/verification scripts
- [`showcase/`](showcase/) — Canonical Phase 4 showcase export package (`manifest.json`, media, captions, transcript, historical captures, and historical verification evidence)

## Key Documentation

- [Data Recovery Contract](docs/engineering/DATA_RECOVERY_CONTRACT.md)
- [Source-Span Provenance](docs/architecture/source-span-provenance.md)
- [Vercel Public Deployment Guide](docs/deployment/DEPLOY-VERCEL-PUBLIC.md)
- [Production Readiness Report](docs/engineering/PRODUCTION_READINESS_REPORT.md)
- [Canonical Showcase Package Guide](showcase/README.md)

## Verification & Showcase Commands

```bash
npm run test:scripts
npm run showcase:verify -- --source showcase
npm run lint
npm run typecheck
npm test -- --runInBand
npm run test:study
npm run test:services
npm run export:web
npm run deploy:verify
```

To re-assemble the canonical showcase package locally from retained assets:

```bash
npm run showcase:package
```
