# Barion Native Android / iOS Release Runbook

Use this checklist to validate native configuration, optional mobile PDF/OCR extraction, physical device testing, and store signing.

---

## 1. Local Native Configuration Check

```powershell
npm run native:readiness
```

Confirms `app.json` (`com.barion.medstudy`, `scheme: barion`), `eas.json` profiles (`preview-apk`, `development-simulator`, `production`), `services/ingestion_api/Dockerfile`, and bounded Gradle/smoke scripts are intact.

---

## 2. Optional Mobile PDF & Image OCR Backend (`barion-ingestion-api`)

1. Web PDF extraction runs in the browser at $0 extra backend cost. For native iOS/Android PDF & slide-image OCR imports, deploy a second free Render Web Service using [`services/ingestion_api/Dockerfile`](../../services/ingestion_api/Dockerfile) from the repository root context.
2. Required Render environment variables:
   - `BARION_ENV=production`
   - `BARION_INGESTION_AUTH_MODE=supabase`
   - `SUPABASE_URL=https://<your-project>.supabase.co`
   - `BARION_ALLOWED_ORIGINS=https://<your-vercel-domain>`
   - Optional: `BARION_ENABLE_OCR=1` (when Tesseract binary is installed in container)
3. Set `EXPO_PUBLIC_BARION_INGESTION_URL=https://<your-ingestion-service>.onrender.com` in native build env.

---

## 3. Android Release Assembly & Physical Device Acceptance

1. Configure your production Android keystore / EAS signing credentials (`npm run eas:login`).
2. Assemble and verify locally (bounded to protect 8 GB hosts):
   ```powershell
   npm run native:release-build
   npm run native:release-verify
   ```
3. Attach a USB-debugging physical device and run smoke acceptance:
   ```powershell
   npm run native:study-smoke
   ```
4. Complete real-device manual verification before store submission:
   - Cold start, offline launch, PDF/text import, FSRS review/undo, backup/restore, reminder permission recovery.
   - Safe areas, soft keyboard overlap, large text accessibility scaling, tablet/landscape layout, TalkBack (Android) / VoiceOver (iOS).
