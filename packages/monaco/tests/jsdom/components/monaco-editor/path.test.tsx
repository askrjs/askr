import { state } from '@askrjs/askr';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { MonacoEditor, type MonacoEditorProps } from '../../../../src';
import { createFakeMonaco } from '../../../monaco-test-utils';
import { flushUpdates, mount, unmount } from '../../../test-utils';

const A = 'file:///src/a.ts';
const B = 'file:///src/b.ts';

const containers: HTMLElement[] = [];

afterEach(() => {
  for (const container of containers.splice(0).reverse()) unmount(container);
});

async function settle() {
  for (let turn = 0; turn < 4; turn += 1) await flushUpdates();
}

function editorWith(initial: MonacoEditorProps) {
  let set!: (next: MonacoEditorProps) => void;
  function Harness() {
    const props = state(initial);
    set = props.set;
    return <MonacoEditor aria-label="Editor" {...props()} />;
  }
  const container = mount(<Harness />);
  containers.push(container);
  return {
    async set(next: MonacoEditorProps) {
      set(next);
      await settle();
    },
    unmount() {
      containers.splice(containers.indexOf(container), 1);
      unmount(container);
    },
  };
}

describe('MonacoEditor - path changes', () => {
  it('should show the defaultValue of the new path, and keep each file', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, defaultValue: 'AAA' });
    await settle();
    const editor = editors[0]!;
    editor.getModel()!.setValue('AAA unsaved');

    await view.set({ monaco, path: B, defaultValue: 'BBB' });
    expect(editor.getModel()!.getValue()).toBe('BBB');

    await view.set({ monaco, path: A, defaultValue: 'ignored' });
    expect(editor.getModel()!.getValue()).toBe('AAA unsaved');
    expect(editor.getModel()).toBe(createdModels[0]);
    expect(createdModels).toHaveLength(2);

    view.unmount();
    expect(createdModels.map((model) => model.disposeCalls)).toEqual([1, 1]);
  });

  it('should start empty for a new path without value or defaultValue', async () => {
    const { monaco, editors } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, defaultValue: 'AAA' });
    await settle();
    await view.set({ monaco, path: B });
    expect(editors[0]!.getModel()!.getValue()).toBe('');
  });

  it('should apply a controlled value to the path it arrives with', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, value: 'AAA' });
    await settle();
    const editor = editors[0]!;

    await view.set({ monaco, path: B, value: 'BBB' });
    expect(editor.getModel()!.getValue()).toBe('BBB');
    expect(createdModels[0]!.getValue()).toBe('AAA');

    await view.set({ monaco, path: A, value: 'AAA reloaded' });
    expect(editor.getModel()).toBe(createdModels[0]);
    expect(editor.getModel()!.getValue()).toBe('AAA reloaded');
    expect(createdModels[1]!.getValue()).toBe('BBB');
  });

  it('should wait for a controlled value that arrives after the path', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, value: 'AAA' });
    await settle();

    await view.set({ monaco, path: B, value: undefined });
    expect(editors[0]!.getModel()!.getValue()).toBe('');
    await view.set({ monaco, path: B, value: 'BBB' });
    expect(editors[0]!.getModel()!.getValue()).toBe('BBB');
    expect(createdModels[0]!.getValue()).toBe('AAA');
  });

  it('should follow the language of each path', async () => {
    const { monaco, editors } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, language: 'typescript' });
    await settle();
    await view.set({ monaco, path: B, language: 'sql' });
    expect(editors[0]!.getModel()!.getLanguageId()).toBe('sql');
    await view.set({ monaco, path: A, language: 'javascript' });
    expect(editors[0]!.getModel()!.getLanguageId()).toBe('javascript');
  });

  it('should keep owned files while an application model is shown', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const external = monaco.editor.createModel('external');
    const view = editorWith({ monaco, path: A, defaultValue: 'AAA' });
    await settle();
    editors[0]!.getModel()!.setValue('AAA unsaved');

    await view.set({ monaco, model: external });
    expect(editors[0]!.getModel()).toBe(external);
    await view.set({ monaco, path: A });
    expect(editors[0]!.getModel()!.getValue()).toBe('AAA unsaved');

    view.unmount();
    expect(createdModels.map((model) => model.disposeCalls)).toEqual([0, 1]);
  });

  it('should show no text for a path whose model the application created', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const theirs = monaco.editor.createModel('theirs', undefined, {
      toString: () => B,
    } as never);
    const onError = vi.fn();
    const view = editorWith({ monaco, onError, path: A, defaultValue: 'AAA' });
    await settle();

    await view.set({ monaco, onError, path: B, defaultValue: 'BBB' });
    expect(onError).toHaveBeenCalled();
    expect(editors[0]!.getModel()).toBeNull();
    expect(theirs.getValue()).toBe('theirs');

    await view.set({ monaco, onError, path: A });
    expect(editors[0]!.getModel()!.getValue()).toBe('AAA');
    view.unmount();
    expect(createdModels.map((model) => model.disposeCalls)).toEqual([0, 1]);
  });

  it('should share a file with another editor once that editor left it', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const onError = vi.fn();
    const first = editorWith({ monaco, onError, path: A, defaultValue: 'AAA' });
    await settle();
    editors[0]!.getModel()!.setValue('AAA unsaved');
    await first.set({ monaco, onError, path: B });

    const second = editorWith({
      monaco,
      onError,
      path: A,
      defaultValue: 'ignored',
    });
    await settle();
    expect(onError).not.toHaveBeenCalled();
    expect(editors[1]!.getModel()).toBe(createdModels[0]);

    // Two editors never show one wrapper-owned path at the same time.
    await first.set({ monaco, onError, path: A });
    expect(onError).toHaveBeenCalled();
    expect(editors[0]!.getModel()).toBeNull();

    second.unmount();
    expect(createdModels[0]!.disposeCalls).toBe(0);
    await first.set({ monaco, onError, path: A, defaultValue: 'retry' });
    expect(editors[0]!.getModel()!.getValue()).toBe('AAA unsaved');

    first.unmount();
    expect(createdModels.map((model) => model.disposeCalls)).toEqual([1, 1]);
  });

  it('should replace a kept model that the application disposed', async () => {
    const { monaco, editors, createdModels } = createFakeMonaco();
    const view = editorWith({ monaco, path: A, defaultValue: 'AAA' });
    await settle();
    await view.set({ monaco, path: B });
    createdModels[0]!.dispose();
    await view.set({ monaco, path: A, defaultValue: 'again' });
    expect(editors[0]!.getModel()!.getValue()).toBe('again');
    view.unmount();
    expect(createdModels.map((model) => model.disposeCalls)).toEqual([1, 1, 1]);
  });

  it('should release every kept file when the Monaco namespace changes', async () => {
    const first = createFakeMonaco();
    const second = createFakeMonaco();
    const view = editorWith({ monaco: first.monaco, path: A });
    await settle();
    await view.set({ monaco: first.monaco, path: B });
    await view.set({ monaco: second.monaco, path: B, defaultValue: 'BBB' });
    expect(first.createdModels.map((model) => model.disposeCalls)).toEqual([
      1, 1,
    ]);
    view.unmount();
    expect(second.createdModels.map((model) => model.disposeCalls)).toEqual([
      1,
    ]);
  });
});
