import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { createSPA, hydrateSPA } from '@askrjs/askr/boot';
import { resetRouteState } from '../../router-test-utils';
import { currentRoute, navigate } from '../../../src/router';
import { createRouteRegistry, route } from '../../../src/router/route';
import { renderRouteRequestToString } from '../../../src/ssr';
import { createTestContainer } from '../../../test-utils/render/test-renderer';

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
const slow = async () => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { kind: 'allow' as const };
};

type Speed = 'sync' | 'slow';
type Forward = (run: number) => void;

describe('history of a page whose ref forwards', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  /** The session history, as the router writes it. */
  let stack: string[];

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    resetRouteState();
    window.history.replaceState({}, '', '/');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const push = window.history.pushState.bind(window.history);
    const replace = window.history.replaceState.bind(window.history);
    vi.spyOn(window.history, 'pushState').mockImplementation((...args) => {
      push(...args);
      stack.push(window.location.pathname);
    });
    vi.spyOn(window.history, 'replaceState').mockImplementation((...args) => {
      replace(...args);
      stack[stack.length - 1] = window.location.pathname;
    });
    stack = ['/'];
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** `/a` reads the location, so writing it runs its inline ref again. */
  function application(
    forward: Forward,
    speed: Speed,
    reads = true,
    fail = false
  ) {
    let runs = 0;
    const policies =
      speed === 'slow'
        ? [
            async () => {
              await slow();
              if (fail) throw new Error('refused');
              return { kind: 'allow' as const };
            },
          ]
        : [];
    const Forwarding = () => {
      if (reads) currentRoute();
      return (
        <p
          ref={(element: unknown) => {
            if (element && runs < 20) forward(runs++);
          }}
        >
          page-a
        </p>
      );
    };
    return createRouteRegistry(() => {
      route('/', () => <p>root</p>);
      route('/a', Forwarding);
      route('/b', () => <p>page-b</p>);
      route('/c', () => <p>page-c</p>, { policies });
      route('/d', () => <p>page-d</p>, { policies });
    });
  }

  async function arriveFromB(registry: ReturnType<typeof application>) {
    await createSPA({ root: container, registry });
    navigate('/b');
    await settle();
    navigate('/a');
    await settle();
  }

  async function back(): Promise<string> {
    window.history.back();
    await settle();
    return window.location.pathname;
  }

  describe.each(['sync', 'slow'] as const)('to a %s target', (speed) => {
    it('should leave no entry for itself', async () => {
      await arriveFromB(application(() => navigate('/c'), speed));

      expect(stack).toEqual(['/', '/b', '/c']);
      expect(await back()).toBe('/b');
    });
  });

  it('should leave no entry when the second run picks another target', async () => {
    await arriveFromB(
      application((run) => navigate(run ? '/d' : '/c'), 'slow')
    );

    expect(stack).toEqual(['/', '/b', '/d']);
    expect(await back()).toBe('/b');
  });

  it.each([
    ['first', (run: number) => (run ? undefined : 'push')],
    ['second', (run: number) => (run ? 'push' : undefined)],
  ] as const)(
    'should keep the entry when the %s run asks to push',
    async (_name, history) => {
      await arriveFromB(
        application((run) => {
          const mode = history(run);
          navigate('/c', mode ? { history: mode } : {});
        }, 'slow')
      );

      expect(stack).toEqual(['/', '/b', '/a', '/c']);
    }
  );

  it('should push for a navigation after the forward failed', async () => {
    await arriveFromB(application(() => navigate('/c'), 'slow', false, true));
    expect(stack).toEqual(['/', '/b', '/a']);

    navigate('/d');
    await settle();
    navigate('/b');
    await settle();
    expect(stack).toEqual(['/', '/b', '/a', '/b']);
  });

  it('should push for a navigation after the forward was cancelled', async () => {
    await arriveFromB(
      application(
        () => {
          navigate('/c');
          // A fragment move cancels what is still resolving.
          queueMicrotask(() => navigate('/b#top'));
        },
        'slow',
        false
      )
    );
    navigate('/c');
    await settle();

    expect(stack.at(-1)).toBe('/c');
    expect(stack.length).toBeGreaterThan(3);
  });

  const starts = [
    [
      'created',
      (registry: ReturnType<typeof application>) =>
        createSPA({ root: container, registry }),
    ],
    [
      'hydrated',
      async (registry: ReturnType<typeof application>) => {
        const server = await renderRouteRequestToString({
          url: '/a',
          registry,
        });
        if (server.kind !== 'render') throw new Error(server.kind);
        container.innerHTML = server.html;
        await hydrateSPA({ root: container, registry });
      },
    ],
  ] as const;

  describe.each(starts)('on the first page of a %s app', (_name, start) => {
    beforeEach(() => {
      window.history.pushState({}, '', '/a');
    });

    it.each([
      ['sync', false],
      ['sync', true],
      ['slow', false],
      ['slow', true],
    ] as const)(
      'should replace it with a %s target (reading the location: %s)',
      async (speed, reads) => {
        await start(application(() => navigate('/c'), speed, reads));
        await settle();

        expect(container.textContent).toBe('page-c');
        expect(stack).toEqual(['/', '/c']);
      }
    );

    it('should push when the ref asks to', async () => {
      await start(
        application(() => navigate('/c', { history: 'push' }), 'sync', false)
      );
      await settle();

      expect(container.textContent).toBe('page-c');
      expect(stack).toEqual(['/', '/a', '/c']);
    });
  });

  it('should carry out a navigation that a second app starts as it mounts', async () => {
    const other = createTestContainer();
    window.history.pushState({}, '', '/a');
    let forwards = false;
    const registry = application(
      () => {
        if (forwards) navigate('/c');
      },
      'sync',
      false
    );
    await createSPA({ root: container, registry });
    forwards = true;

    await createSPA({ root: other.container, registry });
    await settle();

    expect(container.textContent).toBe('page-c');
    expect(other.container.textContent).toBe('page-c');
    expect(stack).toEqual(['/', '/c']);
    other.cleanup();
  });
});
