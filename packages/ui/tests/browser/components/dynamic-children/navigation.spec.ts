import { expect, test, type Page } from '../../fixtures';

async function focusFirst(page: Page, family: string) {
  if (['Select', 'Dropdown', 'Menubar'].includes(family)) {
    await page.getByText('Open', { exact: true }).click();
  }
  await page.getByText('Apple', { exact: true }).focus();
}

for (const family of [
  'Menu',
  'Dropdown',
  'Menubar',
  'MenubarTrigger',
  'Select',
  'RadioGroup',
  'ToggleGroup',
  'Accordion',
]) {
  for (const [operation, names] of [
    ['reorder', ['Apple', 'Cherry', 'Berry']],
    ['moving the focused item', ['Cherry', 'Apple', 'Berry']],
    ['remove', ['Apple', 'Cherry']],
    ['insert', ['Apple', 'Dates', 'Berry', 'Cherry']],
  ] as const) {
    test(`${family} follows keyed item order after ${operation}`, async ({
      render,
      run,
      page,
    }) => {
      await render('collection', { family });
      await focusFirst(page, family);
      await run('update', names);
      const items = page.getByText(/^(Apple|Berry|Cherry|Dates)$/);
      await expect(items).toHaveText([...names]);
      const controls = await items.evaluateAll((nodes) =>
        nodes.map((node) => ({
          id: node.id,
          tabIndex: (node as HTMLElement).tabIndex,
        }))
      );
      expect(new Set(controls.map((control) => control.id)).size).toBe(
        names.length
      );
      expect(controls.filter((control) => control.tabIndex === 0)).toHaveLength(
        family === 'Accordion' ? names.length : 1
      );
      await page.keyboard.press(
        family === 'MenubarTrigger' ? 'ArrowRight' : 'ArrowDown'
      );
      await expect(
        page.getByText(names[names.indexOf('Apple') + 1]!, { exact: true })
      ).toBeFocused({ timeout: 1000 });
    });
  }
  if (family !== 'Accordion') {
    test(`${family} skips disabled asChild buttons`, async ({
      render,
      page,
      run,
    }) => {
      await render('collection', { family, disabled: true });
      await focusFirst(page, family);
      await page.keyboard.press(
        family === 'MenubarTrigger' ? 'ArrowRight' : 'ArrowDown'
      );
      if (family === 'RadioGroup')
        await expect(page.locator('input[name=fruit]')).toHaveValue('Cherry', {
          timeout: 1000,
        });
      if (family === 'Dropdown') {
        await page.keyboard.press('Enter');
        expect(await run('selected')).toEqual(['Cherry']);
      } else {
        await expect(page.getByText('Cherry', { exact: true })).toBeFocused({
          timeout: 1000,
        });
      }
    });
  }
}

test('Menu follows a keyed For reorder driven by its own getter', async ({
  render,
  page,
  run,
}) => {
  await render('collection', { family: 'MenuLoop' });
  await focusFirst(page, 'MenuLoop');
  await run('update', ['Apple', 'Cherry', 'Berry']);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByText('Cherry', { exact: true })).toBeFocused({
    timeout: 1000,
  });
});

for (const loop of [false, true]) {
  test(
    loop
      ? 'Select exposes For options before opening'
      : 'Select typeahead selects the first option from an empty value',
    async ({ render, run, page }) => {
      await render('closedSelect', { loop });
      const trigger = page.locator('[aria-haspopup=listbox]');
      await trigger.focus();
      if (loop) await expect(trigger).toHaveText('Berry', { timeout: 1000 });
      await page.keyboard.press(loop ? 'c' : 'a');
      const name = loop ? 'Cherry' : 'Apple';
      await expect(trigger).toHaveText(name, { timeout: 1000 });
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(await run('selected')).toEqual([name]);
      expect(
        await page
          .locator('form')
          .evaluate((form) =>
            new FormData(form as HTMLFormElement).get('fruit')
          )
      ).toBe(name);
    }
  );
}
