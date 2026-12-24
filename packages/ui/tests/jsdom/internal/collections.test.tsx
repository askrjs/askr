import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state } from '@askrjs/askr';
import { getCompositeCollection } from '../../../src/components/_internal/composite';
import { getMenuCollection } from '../../../src/components/_internal/menu';
import { Dropdown, DropdownTrigger } from '../../../src/components/dropdown';
import {
  RadioGroup,
  RadioGroupItem,
} from '../../../src/components/radio-group';
import {
  ToggleGroup,
  ToggleGroupItem,
} from '../../../src/components/toggle-group';
import { flushUpdates, mount, unmount } from '../test-utils';

let container: HTMLElement | undefined;

afterEach(() => {
  unmount(container);
  container = undefined;
});

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flushUpdates();
}

const families = [
  [
    'Dropdown',
    'dropdown',
    getMenuCollection,
    (id: string) => (
      <Dropdown id={id}>
        <DropdownTrigger>Open</DropdownTrigger>
      </Dropdown>
    ),
  ],
  [
    'RadioGroup',
    'radio-group',
    getCompositeCollection,
    (id: string) => (
      <RadioGroup id={id}>
        <RadioGroupItem value="a">A</RadioGroupItem>
      </RadioGroup>
    ),
  ],
  [
    'ToggleGroup',
    'toggle-group',
    getCompositeCollection,
    (id: string) => (
      <ToggleGroup id={id}>
        <ToggleGroupItem value="a">A</ToggleGroupItem>
      </ToggleGroup>
    ),
  ],
] as const;

describe('collections of removed components', () => {
  for (const [name, prefix, read, render] of families) {
    it(`should be forgotten with the last ${name} using the id`, async () => {
      const id = `forgotten-${name}`;
      let show!: (next: number) => void;
      function App() {
        const count = state(2);
        show = (next) => count.set(next);
        return (
          <>
            {count() > 0 ? <div key="first">{render(id)}</div> : null}
            {count() > 1 ? <div key="second">{render(id)}</div> : null}
          </>
        );
      }
      container = mount(<App />);
      await settle();
      // Roots store it under their prefixed id.
      const stored = `${prefix}-${id}`;
      const collection = read(stored);

      show(1);
      await settle();
      expect(read(stored)).toBe(collection);

      show(0);
      await settle();
      expect(read(stored)).not.toBe(collection);
    });
  }
});
