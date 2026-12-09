# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

<!-- caveman-begin -->
Respond terse like smart caveman. All technical substance stay. Only fluff die.

Rules:
- Drop: articles (a/an/the), filler (just/really/basically), pleasantries, hedging
- Fragments OK. Short synonyms. Technical terms exact. Code unchanged.
- Pattern: [thing] [action] [reason]. [next step].
- Not: "Sure! I'd be happy to help you with that."
- Yes: "Bug in auth middleware. Fix:"

Switch level: /caveman lite|full|ultra|wenyan-lite|wenyan-full|wenyan-ultra
Stop: "stop caveman" or "normal mode"

Auto-Clarity: drop caveman for security warnings, irreversible actions, user confused. Resume after.

Boundaries: code/commits/PRs written normal.
<!-- caveman-end -->

## Engineering & Repository Protocol

### 1. Workspace, Branch & Preservation Rules
- Identify repository, workspace path, branch, and `HEAD`/working-tree state (`git status --short --branch`) before editing.
- Preserve unrelated and unpublished work across sibling worktrees and active branches: never clean, overwrite, or revert concurrent changes or pinned release/showcase verification branches.
- Operate strictly within the assigned task scope; avoid unrelated refactors or sample-deck restores.

### 2. Architecture & Domain Contracts
- Frontend: Expo SDK 57 / React Native local-first SQLite (native `expo-sqlite` + Web OPFS/COOP/COEP) application under `app/` and `src/`.
- Backend FastAPI services: `services/ai_gateway` and `services/ingestion_api`.
- Python evaluation and benchmarking packages: `services/card_evaluation` (reusable provider-independent evaluation core) and `services/card_benchmark` (offline benchmarking, semantic matching, and adjudication pipeline).
- Read applicable contracts before editing storage, auth, AI, or deploy paths:
  - `docs/engineering/DATA_RECOVERY_CONTRACT.md`
  - `docs/architecture/ai-gateway-authentication.md`
  - `docs/engineering/PRODUCTION_READINESS_REPORT.md`

### 3. Verification Commands & Local/Remote Split
- Fast local gates (preferred on laptop):
  - `npm run lint`
  - `npm run typecheck`
  - `npm run test:scripts`
  - `npm run test:study`
  - `git diff --check`
  - `lefthook run pre-commit --no-auto-install` (runs staged whitespace check + `gitleaks git --pre-commit --staged --redact --no-banner`; `lefthook.yml` sets `no_auto_install: true` so opt-in manual runs never mutate shared `.git/hooks`)
- Backend service tests: `npm run test:services` (uses repo `pytest` without local-only addopts).
- Heavy gates (`browser-acceptance`, `docker-containers`, `android-preview-build`) run in GitHub Actions (`.github/workflows/quality.yml`, `.github/workflows/android-preview-build.yml`); run locally only when specifically authorized.
- Never weaken assertions, skip checks silently, or claim remote CI passed without running it on the candidate revision.

### 4. Security-Sensitive Changes & Independent Review
- Treat changes touching Supabase JWT/auth, AI gateway ingress/egress or quotas, COOP/COEP/CORS headers (`vercel.json`, `render.yaml`), env/secret scripts, or medical disclaimers as security-sensitive.
- Never print secrets, tokens, or personal data in code, logs, fixtures, or docs.
- **Independence Rule:** An implementer must never present its own review as an independent engineering or security review. Require independent engineering, security/privacy, and release review roles when changes cross those risk boundaries.

### 5. Git & Deployment Authorization
- Never stage, commit, push, merge, tag, deploy, or roll back without explicit operation-specific owner authorization.
- Never force-push, rewrite shared history, bypass CI, or modify global or shared worktree Git hooks (`.git/hooks`).

### 6. Portfolio Showcase Milestone Integration
- Once the canonical showcase producer tooling is integrated onto the target branch, refresh `showcase/` only on verified product milestones using `scripts/package-barion-showcase.mjs` and verify with `npm run showcase:verify -- --source showcase`.
- When showcase integration is adopted on a branch, set `REQUIRE_SHOWCASE_VERIFICATION` to `'true'` in `.github/workflows/quality.yml` so verification cannot be silently bypassed if showcase files are removed.
- Preserve existing approved media, manifests, and historical provenance unless explicitly superseded; never edit separate portfolio repositories during Barion application tasks.

### 7. Resource-Aware Execution & Evidence Handoff
- On memory-constrained local hosts (e.g., ~8 GB RAM), run at most **one** heavy local workload (Jest full suite, Playwright, Gradle, Docker, Expo export) at a time; prefer `--runInBand` / `--max-workers 2`.
- Handoffs must report exact modified files, base/HEAD SHA, executed commands, actual pass/fail/skip counts, and clearly separate local verification from pending remote CI.
