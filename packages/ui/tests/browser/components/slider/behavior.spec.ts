import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures';

/** Presses and releases the real mouse at `fraction` of the track's width. */
async function pressTrackAt(
  page: Page,
  track: Locator,
  fraction: number
): Promise<void> {
  const box = await track.boundingBox();
  if (!box) throw new Error('slider track has no layout box');
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
}

test.describe('Slider - Behavior', () => {
  test('should ignore right clicks and secondary button drags', async ({
    page,
    render,
    root,
    run,
  }) => {
    await render('pointerAndKeyboard');
    const track = root.locator('[data-slider-track]');
    const box = await track.boundingBox();
    if (!box) throw new Error('slider track has no layout box');
    const y = box.y + box.height / 2;
    await page.mouse.click(box.x + box.width * 0.8, y, { button: 'right' });
    await page.mouse.move(box.x + box.width * 0.2, y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x + box.width * 0.5, y);
    await page.mouse.up({ button: 'right' });
    expect(await run('calls')).toEqual([]);
    await expect(root.locator('input')).toHaveValue('20');
    await expect(root.getByRole('slider')).toHaveAttribute(
      'aria-valuenow',
      '20'
    );
  });

  test('should keep the original pointer in control until release', async ({
    render,
    root,
    run,
  }) => {
    await render('pointerAndKeyboard');
    const track = root.locator('[data-slider-track]');
    const box = await track.boundingBox();
    if (!box) throw new Error('slider track has no layout box');
    const touch = (type: string, pointerId: number, fraction: number) =>
      track.dispatchEvent(type, {
        pointerId,
        pointerType: 'touch',
        isPrimary: pointerId === 1,
        clientX: box.x + box.width * fraction,
        clientY: box.y + box.height / 2,
      });
    await touch('pointerdown', 1, 0.4);
    await touch('pointerdown', 2, 0.9);
    await touch('pointerup', 2, 0.9);
    await touch('pointermove', 1, 0.6);
    await touch('pointerup', 1, 0.6);
    expect(await run('calls')).toEqual([[40], [60]]);
    await expect(root.locator('input')).toHaveValue('60');
    await expect(root.getByRole('slider')).toHaveAttribute(
      'aria-valuenow',
      '60'
    );
  });

  test('should update value from pointer and keyboard input', async ({
    page,
    render,
    root,
  }) => {
    await render('pointerAndKeyboard');
    const track = root.locator('[data-slider-track="true"]');
    const thumb = root.getByRole('slider');
    const input = root.locator('input[type="hidden"]');

    await pressTrackAt(page, track, 0.8);

    await expect(thumb).toHaveAttribute('aria-valuenow', '80');
    await expect(input).toHaveValue('80');

    await thumb.press('ArrowRight');
    await expect(input).toHaveValue('81');
    await expect(thumb).toHaveAttribute('aria-valuenow', '81');
    await expect(track).toHaveAttribute('data-percentage', '81');
  });

  test('should update value while the thumb is dragged and stop on release', async ({
    page,
    render,
    root,
  }) => {
    await render('pointerAndKeyboard');
    const track = root.locator('[data-slider-track="true"]');
    const thumb = root.getByRole('slider');
    const input = root.locator('input[type="hidden"]');

    const trackBox = await track.boundingBox();
    const thumbBox = await thumb.boundingBox();
    if (!trackBox || !thumbBox) throw new Error('slider has no layout box');
    const y = trackBox.y + trackBox.height / 2;

    await page.mouse.move(thumbBox.x + thumbBox.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(trackBox.x + trackBox.width * 0.6, y, { steps: 8 });

    await expect(thumb).toHaveAttribute('aria-valuenow', '60');
    await expect(input).toHaveValue('60');

    await page.mouse.up();
    await page.mouse.move(trackBox.x + trackBox.width * 0.9, y, { steps: 4 });

    await expect(input).toHaveValue('60');
  });

  test('should keep pointer input working and forward the caller ref given a track ref', async ({
    page,
    render,
    root,
    run,
  }) => {
    await render('callerTrackRef');

    expect(await run<boolean>('refIsTrack')).toBe(true);

    await pressTrackAt(page, root.locator('[data-slider-track="true"]'), 0.7);
    await expect(root.locator('input[type="hidden"]')).toHaveValue('70');
  });

  test('should update value from pointer input given an asChild track', async ({
    page,
    render,
    root,
  }) => {
    await render('asChildTrack');
    const track = root.locator('section[data-slider-track="true"]');

    await pressTrackAt(page, track, 0.4);
    await expect(root.locator('input[type="hidden"]')).toHaveValue('40');
  });

  test('should forward child refs for every asChild part', async ({
    render,
    run,
  }) => {
    await render('asChildPartRefs');

    expect(await run<Record<string, boolean>>('refStatus')).toEqual({
      'track-component': true,
      'track-child': true,
      'range-component': true,
      'range-child': true,
      'thumb-component': true,
      'thumb-child': true,
    });
  });

  test('should keep the thumb role and value semantics tied to slider state', async ({
    render,
    root,
  }) => {
    await render('semanticOverrides');
    const thumb = root.locator('[data-slider-thumb]');

    await expect(thumb).toHaveAttribute('role', 'slider');
    await expect(thumb).toHaveAttribute('aria-valuemin', '0');
    await expect(thumb).toHaveAttribute('aria-valuemax', '100');
    await expect(thumb).toHaveAttribute('aria-valuenow', '50');
    await expect(thumb).toHaveAttribute('aria-orientation', 'vertical');
  });

  test('should remove a disabled native asChild thumb from the tab order', async ({
    render,
    root,
  }) => {
    await render('disabledAsChildThumb');
    const thumb = root.locator('[data-slider-thumb]');

    await expect(thumb).toHaveAttribute('aria-disabled', 'true');
    await expect(thumb).toHaveAttribute('tabindex', '-1');
  });

  test('should handle pointer drag inside the slider owner iframe', async ({
    page,
    render,
  }) => {
    await render('iframeDrag');
    const frame = page.frameLocator('iframe');
    const track = frame.locator('[data-slider-track="true"]');
    const thumb = frame.getByRole('slider');
    const trackBox = await track.boundingBox();
    const thumbBox = await thumb.boundingBox();
    if (!trackBox || !thumbBox) throw new Error('iframe slider has no layout');

    const y = trackBox.y + trackBox.height / 2;
    await page.mouse.move(thumbBox.x + thumbBox.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(trackBox.x + trackBox.width * 0.6, y, { steps: 8 });

    await expect(thumb).toHaveAttribute('aria-valuenow', '60');
    await page.mouse.up();
    await expect(frame.locator('input[type="hidden"]')).toHaveValue('60');
  });

  test('should reverse horizontal pointer and arrow semantics in RTL', async ({
    page,
    render,
    root,
  }) => {
    await render('rtl');
    const input = root.locator('input');

    await pressTrackAt(page, root.locator('[data-slider-track]'), 0.8);
    await expect(input).toHaveValue('20');

    await root.getByRole('slider').press('ArrowLeft');
    await expect(input).toHaveValue('21');
  });

  test('should restore its uncontrolled value when its native form resets', async ({
    render,
    root,
    run,
  }) => {
    await render('formReset');
    const input = root.locator('input');

    await root.getByRole('slider').press('ArrowRight');
    await expect(input).toHaveValue('21');

    await run('reset');
    await expect(input).toHaveValue('20');
    expect(await run<number[][]>('calls')).toEqual([[21], [20]]);
  });

  test('should expose --ak-slider-percentage without an inline style attribute', async ({
    render,
    root,
  }) => {
    await render('percentageVariable');
    const slider = root.locator('[data-slot="slider"]');

    await expect(slider).not.toHaveAttribute('style');
    expect(
      await slider.evaluate((node) =>
        getComputedStyle(node).getPropertyValue('--ak-slider-percentage').trim()
      )
    ).toBe('25%');
  });

  test('should remove active drag listeners when unmounted mid-drag', async ({
    page,
    render,
    root,
    run,
  }) => {
    await render('unmountMidDrag');
    const box = await root.locator('[data-slider-track="true"]').boundingBox();
    if (!box) throw new Error('slider track has no layout box');

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();

    const removed = await run<string[]>('unmountAndCollectRemovedListeners');
    await page.mouse.up();

    expect(removed).toEqual(
      expect.arrayContaining(['pointermove', 'pointerup'])
    );
  });

  test('should support Home/End/PageUp/PageDown keyboard boundaries', async ({
    render,
    root,
  }) => {
    await render('keyboardBoundaries');
    const thumb = root.getByRole('slider');
    const input = root.locator('input[type="hidden"]');

    await thumb.press('PageUp');
    await expect(input).toHaveValue('100');
    await expect(thumb).toHaveAttribute('aria-valuenow', '100');

    await thumb.press('End');
    await expect(input).toHaveValue('100');

    await thumb.press('PageDown');
    await expect(input).toHaveValue('50');
    await expect(thumb).toHaveAttribute('aria-valuenow', '50');

    await thumb.press('Home');
    await expect(input).toHaveValue('0');
    await expect(thumb).toHaveAttribute('aria-valuenow', '0');
  });

  test('should ignore pointer and keyboard updates when disabled', async ({
    page,
    render,
    root,
  }) => {
    await render('disabled');
    const thumb = root.getByRole('slider');
    const input = root.locator('input[type="hidden"]');

    await pressTrackAt(page, root.locator('[data-slider-track="true"]'), 0.9);
    await thumb.dispatchEvent('keydown', { key: 'ArrowRight', bubbles: true });

    await expect(input).toHaveValue('30');
    await expect(thumb).toHaveAttribute('aria-valuenow', '30');
    await expect(thumb).toHaveAttribute('aria-disabled', 'true');
    expect(
      await input.evaluate((node: HTMLInputElement) => node.disabled)
    ).toBe(true);
  });
});

test('should suppress pointer movement after disabling an active slider drag', async ({
  page,
  render,
  root,
  run,
}) => {
  await render('dragLifecycle');
  const track = root.locator('[data-slider-track]');
  const rect = (await track.boundingBox())!;
  await page.mouse.move(rect.x + rect.width * 0.2, rect.y + rect.height / 2);
  await page.mouse.down();
  await run('disable');
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height / 2);
  await page.mouse.up();
  await expect(root.locator('[role="slider"]')).toHaveAttribute(
    'aria-valuenow',
    '20'
  );
  expect(await run('changes')).toEqual([]);
});

test('should stop updating after native pointercancel ends a slider drag', async ({
  page,
  render,
  root,
  run,
}) => {
  await render('dragLifecycle');
  const track = root.locator('[data-slider-track]');
  const rect = (await track.boundingBox())!;
  await track.evaluate((node) => {
    node.addEventListener(
      'pointerdown',
      (event) => {
        node.setAttribute('data-test-pointer-id', String(event.pointerId));
      },
      { once: true }
    );
  });
  await page.mouse.move(rect.x + rect.width * 0.2, rect.y + rect.height / 2);
  await page.mouse.down();
  const pointerId = await track.getAttribute('data-test-pointer-id');
  expect(pointerId).not.toBeNull();
  await track.dispatchEvent('pointercancel', {
    pointerId: Number(pointerId),
    pointerType: 'mouse',
    bubbles: true,
  });
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height / 2);
  await page.mouse.up();
  await expect(root.locator('[role="slider"]')).toHaveAttribute(
    'aria-valuenow',
    '20'
  );
  expect(await run('changes')).toEqual([]);
});

test('should keep focus on the thumb after a mouse press', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');
  const track = root.locator('[data-slider-track]');

  await pressTrackAt(page, track, 0.5);
  await expect(thumb).toHaveAttribute('aria-valuenow', '50');
  await expect(thumb).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(thumb).toHaveAttribute('aria-valuenow', '51');

  await thumb.blur();
  await thumb.click();
  await expect(thumb).toBeFocused();
  await page.keyboard.press('End');
  await expect(thumb).toHaveAttribute('aria-valuenow', '100');
});

const ringed = (thumb: Locator) =>
  thumb.evaluate((node) => node.matches(':focus-visible'));

test('should not show a focus ring after a mouse press', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');

  await pressTrackAt(page, root.locator('[data-slider-track]'), 0.5);
  await expect(thumb).toBeFocused();
  expect(await ringed(thumb)).toBe(false);

  await thumb.blur();
  await thumb.click();
  await expect(thumb).toBeFocused();
  expect(await ringed(thumb)).toBe(false);
});

test('should show a focus ring from the first key after a press', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');
  const track = root.locator('[data-slider-track]');
  const outline = () =>
    thumb.evaluate((node) => getComputedStyle(node).outlineStyle);
  const ring = async () => {
    await expect(thumb).toHaveAttribute('data-focus-visible', 'true');
    await expect.poll(outline).not.toBe('none');
  };
  const noRing = async () => {
    await expect(thumb).not.toHaveAttribute('data-focus-visible');
  };

  await pressTrackAt(page, track, 0.5);
  await noRing();
  await page.keyboard.press('ArrowRight');
  await ring();

  await pressTrackAt(page, track, 0.4);
  await noRing();
  await page.keyboard.press('ArrowRight');
  await ring();

  await thumb.blur();
  await noRing();
});

test('should show the ring after another component added its fallback', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');
  // What a required Switch adds when it stands in, ahead of the slider.
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.setAttribute(
      'data-askr-fallback-styles',
      '[data-slot="switch"][data-focus-visible]'
    );
    document.head.prepend(style);
  });

  await pressTrackAt(page, root.locator('[data-slider-track]'), 0.5);
  await page.keyboard.press('ArrowRight');

  await expect
    .poll(() => thumb.evaluate((node) => getComputedStyle(node).outlineStyle))
    .toBe('solid');
});

test('should add one fallback ring in a shadow root for several keys', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');
  await root.locator('[data-slot="slider"]').evaluate((slider) => {
    const host = document.createElement('div');
    slider.before(host);
    host.attachShadow({ mode: 'open' }).append(slider);
  });

  await thumb.focus();
  for (let press = 0; press < 3; press += 1) {
    await page.keyboard.press('ArrowRight');
  }

  await expect(thumb).toHaveAttribute('data-focus-visible', 'true');
  expect(
    await thumb.evaluate(
      (node) =>
        (node.getRootNode() as ShadowRoot).querySelectorAll(
          'style[data-askr-fallback-styles]'
        ).length
    )
  ).toBe(1);
});

for (const how of ['pointercancel', 'disabled'] as const) {
  test(`should stop dragging after ${how}`, async ({
    page,
    render,
    root,
    run,
  }) => {
    await render('disabledMidDrag');
    const thumb = root.getByRole('slider');
    const track = root.locator('[data-slider-track]');
    const box = (await track.boundingBox())!;
    const y = box.y + box.height / 2;
    await track.evaluate((node) =>
      node.addEventListener('pointerdown', (event) => {
        (window as { pressed?: number }).pressed = event.pointerId;
      })
    );

    await page.mouse.move(box.x + box.width * 0.5, y);
    await page.mouse.down();
    await expect(thumb).toHaveAttribute('aria-valuenow', '50');
    if (how === 'disabled') {
      await run('disable');
      await expect(thumb).toHaveAttribute('aria-disabled', 'true');
    } else {
      await page.evaluate(() =>
        window.dispatchEvent(
          new PointerEvent('pointercancel', {
            pointerId: (window as { pressed?: number }).pressed,
          })
        )
      );
    }
    await page.mouse.move(box.x + box.width * 0.9, y, { steps: 3 });
    await page.mouse.up();

    await expect(thumb).toHaveAttribute('aria-valuenow', '50');
  });
}

test.describe('touch', () => {
  test.use({ hasTouch: true });

  test('should set and focus the slider on a tap on the track', async ({
    page,
    render,
    root,
  }) => {
    await render('focusAfterPointer');
    const thumb = root.getByRole('slider');
    const box = (await root.locator('[data-slider-track]').boundingBox())!;

    await page.touchscreen.tap(
      box.x + box.width * 0.75,
      box.y + box.height / 2
    );

    await expect(thumb).toHaveAttribute('aria-valuenow', '75');
    await expect(thumb).toBeFocused();
    expect(await ringed(thumb)).toBe(false);
  });
});

test('should ring a pressed thumb at the next key as other controls do', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  const thumb = root.getByRole('slider');
  await root.evaluate((node) => {
    const plain = document.createElement('div');
    plain.tabIndex = 0;
    plain.textContent = 'Plain control';
    node.prepend(plain);
  });
  const plain = root.getByText('Plain control');
  await plain.click();
  await page.keyboard.press('ArrowRight');
  const expected = await ringed(plain);

  await thumb.click();
  expect(await ringed(thumb)).toBe(false);
  await page.keyboard.press('ArrowRight');
  expect(await ringed(thumb)).toBe(expected);
});

test('should not select page text while the thumb is dragged', async ({
  page,
  render,
  root,
}) => {
  await render('focusAfterPointer');
  await root.evaluate((node) => {
    const text = document.createElement('p');
    text.textContent = 'Text beside the slider '.repeat(20);
    node.append(text);
  });
  const box = (await root.getByRole('slider').boundingBox())!;

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, box.y + 150, { steps: 6 });
  await page.mouse.up();

  expect(await page.evaluate(() => String(getSelection()))).toBe('');
});

test('should focus a button thumb after a mouse press', async ({
  page,
  render,
  root,
}) => {
  await render('buttonThumb');
  const thumb = root.getByRole('slider');

  await thumb.click();
  await expect(thumb).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(thumb).toHaveAttribute('aria-valuenow', '21');
});
