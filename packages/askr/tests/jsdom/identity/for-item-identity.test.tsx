import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { state } from '../../../src/index';
import { task } from '../../../src/resources';
import type { State } from '../../../src/index';
import { For } from '../../../src/control';
import { createIsland } from '../../../test-utils/render/create-island';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('for-item-identity', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    const ctx = createTestContainer();
    container = ctx.container;
    cleanup = ctx.cleanup;
  });

  afterEach(() => {
    cleanup();
  });

  it('should surface current keys, descriptors, and property presence after replacement', () => {
    let items: State<
      Array<{ id: number; label: string; extra?: string }>
    > | null = null;

    const Component = () => {
      items = state([{ id: 1, label: 'Alpha' }]);

      return (
        <div>
          <For each={() => items!()} by={(item) => item.id}>
            {(item) => {
              const keys = Reflect.ownKeys(item as object)
                .filter((key): key is string => typeof key === 'string')
                .sort()
                .join(',');
              const labelDescriptor = Object.getOwnPropertyDescriptor(
                item as Record<string, unknown>,
                'label'
              );
              const hasExtra = 'extra' in item;

              return (
                <div
                  data-id={String(item.id)}
                  data-keys={keys}
                  data-label-enumerable={String(
                    labelDescriptor?.enumerable ?? false
                  )}
                  data-has-extra={String(hasExtra)}
                >
                  {item.label}
                </div>
              );
            }}
          </For>
        </div>
      );
    };

    createIsland({ root: container, component: Component });
    flushScheduler();

    const rowBefore = container.querySelector(
      '[data-id="1"]'
    ) as HTMLDivElement | null;

    expect(rowBefore?.textContent).toBe('Alpha');
    expect(rowBefore?.getAttribute('data-keys')).toBe('id,label');
    expect(rowBefore?.getAttribute('data-label-enumerable')).toBe('true');
    expect(rowBefore?.getAttribute('data-has-extra')).toBe('false');

    items!.set([{ id: 1, label: 'Beta', extra: 'present' }]);
    flushScheduler();

    const rowAfter = container.querySelector(
      '[data-id="1"]'
    ) as HTMLDivElement | null;

    expect(rowAfter).toBe(rowBefore);
    expect(rowAfter?.textContent).toBe('Beta');
    expect(rowAfter?.getAttribute('data-keys')).toBe('extra,id,label');
    expect(rowAfter?.getAttribute('data-label-enumerable')).toBe('true');
    expect(rowAfter?.getAttribute('data-has-extra')).toBe('true');
  });

  it('should pass the original item so it can be found by identity', () => {
    type Item = { id: number; label: string };
    const source: Item[] = [
      { id: 1, label: 'Alpha' },
      { id: 2, label: 'Beta' },
      { id: 3, label: 'Gamma' },
    ];
    let items!: State<Item[]>;
    const received: Item[] = [];

    createIsland({
      root: container,
      component: () => {
        items = state(source);
        return (
          <For each={items} by={(item) => item.id}>
            {(item) => {
              received.push(item);
              return (
                <button
                  data-id={String(item.id)}
                  onClick={() =>
                    items.set(items().filter((other) => other !== item))
                  }
                >
                  {item.label}
                </button>
              );
            }}
          </For>
        );
      },
    });
    flushScheduler();
    expect(received.every((item, index) => item === source[index])).toBe(true);
    expect(structuredClone(received[0])).toEqual(source[0]);

    container.querySelector<HTMLButtonElement>('[data-id="2"]')!.click();
    flushScheduler();
    expect(items()).toEqual([source[0], source[2]]);
    expect(container.textContent).toBe('AlphaGamma');
  });

  it('should use the replacement item in handlers, bindings, and child components', () => {
    type Item = { id: number; label: string };
    let items!: State<Item[]>;
    const clicked: Item[] = [];
    const Label = ({ item }: { item: Item }) => <b>{item.label}</b>;

    createIsland({
      root: container,
      component: () => {
        items = state([{ id: 1, label: 'Alpha' }]);
        return (
          <For each={items} by={(item) => item.id}>
            {(item) => {
              const count = state(0);
              return (
                <button
                  title={() => `${item.label}:${count()}`}
                  onClick={() => {
                    clicked.push(item);
                    count.set((value) => value + 1);
                  }}
                >
                  <Label item={item} />
                </button>
              );
            }}
          </For>
        );
      },
    });
    flushScheduler();
    const button = container.querySelector('button')!;
    button.click();
    flushScheduler();

    const replacement = { id: 1, label: 'Beta' };
    items.set([replacement]);
    flushScheduler();
    expect(container.querySelector('button')).toBe(button);
    expect(button.textContent).toBe('Beta');
    expect(button.title).toBe('Beta:1');
    button.click();
    expect(clicked[1]).toBe(replacement);
  });

  it('should read an accessor on a plain item each time the row renders', () => {
    let suffix = 'one';
    let version!: State<number>;
    const item = {
      id: 1,
      get label() {
        return `label ${suffix}`;
      },
    };
    createIsland({
      root: container,
      component: () => {
        version = state(0);
        return (
          <For each={[item]} by={(row) => row.id}>
            {(row) => <p data-version={String(version())}>{row.label}</p>}
          </For>
        );
      },
    });
    flushScheduler();
    suffix = 'two';
    version.set(1);
    flushScheduler();
    expect(container.textContent).toBe('label two');
  });

  it('should keep the committed item after a replacement render fails', () => {
    type Item = { id: number; label: string; details: string };
    const committed: Item = { id: 1, label: 'one', details: 'd1' };
    let items!: State<Item[]>;
    let fail!: State<boolean>;
    let rendered!: Item;
    createIsland({
      root: container,
      component: () => {
        items = state<Item[]>([committed]);
        fail = state(false);
        return (
          <For each={items} by={(item) => item.id}>
            {(item) => {
              rendered = item;
              if (fail()) throw new Error('row failed');
              return <p>{item.label + item.details}</p>;
            }}
          </For>
        );
      },
    });
    flushScheduler();

    items.set([{ ...committed, details: 'd2' }]);
    fail.set(true);
    expect(() => flushScheduler()).toThrow();
    expect(container.textContent).toBe('oned1');

    fail.set(false);
    items.set([committed]);
    flushScheduler();
    expect(container.textContent).toBe('oned1');
    expect(rendered).toBe(committed);
  });

  it('should give one-time row code a snapshot and the current item by key', () => {
    type Item = { id: number; label: string };
    let items!: State<Item[]>;
    let selectedId!: State<number | null>;
    let captured!: () => string;
    let current!: () => string | undefined;

    createIsland({
      root: container,
      component: () => {
        items = state([{ id: 1, label: 'Alpha' }]);
        selectedId = state<number | null>(null);
        return (
          <For each={items} by={(item) => item.id}>
            {(item) => {
              const { id } = item;
              task(() => {
                captured = () => item.label;
                current = () => items().find((other) => other.id === id)?.label;
              });
              return (
                <button
                  aria-pressed={() => String(selectedId() === id)}
                  onClick={() => selectedId.set(id)}
                >
                  {item.label}
                </button>
              );
            }}
          </For>
        );
      },
    });
    flushScheduler();
    const button = container.querySelector('button')!;
    button.click();
    flushScheduler();

    items.set([{ id: 1, label: 'Beta' }]);
    flushScheduler();
    expect(captured()).toBe('Alpha');
    expect(current()).toBe('Beta');
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });
});
