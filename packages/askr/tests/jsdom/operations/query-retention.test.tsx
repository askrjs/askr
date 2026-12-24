import { describe, expect, it, vi } from 'vite-plus/test';
import {
  createDataRuntime,
  createQuery,
  invalidate,
  type Query,
} from '../../../src/data';
import { createIsland } from '../../../test-utils/render/create-island';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  flushScheduler();
  await Promise.resolve();
}

describe('retained query cleanup', () => {
  it('should settle an aborted refresh before a retained query is remounted', async () => {
    vi.useFakeTimers();
    const runtime = createDataRuntime();
    const requests: Array<{
      signal: AbortSignal;
      resolve: (value: { name: string }) => void;
    }> = [];
    const fetch = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<{ name: string }>((resolve) => {
          requests.push({ signal, resolve });
        })
    );
    const first = createTestContainer();
    const second = createTestContainer();
    let query!: Query<{ name: string }>;
    const component = () => {
      query = createQuery({
        key: 'retained:active',
        fetch,
        initialData: { name: 'Seed' },
        gcTime: 50,
        runtime,
      });
      return <div>{query.refreshing ? 'refreshing' : query.data?.name}</div>;
    };

    try {
      createIsland({ root: first.container, component });
      flushScheduler();
      const refresh = query.refresh();
      flushScheduler();
      expect(query.refreshing).toBe(true);

      first.cleanup();
      await refresh;
      expect(requests[0]?.signal.aborted).toBe(true);
      expect(runtime.queryCache.has('retained:active')).toBe(true);

      createIsland({ root: second.container, component });
      flushScheduler();

      expect(fetch).toHaveBeenCalledTimes(1);
      expect({
        data: query.data,
        refreshing: query.refreshing,
        consistency: query.consistency,
        staleReason: query.staleReason,
      }).toEqual({
        data: { name: 'Seed' },
        refreshing: false,
        consistency: 'stale',
        staleReason: 'aborted',
      });
      expect(second.container.textContent).toBe('Seed');

      requests[0]!.resolve({ name: 'Obsolete' });
      await settle();
      expect(query.data).toEqual({ name: 'Seed' });

      const nextRefresh = query.refresh();
      flushScheduler();
      requests[1]!.resolve({ name: 'Updated' });
      await nextRefresh;
      await settle();
      expect(query.consistency).toBe('fresh');
      expect(second.container.textContent).toBe('Updated');
    } finally {
      first.cleanup();
      second.cleanup();
      vi.advanceTimersByTime(50);
      vi.useRealTimers();
    }
  });

  it.each(['refresh', 'invalidation'] as const)(
    'should cancel a queued %s when the last reader leaves',
    async (kind) => {
      vi.useFakeTimers();
      const runtime = createDataRuntime();
      const fetch = vi.fn(async () => ({ name: 'Updated' }));
      const first = createTestContainer();
      const second = createTestContainer();
      let query!: Query<{ name: string }>;
      const component = () => {
        query = createQuery({
          key: 'retained:queued',
          fetch,
          initialData: { name: 'Seed' },
          gcTime: 50,
          runtime,
        });
        return <div>{query.data?.name}</div>;
      };

      try {
        createIsland({ root: first.container, component });
        flushScheduler();
        let refresh: Promise<void> | undefined;
        if (kind === 'refresh') {
          refresh = query.refresh();
        } else {
          invalidate('retained:queued', { runtime, markPendingWrite: true });
          expect(query.consistency).toBe('pending-write');
        }
        first.cleanup();
        await refresh;
        flushScheduler();
        await settle();

        expect(fetch).not.toHaveBeenCalled();
        expect(runtime.queryCache.has('retained:queued')).toBe(true);
        createIsland({ root: second.container, component });
        flushScheduler();
        expect(query.refreshing).toBe(false);
        expect(query.consistency).toBe(kind === 'refresh' ? 'fresh' : 'stale');
        expect(query.staleReason).toBe(kind === 'refresh' ? null : 'aborted');
        expect(second.container.textContent).toBe('Seed');

        const nextRefresh = query.refresh();
        flushScheduler();
        await nextRefresh;
        await settle();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(second.container.textContent).toBe('Updated');
      } finally {
        first.cleanup();
        second.cleanup();
        vi.advanceTimersByTime(50);
        vi.useRealTimers();
      }
    }
  );
});

describe('a held ownerless query handle', () => {
  it.each([
    ['before the reader', 0],
    ['before the reader', 60_000],
    ['after the reader', 0],
  ])(
    'should still refresh when taken %s and the reader leaves (gcTime %i)',
    async (order, gcTime) => {
      const runtime = createDataRuntime();
      const key = 'held:ownerless';
      const outside = vi.fn(async () => 'outside');
      const inside = vi.fn(async () => 'inside');
      const take = () => createQuery({ key, fetch: outside, gcTime, runtime });
      const view = createTestContainer();
      let handle = order === 'before the reader' ? take() : undefined;
      await settle();

      createIsland({
        root: view.container,
        component: () => {
          createQuery({ key, fetch: inside, gcTime, runtime });
          return null;
        },
      });
      flushScheduler();
      handle ??= take();
      view.cleanup();
      await settle();

      const calls = outside.mock.calls.length;
      const refresh = handle.refresh();
      flushScheduler();
      await refresh;
      expect(outside).toHaveBeenCalledTimes(calls + 1);
      expect(handle.data).toBe('outside');
    }
  );

  it.each([
    [0, 0, false],
    [1000 * 60_000, 999 * 60_000, true],
    [1000 * 60_000, 1001 * 60_000, false],
  ])(
    'should leave the cache after the gcTime %i of its reader (%i ms later)',
    async (gcTime, later, cached) => {
      vi.useFakeTimers();
      try {
        const runtime = createDataRuntime();
        const key = 'held:retention';
        const fetch = async () => 'value';
        createQuery({ key, fetch, runtime });
        const view = createTestContainer();
        createIsland({
          root: view.container,
          component: () => {
            createQuery({ key, fetch, gcTime, runtime });
            return null;
          },
        });
        flushScheduler();
        await settle();
        view.cleanup();
        await vi.advanceTimersByTimeAsync(later);

        expect(runtime.queryCache.has(key)).toBe(cached);
      } finally {
        vi.useRealTimers();
      }
    }
  );
});
