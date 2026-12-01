# Barion service deployment preparation

The maintained local setup and authentication contract is in [development setup](../development/setup.md). This guide prepares repository-owned packaging; no cloud resource, image push, live model call or deployment is implied.

## Build context and images

Both Python services require sibling packages under `services/`. Building only `services/ai_gateway` as source omits evaluation/authentication/source-span dependencies and is not a complete deployment context. Build from the repository root:

```powershell
docker build -f services/ai_gateway/Dockerfile -t barion-gateway:local .
docker build -f services/ingestion_api/Dockerfile -t barion-ingestion:local .
```

The images run as numeric non-root user 10001 and listen on port8080. Override container command arguments when a host requires another port, for example `--port 10000`. Root `.dockerignore` excludes private env files, native outputs, local source/evaluation artifacts, node_modules and tests. Never pass provider keys as image build arguments or copy them into an image.

Python3.12 base tag follows patch updates. Before production publication, build and vulnerability-scan each image, review the resolved base digest and dependency findings, and pin the approved base digest for reproducible release artifacts. Container builds are separate from local Python tests; do not claim an image passed without running it.

## Gateway environment

Inject `BARION_ENV=production`, `BARION_AI_AUTH_MODE=supabase`, the exact HTTPS `SUPABASE_URL`, audience/lifetime settings, server `GEMINI_API_KEY`, selected generation/chat/embedding models and exact allowed web origins. Use the service env example as the variable contract; production does not auto-load dotenv files.

Generation and chat have bounded deadlines/retries. Embedding default is `gemini-embedding-001` with explicit dimensionality and retrieval task types. Health reports configuration and observed readiness; it never proves provider access or billing. Server provider keys remain outside clients and container layers.

## Ingestion environment

Inject `BARION_ENV=production`, `BARION_INGESTION_AUTH_MODE=supabase`, `SUPABASE_URL`, JWT audience/lifetime settings and exact `BARION_ALLOWED_ORIGINS`. Local unauthenticated mode is prohibited in production. Set processing concurrency/time budgets appropriate to deployment resources; parsing runs in terminable subprocesses.

Apply upstream upload/connection/time/rate limits and deployment-wide quotas. Per-process admission and identity maps do not supply multi-worker global enforcement. Do not expose the development loopback endpoint through an unauthenticated public tunnel.

## Client and provider configuration

Production public client env includes HTTPS gateway/ingestion URLs, model metadata, Supabase URL and publishable key. Legacy anon-key variable remains supported. Omit the local static gateway token. Configure canonical web `/auth/recovery` and installed native `barion://auth/recovery` redirects in Supabase.

Keep local study data ownership separate from optional account auth: cross-device sync and account-partitioned local libraries are not implemented. Learning backups exclude original uploaded documents.

## Required deployment evidence

1. Choose the existing deployment target/project and confirm authorization, resource budget and service identity.
2. Build/run/scan both images or validate equivalent root-context source deployment. No provider secrets in layers, logs, public JS or artifacts.
3. Configure HTTPS ingress, exact CORS, JWT issuer/JWKS/audience, quotas, timeouts and retention.
4. Verify gateway `/v1/health` and authenticated `/v1/auth-check`; verify ingestion `/health` and an authenticated synthetic PDF. Reject unsigned, expired, wrong-audience and unauthorized-origin requests.
5. After a capped inference budget is authorized, record synthetic generation/chat/embedding canaries, actual model, request ID, fallback and latency. Healthy configuration alone is insufficient.
6. Verify hosted web SQLite isolation headers, fresh signed native builds, real-device flows, monitoring and rollback. Preserve compatible learner data when rolling back; never downgrade a newer schema.
7. Complete independent medical review before clinical-quality or production-promotion claims. AI-provisional evaluation is not human truth.

No target is selected automatically, no paid infrastructure is provisioned, and missing credentials/device/reviewer evidence remain explicit release gates.
