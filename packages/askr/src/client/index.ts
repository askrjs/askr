import { assertExecutionModel } from '../common/execution-model';
import { mountResolvedIsland, resolveIsland } from '../boot/island-mount';
import type { IslandConfig } from '../boot/types';

export { cleanupApp, hasApp } from '../boot/root-lifecycle';
export type ClientIslandConfig = Omit<IslandConfig, 'hydrate'> & {
  hydrate?: never;
};

/** Render an island on the client, replacing any existing markup on first mount. */
export function createIsland(config: ClientIslandConfig): void {
  assertExecutionModel('islands');
  const root = resolveIsland(config);
  if ('hydrate' in config) {
    throw new Error(
      'Client islands do not accept hydrate; use @askrjs/askr/boot to adopt markup.'
    );
  }
  mountResolvedIsland(root, config);
}
