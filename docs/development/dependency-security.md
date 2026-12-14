# Dependency security maintenance

Barion stays on Expo SDK 57. Compatible SDK patches and transitive package updates are recorded in `package-lock.json`. Run `npm ci`, `npm run test:scripts`, `npx expo install --check`, and the normal application checks after any dependency change.

## URI decoder compatibility backport

Expo Router 57 uses CommonJS `query-string@7`, which expects `require('decode-uri-component')` to return a function. The patched upstream decoder, version 0.5.1, is ESM. A direct version override breaks that consumer. A Router major upgrade requires a separate Expo migration.

`patches/decode-uri-component-0.5.1.cjs` contains upstream 0.5.1 with only its default export adapted to CommonJS. The upstream MIT license is retained beside it. Both malformed-percent denial-of-service fixes come from upstream. Source: <https://github.com/SamVerschueren/decode-uri-component/tree/v0.5.1>.

The `postinstall` script applies this source to the reviewed 0.2.2 dependency. It verifies the original SHA-256, accepts an already-applied identical patch, and refuses unknown versions or bytes. It does not change dependency version metadata or suppress npm advisories. The setup check fails when this backport is missing. Do not ship installs made with `--ignore-scripts` without explicitly running `node scripts/apply-security-backports.js` and its tests.

Tests exercise the installed decoder through the actual CommonJS `query-string` consumer, including Unicode, malformed input and a bounded adversarial run. Browser and export acceptance cover the Router bundle.

Remove the backport when a compatible Router release adopts a fixed CommonJS-compatible dependency or after a separately validated Expo migration. First update the lockfile and consumer tests; then remove the patch, installer, setup assertion and this exception together. Do not silently bypass the installer's unexpected-version failure.

## Advisory disposition

Audit-time compatible updates remove the `shell-quote` critical advisory and several high-severity tooling dependencies. The npm report still flags the URI package and its ancestors by version; the backport above repairs their executed decoder without hiding those report entries. Keep this distinction in release evidence.

Moderate tooling advisories affecting fingerprint/glob/minimatch and development tunneling must be tracked against compatible upstream releases. Do not follow an automated recommendation to downgrade Expo or force a Router major upgrade merely to reduce counts. Before release, rerun `npm audit --omit=dev --json` and review actual dependency paths, affected operations and exposed inputs. No blanket production-readiness claim follows from a lower advisory count.

## `cross-spawn@7.0.6` -> `7.1.2` remediation (M1B)

Prior M1A investigation identified `cross-spawn@7.0.6` (`7.0.0 - 7.1.0`, fixed in `>=7.1.1`) across **1 critical** (`GHSA-ghv9-86vm-4v8m`) and **2 high** (`GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`) Windows command/argument injection advisories, with confirmed Windows development-host and CI tooling exposure across four transitive chains (`@expo/spawn-async`, `@react-native/debugger-shell`, `eslint`, and `execa`).

In **M1B**, `package-lock.json` was updated surgically (`npm update cross-spawn --package-lock-only`) from `cross-spawn@7.0.6` to `cross-spawn@7.1.2` with `package.json` and all other locked packages untouched:

- `npm ci`: passes cleanly and applies the verified URI-decoding security backport.
- `npm ls cross-spawn`: all four transitive chains resolve to `cross-spawn@7.1.2`.
- `npx expo install --check`: passes (`Dependencies are up to date`).
- Before (`7.0.6`) -> After (`7.1.2`) audit counts:
  - `npm audit --omit=dev --json`: `1 critical, 3 high, 26 moderate (30 total)` -> **`0 critical, 3 high, 26 moderate (29 total)`**
  - `npm audit --json`: `1 critical, 3 high, 31 moderate (35 total)` -> **`0 critical, 3 high, 31 moderate (34 total)`**

## Remaining dependency risk triage (M1B)

1. **Client-runtime (browser & mobile):**
   - `decode-uri-component@0.2.2` (`high`, 3 audit entries via `query-string` and `expo-router`): actively patched at runtime by `patches/decode-uri-component-0.5.1.cjs` (`postinstall`), tested against malformed-percent input and `query-string`.
   - Zero other unmitigated JavaScript client-runtime advisories remain.
2. **Server-runtime (Python — reclassified as M1 release blockers, hotfix merged to `master`, verified live):**
   - **Advisories & M1 classification:** Security review reclassified Starlette (`CVE-2026-48710` CISA KEV BadHost, `CVE-2026-54282`, `CVE-2026-54283`; fixed `>=1.3.1`, requiring FastAPI `>=0.133.0`), PyJWT (`CVE-2026-32597` RFC 7515 `crit` bypass, `CVE-2026-103001` options mutation; fixed `>=2.14.0` / `2.15.1`), and `python-multipart` (`CVE-2026-42561` unbounded part headers DoS; fixed `>=0.0.27`) as **M1 release blockers**.
   - **Released hotfix & actual Render auto-deploy behavior:** Isolated PR `#39` (`hotfix/backend-security-m1b`) merged to `origin/master` at `3b8edcd01b43365debb608cdafca5394619c6b76` and was released and verified on Render (`srv-dc7sgu95efls739jr17g`, `https://barion.onrender.com`, deployment `dep-dcfu0nnb9u1s73d87lrg`). Although `render.yaml` declares `autoDeploy: false`, live Render service `srv-dc7sgu95efls739jr17g` (`barion`) has dashboard auto-deploy enabled on commits to `master` (documented in `render.yaml`). `barion-ai-gateway.onrender.com` and `barion-ingestion-api.onrender.com` returned `HTTP 404` (inactive/unprovisioned hostnames; removed from `vercel.json`).
   - **Synchronized remediation (now on `master` `3b8edcd`):** Both `services/ai_gateway/requirements.txt` and `services/ingestion_api/requirements.txt` are synchronized at `fastapi==0.168.0`, `starlette==1.10.0`, `PyJWT[crypto]==2.15.1`, `python-multipart==0.0.34`, and `uvicorn[standard]==0.56.0` (maintaining single-environment compatibility with `services/card_benchmark/requirements.txt` in `.github/workflows/quality.yml`). Both FastAPI apps set `redirect_slashes=False`, replace `request.url.path` in security middleware with `Host`-independent normalized ASGI scope paths (`normalized_scope_path`), enforce bounded streaming request limits with negative `Content-Length` rejection (`enforce_body_limit`), and enforce route-level `Depends(...)` authentication + origin validation on `services/ingestion_api` `/v1/extract` and `/v1/extract-image` without double-charging quota. The backend remediation was delivered by PR `#39`; it does not depend on the M1 working tree landing. Disposition of superseded Dependabot PRs `#28`, `#29`, `#31` (and duplicate `#30`) is separate repository maintenance; their current open/closed states were not rechecked during M1C corrections.
3. **Development & build-host tooling (zero client runtime exposure):**
   - `minimatch` (`7.0.0 - 11.0.7`, `moderate`, via `@expo/fingerprint` -> `expo`): CLI fingerprinting/prebuild tooling only.
   - `terser` (`5.0.0 - 5.51.2`, `moderate`, input sourcemap `sourcesContent` leak): Metro/bundler build-time tooling only.
   - `glob` (`<=14.0.5`, `moderate`, via `jest` / `test-exclude` / `babel-plugin-module-resolver`): test/babel tooling only (appears under `--omit=dev` because `package-lock.json` marks `jest`/`@testing-library/react-native` peer metadata as `devOptional`).
   - `uuid` (`<11.1.1`, `moderate`, via `@expo/ngrok`): `devDependencies` tunnel tooling only.
4. **Non-applicable / Expo-SDK-coupled Dependabot PRs (do not merge in M1B):**
   - Hold/reject for Expo SDK 57 compatibility: `#34` (`react`/`react-native-reanimated`/`react-native-worklets`), `#36` (`ts-fsrs@6.0.1`, breaking `FSRS.get_retrievability` API change), `#37` (`eslint@10`, crashes `eslint-config-expo`), `#38` (`typescript@7`, fails `expo install --check`).
   - Compatible/routine PRs deferred to M2: `#23`, `#24`, `#26`, `#33`, `#35`, plus workflow dispatch-tested `#25` and `#27` (close `#30` and `#32` as duplicates).

## Dependabot security-alert settings & recommendation

Read-only inspection of `slvcn-jsh/barion` (without modifying repository settings):

- `.github/dependabot.yml` is already configured and actively opens scheduled **version-update PRs** across npm, pip, and GitHub Actions ecosystems.
- Repository-level `GET /repos/slvcn-jsh/barion/vulnerability-alerts` (**Dependabot alerts**): **disabled** (`HTTP 404`, `"Vulnerability alerts are disabled."`).
- Repository-level `GET /repos/slvcn-jsh/barion/automated-security-fixes` (**Dependabot security updates**): **disabled** (`{"enabled": false, "paused": false}`).

**Recommendation:** Enable GitHub **Dependabot alerts** (`vulnerability-alerts`) so advisory notifications (including transitive npm and Python CVEs) surface immediately alongside `.github/dependabot.yml` version updates. Keep **Dependabot security updates** (`automated-security-fixes`) carefully gated or disabled for packages constrained by Expo SDK 57 (`decode-uri-component` backport compatibility and `eslint@9`/`react` pins), while manually reviewing automated security PRs if enabled on Python services. Do not rely solely on scheduled version PRs or ad-hoc `npm audit` checks.

## Web Content Security Policy (`vercel.json`)

`vercel.json` enforces the following `Content-Security-Policy` on `/(.*)` alongside `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: credentialless`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`:

```text
default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' data: blob: https://tzikqkxzorpazvqhobwp.supabase.co https://barion.onrender.com
```

Documented minimal unavoidable allowances (no `'unsafe-eval'`, no `'unsafe-inline'` in `script-src`, no wildcard `*`, `https:`, `https://*.supabase.co`, or `https://*.onrender.com`, and unverified Render hostnames removed):

- `script-src 'self' 'wasm-unsafe-eval'`: required by `expo-sqlite` Web `wa-sqlite.wasm` WebAssembly compilation; JavaScript `eval()`/`new Function()` remains blocked.
- `style-src 'self' 'unsafe-inline'`: required by Expo Router's `<style id="expo-reset">` shell and React Native Web dynamic style sheet injection.
- `img-src 'self' data: blob:` and `font-src 'self' data:`: required for bundled/extracted assets, slide-image OCR previews, and vector/font resources.
- `worker-src 'self' blob:`: required actively at runtime because Expo Metro's static production web export bootstraps `expo-sqlite`'s OPFS worker via `URL.createObjectURL(new Blob(["importScripts(...)"]))`. (Note: `@supabase/realtime-js` also bundles an unused default `blob:` keepAlive worker class in `dist/_expo/static/js/web/entry-*.js`, which is not invoked by Barion's client auth/snapshot flows.) `script-src` remains strictly `'self' 'wasm-unsafe-eval'`.
- `connect-src 'self' data: blob: https://tzikqkxzorpazvqhobwp.supabase.co https://barion.onrender.com`: required for pasted-note `data:` URI reads (`sourceRepository.ts`), local `blob:` asset/file reads, the verified Barion Supabase project (`https://tzikqkxzorpazvqhobwp.supabase.co`), and the verified owned Render AI gateway (`https://barion.onrender.com`). Unverified `barion-ai-gateway.onrender.com` and `barion-ingestion-api.onrender.com` hostnames were removed. Local Playwright CSP tests verify connectivity using mocked network responses; live deployment headers and endpoints await post-release `live-deploy-verify.yml`.
