import type { IslandConfig } from '../boot/index.js';

export { cleanupApp, hasApp } from '../boot/index.js';

export type ClientIslandConfig = Omit<IslandConfig, 'hydrate'> & {
  hydrate?: never;
};

/** Render an island on the client, replacing any existing markup on first mount. */
export declare function createIsland(config: ClientIslandConfig): void;
