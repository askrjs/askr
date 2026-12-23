import { afterEach, describe, expect, it } from 'vite-plus/test';
import { createSPA } from '@askrjs/askr/boot';
import { resetRouteState, currentRouteRegistry } from '../../router-test-utils';
import { Link, navigate, redirect, route, to } from '../../../src/router';
import { createRouteRegistry } from '../../../src/router/route';
import { renderRouteRequestToString } from '../../../src/ssr';
import type { RouteRef } from '../../../src/common/router';
import { createTestContainer } from '../../../test-utils/render/test-renderer';

describe('destinations built from a catch-all capture', () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it('should render, follow and navigate to the same page', async () => {
    resetRouteState();
    window.history.replaceState({}, '', '/docs/intro');
    const page: RouteRef<{ '*': string }> = route('/*', (params) => (
      <div>
        <Link href={to(page, params as { '*': string }).href}>self</Link>
        <p>{params['*']}</p>
      </div>
    ));
    const container = createTestContainer();
    cleanup = container.cleanup;
    await createSPA({
      root: container.container,
      registry: currentRouteRegistry(),
    });

    const link = container.container.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/docs/intro');

    navigate(to(page, { '*': '/guides/first' }));
    await expect.poll(() => window.location.pathname).toBe('/guides/first');
    expect(container.container.querySelector('p')!.textContent).toBe(
      '/guides/first'
    );
  });

  it('should render and redirect to a same-site path on the server', async () => {
    let page!: RouteRef<{ '*': string }>;
    const registry = createRouteRegistry(() => {
      route('/old', () => null, {
        policies: [() => redirect(to(page, { '*': '/docs/intro' }))],
      });
      page = route('/*', (params) => (
        <Link href={to(page, params as { '*': string }).href}>self</Link>
      ));
    });

    await expect(
      renderRouteRequestToString({ url: '/docs/intro', registry })
    ).resolves.toMatchObject({
      html: expect.stringContaining('href="/docs/intro"'),
    });
    await expect(
      renderRouteRequestToString({ url: '/old', registry })
    ).resolves.toMatchObject({ kind: 'redirect', to: '/docs/intro' });
  });
});
