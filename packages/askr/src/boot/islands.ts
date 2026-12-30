import { createRoot } from '../core/dom/root';
import { resolveIsland, mountResolvedIsland } from './island-mount';
import { assertExecutionModel } from '../common/execution-model';
import type { IslandConfig, IslandsConfig } from './types';
import { validateCspNonce } from '../csp-nonce';

/**
 * createIsland: Enhances existing DOM (no router, mounts once). Existing
 * element children are adopted unless `hydrate: false`.
 */
export function createIsland(config: IslandConfig): void {
  assertExecutionModel('islands');
  return mountIsland(config);
}

export function mountIsland(config: IslandConfig): void {
  const rootElement = resolveIsland(config);
  const option = config.hydrate;
  if (
    option !== undefined &&
    typeof option !== 'boolean' &&
    (typeof option !== 'object' || option === null)
  ) {
    throw new Error('createIsland: hydrate must be a boolean or an object');
  }
  // Server-rendered elements are adopted unless the island opts out.
  const hydrate =
    typeof option === 'object'
      ? true
      : (option ?? rootElement.firstElementChild !== null);
  const onMismatch = typeof option === 'object' ? option.onMismatch : undefined;

  mountResolvedIsland(
    rootElement,
    config,
    hydrate
      ? (element) =>
          createRoot(element, {
            owner: null,
            hydrate: true,
            hydrateOptions: onMismatch
              ? { strict: false, onMismatch }
              : undefined,
          })
      : undefined
  );
}

/**
 * createIslands: Enhances one or more existing DOM roots (no router).
 * The only public islands constructor.
 */
export function createIslands(config: IslandsConfig): void {
  assertExecutionModel('islands');
  if (!config || typeof config !== 'object') {
    throw new Error('createIslands requires a config object');
  }
  validateCspNonce(config.cspNonce);
  if (!Array.isArray(config.islands) || config.islands.length === 0) {
    throw new Error('createIslands requires a non-empty islands array');
  }
  for (const island of config.islands) {
    createIsland({
      ...island,
      cspNonce: island.cspNonce ?? config.cspNonce,
    });
  }
}
