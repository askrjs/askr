import { expect, test } from '../../fixtures';

test.describe('FocusScope - focus restoration', () => {
  test('should leave focus where it is when an overlay closes from elsewhere', async ({
    render,
    run,
    page,
  }) => {
    await render('programmaticClose');
    await page.getByRole('button', { name: 'Trigger' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByTestId('elsewhere').focus();

    await run('close');

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('elsewhere')).toBeFocused();
  });

  test('should restore the trigger when focus is inside the closing overlay', async ({
    render,
    run,
    page,
  }) => {
    await render('programmaticClose');
    await page.getByRole('button', { name: 'Trigger' }).click();
    await page.getByRole('button', { name: 'Inside' }).focus();

    await run('close');

    await expect(page.getByRole('button', { name: 'Trigger' })).toBeFocused();
  });

  test('should not pull focus back to a collapsible trigger that opens late', async ({
    render,
    run,
    page,
  }) => {
    await render('lateCollapsible');
    const trigger = page.getByRole('button', { name: 'Toggle' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('elsewhere').focus();

    await run('open');

    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.waitForTimeout(50);
    await expect(page.getByTestId('elsewhere')).toBeFocused();
  });

  test('should reach a summary inside a trapped dialog', async ({
    render,
    page,
  }) => {
    await render('summaryDialog');
    await expect(page.getByRole('button', { name: 'First' })).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(page.locator('summary').first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'First' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('summary').first()).toBeFocused();
  });

  test('should focus the dialog itself when it has nothing focusable', async ({
    render,
    page,
  }) => {
    await render('emptyDialog');
    await page.getByRole('button', { name: 'Open' }).click();
    const dialog = page.getByRole('dialog', { name: 'Notice' });
    await expect(dialog).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(dialog).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Open' })).toBeFocused();
  });

  test('should let the keyboard into a hover card above a modal dialog', async ({
    render,
    page,
  }) => {
    await render('hoverCardInDialog');
    const trigger = page.getByRole('button', { name: 'preview' });
    await trigger.focus();
    await expect(page.getByRole('link', { name: 'card link' })).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'card link' })).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await expect(trigger).toBeFocused();
  });

  test('should not read the style of every element while trapping Tab', async ({
    render,
    run,
  }) => {
    await render('largeDialog');

    const result = await run<{ reads: number; focused: string }>(
      'countStyleReads'
    );

    expect(result.focused).toBe('First');
    expect(result.reads).toBeLessThan(100);
  });
});
