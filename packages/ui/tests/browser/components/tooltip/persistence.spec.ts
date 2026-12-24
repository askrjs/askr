import { expect, test } from '../../fixtures';

test.describe('Tooltip - hover and focus persistence', () => {
  test('should stay open while the pointer is on its content', async ({
    render,
    page,
  }) => {
    await render('tooltip');
    const trigger = page.getByRole('button', { name: 'Help' });
    await trigger.hover();
    const content = page.getByRole('tooltip');
    await expect(content).toBeVisible();
    await page.waitForTimeout(100);

    const box = (await content.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 8,
    });
    await page.waitForTimeout(300);
    await expect(content).toBeVisible();

    await page.mouse.move(5, 5);
    await expect(content).toHaveCount(0);
  });

  test('should stay open while its trigger has keyboard focus', async ({
    render,
    page,
  }) => {
    await render('tooltip');
    await page.getByRole('button', { name: 'Help' }).focus();
    const content = page.getByRole('tooltip');
    await expect(content).toBeVisible();

    await page.getByRole('button', { name: 'Help' }).hover();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    await expect(content).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(content).toHaveCount(0);
  });

  test('should close after the pointer leaves a clicked trigger', async ({
    render,
    page,
  }) => {
    await render('tooltip');
    await page.getByRole('button', { name: 'Help' }).click();
    await expect(page.getByRole('tooltip')).toBeVisible();

    await page.mouse.move(5, 5);

    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });
});

test.describe('DismissableLayer - input composition', () => {
  test('should leave Escape that ends a composition to the input', async ({
    render,
    page,
  }) => {
    await render('composingDialog');
    const input = page.getByRole('textbox', { name: 'Text' });
    await expect(input).toBeFocused();

    await input.dispatchEvent('keydown', {
      key: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await page.waitForTimeout(50);
    await expect(page.getByRole('dialog')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('HoverCard - rerenders', () => {
  test('should not add an abort listener for every render', async ({
    render,
    run,
  }) => {
    await render('rerenderedHoverCard');

    expect(await run<number>('countAbortListeners')).toBeLessThan(5);
  });
});
