import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { requireUser } from '@askrjs/auth';
import {
  blockNavigation,
  createRouteRegistry,
  createSessionAuth,
  currentRoute,
  navigate,
  redirect,
  route,
  type RouteRegistry,
} from '../../../src/router';
import { cleanupApp, createSPA } from '../../../src/boot';
import { resetRouterState } from '../../../src/router/reset';
import { loadDocument } from '../../../src/router/document-navigation';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

vi.mock('../../../src/router/document-navigation', () => ({
  loadDocument: vi.fn(),
  reloadDocument: vi.fn(),
}));

let view: ReturnType<typeof createTestContainer>;

beforeEach(() => {
  resetRouterState();
  view = createTestContainer();
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.mocked(loadDocument).mockClear();
});

afterEach(() => {
  cleanupApp(view.container);
  view.cleanup();
  resetRouterState();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const path = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

async function at(expected: string, text?: string): Promise<void> {
  await vi.waitFor(() => {
    flushScheduler();
    expect(path()).toBe(expected);
    if (text !== undefined) expect(view.container.textContent).toBe(text);
  });
}

async function go(to: string, expected = to, text?: string): Promise<void> {
  navigate(to);
  await at(expected, text);
}

async function back(expected: string, text?: string): Promise<void> {
  window.history.back();
  await at(expected, text);
}

function Page() {
  const current = currentRoute<Record<never, string>, { from?: string }>();
  return (
    <main>
      {`${current.path}${current.hasState ? `:${current.state?.from}` : ''}`}
    </main>
  );
}

function pages(): void {
  for (const name of ['/', '/start', '/home', '/login', '/other']) {
    route(name, Page);
  }
}

/** Boot on `/start`, then push `/home`, so Back has somewhere wrong to go. */
async function boot(registry: RouteRegistry): Promise<void> {
  window.history.replaceState({}, '', '/start');
  await createSPA({ root: view.container, registry });
  await go('/home');
}

describe('history after a redirect', () => {
  it.each([
    ['a synchronous policy', () => redirect('/login')],
    ['an asynchronous policy', async () => redirect('/login')],
  ] as const)(
    'should return to the departing page after %s redirects a push',
    async (_name, policy) => {
      await boot(
        createRouteRegistry(() => {
          pages();
          route('/admin', Page, { policies: [policy] });
        })
      );
      const length = window.history.length;

      await go('/admin', '/login', '/login');
      expect(window.history.length).toBe(length + 1);

      await back('/home', '/home');
    }
  );

  it('should replace a push when the redirect asks for replace: true', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, {
          policies: [() => redirect('/login', { replace: true })],
        });
      })
    );
    const length = window.history.length;

    await go('/admin', '/login', '/login');
    expect(window.history.length).toBe(length);
    await back('/start', '/start');
  });

  it('should replace for a background 401 while an unrelated push is pending', async () => {
    const auth = createSessionAuth({
      fetch: vi.fn().mockResolvedValue(
        Response.json({
          authenticated: true,
          principal: { id: 'a', subject: 'a' },
          tenant: null,
          scopes: ['openid'],
        })
      ),
    });
    await boot(
      createRouteRegistry(
        () => {
          pages();
          route('/slow', Page, {
            policies: [() => new Promise<never>(() => {})],
          });
        },
        { auth }
      )
    );
    const length = window.history.length;

    navigate('/slow');
    auth.handleAuthFailure({
      code: 'interaction-required',
      reason: 'login',
      provider: 'auth0',
      scopes: ['openid'],
    });

    await at('/login?next=%2Fhome');
    expect(window.history.length).toBe(length);
  });

  it('should push an authentication redirect below a base path', async () => {
    const auth = createSessionAuth({
      fetch: vi.fn().mockResolvedValue(
        Response.json({
          authenticated: false,
          principal: null,
          tenant: null,
          scopes: [],
        })
      ),
    });
    window.history.replaceState({}, '', '/site/start');
    await createSPA({
      root: view.container,
      registry: createRouteRegistry(
        () => {
          pages();
          route('/admin', Page, { auth: requireUser() });
        },
        { auth, basePath: '/site' }
      ),
    });
    navigate('/home');
    await at('/site/home');
    const length = window.history.length;

    navigate('/admin');
    await at('/site/login?next=%2Fadmin');
    expect(window.history.length).toBe(length + 1);
  });

  it('should push once for a chain of redirects', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/a', Page, { policies: [() => redirect('/b')] });
        route('/b', Page, { policies: [async () => redirect('/login')] });
      })
    );
    const length = window.history.length;

    await go('/a', '/login');
    expect(window.history.length).toBe(length + 1);
    await back('/home');
  });

  it('should return to the departing page after an authentication redirect', async () => {
    const auth = createSessionAuth({
      fetch: vi.fn().mockResolvedValue(
        Response.json({
          authenticated: false,
          principal: null,
          tenant: null,
          scopes: [],
        })
      ),
    });
    await boot(
      createRouteRegistry(
        () => {
          pages();
          route('/admin', Page, { auth: requireUser() });
        },
        { auth }
      )
    );

    await go('/admin', '/login?next=%2Fadmin');
    await back('/home');
  });

  it('should return to the departing page after a failed loader redirects', async () => {
    const problem = {
      code: 'interaction-required',
      reason: 'login',
      provider: 'auth0',
      scopes: ['openid'],
    };
    const auth = createSessionAuth({
      fetch: vi.fn().mockResolvedValue(
        Response.json({
          authenticated: true,
          principal: { id: 'a', subject: 'a' },
          tenant: null,
          scopes: ['openid'],
        })
      ),
    });
    await boot(
      createRouteRegistry(
        () => {
          pages();
          route('/admin', Page, {
            auth: requireUser(),
            loader: async () => {
              throw {
                result: {
                  ok: false,
                  kind: 'http',
                  status: 401,
                  error: problem,
                },
              };
            },
          });
        },
        { auth }
      )
    );
    const length = window.history.length;

    navigate('/admin');
    await vi.waitFor(() => {
      flushScheduler();
      expect(window.location.pathname).not.toBe('/home');
    });
    expect(window.history.length).toBe(length + 1);
    await back('/home');
  });

  it('should not stack a duplicate when redirected to the current page', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, { policies: [() => redirect('/home')] });
      })
    );
    const length = window.history.length;

    navigate('/admin');
    await at('/home', '/home');
    expect(window.history.length).toBe(length);
    await back('/start');
  });

  it('should push when a chain only passes through the current page', async () => {
    let moved = false;
    await boot(
      createRouteRegistry(() => {
        route('/start', Page);
        route('/login', Page);
        route('/home', Page, {
          policies: [
            () => (moved ? redirect('/login') : { kind: 'allow' as const }),
          ],
        });
        route('/admin', Page, { policies: [() => redirect('/home')] });
      })
    );
    moved = true;
    const length = window.history.length;

    navigate('/admin');
    await at('/login', '/login');
    expect(window.history.length).toBe(length + 1);
  });

  it('should push a redirect to the same path with a different query', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, { policies: [() => redirect('/home?denied=1')] });
      })
    );

    await go('/admin', '/home?denied=1');
    await back('/home');
  });

  it('should write nothing for a redirect that another navigation overtakes', async () => {
    const gate = { release: () => {} };
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, { policies: [() => redirect('/slow')] });
        route('/slow', Page, {
          policies: [
            () =>
              new Promise((resolve) => {
                gate.release = () => resolve({ kind: 'allow' });
              }),
          ],
        });
      })
    );
    const length = window.history.length;

    navigate('/admin');
    await go('/other');
    gate.release();
    await at('/other', '/other');
    expect(window.history.length).toBe(length + 1);
    await back('/home');
  });

  it('should keep the page and history when a blocker refuses the redirect', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, {
          policies: [async () => redirect('/login')],
        });
      })
    );
    const length = window.history.length;
    let allow = true;
    const unblock = blockNavigation(() => allow);

    navigate('/admin');
    allow = false;
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushScheduler();

    expect(path()).toBe('/home');
    expect(window.history.length).toBe(length);
    unblock();
  });

  it('should carry navigation state to the redirected entry', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, { policies: [() => redirect('/login')] });
      })
    );

    navigate('/admin', { state: { from: 'menu' } });
    await at('/login', '/login:menu');
    await back('/home', '/home');
    window.history.forward();
    await at('/login', '/login:menu');
  });

  it('should replace when the navigation that is redirected replaces', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, {
          policies: [() => redirect('/login', { replace: false })],
        });
      })
    );
    const length = window.history.length;

    navigate('/admin', { replace: true });
    await at('/login', '/login');
    expect(window.history.length).toBe(length);
    await back('/start');
  });

  it.each([undefined, { replace: false }] as const)(
    'should replace a redirected entry reached with Back or Forward (%o)',
    async (init) => {
      let locked = false;
      await boot(
        createRouteRegistry(() => {
          pages();
          route('/admin', Page, {
            policies: [
              () => (locked ? redirect('/login', init) : { kind: 'allow' }),
            ],
          });
        })
      );
      await go('/admin');
      await go('/other');
      locked = true;
      const length = window.history.length;

      await back('/login', '/login');
      expect(window.history.length).toBe(length);
      window.history.forward();
      await at('/other', '/other');
    }
  );

  it('should keep Forward working after a non-canonical entry is traversed', async () => {
    await boot(createRouteRegistry(pages, { trailingSlash: 'never' }));
    window.history.pushState({}, '', '/login/');
    window.history.pushState({}, '', '/other');
    const length = window.history.length;

    await back('/login', '/login');
    expect(window.history.length).toBe(length);
  });

  it('should replace the first entry when the first load redirects', async () => {
    window.history.replaceState({}, '', '/admin');
    const length = window.history.length;
    await createSPA({
      root: view.container,
      registry: createRouteRegistry(() => {
        pages();
        route('/admin', Page, { policies: [() => redirect('/login')] });
      }),
    });

    await at('/login', '/login');
    expect(window.history.length).toBe(length);
  });

  it('should assign another origin that a push is redirected to', async () => {
    await boot(
      createRouteRegistry(() => {
        pages();
        route('/admin', Page, {
          policies: [() => redirect('https://id.example/login')],
        });
      })
    );

    navigate('/admin');
    await vi.waitFor(() =>
      expect(loadDocument).toHaveBeenCalledWith(
        'https://id.example/login',
        'push'
      )
    );
  });
});

describe('scroll restoration', () => {
  it('should restore where an entry was last left, not where it was pushed from', async () => {
    let scrollY = 0;
    const scrollTo = vi.fn((_x: number, y: number) => {
      scrollY = y;
    });
    vi.stubGlobal('scrollTo', scrollTo);
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scrollY);
    await boot(createRouteRegistry(pages));
    scrollY = 100;
    await go('/login');
    await back('/home', '/home');
    expect(scrollY).toBe(100);

    scrollY = 500;
    await back('/start', '/start');
    window.history.forward();
    await at('/home', '/home');

    expect(scrollY).toBe(500);
  });
});
