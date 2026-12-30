import { createAppRenderRuntime } from '../common/app-render-runtime';
import { hasRegisteredRoutes } from '../common/route-presence';
import type { Root } from '../core/dom/root-core';
import { validateCspNonce } from '../csp-nonce';
import { resolveRootElement } from './root-element';
import { mountOrUpdate } from './root-lifecycle';
import type { IslandConfig } from './types';

export function resolveIsland(config: IslandConfig): Element {
  if (!config || typeof config !== 'object') {
    throw new Error('createIsland requires a config object');
  }
  if (typeof config.component !== 'function') {
    throw new Error('createIsland: component must be a function');
  }
  validateCspNonce(config.cspNonce);

  const rootElement = resolveRootElement(config.root);
  if (!rootElement) throw new Error(`Root element not found: ${config.root}`);

  // Islands must not initialize router or routes
  if ('routes' in config) {
    throw new Error(
      'createIsland does not accept routes; use createSPA for routed apps'
    );
  }

  // Routes are never supported with islands.
  // If routes were registered (even at module load time), fail fast to avoid
  // surprising partial router behavior.
  if (hasRegisteredRoutes()) {
    throw new Error(
      'Routes are not supported with islands. Use createSPA or hydrateSPA with a route registry instead.'
    );
  }

  return rootElement;
}

export function mountResolvedIsland(
  root: Element,
  config: IslandConfig,
  createRoot?: (element: Element) => Root
): void {
  mountOrUpdate(root, config.component, {
    createRoot,
    cleanupStrict: config.cleanupStrict,
    cspNonce: config.cspNonce,
    appRuntime: createAppRenderRuntime({ dataRuntime: config.dataRuntime }),
  });
}
