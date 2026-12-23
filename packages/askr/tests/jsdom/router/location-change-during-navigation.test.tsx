import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { createSPA } from '@askrjs/askr/boot';
import { resetRouteState } from '../../router-test-utils';
import { navigate, routeData, updateRouteQuery } from '../../../src/router';
import { createRouteRegistry, route } from '../../../src/router/route';
import { createTestContainer } from '../../../test-utils/render/test-renderer';

describe('location changes while the router is busy', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => cleanup());

  it.each([
    ['a query update', () => updateRouteQuery({ q: 'x' }), '/list?q=x'],
    ['a fragment navigation', () => navigate('/list#end'), '/list#end'],
  ])(
    'should still apply revalidated data after %s',
    async (_name, move, expected) => {
      let version = 0;
      let release!: () => void;
      let gate: Promise<void> | undefined;
      const registry = createRouteRegistry(() => {
        route('/', () => <p>root</p>);
        route('/list', () => <p>v{routeData() as number}</p>, {
          loader: async () => {
            const loaded = ++version;
            await gate;
            return loaded;
          },
        });
      });
      await createSPA({ root: container, registry });
      navigate('/list');
      await expect.poll(() => container.textContent).toBe('v1');
      navigate('/');
      await expect.poll(() => container.textContent).toBe('root');
      gate = new Promise<void>((resolve) => (release = resolve));
      navigate('/list');
      await expect.poll(() => container.textContent).toBe('v1');

      move();
      release();

      await expect.poll(() => container.textContent).toBe('v2');
      const { pathname, search, hash } = window.location;
      expect(pathname + search + hash).toBe(expected);
    }
  );

  it('should not let a query update take over a pending back traversal', async () => {
    let release!: () => void;
    let gate: Promise<void> | undefined;
    const registry = createRouteRegistry(() => {
      route('/', () => <p>root</p>);
      route('/a', () => <p>page-a</p>, {
        policies: [
          async () => {
            await gate;
            return { kind: 'allow' };
          },
        ],
      });
      route('/b', () => <p>page-b</p>);
    });
    await createSPA({ root: container, registry });
    navigate('/a');
    await expect.poll(() => container.textContent).toBe('page-a');
    navigate('/b');
    await expect.poll(() => container.textContent).toBe('page-b');
    gate = new Promise<void>((resolve) => (release = resolve));
    window.history.back();
    await expect.poll(() => window.location.pathname).toBe('/a');

    updateRouteQuery({ q: '1' });
    release();

    await expect.poll(() => container.textContent).toBe('page-a');
    expect(window.location.pathname + window.location.search).toBe('/a');

    updateRouteQuery({ q: '2' });
    expect(window.location.pathname + window.location.search).toBe('/a?q=2');
  });
});
