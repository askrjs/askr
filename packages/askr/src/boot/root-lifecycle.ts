/**
 * Application roots: one per mounted container element.
 *
 * An application root owns a core render root, its application runtime (route
 * data, data runtime), its default portal, and its cleanup callbacks. The
 * rendered tree is `RootView`, which provides the application runtime and
 * renders the current route handler followed by the automatic default portal
 * host. The root view keeps shared route shells in place across navigation.
 */

import type { AppRenderRuntime } from '../common/app-render-runtime';
import type { AppRootHandle } from '../common/app-root';
import type { ComponentFunction } from '../common/component';
import { ELEMENT_TYPE, type JSXElement } from '../common/jsx';
import { reportUncaughtErrorLater } from '../common/report-error';
import { currentComponent, provideAppRuntime } from '../core/api/hooks';
import {
  provideDefaultPortal,
  withoutPortalWritesUnder,
} from '../core/api/portal';
import { createRootCore, type Root } from '../core/dom/root-core';
import { flushSync } from '../core/reactive/scheduler';
import { validateCspNonce } from '../csp-nonce';
import { resolveRootElement } from './root-element';
import { wrapRootRouteHandler } from './root-handler';
interface RoutedRoot {
  attach(app: AppRoot, abort: () => void): void;
  mark(app: AppRoot): void;
  release(app: AppRoot): void;
  detachFailedMount(app: AppRoot): void;
}

export class AppRoot implements AppRootHandle {
  readonly element: Element;
  readonly root: Root;
  appRuntime: AppRenderRuntime | undefined;
  cspNonce: string | undefined;
  cleanupStrict = false;
  /** The route handler as supplied, before wrapping. */
  component: ComponentFunction;
  handler: ComponentFunction;
  /** Changes when the route lifetime is replaced. */
  generation = 0;
  routed = false;
  navigation?: RoutedRoot;
  /** A commit is in progress, so teardown waits for it to finish. */
  committing = false;
  /** `cleanupApp` was called during that commit. */
  disposeRequested = false;
  readonly callbacks = new Set<() => void>();

  constructor(
    element: Element,
    component: ComponentFunction,
    createRoot: (element: Element) => Root
  ) {
    this.element = element;
    this.root = createRoot(element);
    provideDefaultPortal(this.root.owner, element);
    this.component = component;
    this.handler = component;
  }

  view(): JSXElement {
    return {
      $$typeof: ELEMENT_TYPE,
      type: RootView,
      props: { handler: this.handler, runtime: this.appRuntime },
      key: this.routed ? 0 : this.generation,
    } as unknown as JSXElement;
  }
}

interface RootViewProps {
  handler: ComponentFunction;
  runtime: AppRenderRuntime | undefined;
}

function RootView(props: RootViewProps, context?: unknown): unknown {
  provideAppRuntime(props.runtime);
  // The handler runs inline; diagnostics name its hooks after it.
  const instance = currentComponent();
  if (instance) instance.name = props.handler.name || null;
  return props.handler({}, context as never);
}

const appRoots = new WeakMap<Element, AppRoot>();

export function getAppRoot(element: Element): AppRoot | undefined {
  return appRoots.get(element);
}

export function registerRootCleanupCallback(
  rootElement: Element,
  callback: () => void
): () => void {
  const app = appRoots.get(rootElement);
  if (!app) {
    // The app is already gone, so what the callback releases is released now.
    callback();
    return () => {};
  }
  app.callbacks.add(callback);
  return () => app.callbacks.delete(callback);
}

/**
 * Run a commit and the work it scheduled. A teardown requested meanwhile (by a
 * `ref`, a focus handler, a `connectedCallback`) runs once the commit is over,
 * so that everything the commit set up is in place to be released. Its cleanup
 * failures are reported: the caller of `cleanupApp` has already returned.
 */
export function whileCommitting(
  app: AppRoot,
  routed: boolean,
  work: () => void
): void {
  const nested = app.committing;
  app.committing = true;
  try {
    work();
  } finally {
    app.committing = nested;
    if (!nested && app.disposeRequested && appRoots.get(app.element) === app) {
      // Route state is released with the last routed app, mounted or not yet.
      if (routed) app.navigation?.mark(app);
      finishCommit(() => disposeAppRoot(app));
    }
  }
}

function disposeAppRoot(app: AppRoot): void {
  if (appRoots.get(app.element) !== app) return;
  if (app.committing) {
    app.disposeRequested = true;
    return;
  }
  appRoots.delete(app.element);
  restoreInnerHTML(app.element);
  const errors = app.root.dispose();
  for (const callback of Array.from(app.callbacks)) {
    try {
      callback();
    } catch (error) {
      errors.push(error);
    }
  }
  app.callbacks.clear();
  app.navigation?.release(app);
  if (errors.length === 0) return;
  if (app.cleanupStrict) {
    throw new AggregateError(errors, 'cleanup failed for app root');
  }
  reportUncaughtErrorLater(
    errors.length === 1
      ? errors[0]
      : new AggregateError(errors, 'cleanup failed for app root')
  );
}

/**
 * Clearing a root's markup with `innerHTML = ''` tears the app down first,
 * so its lifetimes end with the DOM they own.
 */
function interceptInnerHTML(app: AppRoot): void {
  const element = app.element;
  const descriptor =
    Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML') ??
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      'innerHTML'
    );
  if (!descriptor?.set || !descriptor.get) return;
  try {
    Object.defineProperty(element, 'innerHTML', {
      configurable: true,
      get(this: Element) {
        return descriptor.get!.call(this);
      },
      set(this: Element, value: string) {
        if (value === '' && appRoots.get(this) === app) {
          disposeAppRoot(app);
          if (appRoots.has(this)) return;
        }
        descriptor.set!.call(this, value);
      },
    });
  } catch {
    // A frozen element keeps the native accessor.
  }
}

function restoreInnerHTML(element: Element): void {
  if (Object.prototype.hasOwnProperty.call(element, 'innerHTML')) {
    Reflect.deleteProperty(element, 'innerHTML');
  }
}

export interface MountOptions {
  cleanupStrict?: boolean;
  appRuntime?: AppRenderRuntime;
  cspNonce?: string;
  createRoot?: (element: Element) => Root;
  navigation?: RoutedRoot;
  /** Runs after the render commits, before the work it scheduled flushes. */
  onCommit?: () => void;
}

/**
 * Run work that follows a commit. The page already shows that commit, so a
 * failure is reported and the caller carries on to leave the app complete.
 */
export function finishCommit(work: () => void): void {
  try {
    work();
  } catch (error) {
    reportUncaughtErrorLater(error);
  }
}

/**
 * Commit the app's view. Throws when nothing was committed, and an app that
 * fails that way on its first render is removed. Once the view is in the
 * document a failure (a `ref`, a mount effect) is reported instead.
 */
function commitView(app: AppRoot, created: boolean): void {
  let prepared: ReturnType<Root['prepare']>;
  try {
    prepared = app.root.prepare(app.view());
    prepared.apply();
  } catch (error) {
    if (created) {
      app.committing = false;
      try {
        disposeAppRoot(app);
        app.navigation?.detachFailedMount(app);
      } catch (cleanup) {
        reportUncaughtErrorLater(cleanup);
      }
    }
    throw error;
  }
  finishCommit(() => prepared.publish());
}

/** Mount `component` at `rootElement`, or re-render the app already there. */
export function mountOrUpdate(
  rootElement: Element,
  component: ComponentFunction,
  options?: MountOptions
): AppRoot {
  const nonce = validateCspNonce(options?.cspNonce);
  let app = appRoots.get(rootElement);
  const created = app === undefined;
  const replacingIsland =
    app !== undefined && app.component !== component && !app.routed;
  if (!app) {
    app = new AppRoot(
      rootElement,
      component,
      options?.createRoot ??
        ((element) => createRootCore(element, { owner: null }))
    );
    appRoots.set(rootElement, app);
    interceptInnerHTML(app);
  } else if (app.component !== component) {
    // A different component starts fresh state.
    app.generation++;
  }
  app.component = component;
  app.handler = wrapRootRouteHandler(component, nonce);
  app.cspNonce = nonce;
  app.appRuntime = options?.appRuntime;
  if (options?.navigation) app.navigation = options.navigation;
  app.navigation?.attach(app, () => disposeAppRoot(app!));
  if (typeof options?.cleanupStrict === 'boolean') {
    app.cleanupStrict = options.cleanupStrict;
  }
  const mounted = app;
  // Mounting again after a `cleanupApp` in the same commit keeps the app.
  mounted.disposeRequested = false;
  whileCommitting(mounted, mounted.navigation !== undefined, () => {
    const commit = () => {
      commitView(mounted, created);
      options?.onCommit?.();
      finishCommit(flushSync);
    };
    // The replaced component's portal content must not render into the new one.
    if (replacingIsland) withoutPortalWritesUnder(mounted.root.owner, commit);
    else commit();
  });
  if (replacingIsland) {
    const callbacks = Array.from(app.callbacks);
    app.callbacks.clear();
    const errors: unknown[] = [];
    for (const callback of callbacks) {
      try {
        callback();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      if (app.cleanupStrict) {
        throw new AggregateError(errors, 'cleanup failed for app root');
      }
      reportUncaughtErrorLater(
        errors.length === 1
          ? errors[0]
          : new AggregateError(errors, 'cleanup failed for app root')
      );
    }
  }
  return app;
}

/**
 * Tear down the app mounted at `root`: its content, lifetimes, and cleanup
 * callbacks, and its route registration.
 */
export function cleanupApp(root: Element | string): void {
  const rootElement = resolveRootElement(root);
  if (!rootElement) return;
  const app = appRoots.get(rootElement);
  if (app) disposeAppRoot(app);
}

/** Check whether an app is currently mounted at `root`. */
export function hasApp(root: Element | string): boolean {
  const rootElement = resolveRootElement(root);
  const app = rootElement ? appRoots.get(rootElement) : undefined;
  return app !== undefined && !app.disposeRequested;
}
