import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { createSPA } from '@askrjs/askr/boot';
import { resetRouteState } from '../../router-test-utils';
import { navigate, updateRouteQuery } from '../../../src/router';
import { createRouteRegistry, route } from '../../../src/router/route';
import { createTestContainer } from '../../../test-utils/render/test-renderer';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const address = () =>
  window.location.pathname + window.location.search + window.location.hash;

describe('navigation from a ref of the arriving page', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let onArrival: (() => void) | undefined;
  let finish: (succeed: boolean) => void;

  beforeEach(async () => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    onArrival = undefined;
    const gate = new Promise<boolean>((resolve) => (finish = resolve));
    const registry = createRouteRegistry(() => {
      route('/', () => <p>root</p>);
      route('/a', () => (
        <p
          ref={(element: unknown) => {
            if (!element) return;
            const run = onArrival;
            onArrival = undefined;
            run?.();
          }}
        >
          page-a
        </p>
      ));
      route('/b', () => <p>page-b</p>);
      route('/c', () => <p>page-c</p>, {
        policies: [
          async () => {
            if (!(await gate)) throw new Error('refused');
            return { kind: 'allow' };
          },
        ],
      });
    });
    await createSPA({ root: container, registry });
    navigate('/b');
    await settle();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  type Arrival = readonly [string, (arm: () => void) => Promise<void>];
  const arrivals: readonly Arrival[] = [
    ['push', async () => navigate('/a')],
    ['replace', async () => navigate('/a', { history: 'replace' })],
    [
      'back',
      async (arm: () => void) => {
        onArrival = undefined;
        navigate('/a');
        await settle();
        navigate('/b');
        await settle();
        arm();
        window.history.back();
      },
    ],
  ];

  async function arrive(kind: Arrival, nested: () => void): Promise<void> {
    const arm = () => {
      onArrival = nested;
    };
    if (kind[0] !== 'back') arm();
    await kind[1](arm);
    await settle();
  }

  function expectAt(page: string, href: string): void {
    expect(container.textContent).toBe(page);
    expect(address()).toBe(href);
  }

  describe.each(arrivals)('arriving by %s', (...kind: Arrival) => {
    it('should keep its URL when that navigation fails later', async () => {
      await arrive(kind, () => navigate('/c'));
      expectAt('page-a', '/a');

      finish(false);
      await settle();
      expectAt('page-a', '/a');

      // The router knows it left the earlier page.
      navigate('/b#top');
      await settle();
      expectAt('page-b', '/b#top');
    });

    it('should move on when that navigation succeeds later', async () => {
      await arrive(kind, () => navigate('/c'));
      finish(true);
      await settle();
      expectAt('page-c', '/c');
    });

    it('should keep its URL when a query update cancels that navigation', async () => {
      await arrive(kind, () => navigate('/c'));
      updateRouteQuery({ q: '1' });
      finish(true);
      await settle();
      expectAt('page-a', '/a?q=1');
    });
  });

  it('should be left behind by back while that navigation resolves', async () => {
    await arrive(arrivals[0], () => navigate('/c'));
    window.history.back();
    await settle();
    finish(true);
    await settle();
    expectAt('page-b', '/b');
  });

  it('should resolve a relative fragment against the arriving page', async () => {
    await arrive(arrivals[0], () => navigate('#details'));
    expectAt('page-a', '/a#details');
  });

  it.each(['/b', '/b#details'])(
    'should show the previous page again when sent back to %s',
    async (to) => {
      await arrive(arrivals[0], () => navigate(to));
      expectAt('page-b', to);
    }
  );
});

describe('history left by a ref that navigates on every mount', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let target: string;
  let options: Parameters<typeof navigate>[1];

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/');
    options = undefined;
  });

  afterEach(() => cleanup());

  async function start(speed: 'sync' | 'slow'): Promise<void> {
    let visits = 0;
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { kind: 'allow' as const };
    };
    const policies = speed === 'slow' ? [slow] : [];
    const registry = createRouteRegistry(() => {
      route('/', () => <p>root</p>);
      route('/b', () => <p>page-b</p>);
      route(
        '/a',
        () => (
          <p
            ref={(element: unknown) => {
              // Once is enough when the target is this page itself.
              if (element && !(target === '/a' && visits++)) {
                navigate(target, options);
              }
            }}
          >
            page-a
          </p>
        ),
        // The first visit resolves as slowly as the second.
        { policies: target === '/a' ? policies : [] }
      );
      route('/c', () => <p>page-c</p>, { policies });
    });
    await createSPA({ root: container, registry });
    navigate('/b');
    await settle();
  }

  async function back(): Promise<string> {
    window.history.back();
    await settle();
    return address();
  }

  it.each(['sync', 'slow'] as const)(
    'should go back past the page that forwards to a %s target',
    async (speed) => {
      target = '/c';
      await start(speed);
      navigate('/a');
      await settle();
      expect(address()).toBe('/c');

      expect(await back()).toBe('/b');
      expect(await back()).toBe('/');
    }
  );

  it.each(['sync', 'slow'] as const)(
    'should keep one entry for a %s page that opens itself again',
    async (speed) => {
      target = '/a';
      await start(speed);
      navigate('/a');
      await settle();
      expect(address()).toBe('/a');

      expect(await back()).toBe('/b');
    }
  );

  it('should push when that navigation asks to', async () => {
    target = '/c';
    options = { history: 'push' };
    await start('slow');
    navigate('/a');
    await settle();

    // Back shows /a, which pushes /c again, as asked.
    expect(await back()).toBe('/c');
    expect(container.textContent).toBe('page-c');
  });
});
