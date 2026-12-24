import { expect, test } from '../../fixtures';
import type { Run } from '../../fixtures';

const FIXTURES = [
  { name: 'ToggleGroup', key: 'ArrowDown' },
  { name: 'RadioGroup', key: 'ArrowDown' },
  { name: 'Menu', key: 'ArrowDown' },
  { name: 'Select', key: 'ArrowDown' },
  { name: 'Dropdown', key: 'ArrowDown' },
  { name: 'Menubar', key: 'ArrowRight' },
] as const;

/**
 * Reads the list viewport's window start and the focused item's text together,
 * so one `expect.poll` waits for both the scroll-into-view and the focus move.
 */
async function windowedNavigation(run: Run) {
  const { visibleStartIndex, activeText } = await run<{
    visibleStartIndex: number;
    activeText: string | null;
  }>('navigation');
  return { startsBeyond40: visibleStartIndex > 40, activeText };
}

test.describe('virtualized composite navigation', () => {
  for (const fixture of FIXTURES) {
    test(`should preserve dataset indices and advance ${fixture.name} focus beyond the mounted window`, async ({
      page,
      render,
      run,
    }) => {
      await render('compositeBeyondWindow', { name: fixture.name });

      const overflow = await run<{
        scrollHeight: number;
        clientHeight: number;
      }>('overflow');
      expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
      expect(await run<number>('scrollTo', 800)).toBeGreaterThanOrEqual(799);

      expect(await run<string | null>('rovingIndex', 'Item 42')).toBe('42');
      await run('click', 'Item 42');
      expect(await run<string | null>('focus', 'Item 42')).toBe('Item 42');
      await page.keyboard.press(fixture.key);

      await expect
        .poll(() => windowedNavigation(run))
        .toEqual({ startsBeyond40: true, activeText: 'Item 43' });
    });
  }

  for (const name of ['Menu', 'Select', 'Dropdown', 'Menubar']) {
    test(`should move ${name} focus to both ends of the dataset with End and Home`, async ({
      page,
      render,
      run,
    }) => {
      await render('compositeBeyondWindow', { name });
      await run('scrollTo', 800);
      await run('click', 'Item 42');
      await run('focus', 'Item 42');

      await page.keyboard.press('End');
      await expect
        .poll(() => windowedNavigation(run))
        .toEqual({ startsBeyond40: true, activeText: 'Item 99' });

      await page.keyboard.press('Home');
      await expect
        .poll(() => windowedNavigation(run))
        .toEqual({ startsBeyond40: false, activeText: 'Item 0' });
    });
  }

  for (const name of [
    'Menu',
    'Select',
    'Dropdown',
    'Menubar',
    'Menubar menu',
    'Menubar submenu',
  ]) {
    const cases = [
      { key: 'End', from: 9999, to: 9999, start: 2, end: 9998 },
      { key: 'Home', from: 0, to: 0, start: 9999, end: 1 },
      { key: 'End', from: 9700, to: 9999, start: 2, end: 9699 },
      { key: 'Home', from: 0, to: 299, start: 9999, end: 300 },
      // Nothing else is enabled. A short list: the search walks every row.
      { key: 'End', from: 3, to: 399, start: 2, end: 2, count: 400 },
      // A row without an item, such as a section header. `from > to` is empty.
      { key: 'End', from: 1, to: 0, header: 9999, start: 2, end: 9998 },
      { key: 'Home', from: 1, to: 0, header: 0, start: 9999, end: 1 },
      { key: 'End', from: 9700, to: 9999, header: 9800, start: 2, end: 9699 },
    ];
    for (const { key, from, to, header, start, end, count } of cases) {
      test(`should step ${name} past disabled rows on ${key} (${from}-${to}, header ${header})`, async ({
        page,
        render,
        run,
      }) => {
        await render('disabledBoundary', { name, from, to, header, count });
        expect(await run('start', start)).toBe(`Item ${start}`);

        await page.keyboard.press(key);

        await expect
          .poll(() => run('focused'), { timeout: 30_000 })
          .toEqual({ text: `Item ${end}`, lost: 0 });
        // Later frames must not move focus again, and keys still work.
        await page.waitForTimeout(300);
        expect(await run('focused')).toEqual({ text: `Item ${end}`, lost: 0 });
        const next = name === 'Menubar' ? 'ArrowLeft' : 'ArrowUp';
        if (end > 300) {
          await page.keyboard.press(next);
          await expect
            .poll(() => run('focused'))
            .toEqual({ text: `Item ${end - 1}`, lost: 0 });
        }
      });
    }
  }

  for (const name of ['Menu', 'Select', 'Dropdown', 'Menubar']) {
    test(`should move ${name} focus with End and Home in a list that scrolls smoothly`, async ({
      page,
      render,
      run,
    }) => {
      await render('disabledBoundary', {
        name,
        from: 9700,
        to: 9999,
        scrollBehavior: 'smooth',
      });
      expect(await run('start', 2)).toBe('Item 2');

      await page.keyboard.press('End');
      await expect
        .poll(() => run('focused'), { timeout: 30_000 })
        .toEqual({ text: 'Item 9699', lost: 0 });

      await page.keyboard.press('Home');
      await expect
        .poll(() => run('focused'), { timeout: 30_000 })
        .toEqual({ text: 'Item 0', lost: 0 });
    });
  }

  test('should finish an End search when the row height changes meanwhile', async ({
    page,
    render,
    run,
  }) => {
    await render('disabledBoundary', {
      name: 'Menu',
      from: 1000,
      to: 1999,
      count: 2000,
    });
    expect(await run('start', 2)).toBe('Item 2');

    await page.keyboard.press('End');
    await run('setRowHeight', 30);

    await expect
      .poll(() => run('focused'), { timeout: 30_000 })
      .toEqual({ text: 'Item 999', lost: 0 });
  });

  test('should preserve dataset indices inside a virtualized Menubar menu surface', async ({
    page,
    render,
    run,
  }) => {
    await render('menubarMenuSurface');

    await run('openMenu');
    await run('scrollTo', 800);

    expect(await run<string | null>('lastRenderedIndex')).toBe('42');
    await run('focusFirstRendered');
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press('ArrowDown');
    }

    await expect
      .poll(() => windowedNavigation(run))
      .toEqual({ startsBeyond40: true, activeText: 'Item 43' });
  });

  test('should derive composite placement and restore off-window focus through VirtualTable rows', async ({
    page,
    render,
    run,
  }) => {
    await render('virtualTableRows');

    await run('scrollTo', 820);

    const rendered =
      await run<Array<{ text: string | null; index: string | null }>>(
        'rendered'
      );
    expect(rendered.length).toBeGreaterThan(0);
    for (const item of rendered) {
      expect(item.text).toBe(`Item ${item.index}`);
    }
    const targetIndex = Number(rendered.at(-1)!.index);

    await run('clickIndex', targetIndex);
    expect(await run<string | null>('focusIndex', targetIndex)).toBe(
      `Item ${targetIndex}`
    );
    await page.keyboard.press('ArrowDown');

    await expect
      .poll(async () => {
        const { scrollTop, activeText } = await run<{
          scrollTop: number;
          activeText: string | null;
        }>('navigation');
        return { scrolledPast820: scrollTop > 820, activeText };
      })
      .toEqual({
        scrolledPast820: true,
        activeText: `Item ${targetIndex + 1}`,
      });
  });

  test('should not leak a virtual row index into a composite owned by that row', async ({
    render,
    run,
  }) => {
    await render('rowOwnedComposite');

    await run('scrollTo', 800);

    const rows = await run<string[][]>('rowIndices');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toEqual(['0', '1']);
    }
  });
});

test('should reach the last item of an accordion with rows of differing height', async ({
  page,
  render,
  root,
}) => {
  await render('variableHeightAccordion');
  await root.getByRole('button', { name: 's0', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(
    root.getByRole('button', { name: 's199', exact: true })
  ).toBeFocused();
  await page.keyboard.press('Home');
  await expect(
    root.getByRole('button', { name: 's0', exact: true })
  ).toBeFocused();
});
