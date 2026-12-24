import { expect, test } from '../../fixtures';

test.describe('ScrollArea - Behavior', () => {
  test('should expose canonical viewport and scrollbar hooks', async ({
    render,
    root,
  }) => {
    await render('canonicalHooks');

    await expect(
      root.locator('[data-slot="scroll-area-viewport"]')
    ).toHaveCount(1);
    await expect(
      root.locator('[data-slot="scroll-area-scrollbar"]')
    ).toHaveCount(1);
    await expect(root.locator('[data-slot="scroll-area-thumb"]')).toHaveCount(
      1
    );
    await expect(root.locator('[data-slot="scroll-area-corner"]')).toHaveCount(
      1
    );
  });

  test('should not emit inline viewport styles and should reject orphan parts', async ({
    render,
    root,
    run,
  }) => {
    await render('noInlineViewportStyle');
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');

    await expect(viewport).toHaveCount(1);
    await expect(viewport).not.toHaveAttribute('style');
    expect(await run<string | null>('orphanViewportError')).toMatch(
      /called during component render/
    );
  });

  test('should expose viewport and scrollbar accessibility semantics given vertical and horizontal orientations when the area mounts', async ({
    render,
    root,
  }) => {
    await render('orientationSemantics');
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');
    const bars = root.locator('[data-slot="scroll-area-scrollbar"]');

    await expect(viewport).toHaveAttribute('role', 'region');
    await expect(bars).toHaveCount(2);
    const viewportId = await viewport.getAttribute('id');
    expect(viewportId).toBeTruthy();
    const semantics = await bars.evaluateAll((nodes) =>
      nodes.map((node) => ({
        role: node.getAttribute('role'),
        orientation: node.getAttribute('aria-orientation'),
        controls: node.getAttribute('aria-controls'),
      }))
    );
    expect(semantics.map((bar) => bar.role)).toEqual([
      'scrollbar',
      'scrollbar',
    ]);
    expect(semantics.map((bar) => bar.orientation)).toEqual([
      'vertical',
      'horizontal',
    ]);
    expect(semantics.every((bar) => bar.controls === viewportId)).toBe(true);
  });

  test('should preserve consumer scroll handlers and refs given ScrollAreaViewport asChild when the viewport rerenders', async ({
    render,
    root,
    run,
  }) => {
    await render('asChildViewport');

    await root
      .locator('[data-slot="scroll-area-viewport"]')
      .dispatchEvent('scroll');

    expect(await run<boolean>('refIsViewport')).toBe(true);
    expect(await run<boolean>('childRefIsViewport')).toBe(true);
    expect(await run<number>('scrollCalls')).toBe(1);
  });

  test('should refresh overflow metrics when a later content child resizes', async ({
    page,
    render,
    root,
    run,
  }) => {
    await render('laterChildResize');
    const scrollbar = root.getByRole('scrollbar', { name: 'Vertical' });
    await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
    const waitForObserverSync = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );

    await run('shrinkLaterChild');
    await waitForObserverSync();

    await expect(scrollbar).toHaveAttribute('aria-disabled', 'true', {
      timeout: 500,
    });
    await expect(scrollbar).toHaveAttribute('data-state', 'hidden');

    await run('appendOverflowingChild');
    await waitForObserverSync();
    await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
    await expect(scrollbar).toHaveAttribute('data-state', 'visible');
  });

  test('should keep viewport and scrollbar semantics connected to the actual host', async ({
    render,
    root,
  }) => {
    await render('semanticOverrides');
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');
    const scrollbar = root.locator('[data-slot="scroll-area-scrollbar"]');

    expect({
      viewportId: await viewport.getAttribute('id'),
      viewportRole: await viewport.getAttribute('role'),
      scrollbarRole: await scrollbar.getAttribute('role'),
      controls: await scrollbar.getAttribute('aria-controls'),
      orientation: await scrollbar.getAttribute('aria-orientation'),
      valueMin: await scrollbar.getAttribute('aria-valuemin'),
      valueMax: await scrollbar.getAttribute('aria-valuemax'),
    }).toEqual({
      viewportId: 'custom-viewport',
      viewportRole: 'region',
      scrollbarRole: 'scrollbar',
      controls: 'custom-viewport',
      orientation: 'horizontal',
      valueMin: '0',
      valueMax: '100',
    });
  });

  test('should synchronize range state and keyboard scrolling given overflow', async ({
    render,
    root,
  }) => {
    await render('overflowMetrics');
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');
    const bars = root.locator('[data-slot="scroll-area-scrollbar"]');
    const vertical = bars.nth(0);
    const scrollTop = () => viewport.evaluate((node) => node.scrollTop);

    await viewport.dispatchEvent('scroll');

    await expect(bars).toHaveCount(2);
    expect(await vertical.getAttribute('id')).not.toBe(
      await bars.nth(1).getAttribute('id')
    );
    await expect(vertical).toHaveAttribute('aria-valuemin', '0');
    await expect(vertical).toHaveAttribute('aria-valuemax', '100');
    await expect(vertical).toHaveAttribute('aria-valuenow', '0');
    expect(await vertical.evaluate((node) => node.tabIndex)).toBe(0);

    await vertical.press('ArrowDown');
    await expect.poll(async () => Math.round(await scrollTop())).toBe(40);
    await expect(vertical).toHaveAttribute('aria-valuenow', '10');

    await vertical.press('End');
    await expect.poll(scrollTop).toBe(400);
    await expect(vertical).toHaveAttribute('aria-valuenow', '100');
  });
});

test('should publish bounded values and reach End (RTL horizontal scrollbar)', async ({
  page,
  render,
  root,
}) => {
  await render('rtlScrollbar');
  await page.addStyleTag({
    content:
      '[data-slot="scroll-area-viewport"]{width:100px;height:40px;overflow:auto}[data-review-wide]{width:600px;height:20px}',
  });
  const viewport = root.locator('[data-slot="scroll-area-viewport"]');
  const scrollbar = root.getByRole('scrollbar', { name: 'Horizontal' });
  await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
  await viewport.evaluate((node) => {
    node.scrollLeft = -100;
    node.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  expect(
    Number(await scrollbar.getAttribute('aria-valuenow'))
  ).toBeGreaterThanOrEqual(0);
  await scrollbar.focus();
  await scrollbar.press('End');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(-500);
  await expect(scrollbar).toHaveAttribute('aria-valuenow', '100');
  await scrollbar.press('Home');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(0);
  await expect(scrollbar).toHaveAttribute('aria-valuenow', '0');
  await scrollbar.press('ArrowLeft');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(-40);
  await scrollbar.press('ArrowRight');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(0);
  await scrollbar.press('PageDown');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(-100);
  await scrollbar.press('PageUp');
  expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(0);
});

test('should preserve range values and keyboard directions (LTR horizontal scrollbar)', async ({
  render,
  page,
  root,
}) => {
  await render('rtlScrollbar', { direction: 'ltr' });
  await page.addStyleTag({
    content:
      '[data-slot="scroll-area-viewport"]{width:100px;height:40px;overflow:auto}[data-review-wide]{width:600px;height:20px}',
  });
  const viewport = root.locator('[data-slot="scroll-area-viewport"]');
  const scrollbar = root.getByRole('scrollbar', { name: 'Horizontal' });
  await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
  await viewport.evaluate((node) => {
    node.scrollLeft = 100;
    node.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await expect(scrollbar).toHaveAttribute('aria-valuenow', '20');
  await scrollbar.focus();
  for (const [key, position] of [
    ['End', 500],
    ['Home', 0],
    ['ArrowRight', 40],
    ['ArrowLeft', 0],
    ['PageDown', 100],
    ['PageUp', 0],
  ] as const) {
    await scrollbar.press(key);
    expect(await viewport.evaluate((node) => node.scrollLeft)).toBe(position);
  }
});

for (const cancellation of ['ancestor', 'caller'] as const) {
  test(`should honor ${cancellation} keyboard cancellation (ScrollArea)`, async ({
    page,
    render,
    root,
  }) => {
    await render('cancelledKeyboard', { cancellation });
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');
    const scrollbar = root.getByRole('scrollbar', { name: 'Vertical' });
    await expect(scrollbar).toHaveAttribute('aria-disabled', 'false');
    if (cancellation === 'ancestor') {
      await page.evaluate(() =>
        document.addEventListener(
          'keydown',
          (event) => event.preventDefault(),
          { capture: true }
        )
      );
    }
    await scrollbar.focus();
    await scrollbar.press('ArrowDown');
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    );
    expect(await viewport.evaluate((node) => node.scrollTop)).toBe(0);
  });
}

for (const options of [
  { orientation: 'vertical' },
  { orientation: 'horizontal' },
  { orientation: 'horizontal', dir: 'rtl' },
] as const) {
  test(`should size, move and drag the ${options.orientation} thumb ${'dir' in options ? options.dir : ''}`, async ({
    page,
    render,
    root,
  }) => {
    await render('thumbGeometry', options);
    const vertical = options.orientation === 'vertical';
    const rtl = 'dir' in options;
    const viewport = root.locator('[data-slot="scroll-area-viewport"]');
    const bar = root.getByRole('scrollbar');
    const thumb = root.locator('[data-slot="scroll-area-thumb"]');
    /** Thumb size and its distance from the start of the track. */
    const geometry = async () => {
      const outer = (await bar.boundingBox())!;
      const inner = (await thumb.boundingBox())!;
      return vertical
        ? [inner.height, inner.y - outer.y]
        : [
            inner.width,
            rtl
              ? outer.x + outer.width - inner.x - inner.width
              : inner.x - outer.x,
          ];
    };
    const offset = () =>
      viewport.evaluate(
        (node, down) => Math.abs(down ? node.scrollTop : node.scrollLeft),
        vertical
      );

    // A fifth of the content is on screen.
    await expect.poll(geometry).toEqual([40, 0]);

    const box = (await thumb.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Half the free track, far outside the scrollbar across its axis.
    await page.mouse.move(
      vertical ? x + 300 : x + (rtl ? -80 : 80),
      vertical ? y + 80 : y + 300,
      { steps: 4 }
    );
    await page.mouse.up();
    await expect.poll(offset).toBe(400);
    await expect.poll(geometry).toEqual([40, 80]);
    await expect(bar).toHaveAttribute('aria-valuenow', '50');

    // A press beyond the thumb pages towards it.
    const track = (await bar.boundingBox())!;
    await page.mouse.click(
      vertical ? track.x + 5 : track.x + (rtl ? 5 : track.width - 5),
      vertical ? track.y + track.height - 5 : track.y + 5
    );
    await expect.poll(offset).toBe(600);
  });
}

test('should drag the thumb of a zoomed scroll area', async ({
  page,
  render,
  root,
}) => {
  await render('thumbGeometry', { orientation: 'vertical' });
  await root.evaluate((node) => {
    node.style.zoom = '1.5';
  });
  const viewport = root.locator('[data-slot="scroll-area-viewport"]');
  const thumb = root.locator('[data-slot="scroll-area-thumb"]');
  await expect.poll(async () => (await thumb.boundingBox())!.height).toBe(60);
  const box = (await thumb.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 120, { steps: 4 });
  await page.mouse.up();

  // Half the free track on screen is half the way through the content.
  await expect
    .poll(async () =>
      Math.abs((await viewport.evaluate((node) => node.scrollTop)) - 400)
    )
    .toBeLessThan(2);
});

test('should stop dragging the thumb when the pointer is cancelled', async ({
  page,
  render,
  root,
}) => {
  await render('thumbGeometry', { orientation: 'vertical' });
  const viewport = root.locator('[data-slot="scroll-area-viewport"]');
  const bar = root.getByRole('scrollbar');
  const thumb = root.locator('[data-slot="scroll-area-thumb"]');
  await expect.poll(async () => (await thumb.boundingBox())!.height).toBe(40);
  const box = (await thumb.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await bar.evaluate((node) =>
    node.addEventListener('pointerdown', (event) => {
      (window as { pressed?: number }).pressed = event.pointerId;
    })
  );

  await page.mouse.move(x, y);
  await page.mouse.down();
  await bar.evaluate((node) =>
    node.dispatchEvent(
      new PointerEvent('pointercancel', {
        pointerId: (window as { pressed?: number }).pressed,
      })
    )
  );
  await page.mouse.move(x, y + 80, { steps: 4 });
  await page.mouse.up();

  expect(await viewport.evaluate((node) => node.scrollTop)).toBe(0);
});
