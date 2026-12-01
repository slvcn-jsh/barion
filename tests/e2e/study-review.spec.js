const { expect, test } = require('@playwright/test');

test.describe('durable study review flow', () => {
  test('persists a scheduled rating when the study screen reloads', async ({ page }) => {
    const runtimeErrors = collectRuntimeErrors(page);

    await startAutopilot(page);
    await page.getByRole('button', { name: 'Reveal', exact: true }).click();
    await page.getByRole('button', { name: /^Good\b/ }).click();

    await expect(page.getByText(/1\/\d+ complete/i)).toBeVisible();
    await page.reload({ waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Saved plan resumed')).toBeVisible();
    await expect(page.getByText(/1\/\d+ complete/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reveal', exact: true })).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });

  test('undoes a scheduled rating and restores the card after reload', async ({ page }) => {
    const runtimeErrors = collectRuntimeErrors(page);

    await startAutopilot(page);
    await page.getByRole('button', { name: 'Reveal', exact: true }).click();
    await page.getByRole('button', { name: /^Good\b/ }).click();
    await expect(page.getByRole('button', { name: 'Undo Last Rating', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Undo Last Rating', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Reveal', exact: true })).toBeVisible();
    await expect(page.getByText(/0\/\d+ complete/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Undo Last Rating', exact: true })).toHaveCount(0);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/0\/\d+ complete/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reveal', exact: true })).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });
});

async function startAutopilot(page) {
  await page.goto('/study?mode=autopilot', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reveal', exact: true })).toBeVisible();
}

function collectRuntimeErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('Failed to load resource')) {
      errors.push(message.text());
    }
  });
  return errors;
}
