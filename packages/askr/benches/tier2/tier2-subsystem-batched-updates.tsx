import { describe, expect, test } from 'vite-plus/test';
import { state, type State } from '../../src';
import { createIsland } from '../../src/boot';
import { applyDeferredStreamPatches } from '../../src/boot/hydration';
import {
  createDataRuntime,
  createQueryCollection,
  defineQuery,
  type QueryCollection,
} from '../../src/data';
import { DefaultPortal, Portal } from '../../src/foundations/structures';
import {
  createTestContainer,
  flushScheduler,
} from '../../test-utils/render/test-renderer';
import {
  assertToggleMutationGuard,
  runBench,
  tier2BenchOptions,
} from '../shared/_shared';

const items = Array.from({ length: 1000 }, (_, i) => i);

describe('tier2 batched updates', () => {
  for (const type of ['checkbox', 'radio'] as const) {
    const name =
      'change unrelated form attribute with 1,000 controlled ' +
      type +
      ' inputs';
    test(name, async ({ bench }) => {
      const { container, cleanup } = createTestContainer();
      let tick!: State<number>;
      function App() {
        tick = state(0);
        return (
          <form data-tick={tick()}>
            {items.map((i) => (
              <input
                key={i}
                type={type}
                name={'field-' + Math.floor(i / 5)}
                checked={i % 5 === 0}
              />
            ))}
          </form>
        );
      }
      const toggle = () => {
        tick.set(1 - tick());
        flushScheduler();
      };
      try {
        createIsland({ root: container, component: App });
        flushScheduler();
        assertToggleMutationGuard(container, toggle, toggle, { label: name });
        expect(container.querySelectorAll('input:checked')).toHaveLength(200);
        await runBench(bench, name, toggle, tier2BenchOptions);
      } finally {
        cleanup();
      }
    });
  }

  for (const portal of [false, true]) {
    const name = portal
      ? 'mount 1,000 writers into one portal host'
      : 'mount 1,000 inline siblings';
    test(name, async ({ bench }) => {
      function App() {
        return (
          <div>
            {items.map((i) =>
              portal ? (
                <Portal key={i}>
                  <b>{i}</b>
                </Portal>
              ) : (
                <b key={i}>{i}</b>
              )
            )}
            <DefaultPortal />
          </div>
        );
      }
      let view: ReturnType<typeof createTestContainer>;
      const mount = () => {
        createIsland({ root: view.container, component: App });
        flushScheduler();
      };
      view = createTestContainer();
      try {
        mount();
        const nodes = view.container.querySelectorAll('b');
        expect(Array.from(nodes, (node) => Number(node.textContent))).toEqual(
          items
        );
      } finally {
        view.cleanup();
      }
      await bench(
        name,
        {
          async: false,
          beforeEach() {
            view = createTestContainer();
          },
          afterEach() {
            view.cleanup();
          },
        },
        mount
      ).run(tier2BenchOptions);
    });
  }

  for (const count of [4000, 8000]) {
    const name = 'replace ' + count + ' cached query inputs with disjoint keys';
    test(name, async ({ bench }) => {
      const runtime = createDataRuntime();
      const first = Array.from({ length: count }, (_, i) => String(i));
      const second = Array.from({ length: count }, (_, i) => String(i + count));
      let fetches = 0;
      const query = defineQuery({
        key: (id: string) => id,
        fetch: async (id) => {
          fetches++;
          return { id };
        },
      });
      const { container, cleanup } = createTestContainer();
      let ids!: State<string[]>;
      let collection!: QueryCollection<string, { id: string }>;
      function App() {
        ids = state(first);
        collection = createQueryCollection({
          runtime,
          query,
          inputs: ids,
          key: (id) => id,
        });
        return <b>{collection.entries.length}</b>;
      }
      let next = first;
      // Detached cache entries may be released. Seed outside every sample.
      const seed = () => {
        for (const id of next) runtime.queryData.set(id, { id });
      };
      const change = () => {
        ids.set(next);
        flushScheduler();
        next = next === first ? second : first;
      };
      try {
        seed();
        createIsland({ root: container, component: App });
        flushScheduler();
        next = second;
        for (const expected of [second, first]) {
          seed();
          change();
          expect(collection.entries.map((entry) => entry.key)).toEqual(
            expected
          );
        }
        await bench(name, { async: false, beforeEach: seed }, change).run(
          tier2BenchOptions
        );
        expect(fetches).toBe(0);
      } finally {
        cleanup();
      }
    });
  }
});

describe('tier2 deferred stream hydration', () => {
  for (const count of [500, 1000]) {
    const name = 'apply ' + count + ' queued stream patches';
    test(name, async ({ bench }) => {
      const root = document.createElement('div');
      const ids = Array.from({ length: count }, (_, i) => 'd:' + i);
      const markup =
        ids
          .map(
            (id) =>
              `<askr-resolve data-askr-deferred="${id}">wait</askr-resolve>`
          )
          .join('') +
        ids
          .map(
            (id) =>
              `<template data-askr-deferred-patch="${id}"><b>${id}</b></template><script data-askr-deferred-apply="${id}"></script>`
          )
          .join('');
      const reset = () => {
        root.innerHTML = markup;
      };
      const apply = () => applyDeferredStreamPatches(root);
      reset();
      apply();
      expect(Array.from(root.children, (node) => node.textContent)).toEqual(
        ids
      );
      await bench(name, { async: false, beforeEach: reset }, apply).run(
        tier2BenchOptions
      );
    });
  }
});
