/**
 * A `<template>` holds its children in `content`, which is where the parser
 * puts them in server markup. A client render and a hydrated page do the same.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '../../../src/index';
import { cleanupApp, createSPA, hydrateSPA } from '../../../src/boot';
import { For, Show } from '../../../src/control';
import { definePortal } from '../../../src/foundations';
import { renderToString } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/** The tree below `node`: a template's content is listed apart from its own. */
function dump(node: Node): string {
  // The server writes nothing for an empty text.
  if (node.nodeType === 3) {
    return node.textContent ? JSON.stringify(node.textContent) : '';
  }
  if (node.nodeType === 8) return '';
  const element = node as Element;
  const children = (of: Node) => Array.from(of.childNodes, dump).join('');
  if (node.nodeType === 11) return children(node);
  const attributes = Array.from(
    element.attributes,
    (a) => ` ${a.name}=${a.value}`
  )
    .sort()
    .join('');
  const content = (element as HTMLTemplateElement).content;
  const held =
    element.localName === 'template' && content ? `{${dump(content)}}` : '';
  return `<${element.localName}${attributes}>${held}${children(element)}</>`;
}

/** `root` and the elements below it, in order, template content included. */
function elements(root: Element, out: Element[] = []): Element[] {
  out.push(root);
  const content = (root as HTMLTemplateElement).content;
  if (root.localName === 'template' && content) {
    for (const child of content.children) elements(child, out);
  }
  for (const child of root.children) elements(child, out);
  return out;
}

interface Model {
  items: string[];
  open: boolean;
  label: string;
}

const START: Model = { items: ['a', 'b'], open: false, label: 'one' };

const STEPS: Model[] = [
  { items: ['a', 'b'], open: true, label: 'two' },
  { items: ['c', 'b', 'a'], open: true, label: 'two' },
  { items: [], open: false, label: '' },
  { items: ['d'], open: true, label: 'three' },
  START,
];

function Item(props: { name: string }) {
  return <li title={props.name}>{props.name}</li>;
}

const SHAPES: Record<string, (m: Model) => unknown> = {
  'a child': () => (
    <template>
      <p>row</p>
    </template>
  ),
  'bare text': (m) => <template>{m.label}</template>,
  'text and attributes': (m) => (
    <template data-label={m.label}>
      <p class={m.label}>{m.label}</p>
    </template>
  ),
  'conditional children': (m) => (
    <template>
      {m.open ? <h1>open</h1> : null}
      <p>{m.label}</p>
      {m.open && 'tail'}
    </template>
  ),
  'keyed children': (m) => (
    <template>
      {m.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </template>
  ),
  'For and a component': (m) => (
    <template>
      <For each={() => m.items} by={(item) => item}>
        {(item) => <Item name={item} />}
      </For>
      <Item name={m.label} />
    </template>
  ),
  Show: (m) => (
    <template>
      <Show when={m.open} fallback={<i>closed</i>}>
        <b>{m.label}</b>
      </Show>
    </template>
  ),
  'a function child': (m) => <template>{() => m.items.join()}</template>,
  nested: (m) => (
    <template>
      <template>
        <p>{m.label}</p>
        {m.open ? <template>{m.label}</template> : null}
      </template>
    </template>
  ),
  'a table': (m) => (
    <template>
      <table>
        <tbody>
          {m.items.map((item) => (
            <tr key={item}>
              <td>{item}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </template>
  ),
  'bare rows': (m) => (
    <template>
      {m.items.map((item) => (
        <tr key={item}>
          <td>{item}</td>
        </tr>
      ))}
    </template>
  ),
  'raw html': (m) => (
    <template dangerouslySetInnerHTML={{ __html: `<p>${m.label}</p>` }} />
  ),
  'raw html or children': (m) =>
    m.open ? (
      <template dangerouslySetInnerHTML={{ __html: '<p>raw</p>' }} />
    ) : (
      <template>
        <p>{m.label}</p>
      </template>
    ),
  'an svg template': (m) => (
    <svg>
      <template>
        <g>{m.label}</g>
      </template>
    </svg>
  ),
  'a shadow root template': (m) => (
    <div>
      <template shadowrootmode="open">
        <p>{m.label}</p>
      </template>
    </div>
  ),
};

describe.each(Object.keys(SHAPES))('a template with %s', (name) => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    window.history.pushState({}, '', '/');
  });

  afterEach(() => cleanup());

  let set: (model: Model) => void;
  let initial = START;
  const App = () => {
    const model = state(initial);
    set = (next) => model.set(next);
    return <div>{SHAPES[name]!(model()) as never}</div>;
  };
  const registry = routeRegistryFromTable([{ path: '/', handler: App }]);

  /** What the parser makes of the server's markup for `model`. */
  function served(model: Model): string {
    initial = model;
    const root = document.createElement('div');
    root.innerHTML = renderToString({ url: '/', registry });
    initial = START;
    return dump(root.querySelector('div')!);
  }

  async function follows(): Promise<void> {
    flushScheduler();
    // The server renders below assign `set` too.
    const update = set;
    expect(dump(container.querySelector('div')!)).toBe(served(START));
    for (const step of STEPS) {
      update(step);
      flushScheduler();
      expect(dump(container.querySelector('div')!)).toBe(served(step));
    }
  }

  it('should match the server markup in a client render', async () => {
    await createSPA({ root: container, registry });
    try {
      await follows();
    } finally {
      cleanupApp(container);
    }
  });

  it('should take over the server nodes and update them', async () => {
    container.innerHTML = renderToString({ url: '/', registry });
    const before = elements(container.querySelector('div')!);
    const onMismatch = vi.fn();
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: true, onMismatch },
    });
    try {
      flushScheduler();
      expect(onMismatch).not.toHaveBeenCalled();
      const hydrated = elements(container.querySelector('div')!);
      expect(hydrated.length).toBe(before.length);
      before.forEach((element, i) => expect(hydrated[i]).toBe(element));
      await follows();
    } finally {
      cleanupApp(container);
    }
  });
});

describe('inside a template', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    window.history.pushState({}, '', '/');
  });

  afterEach(() => cleanup());

  const content = () => container.querySelector('template')!.content;

  it('should create elements in the inert document', async () => {
    let show!: (value: boolean) => void;
    const seen: Element[] = [];
    const ref = (el: Element | null) => {
      if (el) seen.push(el);
    };
    const App = () => {
      const more = state(false);
      show = (value) => more.set(value);
      return (
        <template>
          <img ref={ref} />
          {more() ? <video ref={ref} /> : null}
          <For each={() => (more() ? [1] : [])} by={(n) => n}>
            {() => <audio ref={ref} />}
          </For>
        </template>
      );
    };
    await createSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    show(true);
    flushScheduler();
    expect(seen.length).toBe(3);
    for (const el of seen) {
      expect(el.ownerDocument).toBe(content().ownerDocument);
    }
    cleanupApp(container);
  });

  it('should run refs, and handlers once the element is in the page', async () => {
    const clicked = vi.fn();
    const attached = vi.fn();
    const detached = vi.fn();
    let show!: (value: boolean) => void;
    const App = () => {
      const open = state(true);
      show = (value) => open.set(value);
      return (
        <div>
          <template>
            {open() ? (
              <button
                ref={(el: Element | null) => (el ? attached(el) : detached())}
                onClick={clicked}
              />
            ) : null}
          </template>
        </div>
      );
    };
    await createSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    const button = content().querySelector('button')!;
    expect(attached).toHaveBeenCalledWith(button);
    container.querySelector('div')!.appendChild(button);
    button.click();
    expect(clicked).toHaveBeenCalledTimes(1);
    show(false);
    flushScheduler();
    expect(detached).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button')).toBeNull();
    cleanupApp(container);
  });

  it('should show portal content written from outside', async () => {
    const Layer = definePortal();
    let set!: (value: string) => void;
    const Writer = () => {
      const label = state('one');
      set = (value) => label.set(value);
      return Layer.render({ children: <p>{label()}</p> });
    };
    const App = () => (
      <div>
        <template>
          <Layer />
        </template>
        <Writer />
      </div>
    );
    await createSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    flushScheduler();
    set('two');
    flushScheduler();
    expect(dump(content())).toBe('<p>"two"</>');
    cleanupApp(container);
  });
});
