import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { createIsland } from '@askrjs/askr/boot';
import { createMutation } from '@askrjs/askr/data';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let dom: ReturnType<typeof createTestContainer>;
const writes: { save(): void; refuse(): void }[] = [];

const userService = {
  saveName: (name: string, _options: { signal: AbortSignal }) =>
    new Promise<string>((resolve, reject) => {
      writes.push({
        save: () => resolve(name),
        refuse: () => reject(new Error('refused')),
      });
    }),
};

beforeEach(() => {
  writes.length = 0;
  dom = createTestContainer();
});

afterEach(() => dom.cleanup());

/** The guarded example from the data guide, inside the component it needs. */
function mount() {
  let save!: (name: string) => Promise<unknown>;
  let abort!: () => void;
  createIsland({
    root: dom.container,
    component: () => {
      const displayedName = state({ text: 'Ada', write: 0 });
      const saveName = createMutation({
        action: (name: string, { signal }) =>
          userService.saveName(name, { signal }),
        optimistic: (name) => {
          const previous = displayedName();
          const write = previous.write + 1;
          displayedName.set({ text: name, write });
          return () => {
            // A newer write owns the value, even one that wrote the same name.
            if (displayedName().write !== write) return;
            displayedName.set(previous);
          };
        },
      });
      save = (name) => saveName.execute(name).catch(() => undefined);
      abort = () => saveName.abort();
      return <p>{displayedName().text}</p>;
    },
  });
  flushScheduler();
  const shown = () => {
    flushScheduler();
    return dom.container.textContent;
  };
  return { save, abort: () => abort(), shown, latest: () => save };
}

describe('the guarded optimistic write inside a component', () => {
  it.each([
    ['different', 'Grace', 'Joan'],
    ['equal', 'Grace', 'Grace'],
  ])(
    'should keep a newer saved value when an older write fails (%s names)',
    async (_, older, newer) => {
      const view = mount();
      const first = view.save(older);
      expect(view.shown()).toBe(older);
      const second = view.latest()(newer);
      writes[1]!.save();
      await second;
      expect(view.shown()).toBe(newer);
      writes[0]!.refuse();
      await first;

      expect(view.shown()).toBe(newer);
    }
  );

  it('should restore the value when every write is aborted', async () => {
    const view = mount();
    const first = view.save('Grace');
    view.shown();
    const second = view.latest()('Grace');
    view.shown();
    view.abort();
    await Promise.all([first, second]);

    expect(view.shown()).toBe('Ada');
  });

  it('should restore the value when the only write fails', async () => {
    const view = mount();
    const only = view.save('Grace');
    view.shown();
    writes[0]!.refuse();
    await only;

    expect(view.shown()).toBe('Ada');
  });
});
