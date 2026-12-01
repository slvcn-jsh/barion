# Study Experience Release Checklist

Status: WEB/OFFLINE BASELINE PASSED; ANDROID DEBUG + RELEASE ASSEMBLE PASSED; NATIVE DEVICE GATE OPEN  
Date: 2026-10-24

## Automated gates

- [x] Full Jest: 57 suites / 303 tests.
- [x] TypeScript typecheck.
- [x] ESLint: 0 errors / 76 existing warnings.
- [x] `git diff --check`.
- [x] Default managed browser acceptance: 11/11.
- [x] Narrow mobile-sized browser acceptance at 320x700: 11/11.
- [x] AI-fallback browser acceptance: 3/3.
- [x] CI runs default and narrow viewport browser profiles.
- [x] Android debug assemble: `:app:assembleDebug --no-daemon --no-problems-report` (`BUILD SUCCESSFUL`, 491 actionable tasks; APK generated at `android/app/build/outputs/apk/debug/app-debug.apk`).
- [x] Android release assemble: `:app:assembleRelease --no-daemon --no-problems-report` (`BUILD SUCCESSFUL`, 794 actionable tasks; APK generated at `android/app/build/outputs/apk/release/app-release.apk`; package `com.barion.medstudy`, version `1.0.0`, target SDK 36).
- [x] Device-independent release artifact validation: `npm run native:release-verify` checks APK presence, package/version, target SDK, and SHA-256 through `aapt2`; it does not claim signing or device readiness.
- [x] Reproducible local release command: `npm run native:release-build` runs the existing generated Gradle release task and then artifact validation; it deliberately does not prebuild, clean, sign, install, launch, or publish.

## Study behavior covered

- Front-first reveal with prompt-specific accessibility naming.
- Visible keyboard focus for shared and rating controls.
- Serialized rating, short-term outcome, browse, and undo actions.
- Persistence failures do not advance queue or session optimistically.
- Durable review reload/resume and undo flows.
- Source-review hold behavior.
- Narrow viewport study flow.

## Explicitly open

- Native Android/iOS rendering and touch/gesture behavior (build proof does not replace device proof).
- Device-specific safe-area and keyboard behavior.
- Native accessibility service verification.
- Store signing and release-distribution validation (local release APK metadata is checked; signing/store proof remains open).

Android SDK `adb` is available at
`%LOCALAPPDATA%\\Android\\Sdk\\platform-tools\\adb.exe`, but `adb devices -l`
currently reports no attached device. No attached-device run was possible or inferred
from the APK build. Local AVD launch was also attempted; both configured AVDs
were blocked by an existing `snapshot.lock.lock` operation with emulator error
5 (access denied), so emulator validation remains open.

A workspace-scoped API 36 AVD was then created without touching those locked
AVDs. APK installation succeeded, but `com.barion.medstudy/.MainActivity` did
not remain foreground: Android reported an application startup ANR and killed
the process; the captured screen returned to the launcher. Native launch is
therefore **not passed**.

No native gate should be marked passed from browser evidence. No FSRS
calibration, provider change, generation redesign, or sub-topic model is part
of this checkpoint.

When a device is available, the bounded smoke runner is:

```powershell
npm run native:study-smoke -- -ListOnly
npm run native:study-smoke
```

The smoke command waits up to 60 seconds for both a live app process and a
foreground activity. Override that bound for a slower test target with
`-StartupTimeoutSeconds <seconds>`. A timeout or process exit is reported as a
failed diagnostic status; it is never treated as READY.

It fails closed with `BLOCKED_NO_DEVICE`, rejects ambiguous multi-device runs,
requires the app to remain foreground, and reports only install/launch
reachability. It does not certify native UI or accessibility behavior.
Cold adb-daemon startup is retried once when adb reports only its own startup
race; real adb failures remain fatal.

The release APK was assembled successfully in the current generated Android
workspace. Because `android/` is ignored/generated in this checkout, a clean
prebuild regeneration must be validated before treating this as a reproducible
release-build gate.

## Reproduction commands

```powershell
npm test -- --runInBand
npm run typecheck
npm run lint
npm run test:e2e
$env:BARION_E2E_VIEWPORT_WIDTH = '320'
$env:BARION_E2E_VIEWPORT_HEIGHT = '700'
npm run test:e2e
npm run test:e2e:ai-fallback
git diff --check
```
