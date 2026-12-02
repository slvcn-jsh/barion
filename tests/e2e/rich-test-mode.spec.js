const { expect, test } = require('@playwright/test');

test.describe('rich test formats and advisory short-answer feedback', () => {
  test('exercises sequencing, matching, and advisory polarity checks end to end', async ({ page }) => {
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    const deckTitle = `Rich Test ${Date.now()}`;
    await page.goto('/deck/new', { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('Example: Renal physiology').fill(deckTitle);
    await page.getByPlaceholder('Short study goal or course context').fill('Sequencing matching recall verification');
    await page.getByRole('button', { name: 'Create & import cards' }).click();

    await expect(page.getByText('Bulk import', { exact: true }).first()).toBeVisible();
    await page.getByPlaceholder(/Front.*Back/).fill([
      'First-line asthma escalation?\tSABA prn -> Low-dose ICS -> ICS-LABA',
      'Adrenergic receptor actions?\tAlpha-1: Vasoconstriction; Beta-1: Increased contractility; Beta-2: Bronchodilation',
      'ACE inhibitors in pregnancy?\tAvoid in pregnancy due to fetal renal teratogenicity',
    ].join('\n'));
    await page.getByRole('button', { name: 'Import 3 cards' }).click();
    await expect(page.getByText('3 cards', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('First-line asthma escalation?', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Test This Set' }).click();
    await expect(page.getByRole('radio', { name: new RegExp(`${deckTitle}.*3 cards`) })).toBeVisible();
    await page.getByRole('radio', { name: new RegExp(deckTitle) }).click();
    await page.getByRole('radio', { name: /All cards/ }).click();
    await page.getByRole('radio', { name: /Adaptive mix/ }).click();
    await page.getByRole('radio', { name: /Front to back/ }).click();
    await page.getByRole('button', { name: 'Start test' }).click();

    await expect(page.getByText('QUESTION 1 OF 3')).toBeVisible();

    for (let index = 0; index < 3; index += 1) {
      if (await page.getByText('ORDER STEPS', { exact: true }).isVisible()) {
        await page.getByRole('button', { name: 'Move step 2 up' }).click();
        await page.getByRole('button', { name: 'Lock in order' }).click();
        await page.getByRole('button', { name: 'Confident', exact: true }).click();
      } else if (await page.getByText('MATCH CONCEPTS', { exact: true }).isVisible()) {
        await page.getByRole('button', { name: 'Match Alpha-1 with Vasoconstriction' }).click();
        await page.getByRole('button', { name: 'Match Beta-1 with Increased contractility' }).click();
        await page.getByRole('button', { name: 'Match Beta-2 with Bronchodilation' }).click();
        await page.getByRole('button', { name: 'Lock in matches' }).click();
        await page.getByRole('button', { name: 'Confident', exact: true }).click();
      } else {
        await expect(page.getByText('WRITTEN RECALL', { exact: true })).toBeVisible();
        await page.getByPlaceholder(/Recall the answer in your own words/).fill(
          'Give in pregnancy for fetal renal protection',
        );
        await page.getByRole('button', { name: 'Compare answer' }).click();
        await expect(page.getByText(/Check safety \/ negation/)).toBeVisible();
        await expect(page.getByText(/Polarity check:/)).toBeVisible();
        await expect(page.getByText(/Advisory comparison only/)).toBeVisible();
        await page.getByRole('button', { name: /I missed it/ }).click();
      }

      await page.getByRole('button', { name: /Next question|See results/ }).click();
    }

    await expect(page.getByText('TEST COMPLETE', { exact: true })).toBeVisible();
    await expect(page.getByText(/of 3 concepts recalled/)).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });

  test('renders source-grounded clinical vignettes in Clinical focus mode', async ({ page }) => {
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    await page.goto('/test', { waitUntil: 'domcontentloaded' });
    await page.getByRole('radio', { name: /Cardiovascular and endocrine pharmacology/ }).click();
    await page.getByRole('radio', { name: /All cards/ }).click();
    await page.getByRole('radio', { name: /Clinical focus/ }).click();
    await page.getByRole('radio', { name: /Front to back/ }).click();
    await page.getByLabel('Custom question count').fill('1');
    await page.getByRole('button', { name: 'Start test' }).click();

    await expect(page.getByText('CLINICAL VIGNETTE', { exact: true })).toBeVisible();
    await expect(page.getByText('SOURCE-GROUNDED CASE', { exact: true })).toBeVisible();
    await expect(page.getByText('Local source excerpt', { exact: true })).toBeVisible();
    await expect(page.getByText(/Sample PDF - page/).first()).toBeVisible();
    expect(runtimeErrors).toEqual([]);
  });

  test('opens Bari chat directly from a source detail page with offline source provenance', async ({ page }) => {
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().includes('Supabase env vars missing')) {
        runtimeErrors.push(message.text());
      }
    });

    await page.goto('/sources', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Open Barion demo pharmacology notes' }).click();
    await expect(page.getByRole('button', { name: 'Ask Bari about this source' })).toBeVisible();
    await page.getByRole('button', { name: 'Ask Bari about this source' }).click();

    await expect(page.getByLabel('Message Bari')).toBeVisible();
    await page.getByLabel('Message Bari').fill('What is the principal glucose-lowering action of metformin?');
    await page.getByLabel('Send message').click();

    await expect(page.getByText('Offline source excerpt', { exact: true })).toBeVisible();
    await expect(page.getByText('SOURCE EVIDENCE', { exact: true })).toBeVisible();
    const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);

    await page.getByLabel('Close Bari chat').click();
    await expect(page.getByLabel('Message Bari')).toBeHidden();
    expect(runtimeErrors).toEqual([]);
  });
});
