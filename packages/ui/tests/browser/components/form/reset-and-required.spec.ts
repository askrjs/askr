import { expect, test } from '../../fixtures';

test.describe('Form controls - native form behaviour', () => {
  test('should keep values when the form cancels its reset', async ({
    render,
    run,
    page,
  }) => {
    await render('cancelledReset');
    const check = page.getByRole('checkbox', { name: 'Check' });
    const toggle = page.getByRole('switch', { name: 'Switch' });
    const b = page.getByRole('radio', { name: 'B' });
    await check.click();
    await toggle.click();
    await b.click();

    await page.getByRole('button', { name: 'Reset' }).click();
    await page.waitForTimeout(50);

    await expect(check).toBeChecked();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(b).toHaveAttribute('aria-checked', 'true');

    await run('allow');
    await page.getByRole('button', { name: 'Reset' }).click();

    await expect(check).not.toBeChecked();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(b).toHaveAttribute('aria-checked', 'false');
  });

  test('should arrow past a radio whose selection the parent refuses', async ({
    render,
    run,
    page,
  }) => {
    await render('refusingRadios');
    await page.getByRole('radio', { name: 'A' }).focus();

    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: 'B' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('radio', { name: 'C' })).toBeFocused();

    expect(await run('changes')).toEqual(['b', 'c']);
  });

  test('should mirror arrows for a right-to-left radio group', async ({
    render,
    page,
  }) => {
    await render('rtlRadios');
    await page.getByRole('radio', { name: 'A' }).focus();

    await page.keyboard.press('ArrowLeft');

    await expect(page.getByRole('radio', { name: 'B' })).toBeFocused();
  });

  test('should reset with a form inside a shadow root', async ({
    render,
    page,
  }) => {
    await render('shadowReset');
    const toggle = page.getByRole('switch', { name: 'Switch' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    await page.getByRole('button', { name: 'Reset' }).click();

    await expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});
