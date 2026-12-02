# Barion Operator Deployment Runbook (Supabase + Render + Vercel)

Follow these five ordered steps to take Barion from `master` to a verified public cloud deployment without exposing server secrets or breaking SQLite Web cross-origin isolation.

---

## 1. Provision Supabase Authentication

1. Open your production Supabase project (`https://<project>.supabase.co`).
2. Copy the **Project URL** (`https://<project>.supabase.co`) and the **Publishable Key** (`sb_publishable_...` or legacy `anon` JWT).
   - **Never** copy `service_role` or `sb_secret_...` into Vercel or any `EXPO_PUBLIC_*` variable.
3. Under **Authentication → URL Configuration**:
   - Set **Site URL** to `https://<your-vercel-domain>`.
   - Add exact **Redirect URLs**:
     - `https://<your-vercel-domain>/auth/recovery`
     - `barion://auth/recovery`
4. Keep **Allow anonymous sign-ins** **disabled** (`supabase` auth mode in both Python services explicitly rejects `is_anonymous != false`).
5. **Optional Cross-Device Cloud Sync:** If enabling the opt-in encrypted-at-rest snapshot sync (`app/privacy.tsx` → `app/data.tsx`), run [`supabase/migrations/20261202_barion_cloud_sync.sql`](../../supabase/migrations/20261202_barion_cloud_sync.sql) in **Supabase SQL Editor** to create `public.barion_library_snapshots` with per-user `auth.uid() = user_id` RLS policies.

---

## 2. Deploy Python Services (`barion-ai-gateway` & `barion-ingestion-api`)

1. Connect the GitHub repository to Render as a Blueprint using [`render.yaml`](../../render.yaml) (deploys from the **repository root Docker build context** with UID `10001`, `HEALTHCHECK`, and `${PORT:-8080}`). On Render's free tier, create individual **Web Services** backed by each service's `Dockerfile` and root `.` build context if Blueprints are unavailable on your plan.
2. Supply the `sync: false` secrets and exact origins on both services:
   - **`barion-ai-gateway`**: `SUPABASE_URL`, `BARION_AI_ALLOWED_ORIGINS=https://<your-vercel-domain>`, `GEMINI_API_KEY` (and keep `BARION_ENV=production`, `BARION_AI_AUTH_MODE=supabase`). Supports both standard `AIza...` Gemini keys and Google AI Studio `AQ....` keys; error logs redact both formats.
   - **`barion-ingestion-api`**: `SUPABASE_URL`, `BARION_ALLOWED_ORIGINS=https://<your-vercel-domain>` (plus defaults in `render.yaml` including `BARION_INGESTION_DAILY_REQUEST_LIMIT=100`). Set `BARION_ENABLE_OCR=1` if you want `tesseract` OCR fallback enabled for `POST /v1/extract-image` and scanned PDFs.
3. Set hard spend caps & billing alerts in Google AI Studio / Google Cloud Billing and reverse-proxy edge limits (in-memory rate limiters are per container instance).
4. For native iOS/Android store builds and physical-device QA, follow [`NATIVE-RELEASE-RUNBOOK.md`](NATIVE-RELEASE-RUNBOOK.md) and validate readiness with `npm run native:readiness`.

---

## 3. Run Local Fail-Closed Preflight Before Building Vercel

Keep a temporary combined env file outside the repository (or `.env.production.local` git-ignored, modeled after [`.env.production.example`](../../.env.production.example)) and validate it fail-closed:

```powershell
npm run deploy:preflight -- --env-file C:\secure\barion-prod.env --vercel-url https://<your-vercel-domain>
```

The command rejects placeholder values, HTTP or wildcard origins, mismatched `SUPABASE_URL` across services, and any leaked `service_role` / `GEMINI_API_KEY` / static gateway token in public Vercel variables, printing the exact Supabase redirect URLs to verify.

---

## 4. Deploy Public Frontend on Vercel

1. Connect Vercel to `master` (root directory `.`). [`vercel.json`](../../vercel.json) runs `npm run export:web`, outputs `dist/`, sets `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: credentialless` for SQLite Web, security headers, and SPA rewrites.
2. Add **only public** variables under Vercel Environment Variables (**never** `GEMINI_API_KEY`, `BARION_AI_GATEWAY_AUTH_TOKEN`, `EXPO_PUBLIC_BARION_AI_GATEWAY_TOKEN`, or `SUPABASE_SERVICE_ROLE_KEY`):
   - `EXPO_PUBLIC_SUPABASE_URL`
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - `EXPO_PUBLIC_BARION_AI_GATEWAY_URL`
   - `EXPO_PUBLIC_BARION_AI_MODEL=gemini-3.8-flash`
   - `EXPO_PUBLIC_BARION_AI_GATEWAY_TIMEOUT_MS=120000`
   - `EXPO_PUBLIC_BARION_INGESTION_URL`

---

## 5. Post-Deploy Verification & Rollback Checklist

[`live-deploy-verify.yml`](../../.github/workflows/live-deploy-verify.yml) runs automatically on a daily schedule (and on demand via **GitHub Actions → `live-deploy-verify`**) with cold-start retries enabled (`--retries 3`). Slide-image OCR (`POST /v1/extract-image` + `tesseract-ocr`) is included directly inside `barion-ai-gateway`, so no separate OCR service is required for Vercel Web. You can also run locally:

```powershell
node scripts/verify-production-deploy.js `
  --web-url https://<your-vercel-domain> `
  --gateway-url https://<your-gateway-domain> `
  --ingestion-url https://<your-ingestion-domain>

node scripts/verify-vercel-dist.js --web-url https://<your-vercel-domain>
```

Then manually confirm end-to-end in a fresh browser session:
1. Sign up / sign in and test `/signin` → Forgot password email callback to `/auth/recovery`.
2. Open `/privacy`, enable **Cloud AI generation and Bari chat**, tap **Check cloud connection**, and confirm HTTP `200` `/v1/quota` remaining count displays cleanly.
3. Import one small study text/PDF, inspect one **Smart Generation** run and one **Ask Bari about this source** reply, and check `/v1/metrics` as an operator for redacted P50/P95 latency & fallback rates.
4. **Rollback:** If live verification fails, revert the Vercel deployment in the Vercel dashboard (or unset `EXPO_PUBLIC_BARION_AI_GATEWAY_URL` to drop cleanly to offline local-first mode) and disable Render deploys until green.
