import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { task, watch } from '../../../src/resources';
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

  it.each([
    ['back traversal', () => window.history.back()],
    ['push', () => navigate('/a')],
  ])(
    'should keep a pending %s through a refresh of the page being left',
    async (kind, leave) => {
      let version = 0;
      let refresh!: () => void;
      let refreshGate: Promise<void> | undefined;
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
        route('/b', () => <p>v{routeData() as number}</p>, {
          loader: async () => {
            const loaded = ++version;
            await refreshGate;
            return loaded;
          },
        });
      });
      await createSPA({ root: container, registry });
      navigate('/b');
      await expect.poll(() => container.textContent).toBe('v1');
      navigate('/a');
      await expect.poll(() => container.textContent).toBe('page-a');
      refreshGate = new Promise<void>((resolve) => (refresh = resolve));
      navigate('/b');
      await expect.poll(() => container.textContent).toBe('v1');
      gate = new Promise<void>((resolve) => (release = resolve));
      const popped = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true })
      );
      leave();
      if (kind === 'back traversal') await popped;
      refresh();
      await expect.poll(() => container.textContent).toBe('v2');

      if (kind === 'back traversal') updateRouteQuery({ q: '1' });
      release();

      await expect.poll(() => container.textContent).toBe('page-a');
      expect(window.location.pathname + window.location.search).toBe('/a');
    }
  );

  /** A page that adds its default tab to the URL while it is mounted. */
  const defaultTab = () => {
    if (!new URLSearchParams(window.location.search).has('tab')) {
      updateRouteQuery({ tab: '1' }, { history: 'replace' });
    }
  };
  const pages = {
    task: function Page() {
      task(defaultTab);
      return <p>page-a</p>;
    },
    watch: function Page() {
      const value = state(0);
      watch(value, defaultTab);
      return <p>page-a</p>;
    },
    ref: function Page() {
      return <p ref={(node: Element | null) => node && defaultTab()}>page-a</p>;
    },
  };
  const location = () => window.location.pathname + window.location.search;

  it.each(
    (Object.keys(pages) as (keyof typeof pages)[]).flatMap((from) =>
      ['sync', 'async'].map((policy) => [from, policy] as const)
    )
  )(
    'should apply a query update made from a %s of the page it is for (%s policy)',
    async (from, policy) => {
      const Page = pages[from];
      const allow = { kind: 'allow' } as const;
      const registry = createRouteRegistry(() => {
        route('/', () => <p>root</p>);
        route('/a', () => <Page />, {
          policies: [
            () => (policy === 'async' ? Promise.resolve(allow) : allow),
          ],
        });
        route('/b', () => <p>page-b</p>);
      });
      await createSPA({ root: container, registry });

      navigate('/a');
      await expect.poll(() => container.textContent).toBe('page-a');
      await expect.poll(location).toBe('/a?tab=1');
      window.history.replaceState(window.history.state, '', '/a');
      navigate('/b');
      await expect.poll(() => container.textContent).toBe('page-b');
      expect(location()).toBe('/b');

      window.history.back();
      await expect.poll(() => container.textContent).toBe('page-a');
      await expect.poll(location).toBe('/a?tab=1');
    }
  );

  it('should drop a query update of a page that another navigation replaces at once', async () => {
    const registry = createRouteRegistry(() => {
      route('/', () => <p>root</p>);
      route('/a', function Page() {
        task(() => {
          updateRouteQuery({ tab: '1' });
          navigate('/b');
        });
        return <p>page-a</p>;
      });
      route('/b', () => <p>page-b</p>);
    });
    await createSPA({ root: container, registry });

    navigate('/a');

    await expect.poll(() => container.textContent).toBe('page-b');
    expect(location()).toBe('/b');
  });

  it.each([
    ['throws', () => boom()],
    ['rejects', () => Promise.reject(new Error('boom'))],
  ])(
    'should return to the rendered entry when a navigation that replaced a pending back %s',
    async (_name, fail) => {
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
        route('/c', () => <p>page-c</p>, { policies: [fail] });
      });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await createSPA({ root: container, registry });
      navigate('/a');
      await expect.poll(() => container.textContent).toBe('page-a');
      navigate('/b');
      await expect.poll(() => container.textContent).toBe('page-b');
      gate = new Promise<void>(() => {});
      window.history.back();
      await expect.poll(location).toBe('/a');

      try {
        navigate('/c');
      } catch {
        // A policy that throws at once throws out of navigate().
      }

      await expect.poll(location).toBe('/b');
      expect(container.textContent).toBe('page-b');
      updateRouteQuery({ q: '1' });
      expect(location()).toBe('/b?q=1');
      errors.mockRestore();
    }
  );

  it.each([
    ['throws', () => boom()],
    ['rejects', () => Promise.reject(new Error('boom'))],
  ])(
    'should return to the rendered entry when a policy %s on back',
    async (_name, fail) => {
      let failing = false;
      const registry = createRouteRegistry(() => {
        route('/', () => <p>root</p>);
        route('/a', () => <p>page-a</p>, {
          policies: [() => (failing ? fail() : { kind: 'allow' })],
        });
        route('/b', () => <p>page-b</p>);
      });
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      await createSPA({ root: container, registry });
      navigate('/a');
      await expect.poll(() => container.textContent).toBe('page-a');
      navigate('/b');
      await expect.poll(() => container.textContent).toBe('page-b');
      failing = true;
      const returned = new Promise<void>((resolve) => {
        let traversals = 0;
        const listen = () => {
          if (++traversals < 2) return;
          window.removeEventListener('popstate', listen);
          resolve();
        };
        window.addEventListener('popstate', listen);
      });

      window.history.back();
      await returned;

      expect(window.location.pathname).toBe('/b');
      expect(container.textContent).toBe('page-b');
      expect(errors).toHaveBeenCalled();
      errors.mockRestore();
    }
  );
});

function boom(): never {
  throw new Error('boom');
}
