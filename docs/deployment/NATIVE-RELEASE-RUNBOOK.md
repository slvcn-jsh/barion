# Barion Native Android / iOS Release Runbook

Use this checklist to validate native configuration, optional mobile PDF/OCR extraction, physical device testing, and store signing.

---

## 1. Local Native Configuration Check

```powershell
npm run native:readiness
```

Confirms `app.json` (`com.barion.medstudy`, `scheme: barion`), `eas.json` profiles (`preview-apk`, `development-simulator`, `production`), `services/ingestion_api/Dockerfile`, and bounded Gradle/smoke scripts are intact.

---

## 2. Automated Cloud APK & Optional Mobile Extraction Backend

1. **Automated Preview APK CI:** Trigger **GitHub Actions → `android-preview-build`** ([`.github/workflows/android-preview-build.yml`](../../.github/workflows/android-preview-build.yml)) or push a `v*` tag to assemble an unsigned arm64 debug preview APK + SHA-256 checksum artifact on clean Linux runners without stressing local Windows RAM/disk.
2. **Slide-Image OCR Without a Second Service:** Slide-image OCR (`POST /v1/extract-image`) is built directly into the primary `barion-ai-gateway` Docker image (`tesseract-ocr` pre-installed), and `src/ingestion/ocr.ts` falls back cleanly to `EXPO_PUBLIC_BARION_AI_GATEWAY_URL`.
3. **Optional Separate `barion-ingestion-api` (for Mobile PDFs):** If deploying a dedicated PDF + OCR service, use [`services/ingestion_api/Dockerfile`](../../services/ingestion_api/Dockerfile) with `BARION_ENV=production`, `BARION_INGESTION_AUTH_MODE=supabase`, `SUPABASE_URL`, `BARION_ALLOWED_ORIGINS`, and `BARION_ENABLE_OCR=1`, then set `EXPO_PUBLIC_BARION_INGESTION_URL`.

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
