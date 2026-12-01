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
