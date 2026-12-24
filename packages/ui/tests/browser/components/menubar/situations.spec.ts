import { expect, test, type Page } from '../../fixtures';

const item = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true });

test.describe('Dropdown - leading elsewhere', () => {
  test('should hand focus to a dialog opened by an item', async ({
    render,
    page,
  }) => {
    await render('dialogFromItem');
    const trigger = page.getByRole('button', { name: 'Actions' });
    await trigger.press('Enter');
    await expect(item(page, 'Rename')).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused();
    await page.keyboard.press('Escape');

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  for (const change of ['removed', 'disabled', 'hidden']) {
    test(`should still close with Escape when its trigger is ${change}`, async ({
      render,
      run,
      page,
    }) => {
      await render('changingTrigger');
      await page.getByRole('button', { name: 'Actions' }).press('Enter');
      await expect(item(page, 'Rename')).toBeFocused();

      await run('change', change);
      await page.keyboard.press('Escape');

      await expect(page.getByRole('menu')).toHaveCount(0);
      // Keys still reach the page from wherever focus landed.
      await page.getByRole('button', { name: 'Next' }).focus();
      await expect(page.getByRole('button', { name: 'Next' })).toBeFocused();
    });
  }
});

test.describe('Menubar - inside a shadow root', () => {
  test('should follow arrows, submenus and item removal', async ({
    render,
    run,
    page,
  }) => {
    await render('inShadowRoot');
    await item(page, 'File').click();
    await item(page, 'New').focus();

    await run('remove');
    await expect(item(page, 'Open')).toBeFocused();

    await item(page, 'Share').focus();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, 'Mail')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(item(page, 'Share')).toBeFocused();
    await item(page, 'Open').focus();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, 'Undo')).toBeFocused();
  });
});

test.describe('Menubar - submenu by touch', () => {
  test.use({ hasTouch: true });

  test('should open a submenu and leave it by tapping', async ({
    render,
    page,
  }) => {
    await render('components/menubar/submenu#menus');
    await item(page, 'File').tap();
    await item(page, 'Share').tap();
    await expect(item(page, 'Mail 1')).toBeVisible();

    await item(page, 'Export').tap();
    await expect(item(page, 'PDF')).toBeVisible();
    await expect(item(page, 'Mail 1')).toHaveCount(0);

    await item(page, 'PDF').tap();
    await expect(page.getByRole('menu')).toHaveCount(0);
  });
});
