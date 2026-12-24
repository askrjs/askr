import { describe, expect, it } from 'vite-plus/test';
import { createElement, Fragment, getSignal, state } from '../../../src/index';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';
import { allowFrameworkWarnings } from '../../setup-env';

/**
 * Random static JSX trees with conditional slots. Whatever is toggled, a child
 * that stays present keeps its DOM node and state, the DOM equals a fresh
 * render, and every ref and component lifetime starts and ends exactly once.
 *
 * Some components filter or extend their children only while a flag is on.
 * Turning a flag on or off must keep every child. While it is on, JSX no longer
 * tells those children apart, so a conditional toggle may move them among
 * themselves.
 */

const TOGGLES = 4;
const FLAGS = 2;

const TRANSFORMS: ((children: unknown[]) => unknown)[] = [
  (children) => children.filter(Boolean),
  (children) => children.map((child) => child),
  (children) => [...children, createElement('p', null)],
  (children) => [createElement('p', null), ...children],
];

interface Spec {
  name: string;
  kind:
    | 'input'
    | 'span'
    | 'item'
    | 'text'
    | 'fragment'
    | 'box'
    | 'div'
    | 'transform';
  /** For a transform: which one, and the flag that turns it on. */
  how: number;
  flag: number;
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
    const branches = ['fragment', 'box', 'div', 'transform'] as const;
    const kind =
      depth < 2 && next() < 0.3
        ? branches[Math.floor(next() * branches.length)]!
        : leaves[Math.floor(next() * leaves.length)]!;
    const name = `n${names++}`;
    const when = next() < 0.5 ? Math.floor(next() * TOGGLES) : null;
    const branch = (branches as readonly string[]).includes(kind);
    const how = Math.floor(next() * TRANSFORMS.length);
    const flag = TOGGLES + Math.floor(next() * FLAGS);
    return {
      name,
      kind,
      when,
      how,
      flag,
      children: branch ? list(depth + 1) : [],
    };
  };
  // At least two children, so that each is written in a static child list.
  const list = (depth: number): Spec[] =>
    Array.from({ length: 2 + Math.floor(next() * 3) }, () => node(depth));
  return {
    name: 'root',
    kind: 'div',
    when: null,
    how: 0,
    flag: 0,
    children: list(0),
  };
}

/** The flags of the transforms around each name, outermost first. */
function transformsAround(
  spec: Spec,
  flags: number[] = [],
  out = new Map<string, number[]>()
): Map<string, number[]> {
  out.set(spec.name, flags);
  const inner = spec.kind === 'transform' ? [...flags, spec.flag] : flags;
  for (const child of spec.children) transformsAround(child, inner, out);
  // A box and a transform end with an element of their own.
  out.set(`${spec.name}-end`, flags);
  return out;
}

describe('random conditional siblings', () => {
  it('should keep state and DOM for every child that stays present', () => {
    // Transformed children have no keys.
    allowFrameworkWarnings('Missing keys on');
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

  function Transform(props: {
    name: string;
    how: number;
    on: boolean;
    children?: unknown;
  }) {
    const children = props.children as unknown[];
    return (
      <section data-name={props.name} ref={ref}>
        {props.on ? TRANSFORMS[props.how]!(children) : children}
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
      case 'transform':
        return createElement(
          Transform,
          { name, how: spec.how, on: on[spec.flag]! },
          ...children()
        );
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

  const around = transformsAround(tree);
  let on = Array.from({ length: TOGGLES + FLAGS }, () => next() < 0.5);
  const live = mount(on);
  let before = named(live.container);
  const ids = new Map<Element, string | null>();
  for (const el of before.values()) ids.set(el, el.getAttribute('data-id'));

  for (let step = 0; step < 12; step++) {
    const last = on;
    // Flip either the conditionals and flags together, or the flags alone.
    const flagsOnly = next() < 0.5;
    on = on.map((value, i) =>
      (i >= TOGGLES || !flagsOnly) && next() < 0.35 ? !value : value
    );
    const conditionalsChanged = on.some(
      (value, i) => i < TOGGLES && value !== last[i]
    );
    live.set(on);
    const after = named(live.container);
    for (const [name, el] of after) {
      const where = `seed ${seed}, step ${step}, ${name}`;
      const kept = before.get(name);
      const shared =
        conditionalsChanged &&
        around.get(name)!.some((flag) => last[flag] || on[flag]);
      if (shared) {
        ids.set(el, el.getAttribute('data-id'));
      } else if (kept) {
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
