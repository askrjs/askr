import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import {
  createRouteRegistry,
  createSessionAuth,
  currentRoute,
  navigate,
  route,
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
  vi.unstubAllGlobals();
});

const problem = {
  code: 'interaction-required',
  reason: 'login',
  provider: 'auth0',
  scopes: ['openid'],
};

function Page() {
  return <main>{currentRoute().path}</main>;
}

async function boot(basePath = '/site', loginPath?: string) {
  const auth = createSessionAuth({
    loginPath,
    fetch: vi.fn().mockResolvedValue(
      Response.json({
        authenticated: true,
        principal: { id: 'a', subject: 'a' },
        tenant: null,
        scopes: ['openid'],
      })
    ),
  });
  const base = basePath.replace(/\/$/, '');
  window.history.replaceState({}, '', `${base}/home`);
  await createSPA({
    root: view.container,
    registry: createRouteRegistry(
      () => {
        route('/home', Page);
        route('/login', Page);
        route('/admin', Page, {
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
      { auth, basePath }
    ),
  });
  flushScheduler();
  return auth;
}

/** `next` is logical, as an auth redirect writes it, so `navigate()` takes it. */
async function atLogin(next: string): Promise<void> {
  await vi.waitFor(() => {
    flushScheduler();
    expect(window.location.pathname).toBe('/site/login');
    expect(view.container.textContent).toBe('/login');
  });
  expect(new URLSearchParams(window.location.search).get('next')).toBe(next);
  expect(loadDocument).not.toHaveBeenCalled();
}

describe('session recovery below a base path', () => {
  it('should show the login page in the app after a loader ends in 401', async () => {
    await boot();

    navigate('/admin');

    await atLogin('/admin');
  });

  it('should show the login page in the app after a reported failure', async () => {
    const auth = await boot();

    auth.handleAuthFailure(problem);

    await atLogin('/home');
  });

  it('should keep a loginPath that already includes the base path', async () => {
    const auth = await boot('/site', '/site/login');

    auth.handleAuthFailure(problem);

    await atLogin('/home');
  });

  const hostile = [
    '//evil.com',
    '///evil.com',
    '/.//evil.com',
    '/..//evil.com',
    '/\\evil.com',
    '/%5cevil.com',
    '/%2f%2fevil.com',
    '/\t/evil.com',
    '/\n/evil.com',
  ];

  it.each(
    ['', '/site', '/site/'].flatMap((basePath) =>
      hostile.map((path) => [basePath, path] as const)
    )
  )(
    'should keep next on this origin below %j for %j',
    async (basePath, path) => {
      const auth = await boot(basePath);
      const { origin } = window.location;
      const href = `${origin}${basePath.replace(/\/$/, '')}${path}`;
      window.history.replaceState(window.history.state, '', href);

      auth.handleAuthFailure(problem);
      await vi.waitFor(() => {
        flushScheduler();
        expect(window.location.search).toContain('next=');
      });
      const next = new URLSearchParams(window.location.search).get('next')!;

      expect(next).toMatch(/^\/(?![/\\])[^\t\n\r]*$/);
      expect(new URL(next, origin).origin).toBe(origin);
      expect(() => navigate(next)).not.toThrow();
    }
  );
});
