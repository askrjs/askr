import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { requireUser } from '@askrjs/auth';
import {
  createRouteRegistry,
  createSessionAuth,
  currentRoute,
  group,
  lazy,
  lazyRouteData,
  navigate,
  redirect,
  resolveRouteRequest,
  route,
  type SessionAuth,
} from '../../../src/router';
import { cleanupApp, createSPA, hydrateSPA } from '../../../src/boot';
import { resetRouterState } from '../../../src/router/reset';
import { loadDocument } from '../../../src/router/document-navigation';
import { renderRouteRequestToString } from '../../../src/ssr';
import type { RenderableChild } from '../../../src/common/vnode';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

vi.mock('../../../src/router/document-navigation', () => ({
  loadDocument: vi.fn(),
  reloadDocument: vi.fn(),
}));

/** A failing test must end instead of restarting forever. */
const CAP = 8;

let view: ReturnType<typeof createTestContainer>;
beforeEach(() => {
  resetRouterState();
  view = createTestContainer();
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.mocked(loadDocument).mockClear();
  window.history.replaceState({}, '', '/orders?tab=one#section');
});
afterEach(() => {
  cleanupApp(view.container);
  view.cleanup();
  resetRouterState();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

const signedIn = {
  authenticated: true,
  principal: { id: 'a', subject: 'a' },
  tenant: null,
  scopes: ['openid'],
};
const guest = {
  authenticated: false,
  principal: null,
  tenant: null,
  scopes: [],
};
const visitors = [
  ['signed-in', signedIn],
  ['anonymous', guest],
] as const;

const problem = (reason: 'login' | 'consent' = 'login') => ({
  code: 'interaction-required',
  reason,
  provider: 'auth0',
  scopes: ['openid'],
});

function failure(reason: 'login' | 'consent' = 'login') {
  return Object.assign(new Error('interaction required'), {
    result: {
      ok: false,
      kind: 'http',
      status: 401,
      error: problem(reason),
    },
  });
}

function failing(reason: 'login' | 'consent' = 'login') {
  const loader = vi.fn(async (): Promise<never> => {
    if (loader.mock.calls.length > CAP) throw new Error('loader cap reached');
    throw failure(reason);
  });
  return loader;
}

function sessionAuth(
  session: object = signedIn,
  loginPath?: string
): SessionAuth {
  return createSessionAuth({
    fetch: vi.fn(async () => Response.json(session)),
    ...(loginPath && { loginPath }),
  });
}

const Login = () => <main>login</main>;
const Orders = () => <main>orders</main>;
const Home = () => <main>{currentRoute().path}</main>;

const path = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;
const loginAt = (next: string, base = '') =>
  `${base}/login?next=${new URLSearchParams({ next }).toString().slice(5)}`;
const ORDERS = '/orders?tab=one#section';

async function settle() {
  for (let index = 0; index < 20; index++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushScheduler();
  }
}

async function expectLogin(next = ORDERS, base = '') {
  await settle();
  expect(view.container.textContent).toBe('login');
  expect(path()).toBe(loginAt(next, base));
  expect(loadDocument).not.toHaveBeenCalled();
}

it.each(visitors)(
  'should send a %s visitor to the login page after one call of a public loader',
  async (_name, session) => {
    const load = failing();
    const registry = createRouteRegistry(
      () => {
        route('/orders', Orders, { loader: load });
        route('/login', Login);
      },
      { auth: sessionAuth(session) }
    );

    await createSPA({ root: view.container, registry });

    await expectLogin();
    expect(load).toHaveBeenCalledTimes(1);
  }
);

it.each(['lazy data', 'lazy component', 'layout', 'layout and leaf'] as const)(
  'should recover a public first page failing in %s after one call',
  async (stage) => {
    const load = failing();
    const other = failing();
    const registry = createRouteRegistry(
      () => {
        if (stage === 'layout' || stage === 'layout and leaf') {
          group(
            {
              loader: load,
              layout: ({ children }: { children?: RenderableChild }) => (
                <div>{children}</div>
              ),
            },
            () => {
              route(
                '/orders',
                Orders,
                stage === 'layout and leaf' ? { loader: other } : {}
              );
            }
          );
        } else {
          route(
            '/orders',
            stage === 'lazy component' ? lazy(async () => Orders) : Orders,
            { loader: stage === 'lazy data' ? lazyRouteData(load) : load }
          );
        }
        route('/login', Login);
      },
      { auth: sessionAuth() }
    );

    await createSPA({ root: view.container, registry });

    await expectLogin();
    expect(load).toHaveBeenCalledTimes(1);
    expect(other.mock.calls.length).toBeLessThanOrEqual(1);
  }
);

it('should replace the first history entry, keeping the one behind it', async () => {
  window.history.replaceState({}, '', '/home');
  window.history.pushState({}, '', ORDERS);
  const length = window.history.length;
  const registry = createRouteRegistry(
    () => {
      route('/home', Home);
      route('/orders', Orders, { loader: failing() });
      route('/login', Login);
    },
    { auth: sessionAuth() }
  );

  await createSPA({ root: view.container, registry });
  await expectLogin();
  expect(window.history.length).toBe(length);

  window.history.back();

  await vi.waitFor(() => {
    flushScheduler();
    expect(path()).toBe('/home');
    expect(view.container.textContent).toBe('/home');
  });
});

it('should keep the base path once, with a next the app can navigate to', async () => {
  window.history.replaceState({}, '', `/site${ORDERS}`);
  const load = failing();
  const registry = createRouteRegistry(
    () => {
      route('/orders', Orders, { loader: load });
      route('/login', Login);
    },
    { auth: sessionAuth(), basePath: '/site' }
  );

  await createSPA({ root: view.container, registry });

  await expectLogin(ORDERS, '/site');
  expect(load).toHaveBeenCalledTimes(1);
});

it('should load the provider page as a document for consent', async () => {
  const load = failing('consent');
  const registry = createRouteRegistry(
    () => {
      route('/orders', Orders, { loader: load });
      route('/login', Login);
    },
    { auth: sessionAuth() }
  );

  await createSPA({ root: view.container, registry });
  await settle();

  expect(load).toHaveBeenCalledTimes(1);
  expect(loadDocument).toHaveBeenCalledTimes(1);
  const target = new URL(vi.mocked(loadDocument).mock.calls[0]![0]);
  expect(target.pathname).toBe('/auth/login/auth0');
  expect(target.searchParams.get('returnTo')).toBe(ORDERS);
});

it.each(visitors)(
  'should reject start-up with an explanation when the login page needs sign-in (%s)',
  async (_name, session) => {
    const load = failing();
    const loginLoad = failing();
    const registry = createRouteRegistry(
      () => {
        route('/orders', Orders, { loader: load });
        route('/login', Login, { loader: loginLoad });
      },
      { auth: sessionAuth(session) }
    );

    await expect(createSPA({ root: view.container, registry })).rejects.toThrow(
      /login page/
    );
    await settle();

    expect(load).toHaveBeenCalledTimes(1);
    expect(loginLoad).toHaveBeenCalledTimes(1);
  }
);

it('should show the error component of a login page that needs sign-in', async () => {
  const load = failing();
  window.history.replaceState({}, '', '/login');
  const registry = createRouteRegistry(
    () =>
      route('/login', Login, {
        loader: load,
        error: () => <main>login failed</main>,
      }),
    { auth: sessionAuth() }
  );

  await createSPA({ root: view.container, registry });
  await settle();

  expect(view.container.textContent).toBe('login failed');
  expect(load).toHaveBeenCalledTimes(1);
});

it('should reject start-up when the login page redirects back to a page needing sign-in', async () => {
  const load = failing();
  const registry = createRouteRegistry(
    () => {
      route('/orders', Orders, { loader: load });
      route('/login', Login, { policies: [() => redirect('/orders')] });
    },
    { auth: sessionAuth() }
  );

  await expect(createSPA({ root: view.container, registry })).rejects.toThrow(
    /sign-in/
  );
  await settle();

  expect(load.mock.calls.length).toBeLessThanOrEqual(2);
});

it('should stop after one call when the login route does not exist', async () => {
  const load = failing();
  const registry = createRouteRegistry(
    () => route('/orders', Orders, { loader: load }),
    { auth: sessionAuth() }
  );

  await createSPA({ root: view.container, registry });
  await settle();

  expect(path()).toBe(loginAt(ORDERS));
  expect(load).toHaveBeenCalledTimes(1);
});

it.each(['session pending', 'session settled'] as const)(
  'should keep the login target of a failure reported during start-up (%s)',
  async (stage) => {
    let reports = 0;
    let answer!: (response: Response) => void;
    const auth = createSessionAuth({
      fetch: vi.fn(() =>
        stage === 'session pending' && reports === 0
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(Response.json(signedIn))
      ),
    });
    const report = () => {
      if (reports < CAP) {
        reports++;
        auth.handleAuthFailure(problem());
      }
    };
    const registry = createRouteRegistry(
      () => {
        route('/orders', Orders, {
          loader: async () => {
            report();
            return 'data';
          },
        });
        route('/login', Login);
      },
      { auth }
    );

    const boot = createSPA({ root: view.container, registry });
    if (stage === 'session pending') {
      report();
      answer(Response.json(signedIn));
    }
    await boot;

    await expectLogin();
    expect(reports).toBe(1);
  }
);

it.each(['metadata', 'first render'] as const)(
  'should keep the login target of a failure reported by %s',
  async (stage) => {
    let reports = 0;
    const auth = sessionAuth();
    const report = () => {
      if (reports < CAP) {
        reports++;
        auth.handleAuthFailure(problem());
      }
    };
    const registry = createRouteRegistry(
      () => {
        route(
          '/orders',
          () => {
            if (stage === 'first render') report();
            return <main>orders</main>;
          },
          stage === 'metadata'
            ? {
                meta: () => {
                  report();
                  return { title: 'Orders' };
                },
              }
            : {}
        );
        route('/login', Login);
      },
      { auth }
    );

    await createSPA({ root: view.container, registry });

    await expectLogin();
    expect(reports).toBe(1);
  }
);

it('should stay on the login page when it reports a failure itself', async () => {
  window.history.replaceState({}, '', '/login?next=%2Forders');
  let reports = 0;
  const auth = sessionAuth(guest);
  const registry = createRouteRegistry(
    () =>
      route('/login', Login, {
        loader: async () => {
          if (reports < CAP) {
            reports++;
            auth.handleAuthFailure(problem());
          }
          return 'data';
        },
      }),
    { auth }
  );

  await createSPA({ root: view.container, registry });
  await settle();

  expect(view.container.textContent).toBe('login');
  expect(path()).toBe('/login?next=%2Forders');
  expect(reports).toBeLessThanOrEqual(2);
});

it.each(['without', 'with'] as const)(
  'should recover during hydration %s a server identity snapshot',
  async (snapshot) => {
    let browser = false;
    let reports = 0;
    const load = failing();
    const auth = sessionAuth();
    const registry = createRouteRegistry(
      () => {
        route('/orders', Orders, {
          ...(snapshot === 'without' ? { loader: load } : {}),
          ...(snapshot === 'with'
            ? {
                meta: () => {
                  if (browser && reports < CAP) {
                    reports++;
                    auth.handleAuthFailure(problem());
                  }
                  return { title: 'Orders' };
                },
              }
            : {}),
        });
        route('/login', Login);
      },
      { auth }
    );
    if (snapshot === 'with') {
      const rendered = await renderRouteRequestToString({
        url: ORDERS,
        registry,
        authContext: { ...signedIn, session: null },
      });
      if (rendered.kind !== 'render') throw new Error('expected SSR render');
      view.container.innerHTML = rendered.html;
    }
    browser = true;

    await hydrateSPA({ root: view.container, registry });

    await expectLogin();
    expect(snapshot === 'with' ? reports : load.mock.calls.length).toBe(1);
  }
);

async function atHome(
  register: () => void,
  auth: SessionAuth = sessionAuth()
): Promise<void> {
  window.history.replaceState({}, '', '/home');
  await createSPA({
    root: view.container,
    registry: createRouteRegistry(
      () => {
        route('/home', Home);
        register();
      },
      { auth }
    ),
  });
}

it('should return Back to the departing page after a navigation needs sign-in', async () => {
  const load = failing();
  await atHome(() => {
    route('/orders', Orders, { loader: load });
    route('/login', Login);
  });

  navigate(ORDERS);
  await expectLogin();
  window.history.back();

  await vi.waitFor(() => {
    flushScheduler();
    expect(path()).toBe('/home');
    expect(view.container.textContent).toBe('/home');
  });
  expect(load).toHaveBeenCalledTimes(1);

  // The login page was shown, so a later visit recovers again.
  navigate(ORDERS);
  await expectLogin();
  expect(load).toHaveBeenCalledTimes(2);
});

it.each(['needs sign-in', 'redirects back'] as const)(
  'should end a navigation in an error when the login page %s',
  async (login) => {
    const load = failing();
    const loginLoad = failing();
    await atHome(() => {
      route('/orders', Orders, {
        loader: load,
        error: () => <main>orders failed</main>,
      });
      route(
        '/login',
        Login,
        login === 'needs sign-in'
          ? { loader: loginLoad, error: () => <main>login failed</main> }
          : { policies: [() => redirect('/orders')] }
      );
    });

    navigate('/orders');
    await settle();

    expect(view.container.textContent).toBe(
      login === 'needs sign-in' ? 'login failed' : 'orders failed'
    );
    expect(load.mock.calls.length).toBeLessThanOrEqual(2);
    expect(loginLoad.mock.calls.length).toBeLessThanOrEqual(1);
  }
);

it('should redirect on the server without loading again', async () => {
  const load = failing();
  const registry = createRouteRegistry(
    () => route('/orders', Orders, { loader: load }),
    { auth: sessionAuth() }
  );

  await expect(
    renderRouteRequestToString({ url: '/orders', registry })
  ).resolves.toMatchObject({
    kind: 'redirect',
    to: '/login?next=%2Forders',
  });
  expect(load).toHaveBeenCalledTimes(1);
});

it('should still recover a protected page to the login page with one call', async () => {
  const load = failing();
  const registry = createRouteRegistry(
    () => {
      route('/orders', Orders, { auth: requireUser(), loader: load });
      route('/login', Login);
    },
    { auth: sessionAuth() }
  );

  await createSPA({ root: view.container, registry });

  await expectLogin();
  expect(load).toHaveBeenCalledTimes(1);
});

it('should redirect a direct browser resolution below the base path once', async () => {
  const registry = createRouteRegistry(
    () => route('/orders', Orders, { loader: failing() }),
    { auth: sessionAuth(), basePath: '/site' }
  );

  const result = await resolveRouteRequest('/site/orders?tab=one', {
    registry,
    mode: 'spa',
  });

  expect(result).toMatchObject({
    kind: 'redirect',
    to: `/site${loginAt('/orders?tab=one')}`,
  });
});

it.each(['/login', '/site/login', '/site/login/'])(
  'should know the login page %s below the base path',
  async (loginPath) => {
    const load = failing();
    const registry = createRouteRegistry(
      () => route('/login', Login, { loader: load }),
      { auth: sessionAuth(signedIn, loginPath), basePath: '/site' }
    );

    await expect(
      Promise.resolve(
        resolveRouteRequest('/site/login', { registry, mode: 'spa' })
      )
    ).rejects.toThrow(/login page/);
    expect(load).toHaveBeenCalledTimes(1);

    window.history.replaceState({}, '', '/site/login');
    await expect(createSPA({ root: view.container, registry })).rejects.toThrow(
      /login page/
    );
    expect(load).toHaveBeenCalledTimes(2);
  }
);

/** A loader that keeps failing well past the number of calls a loop may make. */
function endless() {
  const loader = vi.fn(async (): Promise<never> => {
    if (loader.mock.calls.length > 40) throw new Error('loader cap reached');
    throw failure();
  });
  return loader;
}

const atLoginPage = async (next = '/orders') => {
  await vi.waitFor(() => {
    flushScheduler();
    expect(view.container.textContent).toBe('login');
    expect(path()).toBe(loginAt(next));
  });
};

it.each(['matches nothing', 'resolves'] as const)(
  'should stop a circle while a second app sharing the auth %s',
  async (other) => {
    const second = createTestContainer();
    const load = endless();
    const auth = sessionAuth();
    window.history.replaceState({}, '', '/home');
    await createSPA({
      root: view.container,
      registry: createRouteRegistry(
        () => {
          route('/home', Home);
          route('/orders', Orders, {
            loader: load,
            error: () => <main>orders failed</main>,
          });
          route('/login', Login, { policies: [() => redirect('/orders')] });
        },
        { auth }
      ),
    });
    await createSPA({
      root: second.container,
      registry: createRouteRegistry(
        () => {
          route('/home', Home);
          route('/login', Login);
          if (other === 'resolves') route('/orders', Orders);
        },
        { auth }
      ),
    });

    try {
      navigate('/orders');
      await settle();

      expect(load.mock.calls.length).toBeLessThanOrEqual(3);
    } finally {
      cleanupApp(second.container);
      second.cleanup();
    }
  }
);

const bouncing = (state: { on: boolean }) => () => {
  if (state.on) setTimeout(() => navigate('/orders'), 0);
  return <main>login</main>;
};

it('should stop a login page that keeps navigating back, until the identity changes', async () => {
  const load = endless();
  const bounce = { on: true };
  const transport = vi.fn(async () => Response.json(signedIn));
  await atHome(
    () => {
      route('/orders', Orders, {
        loader: load,
        error: () => <main>orders failed</main>,
      });
      route('/login', bouncing(bounce));
    },
    createSessionAuth({ fetch: transport })
  );

  navigate('/orders');
  await vi.waitFor(() => {
    flushScheduler();
    expect(view.container.textContent).toBe('orders failed');
  });
  await settle();
  expect(load.mock.calls.length).toBeLessThanOrEqual(10);
  const stopped = load.mock.calls.length;

  bounce.on = false;
  transport.mockImplementation(async () =>
    Response.json({ ...signedIn, principal: { id: 'b', subject: 'b' } })
  );
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: '__askr_provider_session_1',
      newValue: JSON.stringify({ protocol: 1, kind: 'changed' }),
    })
  );
  await settle();
  navigate('/home');
  await settle();
  navigate('/orders');

  await atLoginPage();
  expect(load.mock.calls.length).toBeGreaterThan(stopped);
});

it('should reject start-up when the login page redirects to a new path each time', async () => {
  const load = endless();
  let visit = 0;
  const registry = createRouteRegistry(
    () => {
      route('/orders', Orders, { loader: load });
      route('/orders/{id}', Orders, { loader: load });
      route('/login', Login, {
        policies: [() => redirect(`/orders/${++visit}`)],
      });
    },
    { auth: sessionAuth() }
  );

  await expect(createSPA({ root: view.container, registry })).rejects.toThrow(
    /Session recovery stopped/
  );
  await settle();

  expect(load.mock.calls.length).toBeLessThanOrEqual(10);
});

/** One visit to a failing page from home, ending on the login page. */
async function visitAndLeave(): Promise<void> {
  navigate('/orders');
  await atLoginPage();
  navigate('/home');
  await vi.waitFor(() => {
    flushScheduler();
    expect(path()).toBe('/home');
  });
}

it('should keep recovering for a visitor who tries again a few seconds apart', async () => {
  let now = 1_000_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const load = endless();
  await atHome(() => {
    route('/orders', Orders, { loader: load });
    route('/login', Login);
  });

  for (let attempt = 1; attempt <= 15; attempt++) {
    now += 5_000;
    await visitAndLeave();
    expect(load).toHaveBeenCalledTimes(attempt);
  }
});

it('should free the window after 30 seconds even when the system clock is set back', async () => {
  let elapsed = 1_000;
  let system = 10_000_000;
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  vi.spyOn(Date, 'now').mockImplementation(() => system);
  const load = endless();
  await atHome(() => {
    route('/orders', Orders, { loader: load });
    route('/login', Login);
  });
  for (let attempt = 1; attempt <= 9; attempt++) await visitAndLeave();

  system -= 3_600_000;
  elapsed += 31_000;

  await visitAndLeave();
});

it.each(['click', 'keydown', 'popstate'] as const)(
  'should not take a %s made by a script for the visitor',
  async (type) => {
    const load = endless();
    await atHome(() => {
      route('/orders', Orders, {
        loader: load,
        error: () => <main>orders failed</main>,
      });
      route('/login', () => {
        setTimeout(() => {
          if (type === 'click') view.container.click();
          else if (type === 'keydown')
            view.container.dispatchEvent(
              new KeyboardEvent('keydown', { bubbles: true })
            );
          else window.dispatchEvent(new PopStateEvent('popstate'));
          navigate('/orders');
        }, 0);
        return <main>login</main>;
      });
    });

    navigate('/orders');
    await vi.waitFor(
      () => {
        flushScheduler();
        expect(load.mock.calls.length).toBeGreaterThanOrEqual(9);
      },
      { timeout: 5_000 }
    );
    await settle();

    expect(load.mock.calls.length).toBeLessThanOrEqual(10);
  }
);

it('should report a stopped recovery once, however often it is polled', async () => {
  let now = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const reported = vi.fn();
  vi.stubGlobal('reportError', reported);
  const auth = sessionAuth();
  await atHome(() => {
    route('/p/{id}', () => <main>page</main>);
    route('/login', Login);
  }, auth);
  let page = 0;
  const open = async () => {
    const target = `/p/${++page}`;
    navigate(target);
    await vi.waitFor(() => {
      flushScheduler();
      expect(view.container.textContent).toBe('page');
      expect(path()).toBe(target);
    });
    await settle();
    return target;
  };
  const stopAndPoll = async () => {
    for (let report = 0; report < 9; report++) {
      const target = await open();
      auth.handleAuthFailure(problem());
      await atLoginPage(target);
    }
    await open();
    for (let poll = 0; poll < 5; poll++) {
      expect(auth.handleAuthFailure(problem())).toBe(true);
      await settle();
    }
  };

  await stopAndPoll();
  expect(reported).toHaveBeenCalledTimes(1);
  expect(String(reported.mock.calls[0]![0])).toMatch(
    /Session recovery stopped/
  );

  now += 31_000;
  await stopAndPoll();
  expect(reported).toHaveBeenCalledTimes(2);
});

it('should end on the login page when the visitor asks again while it loads', async () => {
  const load = endless();
  let open!: (value: string) => void;
  const opened = new Promise<string>((resolve) => {
    open = resolve;
  });
  const loginLoad = vi.fn(() => opened);
  await atHome(() => {
    route('/orders', Orders, { loader: load });
    route('/login', Login, { loader: loginLoad });
  });

  navigate('/orders');
  await vi.waitFor(() => expect(loginLoad).toHaveBeenCalled());
  navigate('/orders');
  await settle();
  open('ready');

  await atLoginPage();
  expect(load).toHaveBeenCalledTimes(2);
});

it('should treat late reports of one page as one failure', async () => {
  let open!: (value: string) => void;
  const opened = new Promise<string>((resolve) => {
    open = resolve;
  });
  const auth = sessionAuth();
  const uncaught = vi.fn();
  window.addEventListener('error', uncaught);
  await atHome(() => route('/login', Login, { loader: () => opened }), auth);

  for (let report = 0; report < 15; report++) {
    expect(auth.handleAuthFailure(problem())).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  open('ready');

  await atLoginPage('/home');
  expect(uncaught).not.toHaveBeenCalled();
  window.removeEventListener('error', uncaught);
});
