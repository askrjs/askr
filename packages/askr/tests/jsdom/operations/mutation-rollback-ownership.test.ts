import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  createDataRuntime,
  createMutation,
  disposeDataRuntime,
} from '../../../src/data';

interface Write {
  resolve(): void;
  reject(error: Error): void;
}

/** One boolean per row, written optimistically through one mutation. */
function rows(onRollback?: (row: string) => void) {
  const items: Record<string, boolean> = {};
  const rolledBack: string[] = [];
  const writes = new Map<string, Write>();
  const runtime = createDataRuntime();
  const mutation = createMutation<string, string>({
    runtime,
    optimistic: (row) => {
      items[row] = true;
      return () => {
        items[row] = false;
        rolledBack.push(row);
        onRollback?.(row);
      };
    },
    action: (row) =>
      new Promise<string>((resolve, reject) => {
        writes.set(row, { resolve: () => resolve(row), reject });
      }),
  });
  const start = (row: string) => {
    const execution = mutation.execute(row);
    const settled = execution.then(
      () => 'saved',
      (error: unknown) => error
    );
    return { execution, settled };
  };
  const fail = (row: string) => writes.get(row)!.reject(new Error(`no ${row}`));
  const save = (row: string) => writes.get(row)!.resolve();
  return { items, rolledBack, mutation, runtime, start, fail, save };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('optimistic rollback ownership', () => {
  it.each(['failure first', 'success first'] as const)(
    'should roll back a failed write when another one succeeds (%s)',
    async (order) => {
      const { items, rolledBack, mutation, start, fail, save } = rows();
      const a = start('a');
      const b = start('b');
      if (order === 'failure first') {
        fail('a');
        await a.settled;
        save('b');
      } else {
        save('b');
        await b.settled;
        fail('a');
      }
      await a.settled;
      await b.settled;

      expect(items).toEqual({ a: false, b: true });
      expect(rolledBack).toEqual(['a']);
      expect(mutation.status).toBe('success');
      expect(mutation.result).toBe('b');
      expect(mutation.error).toBeNull();
    }
  );

  it('should roll back several failed writes newest first around a success', async () => {
    const { items, rolledBack, mutation, start, fail, save } = rows();
    const writes = ['a', 'b', 'c', 'd'].map(start);
    fail('a');
    fail('c');
    await writes[2]!.settled;
    save('d');
    await writes[3]!.settled;
    expect(rolledBack).toEqual(['c']);
    save('b');
    await Promise.all(writes.map((write) => write.settled));

    expect(rolledBack).toEqual(['c', 'a']);
    expect(items).toEqual({ a: false, b: true, c: false, d: true });
    expect(mutation.status).toBe('success');
    expect(mutation.result).toBe('d');
  });

  it('should show the latest write’s error when an older one fails too', async () => {
    const { items, start, fail, mutation } = rows();
    const a = start('a');
    const b = start('b');
    fail('a');
    await a.settled;
    fail('b');
    await b.settled;

    expect(items).toEqual({ a: false, b: false });
    expect(mutation.status).toBe('error');
    expect((mutation.error as Error).message).toBe('no b');
  });

  it.each(['abort', 'reset', 'dispose'] as const)(
    'should run each unfinished or failed rollback once on %s',
    async (cancel) => {
      const { items, rolledBack, mutation, runtime, start, fail, save } =
        rows();
      const writes = ['a', 'b', 'c'].map(start);
      save('b');
      await writes[1]!.settled;
      fail('a');
      await writes[0]!.settled;
      if (cancel === 'dispose') disposeDataRuntime(runtime);
      else mutation[cancel]();
      await Promise.all(writes.map((write) => write.settled));

      expect(rolledBack).toEqual(['c', 'a']);
      expect(items).toEqual({ a: false, b: true, c: false });
      expect(mutation.status).toBe('idle');
    }
  );

  it('should not fail a successful write when an older rollback throws', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const broken = new Error('rollback broke');
    const { start, fail, save, mutation } = rows((row) => {
      if (row === 'a') throw broken;
    });
    const a = start('a');
    const b = start('b');
    fail('a');
    await a.settled;
    save('b');

    await expect(b.execution).resolves.toBe('b');
    await settle();
    expect(mutation.status).toBe('success');
    expect(reported).toHaveBeenCalledWith(broken);
  });

  it('should keep a write started by a rollback that a success ran', async () => {
    let restarted = false;
    const context = rows((row) => {
      if (row === 'a' && !restarted) {
        restarted = true;
        context.start('retry');
      }
    });
    const { items, start, fail, save, mutation, rolledBack } = context;
    const a = start('a');
    const b = start('b');
    fail('a');
    await a.settled;
    save('b');
    await b.settled;

    expect(mutation.status).toBe('pending');
    fail('retry');
    await settle();
    expect(rolledBack).toEqual(['a', 'retry']);
    expect(items).toEqual({ a: false, b: true, retry: false });
    expect(mutation.status).toBe('error');
  });

  it.each(['older fails', 'both abort'] as const)(
    'should keep the documented counter guard right for equal writes (%s)',
    async (outcome) => {
      let value = 'Ada';
      let latestWrite = 0;
      const writes: Write[] = [];
      const mutation = createMutation({
        optimistic: (name: string) => {
          const previous = value;
          const write = ++latestWrite;
          value = name;
          return () => {
            if (latestWrite !== write) return;
            latestWrite -= 1;
            value = previous;
          };
        },
        action: (name: string) =>
          new Promise<string>((resolve, reject) => {
            writes.push({ resolve: () => resolve(name), reject });
          }),
      });
      const first = mutation.execute('Grace').catch(() => undefined);
      const second = mutation.execute('Grace').catch(() => undefined);

      if (outcome === 'older fails') {
        writes[1]!.resolve();
        await second;
        writes[0]!.reject(new Error('refused'));
      } else mutation.abort();
      await Promise.all([first, second]);

      expect(value).toBe(outcome === 'older fails' ? 'Grace' : 'Ada');
    }
  );

  it('should reject a newer failed write with an older rollback’s error', async () => {
    const broken = new Error('rollback broke');
    const { start, fail } = rows((row) => {
      if (row === 'a') throw broken;
    });
    const a = start('a');
    const b = start('b');
    fail('a');
    await a.settled;
    fail('b');

    const error = (await b.settled) as AggregateError;
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors).toContain(broken);
  });
});
