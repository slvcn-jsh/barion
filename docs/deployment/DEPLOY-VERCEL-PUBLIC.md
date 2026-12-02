# Public Vercel + Backend Deployment Guide

Deploy Barion in four ordered steps so Smart Generation and Bari Chat work safely for public learners without leaking server credentials. For the full operator checklist including environment preflight (`npm run deploy:preflight`) and rollback steps, see [`SUPABASE-RENDER-VERCEL-RUNBOOK.md`](SUPABASE-RENDER-VERCEL-RUNBOOK.md).

## 1. Configure Supabase Authentication

1. Create or select a production Supabase project (`https://<project>.supabase.co`).
2. Copy the Project URL and Publishable Key (or legacy anon key). Never copy the `service_role` secret into any client variable.
3. Under **Authentication -> URL Configuration**, add exact redirect URLs:
   - `https://<your-vercel-domain>/auth/recovery`
   - `barion://auth/recovery` (for mobile)
4. Keep **Allow anonymous sign-ins** disabled unless intentionally enabled (`supabase` auth mode in Barion rejects anonymous JWTs by design).

## 2. Deploy Python Services (`ai_gateway` and `ingestion_api`)

Deploy both services from the **repository root Docker build context** using [`render.yaml`](../../render.yaml) (or any Docker host running [`services/ai_gateway/Dockerfile`](../../services/ai_gateway/Dockerfile) and [`services/ingestion_api/Dockerfile`](../../services/ingestion_api/Dockerfile)).

### `barion-ai-gateway` environment
- `BARION_ENV=production`
- `BARION_AI_AUTH_MODE=supabase` (static auth is rejected in production)
- `SUPABASE_URL=https://<project>.supabase.co`
- `BARION_AI_ALLOWED_ORIGINS=https://<your-vercel-domain>` (comma-separated explicit `https://` origins; wildcards and HTTP are rejected)
- `GEMINI_API_KEY=<server-only-gemini-key>`
- `PRIMARY_GENERATION_MODEL=gemini-3.8-flash`
- `FALLBACK_GENERATION_MODEL=gemini-3.5-flash-lite`
- `BARI_CHAT_MODEL=gemini-3.8-flash`
- `BARI_CHAT_FALLBACK_MODEL=gemini-3.5-flash-lite`
- `PRIMARY_EMBEDDING_MODEL=gemini-embedding-001`
- `BARION_AI_RATE_LIMIT_REQUESTS=30`
- `BARION_AI_RATE_LIMIT_WINDOW_SECONDS=60`
- `BARION_AI_DAILY_REQUEST_LIMIT=200`

### `barion-ingestion-api` environment
- `BARION_ENV=production`
- `BARION_INGESTION_AUTH_MODE=supabase`
- `SUPABASE_URL=https://<project>.supabase.co`
- `BARION_ALLOWED_ORIGINS=https://<your-vercel-domain>`

- `BARION_INGESTION_RATE_LIMIT_REQUESTS=15`
- `BARION_INGESTION_RATE_LIMIT_WINDOW_SECONDS=60`
- `BARION_INGESTION_DAILY_REQUEST_LIMIT=100`

Configure hard spending limits/billing alerts on Google AI Studio / Cloud Billing and upstream reverse-proxy rate limits (single-container in-memory rate limits do not share state across multiple container replicas).

## 3. Configure and Deploy Frontend on Vercel

[`vercel.json`](../../vercel.json) builds `npm run export:web` into `dist/`, applies the required SQLite Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`), adds security headers, and rewrites dynamic client routes (`/analytics`, `/library`, `/test`, `/deck/*`, `/card/*`, `/auth/recovery`) to `/index.html`.

Set these **public** Vercel environment variables (**never** set `GEMINI_API_KEY`, `BARION_AI_GATEWAY_AUTH_TOKEN`, or `EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN`):

- `EXPO_PUBLIC_SUPABASE_URL=https://<project>.supabase.co`
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<supabase-publishable-key>`
- `EXPO_PUBLIC_BARION_AI_GATEWAY_URL=https://<your-gateway-domain>`
- `EXPO_PUBLIC_BARION_AI_MODEL=gemini-3.8-flash`
- `EXPO_PUBLIC_BARION_AI_GATEWAY_TIMEOUT_MS=120000`
- `EXPO_PUBLIC_BARION_INGESTION_URL=https://<your-ingestion-domain>`

> For a **local-first public preview** without cloud AI or accounts, leave all of the above `EXPO_PUBLIC_*` variables unset.

## 4. Verify Pre-Deploy and Live Production

Run local packaging checks before deploying:

```powershell
npm run deploy:preflight -- --env-file C:\secure\barion-prod.env --vercel-url https://<your-vercel-domain>
npm run export:web
npm run deploy:verify
```

After deploying Vercel and both backend services, verify live headers, CORS rejection, auth enforcement, and live Chromium SQLite `crossOriginIsolated` + SPA routes:

```powershell
node scripts/verify-production-deploy.js `
  --web-url https://<your-vercel-domain> `
  --gateway-url https://<your-gateway-domain> `
  --ingestion-url https://<your-ingestion-domain>

node scripts/verify-vercel-dist.js --web-url https://<your-vercel-domain>
```

Finally, sign in on the live web app, opt in under `/privacy`, tap **Check cloud connection** (which verifies `/v1/health` and read-only `GET /v1/quota` / `X-RateLimit-*` burst and daily remaining limits without consuming quota; operators can also inspect authenticated `GET /v1/metrics` for redacted P50/P95 latency, fallback rate, and threshold alerts), and test one Smart Generation upload and one source-grounded Bari Chat question before sharing publicly. Recall that Barion citations establish source support rather than independent medical verification, and learning libraries remain stored locally per browser/device.
