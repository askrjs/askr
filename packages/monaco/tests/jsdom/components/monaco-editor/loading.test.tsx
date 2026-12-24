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

/** An `onError` that rerenders, as storing the error in state does. */
function rerenderingOnError(view: () => { rerender(): Promise<void> }) {
  let errors = 0;
  return vi.fn(() => {
    errors += 1;
    // The limit keeps an endless retry from hanging the test.
    if (errors < 5) void view().rerender();
  });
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
    let overflowWidgetsDomNode = document.createElement('div');
    const view = editorWith(() => ({
      monaco: fake.monaco,
      beforeMount,
      options: { overflowWidgetsDomNode },
    }));
    await settle();
    overflowWidgetsDomNode = document.createElement('div');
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

describe('MonacoEditor loadMonaco replaced while pending', () => {
  it('keeps the first of two bound loaders until the key changes', async () => {
    const first = createFakeMonaco();
    const second = createFakeMonaco();
    const pending = deferred<MonacoNamespace>();
    const load = vi.fn((from: PromiseLike<MonacoNamespace>) => from);
    const loaders = [
      load.bind(null, pending.promise),
      load.bind(null, Promise.resolve(second.monaco)),
    ];
    let chosen = 0;
    let key = 'a';
    const view = editorWith(() => ({ key, loadMonaco: loaders[chosen] }));
    await settle();
    chosen = 1;
    await view.rerender();

    expect(load).toHaveBeenCalledTimes(1);
    pending.resolve(first.monaco);
    await settle();
    expect(first.editors).toHaveLength(1);
    expect(second.editors).toHaveLength(0);

    key = 'b';
    await view.rerender();
    expect(second.editors).toHaveLength(1);
    expect(first.editors[0]!.disposed).toBe(true);
  });

  it('loads with the latest loader once the first one fails', async () => {
    const fake = createFakeMonaco();
    const pending = deferred<MonacoNamespace>();
    const make = (result: PromiseLike<MonacoNamespace>) => () => result;
    let loader = make(pending.promise);
    const onError = rerenderingOnError(() => view);
    const view = editorWith(() => ({ loadMonaco: loader, onError }));
    await settle();
    loader = make(Promise.resolve(fake.monaco));
    await view.rerender();
    pending.reject(new Error('offline'));
    await settle();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(fake.editors).toHaveLength(1);
  });
});

describe('MonacoEditor after a failure', () => {
  it.each(['loader', 'beforeMount', 'editor.create', 'path'] as const)(
    'stops when onError stores the error of a failing %s in state',
    async (step) => {
      const fake = createFakeMonaco();
      const attempts = vi.fn();
      const fail = (): never => {
        attempts();
        throw new Error(`${step} failed`);
      };
      if (step === 'editor.create') {
        vi.spyOn(fake.monaco.editor, 'create').mockImplementation(fail);
      }
      if (step === 'path') {
        vi.spyOn(fake.monaco.editor, 'createModel').mockImplementation(fail);
      }
      const onError = rerenderingOnError(() => view);
      const view = editorWith(() => ({
        ...(step === 'loader'
          ? { loadMonaco: async () => fail() }
          : { monaco: fake.monaco }),
        beforeMount: step === 'beforeMount' ? async () => fail() : undefined,
        onError,
      }));
      await settle();
      await settle();

      expect(attempts).toHaveBeenCalledTimes(2);
      expect(onError).toHaveBeenCalledTimes(1);
      await view.rerender();
      expect(attempts).toHaveBeenCalledTimes(3);
      expect(onError).toHaveBeenCalledTimes(1);
    }
  );

  it('reports again for a different error, another path, and after it worked', async () => {
    const fake = createFakeMonaco();
    let message: string | null = 'first';
    let path = 'file:///a.ts';
    let overflowWidgetsDomNode = document.createElement('div');
    const create = fake.monaco.editor.create;
    vi.spyOn(fake.monaco.editor, 'create').mockImplementation((...args) => {
      if (message) throw new Error(message);
      return create(...args);
    });
    const onError = vi.fn();
    const view = editorWith(() => ({
      monaco: fake.monaco,
      path,
      options: { overflowWidgetsDomNode },
      onError,
    }));
    await settle();
    await view.rerender();
    expect(onError).toHaveBeenCalledTimes(1);

    message = 'second';
    await view.rerender();
    expect(onError).toHaveBeenCalledTimes(2);

    path = 'file:///b.ts';
    await view.rerender();
    expect(onError).toHaveBeenCalledTimes(3);

    message = null;
    await view.rerender();
    expect(fake.editors).toHaveLength(1);
    message = 'second';
    overflowWidgetsDomNode = document.createElement('div');
    await view.rerender();
    expect(onError).toHaveBeenCalledTimes(4);
  });

  it.each(['updateOptions', 'layout', 'setTheme'] as const)(
    'stops when onError stores the error of a failing %s in state',
    async (step) => {
      const fake = createFakeMonaco();
      let failing = false;
      const attempts = vi.fn();
      const fail = () => {
        if (!failing) return;
        attempts();
        throw new Error(`${step} failed`);
      };
      const create = fake.monaco.editor.create;
      vi.spyOn(fake.monaco.editor, 'create').mockImplementation((...args) => {
        const editor = create(...args);
        if (step !== 'setTheme')
          vi.spyOn(editor, step).mockImplementation(fail);
        return editor;
      });
      if (step === 'setTheme') {
        vi.spyOn(fake.monaco.editor, 'setTheme').mockImplementation(fail);
      }
      const onError = rerenderingOnError(() => view);
      let theme = 'vs';
      const view = editorWith(() => ({
        monaco: fake.monaco,
        theme,
        // Inline, so every render asks for an update.
        options: { dimension: { width: 100, height: 100 } },
        onError,
      }));
      await settle();
      failing = true;
      theme = 'vs-dark';
      await view.rerender();
      await settle();

      expect(onError).toHaveBeenCalledTimes(1);
      await view.rerender();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(attempts.mock.calls.length).toBeGreaterThan(1);

      failing = false;
      await view.rerender();
      failing = true;
      theme = 'hc-black';
      await view.rerender();
      expect(onError).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps one editor while overrideServices is written inline', async () => {
    const fake = createFakeMonaco();
    const view = editorWith(() => ({
      monaco: fake.monaco,
      overrideServices: { service: {} },
    }));
    await settle();
    for (let index = 0; index < 3; index += 1) await view.rerender();

    expect(fake.editors).toHaveLength(1);
    expect(fake.editors[0]!.disposed).toBe(false);
  });

  it('calls the loader again with what it now closes over', async () => {
    const fake = createFakeMonaco();
    const sources: string[] = [];
    let source = 'primary';
    const view = editorWith(() => {
      const from = source;
      return {
        loadMonaco: async () => {
          sources.push(from);
          if (from === 'primary') throw new Error('offline');
          return fake.monaco;
        },
        onError: () => {},
      };
    });
    await settle();
    source = 'mirror';
    await view.rerender();

    expect(sources).toEqual(['primary', 'mirror']);
    expect(fake.editors).toHaveLength(1);
  });

  it('shows both files after two editors swap paths in one render', async () => {
    const fake = createFakeMonaco();
    let paths = ['file:///a.ts', 'file:///b.ts'];
    let swap!: () => void;
    function Panes() {
      const renders = state(0);
      swap = () => {
        paths = [...paths].reverse();
        renders.set((count) => count + 1);
      };
      // Storing the error renders both panes again.
      const onError = () => renders.set((count) => count + 1);
      return (
        <div data-render={String(renders())}>
          {paths.map((path, index) => (
            <MonacoEditor
              key={index}
              monaco={fake.monaco}
              path={path}
              onError={onError}
            />
          ))}
        </div>
      );
    }
    mounted.push(mount(<Panes />));
    await settle();
    swap();
    await settle();
    await settle();

    expect(
      fake.editors.map((editor) => editor.getModel()?.uri.toString())
    ).toEqual(['file:///b.ts', 'file:///a.ts']);
  });

  it.each(['options', 'beforeMount', 'the model at the path'] as const)(
    'recovers on the next render after fixing %s',
    async (cause) => {
      const fake = createFakeMonaco();
      let broken = true;
      const theirs =
        cause === 'the model at the path'
          ? fake.monaco.editor.createModel(
              'theirs',
              undefined,
              fake.monaco.Uri.parse('file:///mine.ts')
            )
          : null;
      const create = fake.monaco.editor.create;
      vi.spyOn(fake.monaco.editor, 'create').mockImplementation((...args) => {
        if (args[1]?.lineHeight === -1) throw new Error('bad options');
        return create(...args);
      });
      const onError = vi.fn();
      const view = editorWith(() => ({
        monaco: fake.monaco,
        path: 'file:///mine.ts',
        options: {
          lineHeight: cause === 'options' && broken ? -1 : 20,
        },
        beforeMount:
          cause === 'beforeMount' && broken
            ? () => Promise.reject(new Error('bad hook'))
            : async () => {},
        onError,
      }));
      await settle();
      expect(fake.editors).toHaveLength(0);
      expect(onError).toHaveBeenCalledTimes(1);

      broken = false;
      theirs?.dispose();
      await view.rerender();
      expect(fake.editors).toHaveLength(1);
    }
  );
});
