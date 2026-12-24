import { describe, expect, it } from 'vite-plus/test';
import { createElement, Fragment, getSignal, state } from '../../../src/index';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';

/**
 * Random static JSX trees with conditional slots. Whatever is toggled, a child
 * that stays present keeps its DOM node and state, the DOM equals a fresh
 * render, and every ref and component lifetime starts and ends exactly once.
 */

const TOGGLES = 4;

interface Spec {
  name: string;
  kind: 'input' | 'span' | 'item' | 'text' | 'fragment' | 'box' | 'div';
  /** Rendered only while this toggle is on. */
  when: number | null;
  children: Spec[];
}

function random(seed: number): () => number {
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}

function generate(next: () => number): Spec {
  let names = 0;
  const node = (depth: number): Spec => {
    const leaves = ['input', 'span', 'item', 'text'] as const;
    const branches = ['fragment', 'box', 'div'] as const;
    const kind =
      depth < 2 && next() < 0.3
        ? branches[Math.floor(next() * branches.length)]!
        : leaves[Math.floor(next() * leaves.length)]!;
    const name = `n${names++}`;
    const when = next() < 0.5 ? Math.floor(next() * TOGGLES) : null;
    const branch = kind === 'fragment' || kind === 'box' || kind === 'div';
    return {
      name,
      kind,
      when,
      children: branch ? list(depth + 1) : [],
    };
  };
  // At least two children, so that each is written in a static child list.
  const list = (depth: number): Spec[] =>
    Array.from({ length: 2 + Math.floor(next() * 3) }, () => node(depth));
  return { name: 'root', kind: 'div', when: null, children: list(0) };
}

describe('random conditional siblings', () => {
  it('should keep state and DOM for every child that stays present', () => {
    for (let seed = 1; seed <= 60; seed++) run(seed);
  });
});

function run(seed: number): void {
  const next = random(seed);
  const tree = generate(next);
  let instances = 0;
  const numbers = new WeakMap<object, number>();
  const attached = new Map<Element, number>();
  const detached = new Map<Element, number>();
  const started: number[] = [];
  const ended: number[] = [];
  const count = (map: Map<Element, number>, el: Element) =>
    map.set(el, (map.get(el) ?? 0) + 1);
  const ref = (el: Element | null) => {
    if (!el) return;
    count(attached, el);
    return () => count(detached, el);
  };

  function Item(props: { name: string }) {
    const [identity] = state({});
    if (!numbers.has(identity())) numbers.set(identity(), ++instances);
    const id = () => numbers.get(identity())!;
    const signal = getSignal();
    if (!started.includes(id())) {
      started.push(id());
      signal.addEventListener('abort', () => ended.push(id()));
    }
    return <i data-name={props.name} data-id={String(id())} ref={ref} />;
  }

  function Box(props: { name: string; children?: unknown }) {
    // The caller's static list, nested inside this one.
    return (
      <section data-name={props.name} ref={ref}>
        {props.children}
        <input data-name={`${props.name}-end`} ref={ref} />
      </section>
    );
  }

  const render = (spec: Spec, on: boolean[]): unknown => {
    if (spec.when !== null && !on[spec.when]) return null;
    const { name } = spec;
    const children = () => spec.children.map((child) => render(child, on));
    switch (spec.kind) {
      case 'input':
        return createElement('input', { 'data-name': name, ref });
      case 'span':
        return createElement('span', { 'data-name': name, ref });
      case 'item':
        return createElement(Item, { name });
      case 'text':
        return name;
      case 'fragment':
        return createElement(Fragment, null, ...children());
      case 'box':
        return createElement(Box, { name }, ...children());
      case 'div':
        return createElement('div', { 'data-name': name, ref }, ...children());
    }
  };

  const mount = (initial: boolean[]) => {
    const target = createTestContainer();
    let on!: ReturnType<typeof state<boolean[]>>;
    createIsland({
      root: target.container,
      component: () => {
        on = state(initial);
        return render(tree, on()) as never;
      },
    });
    flushScheduler();
    return {
      ...target,
      set(value: boolean[]) {
        on.set(value);
        flushScheduler();
      },
    };
  };
  const named = (root: Element) =>
    new Map(
      Array.from(root.querySelectorAll('[data-name]'), (el) => [
        el.getAttribute('data-name')!,
        el,
      ])
    );
  const shape = (root: Element) =>
    root.innerHTML.replace(/ data-id="\d+"/g, '');

  let on = Array.from({ length: TOGGLES }, () => next() < 0.5);
  const live = mount(on);
  let before = named(live.container);
  const ids = new Map<Element, string | null>();
  for (const el of before.values()) ids.set(el, el.getAttribute('data-id'));

  for (let step = 0; step < 8; step++) {
    on = on.map((value) => (next() < 0.35 ? !value : value));
    live.set(on);
    const after = named(live.container);
    for (const [name, el] of after) {
      const where = `seed ${seed}, step ${step}, ${name}`;
      const kept = before.get(name);
      if (kept) {
        expect(el === kept, `${where} keeps its node`).toBe(true);
        expect(el.getAttribute('data-id'), where).toBe(ids.get(kept));
      } else {
        expect(ids.has(el), `${where} is a new node`).toBe(false);
        ids.set(el, el.getAttribute('data-id'));
      }
    }
    before = after;

    const fresh = mount(on);
    expect(shape(live.container), `seed ${seed}, step ${step}`).toBe(
      shape(fresh.container)
    );
    fresh.cleanup();
    flushScheduler();
  }

  live.cleanup();
  flushScheduler();
  for (const [el, times] of attached) {
    expect([times, detached.get(el)], `seed ${seed} ref`).toEqual([1, 1]);
  }
  expect(
    ended.sort((a, b) => a - b),
    `seed ${seed} cleanups`
  ).toEqual(started);
}
