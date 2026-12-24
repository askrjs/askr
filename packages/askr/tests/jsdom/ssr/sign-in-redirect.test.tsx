import { describe, expect, it, vi } from 'vite-plus/test';
import { requireAnonymous } from '@askrjs/auth';
import {
  allow,
  createRouteRegistry,
  createSessionAuth,
  group,
  redirect,
  route,
  type RouteContext,
} from '../../../src/router';
import {
  renderRouteRequest,
  renderRouteRequestToString,
} from '../../../src/ssr';

/** What a server-side provider session throws when it needs the visitor. */
function needsSignIn(reason: 'login' | 'consent' = 'login'): Error {
  return Object.assign(new Error('Sign in is required.'), {
    code: 'interaction-required',
    reason,
    provider: 'microsoft',
    scopes: reason === 'consent' ? ['Reports.Read'] : [],
  });
}

const signedIn = {
  authenticated: true,
  principal: { id: 'ada' },
  session: null,
  tenant: null,
  scopes: [],
};

function application(
  options: {
    basePath?: string;
    loader?: () => unknown;
    login?: Parameters<typeof route>[2];
  } = {}
) {
  const auth = createSessionAuth();
  const loader =
    options.loader ??
    (async () => {
      throw needsSignIn();
    });
  return createRouteRegistry(
    () => {
      route('/', () => <p>home</p>);
      route('/start', () => <p>start</p>, {
        policies: [() => redirect('/reports')],
      });
      route('/login', () => <p>sign in</p>, options.login);
      route('/reports', () => <p>reports</p>, {
        loader,
        error: () => <p>failed</p>,
      });
      group({ layout: ({ children }) => <div>{children}</div> }, () => {
        route('/bare', () => <p>bare</p>, { loader });
      });
    },
    { auth, basePath: options.basePath }
  );
}

describe.each([
  ['streamed', renderRouteRequest],
  ['buffered', renderRouteRequestToString],
])('a %s page whose loader needs sign-in', (_kind, render) => {
  it.each(['/reports', '/bare'])(
    'should redirect %s to the login page with the way back',
    async (path) => {
      const registry = application();

      await expect(
        render({ url: `${path}?q=1`, registry })
      ).resolves.toMatchObject({
        kind: 'redirect',
        to: `/login?next=${encodeURIComponent(`${path}?q=1`)}`,
      });
    }
  );

  it('should redirect a loader that fails at once', async () => {
    const registry = application({
      loader: () => {
        throw needsSignIn();
      },
    });

    await expect(
      render({ url: 'https://app.example/reports', registry })
    ).resolves.toMatchObject({
      kind: 'redirect',
      to: '/login?next=%2Freports',
    });
  });

  it('should keep the base path out of the way back', async () => {
    const registry = application({ basePath: '/app' });

    await expect(
      render({ url: '/app/reports', registry })
    ).resolves.toMatchObject({
      kind: 'redirect',
      to: '/app/login?next=%2Freports',
    });
  });

  it('should redirect to the provider when consent is needed', async () => {
    const registry = application({
      basePath: '/app',
      loader: async () => {
        throw needsSignIn('consent');
      },
    });

    await expect(
      render({ url: '/app/reports', registry })
    ).resolves.toMatchObject({
      kind: 'redirect',
      to: '/auth/login/microsoft?returnTo=%2Fapp%2Freports&scope=Reports.Read',
    });
  });

  it('should report a login page that needs sign-in instead of looping', async () => {
    const registry = application({
      login: {
        loader: async () => {
          throw needsSignIn();
        },
      },
    });

    await expect(render({ url: '/login', registry })).rejects.toThrow(
      'Session recovery stopped'
    );
  });

  it.each([
    ['directly', '/reports'],
    ['through another page', '/start'],
  ])(
    'should show the error when the login page leads back %s',
    async (_name, onward) => {
      const registry = application({
        login: { policies: [() => redirect(onward)] },
      });

      await expect(
        render({ url: '/reports', registry, authContext: signedIn })
      ).resolves.toMatchObject({
        kind: 'render',
        status: 500,
        error: {
          message: expect.stringContaining('Session recovery stopped'),
        },
      });
    }
  );

  it('should redirect when the login page leads somewhere else', async () => {
    const registry = application({
      login: { auth: requireAnonymous() },
    });

    await expect(
      render({ url: '/reports', registry, authContext: signedIn })
    ).resolves.toMatchObject({
      kind: 'redirect',
      to: '/login?next=%2Freports',
    });
  });

  const awayWhenSignedIn = (to: string) => (context: RouteContext) =>
    context.auth.authenticated ? redirect(to) : allow();

  it.each([
    ['directly', '/reports'],
    ['through another page', '/start'],
  ])(
    'should not redirect a signed-in visitor whom the login page sends back %s',
    async (_name, onward) => {
      const registry = application({
        login: { policies: [awayWhenSignedIn(onward)] },
      });

      await expect(
        render({ url: '/reports', registry, authContext: signedIn })
      ).resolves.toMatchObject({ kind: 'render', status: 500 });
    }
  );

  it('should redirect a signed-in visitor whom the login page sends elsewhere', async () => {
    const registry = application({
      login: { policies: [awayWhenSignedIn('/')] },
    });

    await expect(
      render({ url: '/reports', registry, authContext: signedIn })
    ).resolves.toMatchObject({
      kind: 'redirect',
      to: '/login?next=%2Freports',
    });
  });

  it('should ask the login page about an anonymous visitor too', async () => {
    const registry = application({
      login: {
        policies: [
          (context) =>
            context.auth.authenticated ? allow() : redirect('/reports'),
        ],
      },
    });

    await expect(
      render({ url: '/reports', registry, authContext: signedIn })
    ).resolves.toMatchObject({ kind: 'render', status: 500 });
  });

  it.each([
    ['nobody', undefined, [false]],
    ['a signed-in visitor', signedIn, [false, true]],
  ])(
    'should resolve the login page without its loader for %s',
    async (_name, authContext, identities) => {
      const policy = vi.fn<(context: RouteContext) => ReturnType<typeof allow>>(
        () => allow()
      );
      const loader = vi.fn(() => 'form');
      const registry = application({
        login: { policies: [policy], loader },
      });

      await render({ url: '/reports', registry, authContext });

      expect(
        policy.mock.calls.map(([context]) => context.auth.authenticated)
      ).toEqual(identities);
      expect(loader).not.toHaveBeenCalled();
    }
  );

  it('should treat any other 401 as a failed loader', async () => {
    const registry = application({
      loader: async () => {
        throw Object.assign(new Error('Unauthorized'), { status: 401 });
      },
    });

    await expect(render({ url: '/reports', registry })).resolves.toMatchObject({
      kind: 'render',
      status: 500,
    });
  });
});
