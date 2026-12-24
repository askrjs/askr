import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { cleanupApp, createIsland, createSPA } from '@askrjs/askr/boot';
import {
  createRouteRegistry,
  lazy,
  navigate,
  route,
} from '@askrjs/askr/router';
import {
  defineWebMcpTool,
  waitForWebMcpToolsUntil,
  webMcpSubmit,
  webMcpTool,
  type WebMcpSubmitEvent,
} from '@askrjs/askr/webmcp';
import { schema } from '@askrjs/schema';
import { clearScheduler, schedule } from '../../../src/core/reactive/scheduler';
import { deferredPromise } from '../../../test-utils/promise';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

type BrowserTool = {
  name: string;
  execute(input: unknown, options?: { signal: AbortSignal }): Promise<unknown>;
};

const lookup = defineWebMcpTool({
  name: 'lookup',
  description: 'Look up stock.',
  input: schema.object({ id: schema.integer() }),
  output: schema.object({ count: schema.integer() }),
});

let fixture: ReturnType<typeof createTestContainer>;

function mockContext(
  owner = document,
  waitForToolsUntil?: (ready: Promise<void>) => void
) {
  const registerTool =
    vi.fn<
      (
        tool: BrowserTool,
        options: { signal: AbortSignal }
      ) => void | Promise<void>
    >();
  Object.defineProperty(owner, 'modelContext', {
    configurable: true,
    value: { registerTool, waitForToolsUntil },
  });
  return registerTool;
}

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for('__ASKR_EXECUTION_MODEL__'));
  fixture = createTestContainer();
});

afterEach(() => {
  fixture.cleanup();
  Reflect.deleteProperty(document, 'modelContext');
  Reflect.deleteProperty(globalThis, Symbol.for('__ASKR_EXECUTION_MODEL__'));
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

test('should keep inline metadata stable and capture validators for an in-flight call', async () => {
  const register = mockContext();
  const work = deferredPromise<number>();
  let rerender!: (value: number) => void;
  createIsland({
    root: fixture.container,
    component: () => {
      const [version, setVersion] = state(1);
      rerender = setVersion;
      const value = version();
      webMcpTool({
        name: 'inline_lookup',
        description: 'Read stock.',
        input: schema.object({ id: schema.integer() }),
        output: schema.raw({ type: 'integer' }, (input) => {
          const parsed = schema.integer().safeParse(input);
          return parsed.success
            ? { success: true, data: parsed.data + value }
            : parsed;
        }),
        execute: () => (value === 1 ? work.promise : 20),
      });
      return null;
    },
  });
  flushScheduler();
  const [tool, registration] = register.mock.calls[0]!;
  const pending = tool.execute({ id: 1 });
  void pending.catch(() => {});
  rerender(2);
  flushScheduler();
  expect(register).toHaveBeenCalledTimes(1);
  expect(registration.signal.aborted).toBe(false);
  work.resolve(10);
  await expect(pending).resolves.toBe(11);
  await expect(tool.execute({ id: 2 })).resolves.toBe(22);
});

test('should announce registration readiness and settle it when pending registration is canceled', async () => {
  const wait = vi.fn<(ready: Promise<void>) => void>();
  const register = mockContext(document, wait);
  const pending = deferredPromise<void>();
  register.mockReturnValueOnce(pending.promise);
  const statuses: string[] = [];
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool(lookup, () => ({ count: 1 }), {
        onStatusChange: ({ status }) => statuses.push(status),
      });
      return null;
    },
  });
  flushScheduler();
  expect(wait).toHaveBeenCalledTimes(1);
  expect(wait.mock.invocationCallOrder[0]).toBeLessThan(
    register.mock.invocationCallOrder[0]!
  );
  expect(statuses).toEqual(['registering']);
  const ready = wait.mock.calls[0]![0];
  cleanupApp(fixture.container);
  await expect(ready).resolves.toBeUndefined();
  pending.resolve();
  await pending.promise;
  expect(statuses).toEqual(['registering']);
});

test('should settle discovery and retry if the scheduler drops a queued registration', async () => {
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
  const wait = vi.fn<(ready: Promise<void>) => void>();
  const register = mockContext(document, wait);
  let rerender!: (value: number) => void;
  let drop = true;
  createIsland({
    root: fixture.container,
    component: () => {
      const [count, setCount] = state(1);
      const value = count();
      rerender = setCount;
      webMcpTool(lookup, () => ({ count: value }), {
        onStatusChange({ status }) {
          if (status !== 'registering' || !drop) return;
          drop = false;
          schedule({ run: clearScheduler }, 'effect');
        },
      });
      return null;
    },
  });
  flushScheduler();
  expect(register).not.toHaveBeenCalled();
  let ready = false;
  void wait.mock.calls[0]![0].then(() => {
    ready = true;
  });
  await Promise.resolve();
  expect(ready).toBe(true);
  rerender(2);
  flushScheduler();
  expect(register).toHaveBeenCalledOnce();
  expect(diagnostic).toHaveBeenCalledOnce();
  await expect(register.mock.calls[0]![0].execute({ id: 1 })).resolves.toEqual({
    count: 2,
  });
});

test('should announce initial and subsequent lazy route work before the tool can register', async () => {
  const wait = vi.fn<(ready: Promise<void>) => void>();
  const register = mockContext(document, wait);
  const initial = deferredPromise<() => null>();
  const next = deferredPromise<() => null>();
  function Tools() {
    webMcpTool(lookup, () => ({ count: 1 }));
    return null;
  }
  window.history.replaceState(null, '', '/');
  const registry = createRouteRegistry(() => {
    route(
      '/',
      lazy(() => initial.promise)
    );
    route(
      '/next',
      lazy(() => next.promise)
    );
    route('/away', () => null);
  });
  const mounted = createSPA({ root: fixture.container, registry });
  const initialReady = wait.mock.calls[0]?.[0];
  initial.resolve(() => null);
  await mounted;
  expect(initialReady).toBeInstanceOf(Promise);
  await initialReady;

  navigate('/next');
  const nextReady = wait.mock.calls[1]?.[0];
  expect(nextReady).toBeInstanceOf(Promise);
  expect(register).not.toHaveBeenCalled();
  navigate('/away');
  await nextReady;
  next.resolve(Tools);
  await next.promise;
  expect(register).not.toHaveBeenCalled();

  navigate('/next');
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce());
  expect(window.location.pathname).toBe('/next');
});

test('should only use the owning document to signal application-owned readiness', async () => {
  const other = document.implementation.createHTMLDocument();
  const wait = vi.fn<(ready: Promise<void>) => void>();
  mockContext(other, wait);
  const ready = deferredPromise<void>();
  expect(waitForWebMcpToolsUntil(ready.promise)).toBe(false);
  expect(waitForWebMcpToolsUntil(ready.promise, other)).toBe(true);
  expect(wait).toHaveBeenCalledExactlyOnceWith(ready.promise);
  ready.resolve();
  await ready.promise;
});

test('should let an application return a validated tool result for invalid input', async () => {
  const register = mockContext();
  const execute = vi.fn(() => ({ count: 7 }));
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool(lookup, execute, {
        onInvalidInput: (issues) => ({ count: issues.length }),
      });
      return null;
    },
  });
  flushScheduler();
  await expect(
    register.mock.calls[0]![0].execute({ id: 'invalid' })
  ).resolves.toEqual({ count: 1 });
  expect(execute).not.toHaveBeenCalled();
});

test('should deliver an enhanced submit result only to the agent invocation', async () => {
  const reply = vi.fn();
  const submit = vi.fn(() => Promise.resolve({ kind: 'saved' }));
  const handle = webMcpSubmit(submit);
  const event = () =>
    new Event('submit', { cancelable: true }) as WebMcpSubmitEvent;
  const human = Object.assign(event(), { respondWith: reply });
  await expect(handle(human)).resolves.toEqual({ kind: 'saved' });
  expect(human.defaultPrevented).toBe(true);
  expect(reply).not.toHaveBeenCalled();

  const agent = Object.assign(event(), {
    agentInvoked: true,
    respondWith: reply,
  });
  const submitted = handle(agent);
  expect(agent.defaultPrevented).toBe(true);
  expect(reply).toHaveBeenCalledExactlyOnceWith(submitted);
  await expect(submitted).resolves.toEqual({ kind: 'saved' });
});

test('should publish callbacks only for committed renders and replace or disable registrations', async () => {
  const { container } = fixture;
  const register = mockContext();
  register.mockImplementation(() => {
    expect(container.querySelector('p')).not.toBeNull();
  });
  const replacement = defineWebMcpTool({ ...lookup, name: 'lookup_other' });
  let update!: (version: number) => void;
  function Page() {
    const [version, setVersion] = state(1);
    update = setVersion;
    const value = version();
    if (value === 1) expect(register).not.toHaveBeenCalled();
    webMcpTool(
      value < 3 ? lookup : replacement,
      ({ id }) => ({ count: value + id }),
      {
        enabled: value !== 4,
      }
    );
    if (value === 3) throw new Error('discard this render');
    return <p>{value}</p>;
  }

  createIsland({ root: container, component: Page });
  flushScheduler();
  const [first, registration] = register.mock.calls[0]!;
  await expect(first.execute({ id: 10 })).resolves.toEqual({ count: 11 });
  update(2);
  flushScheduler();
  expect(register).toHaveBeenCalledTimes(1);
  await expect(first.execute({ id: 10 })).resolves.toEqual({ count: 12 });
  update(3);
  expect(flushScheduler).toThrow('discard this render');
  expect(register).toHaveBeenCalledTimes(1);
  expect(registration.signal.aborted).toBe(false);
  await expect(first.execute({ id: 10 })).resolves.toEqual({ count: 12 });
  update(5);
  flushScheduler();
  expect(registration.signal.aborted).toBe(true);
  const [second, replacementRegistration] = register.mock.calls[1]!;
  expect(second.name).toBe('lookup_other');
  await expect(second.execute({ id: 10 })).resolves.toEqual({ count: 15 });
  update(4);
  flushScheduler();
  expect(replacementRegistration.signal.aborted).toBe(true);
  expect(register).toHaveBeenCalledTimes(2);
  update(5);
  flushScheduler();
  cleanupApp(container);
  expect(register.mock.calls[2]?.[1].signal.aborted).toBe(true);
});

test('should avoid registering a tool when a child fails during mount', () => {
  const register = mockContext();
  const failure = new Error('failed child');
  function Child() {
    throw failure;
  }
  function Page() {
    webMcpTool(lookup, () => ({ count: 0 }));
    return <Child />;
  }
  expect(() =>
    createIsland({ root: fixture.container, component: Page })
  ).toThrow(failure);
  flushScheduler();
  expect(register).not.toHaveBeenCalled();
});

test('should register against the mounted container document', () => {
  const globalRegistry = mockContext();
  const otherDocument = document.implementation.createHTMLDocument();
  const localRegistry = mockContext(otherDocument);
  const root = otherDocument.body.appendChild(
    otherDocument.createElement('div')
  );
  try {
    createIsland({
      root,
      component: () => {
        webMcpTool(lookup, () => ({ count: 1 }));
        return null;
      },
    });
    flushScheduler();
    expect(globalRegistry).not.toHaveBeenCalled();
    expect(localRegistry).toHaveBeenCalledTimes(1);
  } finally {
    cleanupApp(root);
  }
});

test('should skip replacement when aborting the old registration unmounts its owner', async () => {
  const register = mockContext();
  const replacement = defineWebMcpTool({ ...lookup, name: 'replacement' });
  const work = deferredPromise<{ count: number }>();
  let replace!: () => void;
  function Page() {
    const useReplacement = state(false);
    replace = () => useReplacement.set(true);
    webMcpTool(
      useReplacement() ? replacement : lookup,
      (_input, { signal }) => {
        signal.addEventListener('abort', () => cleanupApp(fixture.container), {
          once: true,
        });
        return work.promise;
      }
    );
    return <p>Inventory</p>;
  }
  createIsland({ root: fixture.container, component: Page });
  const [tool] = register.mock.calls[0]!;
  const pending = tool.execute({ id: 1 });
  replace();
  flushScheduler();
  await expect(pending).rejects.toHaveProperty('name', 'AbortError');
  work.resolve({ count: 0 });
  expect(fixture.container.textContent).toBe('');
  expect(register).toHaveBeenCalledTimes(1);
});

test.each(['resolve', 'reject'])(
  'should abort pending registrations on unmount before they %s and isolate remounts',
  async (settlement) => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const register = mockContext();
    const pending = deferredPromise<void>();
    register.mockReturnValueOnce(pending.promise);
    function mount(count: number) {
      createIsland({
        root: fixture.container,
        component: () => {
          webMcpTool(lookup, () => ({ count }));
          return <p>{count}</p>;
        },
      });
      flushScheduler();
    }

    mount(1);
    const [oldTool, oldRegistration] = register.mock.calls[0]!;
    cleanupApp(fixture.container);
    expect(oldRegistration.signal.aborted).toBe(true);
    mount(2);
    const [newTool, newRegistration] = register.mock.calls[1]!;
    if (settlement === 'resolve') pending.resolve();
    else pending.reject(new Error('old registration failed'));
    await expect(oldTool.execute({ id: 1 })).rejects.toHaveProperty(
      'name',
      'AbortError'
    );
    await expect(newTool.execute({ id: 1 })).resolves.toEqual({ count: 2 });
    expect(newRegistration.signal.aborted).toBe(false);
    expect(diagnostic).not.toHaveBeenCalled();
  }
);

test('should report synchronous registration failures without interrupting the UI', () => {
  const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
  const register = mockContext();
  const failure = new Error('forbidden');
  register.mockImplementation(() => {
    throw failure;
  });
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool(lookup, () => ({ count: 1 }));
      return <p>Inventory</p>;
    },
  });
  expect(flushScheduler).not.toThrow();
  expect(fixture.container.textContent).toBe('Inventory');
  expect(diagnostic).toHaveBeenCalledWith(
    expect.stringContaining('lookup'),
    failure
  );
  expect(register.mock.calls[0]?.[1].signal.aborted).toBe(true);
});

test('should validate input and output and deliver parsed data', async () => {
  const register = mockContext();
  const output = schema.raw({ type: 'object' }, (value) => {
    const result = lookup.output!.safeParse(value);
    return result.success
      ? { success: true, data: { count: result.data.count * 2 } }
      : result;
  });
  const tool = defineWebMcpTool({ ...lookup, output });
  const execute = vi.fn(({ id }: { id: number }) => ({ count: id / 2 }));
  const withoutOutput = defineWebMcpTool({
    name: 'invalid_result',
    description: 'Returns an invalid value.',
    input: lookup.input,
  });
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool(tool, execute);
      webMcpTool(withoutOutput, () => ({ count: Infinity }));
      return null;
    },
  });
  flushScheduler();
  const browserTool = register.mock.calls[0]![0];
  await expect(browserTool.execute({ id: '2' })).rejects.toThrow(
    /input failed validation: id/
  );
  expect(execute).not.toHaveBeenCalled();
  await expect(browserTool.execute({ id: 1 })).rejects.toThrow(
    /output failed validation: count/
  );
  const raw = { id: 2 };
  await expect(browserTool.execute(raw)).resolves.toEqual({ count: 2 });
  expect(execute.mock.calls[1]?.[0]).toEqual(raw);
  expect(execute.mock.calls[1]?.[0]).not.toBe(raw);
  await expect(register.mock.calls[1]![0].execute({ id: 2 })).rejects.toThrow(
    'non-finite numbers'
  );
});

test('should snapshot checked output properties without re-reading the original object', async () => {
  const register = mockContext();
  const value = new Proxy(
    { items: [1, 2], count: 2 },
    {
      get(target, key, receiver) {
        if (key === 'count') return 'a different value';
        return Reflect.get(target, key, receiver);
      },
    }
  );
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool({
        name: 'snapshot',
        description: 'Read stock.',
        input: lookup.input,
        execute: () => value,
      });
      return null;
    },
  });
  flushScheduler();
  await expect(register.mock.calls[0]![0].execute({ id: 1 })).resolves.toEqual({
    items: [1, 2],
    count: 2,
  });
});

test('should cancel calls independently on browser abort and cancel remaining calls on unmount', async () => {
  const register = mockContext();
  const firstWork = deferredPromise<{ count: number }>();
  const secondWork = deferredPromise<{ count: number }>();
  const calls: AbortSignal[] = [];
  createIsland({
    root: fixture.container,
    component: () => {
      webMcpTool(lookup, ({ id }, { signal }) => {
        calls.push(signal);
        return id === 1 ? firstWork.promise : secondWork.promise;
      });
      return null;
    },
  });
  flushScheduler();
  const [tool, registration] = register.mock.calls[0]!;
  const browser = new AbortController();
  const first = tool.execute({ id: 1 }, { signal: browser.signal });
  const second = tool.execute(
    { id: 2 },
    { signal: new AbortController().signal }
  );
  const reason = new Error('browser canceled');
  browser.abort(reason);
  await expect(first).rejects.toBe(reason);
  expect(calls[0]?.reason).toBe(reason);
  expect(calls[1]?.aborted).toBe(false);
  expect(registration.signal.aborted).toBe(false);
  cleanupApp(fixture.container);
  await expect(second).rejects.toHaveProperty('name', 'AbortError');
  expect(calls[1]?.aborted).toBe(true);
  firstWork.resolve({ count: 1 });
  secondWork.reject(new Error('late work failure'));
  await expect(tool.execute({ id: 3 })).rejects.toHaveProperty(
    'name',
    'AbortError'
  );
  expect(calls).toHaveLength(2);
});

test('should register a failed tool again on a later commit', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const register = mockContext();
  let taken = true;
  register.mockImplementation(() => {
    if (taken) throw new Error('name is taken');
  });
  const statuses: string[] = [];
  let rerender!: (value: number) => void;
  createIsland({
    root: fixture.container,
    component: () => {
      const [version, setVersion] = state(1);
      // An observer that renders its status must not cause a retry loop.
      const [status, setStatus] = state('');
      rerender = setVersion;
      webMcpTool({
        name: 'lookup',
        description: 'Look up stock.',
        input: schema.object({ id: schema.integer() }),
        execute: () => ({}),
        onStatusChange: (next) => {
          statuses.push(next.status);
          setStatus(next.status);
        },
      });
      return (
        <p>
          {version()}:{status()}
        </p>
      );
    },
  });
  for (let turn = 0; turn < 5; turn++) {
    flushScheduler();
    await Promise.resolve();
  }
  // Showing `failed` rerendered once, and that retry ended there.
  expect(statuses).toEqual(['registering', 'failed']);
  expect(register).toHaveBeenCalledTimes(2);

  taken = false;
  rerender(2);
  for (let turn = 0; turn < 5; turn++) {
    flushScheduler();
    await Promise.resolve();
  }

  expect(statuses).toEqual(['registering', 'failed', 'registered']);
  expect(register).toHaveBeenCalledTimes(3);
  expect(fixture.container.textContent).toBe('2:registered');
});
