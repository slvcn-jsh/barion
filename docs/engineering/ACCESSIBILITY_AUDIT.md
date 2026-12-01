# Accessibility Audit — Shared Action Surfaces

Scope: `src/components/AppButton.tsx` and `src/components/ConfirmDialog.tsx`.
This is a source-level audit plus deterministic component regression coverage;
native-device and browser assistive-technology verification remain separate.

## Checks

- **Keyboard navigation: Pass** — `AppButton` remains a native `Pressable`, exposes a disabled state, and now renders a two-pixel visible focus border when focused.
- **Focus trapping: Pass** — `ConfirmDialog` keeps Tab focus inside its rendered alert while open, handles Escape dismissal on web, and restores focus to the trigger after dismissal. Native `Modal` dismissal remains wired through `onRequestClose`.
- **Semantics: Pass** — dialog content is named and exposed as an alert surface; backdrop dismissal is a named button with a non-destructive hint; no custom ARIA roles were introduced.
- **Contrast: Pass for audited static pairs** — primary button `#1d5fd1`/white is 5.82:1; danger button `#c43d4b`/white is 5.10:1; light-surface focus border `#1d5fd1` is 5.82:1. Previous blue/coral button pairs were below 4.5:1 and were not retained.

## Remediated code

```tsx
<Pressable
  accessibilityLabel={accessibilityLabel ?? label}
  accessibilityRole="button"
  accessibilityState={{ disabled }}
  onBlur={() => setFocused(false)}
  onFocus={() => setFocused(true)}
  ...
/>

<View
  accessibilityLabel={title}
  accessibilityRole="alert"
  accessibilityViewIsModal
>
```

Regression coverage:

- `src/components/__tests__/AppButton.test.tsx`
- `src/components/__tests__/ConfirmDialog.test.ts`
- `tests/e2e/accessibility.spec.js` — browser focus styling, rendered alert
  naming, named close control, and dismissal behavior.

The browser run also exposed a web hit-testing defect: the full-screen
backdrop dismissal surface could intercept clicks intended for dialog content.
The dialog now includes an explicit, visible `Close confirmation` button above
the backdrop layer. The backdrop remains available for outside-click dismissal
under a separate accessible name.

Current browser proof:

- `npx playwright test tests/e2e/accessibility.spec.js --config=playwright.config.js`
- 2 tests passed against the running Expo web application.

The source-level `accessibilityViewIsModal` flag is covered by the component
test. React Native Web does not currently emit an `aria-modal` attribute for
this view, so the browser test verifies the rendered alert name and behavior
without claiming that attribute is present.

No application state, navigation, generation, verifier, or readiness behavior
was changed.
