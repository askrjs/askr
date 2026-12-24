import { captureFocusTarget } from '../../assertions';
import type { Locator } from '@playwright/test';

import { expect, test } from '../../fixtures';

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('element has no layout box');
  return rect;
}

test.describe('VirtualList - Behavior', () => {
  test('should release generated layout rules after unmount', async ({
    render,
    run,
  }) => {
    await render('layoutRulesRelease');

    expect(await run<string>('dynamicStyles')).toContain(
      'data-askr-virtual-list-row-height="37"'
    );
    expect(await run<boolean>('hasNoncedRowHeightRule')).toBe(true);

    await run('unmount');

    expect(await run<string>('dynamicStyles')).not.toContain(
      'data-askr-virtual-list-row-height="37"'
    );
  });

  test('should render a virtual window, scroll by index, and follow the bottom', async ({
    render,
    root,
    run,
  }) => {
    await render('windowScrollAndFollow');

    await expect(root.locator('[data-slot="virtual-list"]')).toHaveAttribute(
      'role',
      'list'
    );
    await expect(root.locator('[data-slot="virtual-list-row"]')).toHaveCount(3);
    await expect(root.locator('[data-key="item-0"]')).toHaveCount(1);
    await expect(root.locator('[data-key="item-2"]')).toHaveCount(1);
    expect(await run<number>('visibleStartIndex')).toBe(0);

    await run('scrollToIndex', 4);

    expect(await run<number>('visibleStartIndex')).toBe(4);
    expect(await run<boolean>('isFollowingBottom')).toBe(false);
    await expect(root.locator('[data-key="item-4"]')).toHaveAttribute(
      'data-visible',
      'true'
    );

    await run('scrollToBottom');

    expect(await run<boolean>('isFollowingBottom')).toBe(true);
    expect(await run<number>('scrollTop')).toBe(100);

    await run('appendItem');

    expect(await run<boolean>('isFollowingBottom')).toBe(true);
    expect(await run<number>('pendingUnseenCount')).toBe(0);
    // The native scroll extent grows after the appended row is committed.
    // Firefox can deliver that layout and scroll update after the scenario's
    // update flush, so wait for the browser-backed API state to settle.
    await expect.poll(() => run<number>('scrollTop')).toBe(120);
    await expect(root.locator('[data-key="item-8"]')).toHaveCount(1);
  });

  test('should map typed viewport affordance to a stable data attribute', async ({
    render,
    root,
  }) => {
    await render('viewportAffordance');

    await expect(root.locator('[data-slot="virtual-list"]')).toHaveAttribute(
      'data-viewport',
      'lg'
    );
  });

  test('should support asChild composition with semantic list items', async ({
    render,
    root,
  }) => {
    await render('asChildList');
    const host = root.locator('ul');
    const firstRow = root.locator('li').first();

    await expect(host).toHaveAttribute('data-slot', 'virtual-list');
    await expect(host).not.toHaveAttribute('role');
    await expect(firstRow).toHaveAttribute('data-slot', 'virtual-list-row');
    await expect(firstRow).not.toHaveAttribute('role');
  });

  test('should compose the VirtualList ref with the asChild host ref', async ({
    render,
    run,
  }) => {
    await render('asChildRefs');

    expect(await run('refs')).toEqual({ listRef: true, hostRef: true });
    expect(await run<boolean>('hasApi')).toBe(true);
  });

  test('should not recalculate all variable row heights for a scroll-only update', async ({
    render,
    run,
  }) => {
    await render('variableHeightScrollCalls');
    expect(await run<number>('initialCalls')).toBeGreaterThanOrEqual(1_000);

    expect(await run<number>('scroll')).toBe(0);
  });

  test('should refresh variable row heights when a stable getter reads changed state', async ({
    render,
    run,
  }) => {
    await render('stableVariableHeightGetterUpdates');

    expect(await run<number>('scrollHeight')).toBe(60);
    expect(await run<number>('update')).toBe(120);
  });

  test('should forward user scroll handlers from the virtual viewport', async ({
    render,
    run,
  }) => {
    await render('forwardedScrollHandler');

    expect(await run<number>('scrollCount')).toBe(0);

    await run('scrollTo', 40);

    await expect.poll(() => run<number>('scrollCount')).toBe(1);
    // One scroll gesture is forwarded once, not once per re-render.
    await run('nextFrame');
    expect(await run<number>('scrollCount')).toBe(1);
  });

  test('should stop reading fixed-height row keys once the viewport settles', async ({
    render,
    root,
    run,
  }) => {
    await render('nativeScrollExtent');
    await expect(root.locator('[data-slot="virtual-list-row"]')).toHaveCount(
      10
    );
    expect(await run<number>('idleKeyReads')).toBe(0);
  });

  test('should reserve the full native scroll extent and advance from browser scrolling', async ({
    render,
    root,
    run,
  }) => {
    await render('nativeScrollExtent');
    const host = root.locator('[data-slot="virtual-list"]');

    expect(await host.evaluate((node) => node.scrollHeight)).toBe(200_000);

    await run('scrollTo', 20_000);

    await expect
      .poll(() => host.evaluate((node) => node.scrollTop))
      .toBeCloseTo(20_000, 0);
    await expect.poll(() => run<number>('visibleStartIndex')).toBe(1_000);
  });

  test('should clamp a pending scroll commit when its dataset is replaced', async ({
    render,
    run,
  }) => {
    await render('clampPendingScrollCommit');

    const { afterFlush, afterFrame } = await run<{
      afterFlush: number;
      afterFrame: number;
    }>('scrollThenReplace');

    const maximumScrollTop = 20 * 20 - 100;
    expect(afterFlush).toBeLessThanOrEqual(maximumScrollTop);
    expect(afterFrame).toBeLessThanOrEqual(maximumScrollTop);
  });

  test('should report no ResizeObserver loop errors during dynamic resize churn', async ({
    render,
    run,
  }) => {
    await render('resizeChurn');

    expect(await run<string[]>('churn')).toEqual([]);
  });

  test('should contain content within its fixed row-height contract', async ({
    render,
    root,
  }) => {
    await render('fixedRowHeightContainment');
    const rows = root.locator('[data-slot="virtual-list-row"]');

    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveCSS('overflow-y', 'hidden');
    const firstBox = await box(rows.nth(0));
    const secondBox = await box(rows.nth(1));

    expect(firstBox.height).toBeCloseTo(20, 0);
    expect(secondBox.y - firstBox.y).toBeCloseTo(20, 0);
  });

  test('should reposition keyed rows when an opt-in row height expands', async ({
    render,
    root,
    run,
  }) => {
    await render('expandableRowHeight');
    const initialRowHeightCalls = await run<number>('rowHeightCalls');
    const host = root.locator('[data-slot="virtual-list"]');
    const scrollHeight = () => host.evaluate((node) => node.scrollHeight);

    expect(await scrollHeight()).toBe(80);

    await root.locator('[data-key="item-0"] button').click();
    await expect
      .poll(() => run<number>('rowHeightCalls'))
      .toBeGreaterThan(initialRowHeightCalls);
    const inspect = root.getByRole('button', { name: 'Inspect Item 0' });
    const checkInspectFocus = await captureFocusTarget(inspect);
    await inspect.focus();

    const first = root.locator('[data-key="item-0"]');
    const second = root.locator('[data-key="item-1"]');
    await expect.poll(async () => (await box(first)).height).toBeCloseTo(80, 0);
    const firstBox = await box(first);
    const secondBox = await box(second);
    expect(secondBox.y - firstBox.y).toBeCloseTo(80, 0);
    expect(await scrollHeight()).toBe(140);
    await expect(inspect).toBeFocused();
    await checkInspectFocus();
  });
});

for (const delayedNotification of [false, true]) {
  test(`should retain a newer row-ref reveal ${delayedNotification ? 'after a delayed restoration scroll notification' : 'during parent scroll restoration'}`, async ({
    render,
    run,
  }) => {
    await render('committedScrollRestoration', { delayedNotification });
    expect(await run('prepare')).toBe(860);
    const notificationTop = await run('update');
    if (delayedNotification) expect(notificationTop).toBe(1600);
    await expect
      .poll(() => run('read'))
      .toEqual({ apiTop: 1600, domTop: 1600, start: 80 });
  });
}

test('should include the row clipped by the viewport bottom', async ({
  render,
  root,
  run,
}) => {
  const host = root.locator('[data-slot="virtual-list"]');
  const rows = root.locator('[data-slot="virtual-list-row"]');
  for (const options of [{}, { variable: true }]) {
    await render('viewportEdge', options);
    expect(await run<number>('end')).toBe(4);
    await expect(rows).toHaveCount(5);
    await host.evaluate((el) => {
      el.scrollTop = 10;
    });
    await expect(rows).toHaveCount(6);
    expect(
      await rows.evaluateAll((elements) =>
        elements.map((el) => el.getAttribute('data-key'))
      )
    ).toEqual(Array.from({ length: 6 }, (_, i) => 'item-' + i));
    expect(await run<number>('end')).toBe(5);
    await host.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(rows.last()).toHaveAttribute('data-key', 'item-19');
    await expect(rows).toHaveCount(5);
    expect(await run<number>('end')).toBe(19);
  }
  await render('viewportEdge', { count: 0 });
  await expect(rows).toHaveCount(0);
  expect(await run<number>('end')).toBe(-1);
});

for (const [label, options, control, args] of [
  ['a fractional row height', { rowHeight: 32.404 }, 'toBottom', []],
  ['rows that round short', { rowHeight: 33.333 }, 'toIndex', [99]],
  ['a viewport that grows', {}, 'toBottomThenGrow', []],
] as const) {
  test(`should settle on a reachable scroll position with ${label}`, async ({
    render,
    run,
  }) => {
    await render('reachableScroll', options);
    // Wait for the list to measure itself.
    expect(await run<number>('idleFrames')).toBe(0);
    await run(control, ...args);

    expect(await run<number>('idleFrames')).toBe(0);
    const position = await run<{ api: number; dom: number }>('read');
    expect(Math.abs(position.api - position.dom)).toBeLessThan(1.5);
    expect(position.dom).toBeGreaterThan(0);
  });
}

test('should scroll a hidden list once it is shown, without polling', async ({
  render,
  run,
}) => {
  await render('reachableScroll', { hidden: true });
  await run('toIndex', 50);
  expect(await run<number>('idleFrames')).toBe(0);
  await run('show');
  await expect
    .poll(() => run('read'))
    .toEqual({ api: 1000, dom: 1000, start: 50 });
});

test('should keep setFollowBottom until the followBottom prop changes', async ({
  render,
  run,
}) => {
  await render('followBottomControl');
  await run('toBottom');
  await expect.poll(() => run('read')).toMatchObject({ top: 700 });
  await run('follow', true);
  await run('append');
  await expect.poll(() => run('read')).toEqual({ following: true, top: 800 });

  await run('prop', true);
  await run('follow', false);
  await run('append');
  await expect.poll(() => run('read')).toEqual({ following: false, top: 800 });

  await run('prop', false);
  await run('prop', true);
  await run('toBottom');
  await run('append');
  await expect.poll(() => run('read')).toEqual({ following: true, top: 1000 });
});
