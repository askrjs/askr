import type { ComponentFunction } from '../common/component';
import {
  initializeNavigation,
  registerAppInstance,
  unregisterAppInstance,
} from '../router/navigate';
import { clearRouteState } from '../router/store';
import { ensureBrowserRuntime } from './composition';
import {
  getAppRoot,
  mountOrUpdate,
  type AppRoot,
  type MountOptions,
} from './root-lifecycle';
import {
  attachSessionAuthRoot,
  detachSessionAuthRoot,
} from './session-auth-runtime';
import type { BootAppRouteSource } from './types';

let routedRootCount = 0;

const routedRoot = {
  attach: attachSessionAuthRoot,
  detachFailedMount: detachSessionAuthRoot,
  mark(app: AppRoot) {
    if (app.routed) return;
    app.routed = true;
    routedRootCount++;
  },
  release(app: AppRoot) {
    unregisterAppInstance(app);
    if (!app.routed) return;
    app.routed = false;
    if (--routedRootCount === 0) clearRouteState();
  },
};

export function mountRoutedRoot(
  root: Element,
  component: ComponentFunction,
  options?: MountOptions
): AppRoot {
  ensureBrowserRuntime();
  return mountOrUpdate(root, component, { ...options, navigation: routedRoot });
}

export async function registerAppNavigation(
  rootElement: Element,
  path: string,
  source: BootAppRouteSource
): Promise<void> {
  ensureBrowserRuntime();
  const app = getAppRoot(rootElement);
  if (!app) throw new Error('Internal error: app instance missing');
  routedRoot.mark(app);
  registerAppInstance(app, path, source);
  initializeNavigation();
}
