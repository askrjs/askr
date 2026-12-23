import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==',
  'base64'
);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';

/** Serves the images; `hold` delays one until the returned release runs. */
async function images(page: Page, hold?: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/review/**', async (route) => {
    const url = route.request().url();
    if (hold && url.includes(hold)) await released;
    if (url.includes('broken')) {
      await route.fulfill({ status: 200, contentType: 'image/png', body: 'x' });
    } else if (url.endsWith('.svg')) {
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: SVG,
      });
    } else {
      await route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    }
  });
  return release;
}

const cases = [
  { name: 'an image', options: { src: '/review/ok.png' }, status: 'loaded' },
  {
    name: 'an SVG without an intrinsic size',
    options: { src: '/review/shape.svg' },
    status: 'loaded',
  },
  {
    name: 'a lazy image',
    options: { src: '/review/lazy.png', lazy: true },
    status: 'loaded',
  },
  {
    name: 'a srcset without src',
    options: { srcset: '/review/set.png 1x' },
    status: 'loaded',
  },
  {
    name: 'a broken image',
    options: { src: '/review/broken.png' },
    status: 'error',
  },
  { name: 'no source', options: {}, status: 'error' },
];

test.describe('Avatar - Hydration', () => {
  for (const { name, options, status } of cases) {
    const fallbacks = status === 'loaded' ? 0 : 1;

    test(`should report ${name} that settled before hydration`, async ({
      page,
      render,
      root,
      run,
    }) => {
      await images(page);
      await render('serverRendered', options);
      // A lazy image may only be requested once it is able to be shown.
      if (!('lazy' in options)) {
        await expect.poll(() => run('completed')).toBe(true);
        // Let the element's own load or error event pass before hydrating.
        await page.waitForTimeout(100);
      }
      await run('hydrate');

      await expect(root.locator('img')).toHaveAttribute('data-state', status);
      await expect(root.locator('[data-avatar-fallback]')).toHaveCount(
        fallbacks
      );
      await run('rerender');
      await run('rerender');
      expect(await run('statuses')).toEqual([status]);
    });

    if (!('src' in options) && !('srcset' in options)) continue;

    test(`should report ${name} that settles after hydration`, async ({
      page,
      render,
      root,
      run,
    }) => {
      const release = await images(page, '/review/');
      await render('serverRendered', options);
      await run('hydrate');
      await expect(root.locator('[data-avatar-fallback]')).toHaveCount(1);
      expect(await run('statuses')).toEqual([]);
      release();

      await expect(root.locator('img')).toHaveAttribute('data-state', status);
      await expect(root.locator('[data-avatar-fallback]')).toHaveCount(
        fallbacks
      );
      await run('rerender');
      expect(await run('statuses')).toEqual([status]);
    });
  }

  test('should report each new source once', async ({
    page,
    render,
    root,
    run,
  }) => {
    const release = await images(page, 'slow');
    await render('serverRendered', { src: '/review/ok.png' });
    await expect.poll(() => run('completed')).toBe(true);
    await run('hydrate');
    await expect.poll(() => run('statuses')).toEqual(['loaded']);

    await run('change', '/review/slow.png');
    await expect(root.locator('img')).toHaveAttribute('data-state', 'loading');
    await expect(root.locator('[data-avatar-fallback]')).toHaveCount(1);
    release();
    await expect.poll(() => run('statuses')).toEqual(['loaded', 'loaded']);

    // A source already in memory.
    await run('change', '/review/ok.png');
    await expect
      .poll(() => run('statuses'))
      .toEqual(['loaded', 'loaded', 'loaded']);
    await run('change', '/review/broken.png');
    await expect
      .poll(() => run('statuses'))
      .toEqual(['loaded', 'loaded', 'loaded', 'error']);
    await run('change', '');
    await run('rerender');
    await expect(root.locator('img')).toHaveAttribute('data-state', 'error');
    expect(await run('statuses')).toEqual([
      'loaded',
      'loaded',
      'loaded',
      'error',
      'error',
    ]);
  });

  test('should stay silent once removed', async ({ page, render, run }) => {
    const release = await images(page, 'slow');
    await render('serverRendered', { src: '/review/slow.png' });
    await run('hydrate');
    await run('remove');
    release();
    await page.waitForTimeout(200);
    expect(await run('statuses')).toEqual([]);
  });

  for (const src of ['/review/ok.png', '/review/shape.svg']) {
    test(`should report a cached image once on a client mount (${src})`, async ({
      page,
      render,
      root,
      run,
    }) => {
      await images(page);
      await render('clientRendered', { src });
      await run('preload');
      await run('mount');
      await expect(root.locator('img')).toHaveAttribute('data-state', 'loaded');
      await run('rerender');
      await page.waitForTimeout(100);
      expect(await run('statuses')).toEqual(['loaded']);
    });
  }

  test('should not fetch a lazy image far below the fold', async ({
    page,
    render,
    root,
    run,
  }) => {
    await images(page);
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await render('belowTheFold');
    await page.waitForTimeout(300);
    expect(requests.filter((url) => url.includes('far.png'))).toEqual([]);

    await run('reveal');
    await expect(root.locator('img')).toHaveAttribute('data-state', 'loaded');
  });
});
