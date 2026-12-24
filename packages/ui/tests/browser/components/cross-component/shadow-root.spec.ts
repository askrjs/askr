import { expect, test } from '../../fixtures';

test.describe('Overlays inside a shadow root', () => {
  test('should treat a press inside a popover as inside', async ({
    page,
    render,
    run,
  }) => {
    await render('popoverInShadow');
    await page.getByRole('button', { name: 'Open popover' }).click();
    const inside = page.getByRole('button', { name: 'Inside' });
    await inside.click();

    expect(await run('presses')).toBe(1);
    await expect(inside).toBeAttached();

    await page.getByRole('button', { name: 'Open popover' }).click();
    await expect(inside).not.toBeAttached();
  });

  test('should keep a dialog open and move focus with Tab', async ({
    page,
    render,
  }) => {
    await render('dialogInShadow');
    await page.getByRole('button', { name: 'Open dialog' }).click();
    const one = page.getByRole('button', { name: 'One' });
    const two = page.getByRole('button', { name: 'Two' });
    await one.click();
    await expect(two).toBeAttached();

    // Only the wrap is the dialog's doing: WebKit does not Tab onto buttons.
    await two.focus();
    await page.keyboard.press('Tab');
    await expect(one).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(two).toBeFocused();
  });

  for (const [trigger, item] of [
    ['Open dropdown', 'menuitem'],
    ['Open select', 'option'],
  ] as const) {
    test(`should close on a second press of its trigger: ${trigger}`, async ({
      page,
      render,
    }) => {
      await render('menusInShadow');
      const button = page.locator('button', { hasText: trigger });
      await button.click();
      await expect(page.getByRole(item)).toBeVisible();

      await button.click();
      await expect(page.getByRole(item)).not.toBeAttached();
    });
  }
});
