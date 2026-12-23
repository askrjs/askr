import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures';
import type { Render, Run } from '../../fixtures';
import type { Family } from '../../scenarios/components/composite-order/behavior';

const families: Record<
  Family,
  { next: string; slot: string; popup: boolean; typeahead: boolean }
> = {
  menu: { next: 'ArrowDown', slot: 'menu-item', popup: false, typeahead: true },
  dropdown: {
    next: 'ArrowDown',
    slot: 'dropdown-item',
    popup: true,
    typeahead: true,
  },
  select: {
    next: 'ArrowDown',
    slot: 'select-item',
    popup: true,
    typeahead: true,
  },
  menubar: {
    next: 'ArrowRight',
    slot: 'menubar-trigger',
    popup: false,
    typeahead: true,
  },
  menubarContent: {
    next: 'ArrowDown',
    slot: 'menubar-item',
    popup: true,
    typeahead: true,
  },
  accordion: {
    next: 'ArrowDown',
    slot: 'accordion-trigger',
    popup: false,
    typeahead: false,
  },
  radioGroup: {
    next: 'ArrowDown',
    slot: 'radio-group-item',
    popup: false,
    typeahead: false,
  },
  toggleGroup: {
    next: 'ArrowRight',
    slot: 'toggle-group-item',
    popup: false,
    typeahead: false,
  },
};

const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.textContent?.trim());

async function setup(
  render: Render,
  page: Page,
  family: Family,
  options: { wrap?: string[]; keys?: string[]; useFor?: boolean } = {}
) {
  await render('items', { family, wrap: ['kb'], ...options });
  const item = page.locator(`[data-slot="${families[family].slot}"]`);
  if (families[family].popup) {
    await page.locator('button', { hasText: 'open' }).click();
  }
  await expect(item.first()).toBeVisible();
  return item;
}

/** Presses the family's "next" key once per key and records what has focus. */
async function walk(page: Page, key: string, steps: number) {
  const seen: (string | undefined)[] = [];
  for (let step = 0; step < steps; step += 1) {
    await page.keyboard.press(key);
    // Focus restoration can take an animation frame.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve))
    );
    seen.push(await focused(page));
  }
  return seen;
}

async function expectPageOrder(
  page: Page,
  run: Run,
  family: Family,
  keys: string[]
) {
  const item = page.locator(`[data-slot="${families[family].slot}"]`);
  await expect(item).toHaveText(keys);
  // Radios and toggles move from the current item rather than from focus, so
  // make the first one current the way a user would.
  if (family === 'radioGroup' || family === 'toggleGroup') {
    await item.first().click();
  }
  await item.first().focus();
  const from = keys.indexOf((await focused(page))!);
  expect(await walk(page, families[family].next, keys.length)).toEqual(
    keys.map((_, step) => keys[(from + step + 1) % keys.length])
  );
}

async function expectConsistentItems(page: Page, family: Family) {
  const item = page.locator(`[data-slot="${families[family].slot}"]`);
  const ids = await item.evaluateAll((nodes) => nodes.map((node) => node.id));
  expect(new Set(ids).size).toBe(ids.length);
  if (family === 'accordion') return;
  await expect(
    page.locator(`[data-slot="${families[family].slot}"][tabindex="0"]`)
  ).toHaveCount(1);
  expect(
    await item.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-roving-index'))
    )
  ).toEqual(ids.map((_, index) => String(index)));
}

for (const family of Object.keys(families) as Family[]) {
  test.describe(`Composite order - ${family}`, () => {
    for (const wrap of [['kb'], ['ka'], ['ka', 'kc']]) {
      test(`should follow page order with ${wrap.join(' and ')} wrapped`, async ({
        render,
        page,
        run,
      }) => {
        await setup(render, page, family, { wrap });
        await expectPageOrder(page, run, family, ['ka', 'kb', 'kc', 'kd']);
        await expectPageOrder(page, run, family, ['ka', 'kb', 'kc', 'kd']);
      });
    }

    for (const useFor of [false, true]) {
      test(`should keep page order when items change (${useFor ? 'For' : 'map'})`, async ({
        render,
        page,
        run,
      }) => {
        await setup(render, page, family, { useFor, wrap: ['kb', 'kx'] });
        for (const keys of [
          ['kx', 'ka', 'kb', 'kc', 'kd'],
          ['kd', 'kc', 'kb', 'kx', 'ka'],
          ['kc', 'kx', 'ka'],
          ['ka', 'kc', 'kb', 'kd'],
        ]) {
          await run('setKeys', keys);
          await expectPageOrder(page, run, family, keys);
        }
      });
    }

    if (families[family].typeahead) {
      test('should typeahead in page order', async ({ render, page }) => {
        const item = await setup(render, page, family);
        await item.first().focus();
        expect(await walk(page, 'k', 4)).toEqual(['kb', 'kc', 'kd', 'ka']);
      });
    }

    test('should keep one tab stop and unique ids', async ({
      render,
      page,
      run,
    }) => {
      await setup(render, page, family);
      await expectPageOrder(page, run, family, ['ka', 'kb', 'kc', 'kd']);
      await expectConsistentItems(page, family);
      await run('setKeys', ['kd', 'kb', 'ka', 'kc']);
      await expectPageOrder(page, run, family, ['kd', 'kb', 'ka', 'kc']);
      await expectConsistentItems(page, family);
    });
  });
}

for (const family of ['menu', 'accordion'] as Family[]) {
  test(`should move to the ends of the page order with Home and End (${family})`, async ({
    render,
    page,
    run,
  }) => {
    await setup(render, page, family, { wrap: ['ka', 'kc'] });
    await expectPageOrder(page, run, family, ['ka', 'kb', 'kc', 'kd']);
    await page.keyboard.press('End');
    await expect.poll(() => focused(page)).toBe('kd');
    await page.keyboard.press('Home');
    await expect.poll(() => focused(page)).toBe('ka');
  });
}

test('should skip radios disabled by a fieldset', async ({
  render,
  page,
  run,
}) => {
  await render('radiosInDisabledFieldset');
  const radio = page.getByRole('radio');
  await radio.first().focus();
  expect(await walk(page, 'ArrowDown', 3)).toEqual(['kc', 'ka', 'kc']);
  await expect(radio.nth(1)).toHaveAttribute('aria-checked', 'false');
  await run('setDisabled', false);
  await radio.first().click();
  await radio.first().focus();
  expect(await walk(page, 'ArrowDown', 3)).toEqual(['kb', 'kc', 'ka']);
});

test('should keep a radio group inside an accordion to its own order', async ({
  render,
  page,
}) => {
  await render('radiosInAccordion');
  await page.getByRole('radio', { name: 'ka' }).focus();
  expect(await walk(page, 'ArrowDown', 3)).toEqual(['kb', 'kc', 'ka']);
  await page.locator('button', { hasText: 'outer' }).focus();
  expect(await walk(page, 'ArrowDown', 2)).toEqual(['other', 'outer']);
});

test('should follow page order from right to left', async ({
  render,
  page,
}) => {
  await render('rightToLeft');
  for (const [first, second, third] of [
    ['ra', 'rb', 'rc'],
    ['ta', 'tb', 'tc'],
    ['ma', 'mb', 'mc'],
  ]) {
    await page.locator('button', { hasText: first }).focus();
    expect(await walk(page, 'ArrowLeft', 3)).toEqual([second, third, first]);
    expect(await walk(page, 'ArrowRight', 3)).toEqual([third, second, first]);
  }
});
