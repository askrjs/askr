import { expect, test, type Page } from '../../fixtures';

const activeRole = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute('role'));
const activeText = (page: Page) =>
  page.evaluate(() => document.activeElement?.textContent);

test.describe('Virtualized menus - scrolling the focused row away', () => {
  for (const name of ['Menu', 'Dropdown', 'Menubar menu']) {
    for (const [key, text] of [
      ['ArrowDown', 'Item 43'],
      ['ArrowUp', 'Item 41'],
    ]) {
      test(`should keep ${name} focus on the menu and go on with ${key}`, async ({
        page,
        render,
        run,
      }) => {
        await render(
          'components/virtualized-composites/behavior#disabledBoundary',
          { name, from: 1, to: 0, count: 200 }
        );
        await run('start', 42);

        await page.locator('[data-slot="virtual-list"]').hover();
        await page.mouse.wheel(0, 2000);

        await expect.poll(() => activeRole(page)).toBe('menu');
        await page.waitForTimeout(200);
        expect(await activeRole(page)).toBe('menu');
        // Nothing was chosen for the user.
        await page.mouse.wheel(0, -1000);
        await page.waitForTimeout(200);
        expect(await activeRole(page)).toBe('menu');

        await page.keyboard.press(key);
        await expect.poll(() => activeText(page)).toBe(text);
      });
    }

    test(`should wrap ${name} arrows to the far end of the list`, async ({
      page,
      render,
      run,
    }) => {
      await render(
        'components/virtualized-composites/behavior#disabledBoundary',
        { name, from: 1, to: 0, count: 200 }
      );
      await run('start', 0);

      await page.keyboard.press('ArrowUp');

      await expect.poll(() => activeText(page)).toBe('Item 199');
    });
  }
});
