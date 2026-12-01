const { expect, test } = require('@playwright/test');

test.describe('shared accessibility regressions', () => {
  test('exposes a visible keyboard focus state on AppButton', async ({ page }) => {
    await page.goto('/data', { waitUntil: 'domcontentloaded' });

    const createBackup = page.getByRole('button', { name: 'Create backup', exact: true });
    await expect(createBackup).toBeVisible();

    let reachedByKeyboard = false;
    for (let index = 0; index < 60; index += 1) {
      await page.keyboard.press('Tab');
      reachedByKeyboard = await createBackup.evaluate((element) => document.activeElement === element);
      if (reachedByKeyboard) break;
    }

    expect(reachedByKeyboard).toBe(true);
    await expect(createBackup).toBeFocused();
    const focusStyles = await createBackup.evaluate((element) => {
      const style = window.getComputedStyle(element);
      return {
        role: element.getAttribute('role'),
        tabIndex: element.getAttribute('tabindex'),
        borderWidth: style.borderTopWidth,
        borderColor: style.borderTopColor,
      };
    });

    expect(focusStyles.role).toBe('button');
    expect(Number.parseFloat(focusStyles.borderWidth)).toBeGreaterThanOrEqual(2);
    expect(focusStyles.borderColor).not.toBe('rgba(0, 0, 0, 0)');
  });

  test('exposes ConfirmDialog name and named dismissal control', async ({ page }) => {
    const deckTitle = `Accessibility regression ${Date.now()}`;

    await page.goto('/deck/new', { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('Example: Renal physiology').fill(deckTitle);
    await page.getByPlaceholder('Short study goal or course context').fill('Accessibility regression deck');
    await page.getByRole('button', { name: 'Create & import cards' }).click();

    await expect(page.getByText('Bulk import', { exact: true }).first()).toBeVisible();
    await page.getByPlaceholder(/Front.*Back/).fill(
      'What is the sinoatrial node?\tIt initiates the normal heartbeat.',
    );
    await expect(page.getByText(/1 row ready - 1 card after cloze expansion/)).toBeVisible();
    await page.getByRole('button', { name: 'Import 1 card' }).click();

    await expect(page.getByText(deckTitle, { exact: true }).first()).toBeVisible();
    const trigger = page.getByRole('button', { name: 'Move deck to Trash', exact: true });
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await trigger.click();

    const dialog = page.getByRole('alert', { name: 'Move this deck to Trash?', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-label', 'Move this deck to Trash?');

    for (let index = 0; index < 4; index += 1) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }

    const dismiss = page.getByRole('button', { name: 'Close confirmation', exact: true });
    await expect(dismiss).toBeVisible();
    await expect(dismiss).toHaveAttribute('aria-label', 'Close confirmation');

    await dismiss.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('avoids horizontal overflow across core routes', async ({ page }) => {
    const routes = ['/', '/sources', '/privacy', '/data', '/courses', '/modes', '/test', '/card/new', '/analytics', '/library'];
    for (const route of routes) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('#root')).toBeVisible();
      await page.waitForTimeout(300);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(metrics.scrollWidth, `Horizontal overflow on ${route}`).toBeLessThanOrEqual(metrics.innerWidth + 1);
    }
  });

  test('traps keyboard focus and Escape dismissal in paste notes dialog', async ({ page }) => {
    await page.goto('/sources', { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: /Paste text/i });
    await expect(trigger).toBeVisible();
    await trigger.click({ force: true });

    const dialog = page.locator('#paste-notes-dialog');
    await expect(dialog).toBeVisible();

    for (let index = 0; index < 3; index += 1) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});
