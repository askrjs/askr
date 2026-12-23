import { state } from '@askrjs/askr';
import { resource } from '@askrjs/askr/resources';
import type * as Monaco from 'monaco-editor';
import { afterEach, describe, expect, it } from 'vite-plus/test';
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
  containers.push(mount(<Harness />));
  return async (next: MonacoEditorProps) => {
    set(next);
    await settle();
  };
}

type Model = Monaco.editor.ITextModel & { undo(): void };

/** An edit the user makes, which can be undone. */
function type(model: Monaco.editor.ITextModel, text: string) {
  model.pushEditOperations(
    [],
    [{ range: model.getFullModelRange(), text }],
    () => null
  );
}

/** Undo until nothing is left, returning every text passed on the way. */
function undoAll(model: Monaco.editor.ITextModel) {
  const texts: string[] = [];
  for (let step = 0; step < 10; step += 1) {
    const before = model.getValue();
    (model as Model).undo();
    if (model.getValue() === before) break;
    texts.push(model.getValue());
  }
  return texts;
}

async function twoFiles(extra: MonacoEditorProps = {}) {
  const fake = createFakeMonaco();
  const base = { ...extra, monaco: fake.monaco };
  const set = editorWith({ ...base, path: A, value: 'AAA' });
  await settle();
  const show = (path: string, value: string | undefined, more = {}) =>
    set({ ...base, ...more, path, value });
  const model = () => fake.editors[0]!.getModel()!;
  return { ...fake, show, model };
}

describe('MonacoEditor - controlled value across paths', () => {
  it('should not write a value that only the path changed around', async () => {
    const { show, model } = await twoFiles();
    await show(B, 'BBB');
    type(model(), 'BBB unsaved');

    await show(A, 'AAA');
    // The value of the file that was just left, still being passed.
    await show(B, 'AAA');

    expect(model().getValue()).toBe('BBB unsaved');
    expect(undoAll(model())).toEqual(['BBB']);
  });

  it('should write a changed value as an edit that can be undone', async () => {
    const { show, model } = await twoFiles();
    type(model(), 'AAA unsaved');
    await show(A, 'AAA from server');

    expect(model().getValue()).toBe('AAA from server');
    expect(undoAll(model())).toEqual(['AAA unsaved', 'AAA']);
  });

  it('should not write an unchanged value over what was typed', async () => {
    const { show, model } = await twoFiles();
    type(model(), 'typed');
    await show(A, 'AAA', { theme: 'vs-dark' });
    expect(model().getValue()).toBe('typed');
  });

  it('should leave the history alone when the value becomes the typed text', async () => {
    const { show, model } = await twoFiles();
    type(model(), 'typed');
    await show(A, 'typed');
    expect(undoAll(model())).toEqual(['AAA']);
  });

  it('should write a value that changed while another path was shown', async () => {
    const { show, model, createdModels } = await twoFiles();
    await show(B, 'BBB');
    await show(B, 'BBB changed');
    await show(A, 'AAA changed');

    expect(model().getValue()).toBe('AAA changed');
    expect(undoAll(model())).toEqual(['AAA']);
    expect(createdModels[1]!.getValue()).toBe('BBB changed');
  });

  it.each([false, true])(
    'should not lead undo back to the previous file (typed first: %s)',
    async (typed) => {
      const { show, model, createdModels } = await twoFiles();
      await show(B, 'AAA');
      if (typed) type(model(), 'typed early');
      await show(B, 'BBB');

      expect(model().getValue()).toBe('BBB');
      expect(undoAll(model())).toEqual(typed ? ['typed early'] : []);
      expect(createdModels[0]!.getValue()).toBe('AAA');
    }
  );

  it('should keep that protection after the path was left and shown again', async () => {
    const { show, model } = await twoFiles();
    await show(B, 'AAA');
    await show(A, 'AAA');
    await show(B, 'AAA');
    await show(B, 'BBB');
    expect(model().getValue()).toBe('BBB');
    expect(undoAll(model())).toEqual([]);
  });

  it('should keep edits stored by the parent for each path', async () => {
    const { show, model } = await twoFiles();
    await show(B, 'BBB');
    type(model(), 'BBB unsaved');
    await show(B, 'BBB unsaved');
    await show(A, 'AAA');
    await show(B, 'BBB unsaved');

    expect(model().getValue()).toBe('BBB unsaved');
    expect(undoAll(model())).toEqual(['BBB']);
  });

  it('should keep edits of an uncontrolled editor', async () => {
    const { monaco, editors } = createFakeMonaco();
    const set = editorWith({ monaco, path: A, defaultValue: 'AAA' });
    await settle();
    type(editors[0]!.getModel()!, 'AAA unsaved');
    await set({ monaco, path: B, defaultValue: 'AAA' });
    await set({ monaco, path: A, defaultValue: 'BBB' });

    expect(editors[0]!.getModel()!.getValue()).toBe('AAA unsaved');
    expect(undoAll(editors[0]!.getModel()!)).toEqual(['AAA']);
  });

  it('should follow the value in a read-only editor', async () => {
    const options = { readOnly: true };
    const { show, model } = await twoFiles({ options });
    await show(B, 'AAA');
    await show(B, 'BBB');
    await show(B, 'BBB next');

    expect(model().getValue()).toBe('BBB next');
    expect(undoAll(model())).toEqual(['BBB']);
  });

  it('should keep unsaved text while a resource loads the new path', async () => {
    const { monaco, editors } = createFakeMonaco();
    const loads: Array<{ path: string; resolve: (text: string) => void }> = [];
    let show!: (path: string) => void;
    function Harness() {
      const path = state(A);
      show = path.set;
      const file = resource(
        () =>
          new Promise<string>((resolve) => {
            loads.push({ path: path(), resolve });
          }),
        [path()]
      );
      return (
        <MonacoEditor
          aria-label="Editor"
          monaco={monaco}
          path={path()}
          value={file.value ?? undefined}
        />
      );
    }
    containers.push(mount(<Harness />));
    await settle();
    const arrive = async (text: string) => {
      loads[loads.length - 1]!.resolve(text);
      await settle();
    };
    const model = () => editors[0]!.getModel()!;
    const open = async (next: string) => {
      show(next);
      await settle();
    };

    await arrive('AAA');
    expect(model().getValue()).toBe('AAA');
    expect(undoAll(model())).toEqual([]);

    await open(B);
    await arrive('BBB');
    expect(model().getValue()).toBe('BBB');
    expect(undoAll(model())).toEqual([]);
    type(model(), 'BBB unsaved');

    await open(A);
    await arrive('AAA');
    await open(B);
    expect(model().getValue()).toBe('BBB unsaved');

    await arrive('BBB');
    expect(model().getValue()).toBe('BBB');
    expect(undoAll(model())[0]).toBe('BBB unsaved');
  });
});
