/**
 * App bootstrap and mount
 */

import { ensureBrowserRuntime } from './composition';
import { activateHydrationBoundary } from './hydration-boundary';
import { createRoot } from '../core/dom/root';
import { mountRoutedRoot, registerAppNavigation } from './routed-root';
import { resetHydratedCsrfToken } from '../common/csrf-token';
import { isProductionEnvironment } from '../common/env';
import { beginWebMcpReadiness } from '../webmcp/readiness';
import type { ResolvedRoute } from '../common/router';
import {
  configureNavigationFocus,
  configureViewTransitions,
  configureScrollRestoration,
} from '../router/navigate';
import {
  _applyManifest,
  _setActiveRouteAuthOptions,
  lockRouteRegistration,
  setServerLocation,
} from '../router/route';
import { clearRouteState } from '../router/store';
import {
  publishResolvedAuth,
  resolvedRouteHasLoader,
  seedRouteLoaderCache,
} from '../router/resolution';
import { settleNavigationChunks } from '../router/stale-deployment';
import { readHydratedAuth, withoutHydratedAuth } from '../router/auth';
import { assertExecutionModel } from '../common/execution-model';
import { flushSync } from '../core/reactive/scheduler';
import { createAppRenderRuntime } from '../common/app-render-runtime';
import {
  startHydrationRenderPhase,
  stopHydrationRenderPhase,
} from '../common/render-context';
import {
  applySelectiveHydration,
  adoptSsrStyleCarriers,
  applyDeferredStreamPatches,
  markSkippedElements,
  shouldVerifyHydrationMarkup,
  takeHydrationRenderData,
} from './hydration';
import {
  finishCommit,
  registerRootCleanupCallback,
  cleanupApp,
  getAppRoot,
  type AppRoot,
} from './root-lifecycle';
import {
  bindDeniedRouteHandler,
  bindDeniedStatus,
  bindResolvedRouteHandler,
  reconcileInitialRouteMetadata,
  resolveInitialRoute,
} from './route-startup';
import { beginFirstMount } from '../router/navigation-commit';
import type { HydrateSPAConfig } from './types';
import {
  formatHydrationMismatch,
  type HydrationMismatchInfo,
} from '../common/dom-path';
import type { HydrationOptions } from '../core/dom/hydration';
import { hydrateDataRuntime } from '../data/query-registry';
import { getDefaultDataRuntime } from '../data/data-runtime';
import { resolveRootElement } from './root-element';
import { FAILED_BOUNDARY } from '../common/page-render-envelope';
import { validateCspNonce } from '../csp-nonce';
import { beginHydrationInteractionReplay } from './hydration-interaction-replay';
import {
  sessionDataRuntime,
  releaseSessionDataRuntime,
  beginSessionAuthBoot,
  detachSessionAuthRoot,
} from './session-auth-runtime';
import { getSessionAuthState } from '../router/session-auth-state';
import { createSPA } from './spa';
import {
  readHydratedLayoutData,
  readRouteLoadedAt,
} from '../router/route-hydration';
import {
  createHydratedRouteErrorResult,
  isRouteErrorResult,
  readRouteErrorOutcome,
  routeErrorComponent,
  setRootRendersRouteError,
} from '../router/route-error';

/**
 * hydrateSPA: Hydrate server-rendered HTML with an explicit route registry.
 */
export async function hydrateSPA(config: HydrateSPAConfig): Promise<void> {
  ensureBrowserRuntime();
  assertExecutionModel('spa');
  if (!config || typeof config !== 'object') {
    throw new Error('hydrateSPA requires a config object');
  }
  validateCspNonce(config.cspNonce);

  if (!config.registry) {
    throw new Error('hydrateSPA requires a route registry.');
  }
  const { manifest } = config.registry;
  if (manifest.records.length === 0) {
    throw new Error(
      'hydrateSPA requires a route registry with at least one route. ' +
        'If you are enhancing existing HTML, use createIsland instead.'
    );
  }

  const rootElement = resolveRootElement(config.root);
  if (!rootElement) throw new Error(`Root element not found: ${config.root}`);
  const routeAuth = config.auth ?? manifest.auth;
  const dataRuntime =
    sessionDataRuntime(routeAuth, config.dataRuntime) ??
    getDefaultDataRuntime();
  const boot = beginSessionAuthBoot(routeAuth, dataRuntime, () => {
    if (!getAppRoot(rootElement)) rootElement.replaceChildren();
  });
  let hydrationRenderDataForApp: ReturnType<typeof withoutHydratedAuth> = null;
  const withHydrationRenderData = <T>(work: () => T): T => {
    if (!hydrationRenderDataForApp) return work();
    startHydrationRenderPhase(hydrationRenderDataForApp);
    try {
      return work();
    } finally {
      stopHydrationRenderPhase();
    }
  };
  let restart = false;
  const firstMount = beginFirstMount();
  const interactionReplay = beginHydrationInteractionReplay(
    rootElement,
    (boundary) =>
      withHydrationRenderData(() =>
        activateHydrationBoundary(rootElement, boundary)
      ),
    config.hydrate?.skipSelectors
  );
  const webMcpReady = beginWebMcpReadiness(
    rootElement.ownerDocument,
    boot.signal
  );
  try {
    applyDeferredStreamPatches(rootElement);
    adoptSsrStyleCarriers(rootElement);
    const hydrationRenderData = takeHydrationRenderData(rootElement);
    // A freshly delivered envelope carries a token for the current session.
    resetHydratedCsrfToken();
    const hydrationQueryCache = hydrationRenderData?.queries;
    // The auth snapshot is consumed by route resolution below; components
    // never see it through render data.
    hydrationRenderDataForApp = withoutHydratedAuth(hydrationRenderData);

    configureScrollRestoration(config.scrollRestoration);
    configureNavigationFocus(config.focus, rootElement);
    configureViewTransitions(config.viewTransitions);

    clearRouteState();
    _applyManifest(manifest);
    // The server already enforced auth for this page. Its opted-in identity
    // snapshot decides the initial route; without a client `resolve` it also
    // stays the identity for navigations.
    const hydratedAuth = readHydratedAuth(hydrationRenderData);
    const sessionState = getSessionAuthState(routeAuth);
    if (sessionState && (!hydratedAuth || !sessionState.adopt(hydratedAuth))) {
      // A missing snapshot does not own the SSR data, and a later live identity
      // may have won before old HTML was adopted. Rebuild against current auth.
      interactionReplay.abort();
      releaseSessionDataRuntime(dataRuntime);
      if (getAppRoot(rootElement)) cleanupApp(rootElement);
      rootElement.replaceChildren();
      await createSPA(config);
      return;
    }
    if (hydrationQueryCache)
      hydrateDataRuntime(dataRuntime, hydrationQueryCache);
    const appRouteSource = {
      registry: config.registry,
      auth: routeAuth,
      runtime: createAppRenderRuntime({
        hydrationResources: hydrationRenderDataForApp?.resources,
        framework: hydrationRenderDataForApp?.framework,
        route: hydrationRenderData?.route,
        hasRoute: hydrationRenderData !== null,
        dataRuntime,
        routeRegistry: config.registry,
        routeAuth,
      }),
    };
    _setActiveRouteAuthOptions(routeAuth);

    const initialRoute = await boot.wait(
      resolveInitialRoute(routeAuth, {
        registry: config.registry,
        load: false,
        authContext: hydratedAuth,
        dataRuntime,
        assertCurrent: boot.assertCurrent,
        signal: boot.signal,
      })
    );
    // A redirect left the origin; the browser is loading that document.
    if (!initialRoute) {
      interactionReplay.abort();
      releaseSessionDataRuntime(dataRuntime);
      return;
    }
    const { path, href: currentUrl } = initialRoute;
    let resolved = initialRoute.resolved;
    // The server rendered the route's `error` component for a failure; the
    // client renders the same component instead of rerunning the route.
    const serverError =
      resolved?.kind === 'render' &&
      resolved.record &&
      routeErrorComponent(resolved.record)
        ? readRouteErrorOutcome(hydrationRenderData?.framework)
        : undefined;
    if (resolved?.kind === 'render' && resolved.record && serverError) {
      publishResolvedAuth(resolved);
      resolved = createHydratedRouteErrorResult(
        resolved.record,
        resolved.params,
        serverError
      );
    }
    if (resolved?.kind === 'render') {
      appRouteSource.runtime.layoutData = readHydratedLayoutData(
        resolved.record,
        hydrationRenderData?.framework
      );
      // Returning to this page reuses the data the server rendered it with.
      if (!serverError && hydrationRenderData) {
        seedRouteLoaderCache(resolved, dataRuntime, {
          ...(resolvedRouteHasLoader(resolved)
            ? { leaf: { value: hydrationRenderData.route } }
            : {}),
          layout: appRouteSource.runtime.layoutData,
          completedAt: readRouteLoadedAt(hydrationRenderData.framework),
        });
      }
    }
    if (isProductionEnvironment()) lockRouteRegistration();

    if (!resolved) {
      throw new Error(`hydrateSPA: no route found for current path (${path}).`);
    }

    await boot.wait(
      reconcileInitialRouteMetadata(resolved, boot.assertCurrent)
    );
    boot.assertCurrent();
    publishResolvedAuth(resolved);
    settleNavigationChunks();
    boot.assertCurrent();
    setServerLocation(currentUrl);

    const hydrationResolved: ResolvedRoute =
      resolved.kind === 'deny'
        ? { handler: bindDeniedRouteHandler(resolved), params: {} }
        : resolved;
    let verifyClientMarkup: (() => Promise<void>) | undefined;
    // What the hydration commit itself rendered, before post-commit work runs.
    let clientMarkup: string | null = null;
    let serializeClientMarkup: ((root: Element) => string) | undefined;
    const captureClientMarkup = () => {
      if (verifyClientMarkup && serializeClientMarkup) {
        clientMarkup = serializeClientMarkup(rootElement);
      }
    };

    // Where a boundary failed on the server, the client renders its content.
    const verifying =
      shouldVerifyHydrationMarkup(config) &&
      !hydrationRenderData?.framework[FAILED_BOUNDARY];
    // Verify mode compares markup and reports there; otherwise the cursor
    // reports the nodes it could not adopt.
    const hydrationOptions: HydrationOptions = {
      strict: verifying,
      onMismatch: verifying ? undefined : config.hydrate?.onMismatch,
      reported: new WeakSet(),
    };
    const failOnMismatch = (info: HydrationMismatchInfo, reason: string) => {
      if (config.hydrate?.onMismatch?.(info) === 'continue') return;
      throw new Error(formatHydrationMismatch(info, reason));
    };

    // A navigation away from a mounted error page must remount, not patch.
    const markErrorRoot = () => {
      const mounted = getAppRoot(rootElement);
      if (
        mounted &&
        resolved?.kind === 'render' &&
        isRouteErrorResult(resolved)
      )
        setRootRendersRouteError(mounted, true);
    };

    // The mounted root, to tell whether `cleanupApp` took it down meanwhile.
    let mounted: AppRoot | undefined;
    const mountHydratedRoot = (
      ...args: Parameters<typeof mountRoutedRoot>
    ): void => {
      boot.assertCurrent();
      mounted = firstMount.mount(() =>
        withHydrationRenderData(() =>
          mountRoutedRoot(args[0], args[1], {
            ...args[2],
            cspNonce: config.cspNonce,
            createRoot: (element) =>
              createRoot(element, {
                owner: null,
                hydrate: true,
                hydrateOptions: hydrationOptions,
              }),
            onCommit: captureClientMarkup,
          })
        )
      );
    };
    // A session change restarts the boot instead, app or no app.
    const cleanedUp = () =>
      mounted !== undefined &&
      !boot.stale() &&
      getAppRoot(rootElement) !== mounted;
    const abandonCleanedUpApp = () => {
      interactionReplay.abort();
      releaseSessionDataRuntime(dataRuntime);
    };

    if (verifying) {
      const {
        captureServerHydrationMarkup,
        diffClientHydrationMarkup,
        checkHydrationSyncForUrl,
        serializeHydrationMarkup,
      } = await boot.wait(import('../ssr/verify-hydration'));
      serializeClientMarkup = serializeHydrationMarkup;
      boot.assertCurrent();
      const page = {
        applyPatches: applyDeferredStreamPatches,
        root: rootElement,
        url: currentUrl,
        registry: config.registry,
        resolved: hydrationResolved,
        options: {
          data: hydrationRenderDataForApp?.resources,
          dataRuntime,
          envelope: hydrationRenderDataForApp ?? undefined,
          cspNonce: config.cspNonce,
        },
      };
      const serverMismatch = checkHydrationSyncForUrl(page);
      if (serverMismatch) {
        failOnMismatch(
          serverMismatch,
          'Server HTML does not match expected server-render output.'
        );
      }
      // The server render above cannot see differences between the SSR
      // serializer and the DOM renderer, so also compare the server markup
      // with what the client renderer leaves after hydrating it.
      const serverMarkup = captureServerHydrationMarkup(
        rootElement,
        currentUrl,
        hydrationRenderDataForApp ?? undefined,
        page
      );
      if (serverMarkup !== null) {
        verifyClientMarkup = async () => {
          // Let the work the hydration commit scheduled settle first.
          await Promise.resolve();
          if (cleanedUp()) return;
          // A renderer divergence differs from the server markup both when the
          // hydration commit finishes and after the work it scheduled (error
          // boundary fallbacks, portal retirement) settles. Matching at either
          // point accepts application updates made after the commit, such as
          // a ref adopting a persisted preference.
          const atCommit =
            clientMarkup !== null
              ? diffClientHydrationMarkup(clientMarkup, serverMarkup)
              : undefined;
          if (atCommit === null) return;
          const settled = diffClientHydrationMarkup(
            serializeHydrationMarkup(rootElement),
            serverMarkup
          );
          if (settled) {
            failOnMismatch(
              atCommit ?? settled,
              'Server and client markup differ.'
            );
          }
        };
      }
    }

    const hydrateOptions = config.hydrate;
    if (hydrateOptions) {
      if (hydrateOptions.deferUntilIdle || hydrateOptions.deferBelowFold) {
        await boot.wait(
          applySelectiveHydration(
            rootElement,
            hydrationResolved,
            path,
            config.cleanupStrict,
            hydrateOptions,
            appRouteSource,
            {
              mountOrUpdate: mountHydratedRoot,
              registerAppNavigation: (...args) => {
                boot.assertCurrent();
                if (cleanedUp()) return Promise.resolve();
                markErrorRoot();
                return registerAppNavigation(...args);
              },
              registerRootCleanupCallback,
              activateHydrationBoundary: (root, boundary) =>
                withHydrationRenderData(() =>
                  activateHydrationBoundary(root, boundary)
                ),
            },
            interactionReplay
          )
        );
        finishCommit(flushSync);
        if (cleanedUp()) return abandonCleanedUpApp();
        if (!rootElement.querySelector('[data-skip-hydrate]')) {
          await verifyClientMarkup?.();
          if (cleanedUp()) return abandonCleanedUpApp();
        }
        boot.assertCurrent();
        interactionReplay.complete();
        return;
      }

      if (hydrateOptions.skipSelectors?.length) {
        markSkippedElements(rootElement, hydrateOptions.skipSelectors);
      }
    }

    mountHydratedRoot(
      rootElement,
      resolved.kind === 'deny'
        ? bindDeniedStatus(resolved)
        : bindResolvedRouteHandler(hydrationResolved),
      {
        cleanupStrict: config.cleanupStrict,
        appRuntime: appRouteSource.runtime,
      }
    );
    finishCommit(flushSync);
    if (cleanedUp()) return abandonCleanedUpApp();
    // The app is mounted by now, so a mismatch rejects once it is complete.
    let mismatch: { error: unknown } | undefined;
    try {
      await verifyClientMarkup?.();
    } catch (error) {
      if (cleanedUp()) throw error;
      mismatch = { error };
    }
    if (cleanedUp()) return abandonCleanedUpApp();
    boot.assertCurrent();
    interactionReplay.complete();
    boot.assertCurrent();
    markErrorRoot();
    await registerAppNavigation(rootElement, path, {
      ...appRouteSource,
    });
    if (mismatch) throw mismatch.error;
  } catch (error) {
    interactionReplay.abort();
    const failures: unknown[] = [error];
    const failedApp = getAppRoot(rootElement);
    if (getSessionAuthState(routeAuth) && !failedApp) {
      // A rejected provider snapshot never owns the existing SSR subtree.
      // It can fail before mounting, so no app cleanup owns this markup yet.
      try {
        rootElement.replaceChildren();
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }
    if (
      getSessionAuthState(routeAuth) &&
      failedApp?.appRuntime?.dataRuntime === dataRuntime
    ) {
      try {
        cleanupApp(rootElement);
      } catch (cleanup) {
        failures.push(cleanup);
      }
      try {
        detachSessionAuthRoot(failedApp);
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }
    try {
      releaseSessionDataRuntime(dataRuntime);
    } catch (cleanup) {
      failures.push(cleanup);
    }
    if (failures.length > 1)
      throw new AggregateError(failures, '[Askr] Session boot cleanup failed.');
    if (!boot.stale()) throw error;
    restart = boot.restart();
  } finally {
    webMcpReady?.();
    boot.detach();
    firstMount.release(restart);
  }
  if (restart) await createSPA(config);
}
