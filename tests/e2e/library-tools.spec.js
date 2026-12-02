const { expect, test } = require('@playwright/test');

test.describe('library tools and mastery analytics', () => {
  test('renders mastery analytics and supports card tagging, editing, revision restore, and tag browsing', async ({ page }) => {
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    await page.goto('/analytics', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Mastery and workload', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Mastery breakdown', { exact: true })).toBeVisible();
    await expect(page.getByText('FSRS workload forecast', { exact: true })).toBeVisible();
    await expect(page.getByText('Smart Generation history', { exact: true })).toBeVisible();
    const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);

    const deckTitle = `Library Tools ${Date.now()}`;
    await page.goto('/deck/new', { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('Example: Renal physiology').fill(deckTitle);
    await page.getByPlaceholder('Short study goal or course context').fill('Tag and revision test');
    await page.getByRole('button', { name: 'Create & import cards' }).click();

    await expect(page.getByText('Bulk import', { exact: true }).first()).toBeVisible();
    await page.getByPlaceholder(/Front.*Back/).fill(
      'Original front prompt?\tOriginal back answer.',
    );
    await page.getByRole('button', { name: 'Import 1 card' }).click();
    await expect(page.getByText('Original front prompt?', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByPlaceholder('Question').fill('Updated front prompt?');
    await page.getByPlaceholder('Answer').fill('Updated back answer.');
    await page.getByRole('button', { name: 'Save edits', exact: true }).click();
    await expect(page.getByText('Updated front prompt?', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'History & tags', exact: true }).click();
    await expect(page.getByText('Card tags', { exact: true })).toBeVisible();

    await page.getByLabel('Add card tag').fill('cardiology');
    await page.getByRole('button', { name: 'Add tag', exact: true }).click();
    await expect(page.getByText('#cardiology', { exact: true })).toBeVisible();

    await expect(page.getByText('Saved revisions (1)', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Restore revision', exact: true }).click();
    await expect(page.getByRole('alert', { name: 'Restore this saved revision?' })).toBeVisible();
    await page.getByRole('button', { name: 'Restore revision', exact: true }).last().click();
    await expect(page.getByText('Original front prompt?', { exact: true })).toBeVisible();
    await expect(page.getByText('Saved revisions (2)', { exact: true })).toBeVisible();

    await page.goto('/library', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Tag browser', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '#cardiology (1)', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '#cardiology (1)', exact: true }).click();
    await expect(page.getByText('Original front prompt?', { exact: true })).toBeVisible();

    expect(runtimeErrors).toEqual([]);
  });
});
