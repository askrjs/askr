import { expect, test, type Page } from '../../fixtures';

const item = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true });

async function openFile(page: Page) {
  await item(page, 'File').click();
  await expect(item(page, 'New')).toBeVisible();
}

for (const dir of ['ltr', 'rtl']) {
  const next = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
  const previous = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';

  test.describe(`Menubar - submenus (${dir})`, () => {
    test('should move between menus with the horizontal arrows', async ({
      render,
      page,
    }) => {
      await render('menus', { dir });
      await openFile(page);
      await item(page, 'New').focus();

      await page.keyboard.press(next);
      await expect(item(page, 'Undo')).toBeVisible();
      await expect(item(page, 'New')).toHaveCount(0);
      await expect(item(page, 'Undo')).toBeFocused();

      await page.keyboard.press(previous);
      await expect(item(page, 'New')).toBeFocused();
    });

    test('should leave a submenu item for the next menu', async ({
      render,
      page,
    }) => {
      await render('menus', { dir });
      await openFile(page);
      await item(page, 'Share').focus();
      await page.keyboard.press(next);
      await expect(item(page, 'Mail 1')).toBeFocused();

      await page.keyboard.press(previous);
      await expect(item(page, 'Share')).toBeFocused();
      await expect(item(page, 'Mail 1')).toHaveCount(0);

      await page.keyboard.press(next);
      await expect(item(page, 'Mail 1')).toBeFocused();
      await page.keyboard.press(next);
      await expect(item(page, 'Undo')).toBeFocused();
      await expect(item(page, 'Mail 1')).toHaveCount(0);
    });

    test('should open a submenu beside its parent menu', async ({
      render,
      page,
    }) => {
      await render('menus', { dir });
      await openFile(page);
      await item(page, 'Share').hover();
      await expect(item(page, 'Mail 1')).toBeVisible();

      const parent = (await item(page, 'Share').boundingBox())!;
      await expect
        .poll(async () => {
          const child = (await item(page, 'Mail 1').boundingBox())!;
          return dir === 'rtl'
            ? child.x + child.width <= parent.x + 1
            : child.x >= parent.x + parent.width - 1;
        })
        .toBe(true);
    });
  });
}

test.describe('Menubar - submenu pointer', () => {
  test('should keep a submenu open while the pointer heads into it', async ({
    render,
    page,
  }) => {
    await render('menus');
    await openFile(page);
    await item(page, 'Share').hover();
    await expect(item(page, 'Mail 5')).toBeVisible();
    await page.waitForTimeout(100);

    const target = (await item(page, 'Mail 5').boundingBox())!;
    await page.mouse.move(
      target.x + target.width / 2,
      target.y + target.height / 2,
      { steps: 12 }
    );
    await page.waitForTimeout(400);

    await expect(item(page, 'Mail 5')).toBeVisible();
    await expect(item(page, 'Share')).toHaveAttribute('aria-expanded', 'true');
  });

  test('should switch submenus when the pointer rests on another', async ({
    render,
    page,
  }) => {
    await render('menus');
    await openFile(page);
    await item(page, 'Share').hover();
    await expect(item(page, 'Mail 1')).toBeVisible();

    await item(page, 'Export').hover();

    await expect(item(page, 'PDF')).toBeVisible();
    await expect(item(page, 'Mail 1')).toHaveCount(0);
  });

  test('should close a submenu when the pointer rests on a sibling item', async ({
    render,
    page,
  }) => {
    await render('menus');
    await openFile(page);
    await item(page, 'Share').hover();
    await expect(item(page, 'Mail 1')).toBeVisible();

    await item(page, 'Quit').hover();

    await expect(item(page, 'Mail 1')).toHaveCount(0);
    await expect(item(page, 'Quit')).toBeVisible();
  });

  for (const name of ['Quit', 'New']) {
    test(`should focus ${name} when the pointer closes a focused submenu`, async ({
      render,
      page,
    }) => {
      await render('menus');
      await openFile(page);
      await item(page, 'Share').focus();
      await page.keyboard.press('ArrowRight');
      await expect(item(page, 'Mail 1')).toBeFocused();

      await item(page, name).hover();

      await expect(item(page, 'Mail 1')).toHaveCount(0);
      await page.waitForTimeout(50);
      await expect(item(page, name)).toBeFocused();
    });
  }

  test('should not reopen a menu that closed while the pointer waited', async ({
    render,
    page,
  }) => {
    await render('menus');
    await openFile(page);
    await item(page, 'Share').hover();
    await expect(item(page, 'Mail 1')).toBeVisible();

    await item(page, 'Export').hover();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);

    await expect(page.getByRole('menu')).toHaveCount(0);
  });
});

test.describe('Menus - removing the focused item', () => {
  for (const kind of ['menu', 'dropdown', 'menubar']) {
    test(`should move focus to the next item of a ${kind}`, async ({
      render,
      run,
      page,
    }) => {
      await render('removal');
      await run('show', kind);
      if (kind === 'menubar') await item(page, 'File').click();
      await item(page, 'b').focus();

      await run('remove');

      await expect(item(page, 'b')).toHaveCount(0);
      await expect(item(page, 'c')).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(item(page, 'a')).toBeFocused();
    });
  }

  test('should not claim focus when a menu item is removed unfocused', async ({
    render,
    run,
    page,
  }) => {
    await render('removal');
    await run('show', 'menu');
    await item(page, 'b').focus();
    await page.getByTestId('elsewhere').focus();

    await run('remove');

    await expect(item(page, 'b')).toHaveCount(0);
    await expect(page.getByTestId('elsewhere')).toBeFocused();
  });
});
