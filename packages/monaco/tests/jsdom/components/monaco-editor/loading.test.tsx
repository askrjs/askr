import { state } from '@askrjs/askr';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { MonacoEditor, type MonacoEditorProps } from '../../../../src';
import type { MonacoNamespace } from '../../../../src/components/monaco-editor/monaco-editor.types';
import { createFakeMonaco } from '../../../monaco-test-utils';
import { mount, unmount } from '../../../test-utils';

const mounted: HTMLElement[] = [];

afterEach(() => {
  while (mounted.length) unmount(mounted.pop());
});

async function settle() {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Mount an editor whose props are rebuilt, inline functions and all, on every render. */
function editorWith(build: () => MonacoEditorProps) {
  let rerender!: () => Promise<void>;
  function Harness() {
    const renders = state(0);
    rerender = async () => {
      renders.set((count) => count + 1);
      await settle();
    };
    return <MonacoEditor {...build()} data-render={String(renders())} />;
  }
  const container = mount(<Harness />);
  mounted.push(container);
  return {
    rerender: () => rerender(),
    unmount: () => unmount(mounted.splice(mounted.indexOf(container), 1)[0]),
  };
}

describe('MonacoEditor beforeMount', () => {
  it('runs an async beforeMount once while the editor rerenders', async () => {
    const fake = createFakeMonaco();
    const hook = deferred<void>();
    const beforeMount = vi.fn(() => hook.promise);
    const view = editorWith(() => ({
      monaco: fake.monaco,
      beforeMount: (monaco) => beforeMount.call(monaco),
    }));
    await settle();
    for (let index = 0; index < 3; index += 1) await view.rerender();

    expect(beforeMount).toHaveBeenCalledTimes(1);
    expect(fake.editors).toHaveLength(0);
    hook.resolve();
    await settle();
    expect(fake.editors).toHaveLength(1);
  });

  it('runs beforeMount again when the editor is recreated', async () => {
    const fake = createFakeMonaco();
    const beforeMount = vi.fn(async () => {});
    let overrideServices = {};
    const view = editorWith(() => ({
      monaco: fake.monaco,
      beforeMount,
      overrideServices,
    }));
    await settle();
    overrideServices = {};
    await view.rerender();

    expect(beforeMount).toHaveBeenCalledTimes(2);
    expect(fake.editors).toHaveLength(2);
  });

  it('runs beforeMount once for each of two editors that load together', async () => {
    const fake = createFakeMonaco();
    const load = deferred<MonacoNamespace>();
    const hooks = [deferred<void>(), deferred<void>()];
    const calls = [vi.fn(), vi.fn()];
    const views = hooks.map((hook, index) =>
      editorWith(() => ({
        loadMonaco: () => load.promise,
        beforeMount: () => {
          calls[index]();
          return hook.promise;
        },
      }))
    );
    await settle();
    load.resolve(fake.monaco);
    await settle();
    for (const view of views) await view.rerender();
    hooks[1].resolve();
    await settle();

    expect(fake.editors).toHaveLength(1);
    hooks[0].resolve();
    await settle();
    expect(fake.editors).toHaveLength(2);
    expect(calls.map((call) => call.mock.calls.length)).toEqual([1, 1]);
  });

  it.each(['resolve', 'reject'] as const)(
    'creates nothing when beforeMount %ss after unmount',
    async (outcome) => {
      const fake = createFakeMonaco();
      const hook = deferred<void>();
      const onError = vi.fn();
      const view = editorWith(() => ({
        monaco: fake.monaco,
        beforeMount: () => hook.promise,
        onError,
        value: 'text',
      }));
      await settle();
      await view.rerender();
      view.unmount();
      if (outcome === 'resolve') hook.resolve();
      else hook.reject(new Error('late'));
      await settle();

      expect(fake.editors).toHaveLength(0);
      expect(fake.createdModels).toHaveLength(0);
      expect(onError).not.toHaveBeenCalled();
    }
  );
});

describe('MonacoEditor inline loadMonaco', () => {
  it('keeps the first load while the editor rerenders', async () => {
    const fake = createFakeMonaco();
    const load = deferred<MonacoNamespace>();
    const calls = vi.fn();
    const view = editorWith(() => ({
      loadMonaco: () => {
        calls();
        return load.promise;
      },
    }));
    await settle();
    for (let index = 0; index < 3; index += 1) await view.rerender();

    expect(calls).toHaveBeenCalledTimes(1);
    load.resolve(fake.monaco);
    await settle();
    expect(fake.editors).toHaveLength(1);
  });

  it.each(['resolve', 'reject'] as const)(
    'ignores a load that %ss after unmount and rerenders',
    async (outcome) => {
      const fake = createFakeMonaco();
      const load = deferred<MonacoNamespace>();
      const onError = vi.fn();
      const view = editorWith(() => ({
        loadMonaco: () => load.promise,
        onError,
      }));
      await settle();
      await view.rerender();
      view.unmount();
      if (outcome === 'resolve') load.resolve(fake.monaco);
      else load.reject(new Error('late'));
      await settle();

      expect(fake.editors).toHaveLength(0);
      expect(onError).not.toHaveBeenCalled();
    }
  );
});
