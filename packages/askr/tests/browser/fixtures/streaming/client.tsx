/** The browser side of a streamed page; the test decides when to hydrate. */
import { hydrateSPA } from '../../../../src/boot';
import { defer, reviveDeferredValue } from '../../../../src/router/deferred';
import { SLOTS } from './shapes';
import { createRegistry, probe, VALUES, type Data, type Name } from './app';

export interface StreamedPageWindow {
  askr: {
    probe: typeof probe;
    /**
     * Hydrate with verification. Without `settled` the page data comes from
     * the streamed payload; with it the client supplies its own values,
     * already settled for the names listed.
     */
    hydrate(settled?: readonly Name[]): Promise<(name: Name) => void>;
    /**
     * Hydrate a `shapes-` page with verification, with the client's own values,
     * already settled at the positions listed. Settles the others when called.
     */
    hydrateShapes(settled: readonly number[]): Promise<() => void>;
  };
  pwned?: number;
}

// Vitest's test server rewrites dynamic imports to call its runner and leaves
// build constants to its test pages; a streamed page is neither.
Object.assign(window, {
  __vitest_browser_runner__: {
    wrapDynamicImport: (load: () => unknown) => load(),
  },
  __ASKR_DEVELOPMENT_BUILD__: true,
});

(window as unknown as StreamedPageWindow).askr = {
  probe,
  async hydrateShapes(settled) {
    const resolvers: (() => void)[] = [];
    const slots = Array.from({ length: SLOTS }, (_, index) =>
      settled.includes(index)
        ? reviveDeferredValue('fulfilled', 'done', undefined)
        : defer(
            new Promise<string>((resolve) => {
              resolvers.push(() => resolve('done'));
            })
          )
    );
    await hydrateSPA({
      root: '#root',
      registry: createRegistry(() => ({}) as Data, { slots } as never),
      cspNonce: 'dGVzdG5vbmNlMTIzNDU2Nzg5MA',
      hydrate: { verifyMarkup: true },
    });
    return () => resolvers.forEach((resolve) => resolve());
  },
  async hydrate(settled) {
    const resolvers = new Map<Name, () => void>();
    let overrides: Data | undefined;
    if (settled) {
      overrides = {} as Data;
      for (const name of Object.keys(VALUES) as Name[]) {
        const done = settled.includes(name);
        let value: unknown;
        if (done) {
          value =
            name === 'rejected'
              ? reviveDeferredValue('rejected', undefined, new Error('no'))
              : reviveDeferredValue('fulfilled', VALUES[name], undefined);
        } else {
          const promise = new Promise<unknown>((resolve, reject) => {
            resolvers.set(name, () =>
              name === 'rejected'
                ? reject(new Error('no'))
                : resolve(VALUES[name])
            );
          });
          void promise.catch(() => undefined);
          value = defer(promise);
        }
        (overrides as unknown as Record<string, unknown>)[name] = value;
      }
    }
    await hydrateSPA({
      root: '#root',
      registry: createRegistry(() => ({}) as Data, overrides),
      cspNonce: 'dGVzdG5vbmNlMTIzNDU2Nzg5MA',
      hydrate: { verifyMarkup: true },
    });
    return (name) => resolvers.get(name)?.();
  },
};
