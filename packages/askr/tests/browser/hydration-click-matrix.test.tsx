import { afterEach, expect, test, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { hydrateSPA } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

type Log = string[];

function handlers(log: Log, name: string) {
  return {
    onClick: () => void log.push(`${name}:click`),
    onChange: () => void log.push(`${name}:change`),
  };
}

/**
 * Each control, and the element the user clicks. The expectation is the same
 * click in a hydrated askr page, not in plain DOM.
 */
const CASES: Array<[string, string, (log: Log) => JSXElement]> = [
  [
    'a label with for',
    'label',
    (log) => (
      <div>
        <input id="control" type="checkbox" {...handlers(log, 'control')} />
        <label htmlFor="control" onClick={() => void log.push('label:click')}>
          Accept
        </label>
      </div>
    ),
  ],
  [
    'a wrapping label',
    'span',
    (log) => (
      <label onClick={() => void log.push('label:click')}>
        <input id="control" type="checkbox" {...handlers(log, 'control')} />
        <span>Accept</span>
      </label>
    ),
  ],
  [
    'a label that can take the focus',
    'label',
    (log) => (
      <div>
        <input id="control" type="checkbox" {...handlers(log, 'control')} />
        <label htmlFor="control" tabIndex={0}>
          Accept
        </label>
      </div>
    ),
  ],
  [
    'text that can take the focus inside a label',
    'span',
    (log) => (
      <label>
        <input id="control" type="checkbox" {...handlers(log, 'control')} />
        <span tabIndex={-1}>Accept</span>
      </label>
    ),
  ],
  [
    'a label around a text field',
    'span',
    (log) => (
      <label>
        <span>Name</span>
        <input id="control" {...handlers(log, 'control')} />
      </label>
    ),
  ],
  [
    'a checkbox inside its label',
    '#control',
    (log) => (
      <label>
        <input id="control" type="checkbox" {...handlers(log, 'control')} />
        Accept
      </label>
    ),
  ],
  [
    'a label of a radio',
    'label',
    (log) => (
      <div>
        <input id="control" type="radio" {...handlers(log, 'control')} />
        <label htmlFor="control">Pick</label>
      </div>
    ),
  ],
  [
    'a label around a textarea',
    'span',
    (log) => (
      <label>
        <span>Note</span>
        <textarea id="control" {...handlers(log, 'control')} />
      </label>
    ),
  ],
  [
    'a label for a textarea',
    'label',
    (log) => (
      <div>
        <textarea id="control" {...handlers(log, 'control')} />
        <label htmlFor="control">Note</label>
      </div>
    ),
  ],
  [
    'a label around a contenteditable element',
    'span',
    (log) => (
      <label>
        <span>Note</span>
        <div id="control" contentEditable="true" {...handlers(log, 'control')}>
          text
        </div>
      </label>
    ),
  ],
  [
    "a link inside a text field's label",
    'a',
    (log) => (
      <label>
        <input id="control" {...handlers(log, 'control')} />
        <a href="#here">help</a>
      </label>
    ),
  ],
  [
    "a button inside a text field's label",
    'button',
    (log) => (
      <label>
        <input id="control" {...handlers(log, 'control')} />
        <button type="button">help</button>
      </label>
    ),
  ],
  [
    'a checkbox',
    '#control',
    (log) => (
      <input id="control" type="checkbox" {...handlers(log, 'control')} />
    ),
  ],
  [
    'a radio',
    '#control',
    (log) => <input id="control" type="radio" {...handlers(log, 'control')} />,
  ],
  [
    'a select',
    '#control',
    (log) => (
      <select id="control" {...handlers(log, 'control')}>
        <option>a</option>
        <option>b</option>
      </select>
    ),
  ],
  [
    'a button',
    '#control',
    (log) => (
      <button id="control" type="button" {...handlers(log, 'control')}>
        go
      </button>
    ),
  ],
  [
    'a contenteditable element',
    '#control',
    (log) => (
      <div id="control" contentEditable="true" {...handlers(log, 'control')}>
        text
      </div>
    ),
  ],
];

async function click(root: Element, selector: string) {
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.click(root.querySelector<HTMLElement>(selector)!);
}

function outcome(root: Element, log: Log) {
  const control = root.querySelector<HTMLInputElement>('#control')!;
  return {
    checked: control.checked ?? null,
    focused: document.activeElement === control,
    log: [...log].sort(),
  };
}

test.each(CASES)(
  'should treat one click on %s while hydrating as one click',
  async (_, clicked, view) => {
    const log: Log = [];
    const Page = () => view(log);
    const registry = routeRegistryFromTable([{ path: '/', handler: Page }]);
    const mount = () => {
      const { container, cleanup } = createTestContainer();
      cleanups.push(cleanup);
      window.history.replaceState({}, '', '/');
      container.innerHTML = renderToStringSync(Page);
      return container;
    };

    // What the same click does in an app that is already hydrated; which
    // controls a click focuses differs between browsers.
    const ready = mount();
    await hydrateSPA({ root: ready, registry });
    await click(ready, clicked);
    const expected = outcome(ready, log);
    cleanups.pop()!();
    log.length = 0;

    const root = mount();
    let release: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', () => {});
    const hydration = hydrateSPA({
      root,
      registry,
      hydrate: { deferUntilIdle: true },
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await click(root, clicked);
    expect(log).toEqual([]);
    release!();
    await hydration;

    expect(outcome(root, log)).toEqual(expected);
  }
);

test('should replay a press the browser took over for a drag as canceled', async () => {
  const log: Log = [];
  const Page = () => (
    <div
      id="control"
      onPointerDown={() => void log.push('down')}
      onPointerCancel={() => void log.push('cancel')}
    >
      drag
    </div>
  );
  const { container: root, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  window.history.replaceState({}, '', '/');
  root.innerHTML = renderToStringSync(Page);
  let release: (() => void) | undefined;
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', () => {});
  const hydration = hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
    hydrate: { deferUntilIdle: true },
  });
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const target = root.querySelector('#control')!;
  // What a browser sends when a native drag starts.
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
  release!();
  await hydration;

  expect(log).toEqual(['down', 'cancel']);
});

test.each([
  [
    'around a text field',
    'span',
    () => (
      <label>
        <span>Name</span>
        <input />
      </label>
    ),
  ],
  [
    'around a textarea',
    'span',
    () => (
      <label>
        <span>Note</span>
        <textarea />
      </label>
    ),
  ],
  [
    'for a textarea',
    'label',
    () => (
      <div>
        <label htmlFor="note">Note</label>
        <textarea id="note" />
      </div>
    ),
  ],
])(
  'should keep typing that follows a click on a label %s',
  async (_, clicked, Page) => {
    const { container: root, cleanup } = createTestContainer();
    cleanups.push(cleanup);
    window.history.replaceState({}, '', '/');
    root.innerHTML = renderToStringSync(Page);
    let release: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', () => {});
    const hydration = hydrateSPA({
      root,
      registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
      hydrate: { deferUntilIdle: true },
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await click(root, clicked);
    await userEvent.keyboard('hi');
    release!();
    await hydration;

    expect(root.querySelector<HTMLInputElement>('input, textarea')!.value).toBe(
      'hi'
    );
  }
);

// Date and time fields do not block implicit submission; `number` does.
test.each([
  ['date', 1],
  ['time', 1],
  ['datetime-local', 1],
  ['number', 0],
  ['text', 0],
])(
  'should replay Enter beside a %s field as the browser submits it',
  async (type, submits) => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const Page = () => (
      <form onSubmit={onSubmit}>
        <input id="control" />
        <input type={type} />
      </form>
    );
    const { container: root, cleanup } = createTestContainer();
    cleanups.push(cleanup);
    window.history.replaceState({}, '', '/');
    root.innerHTML = renderToStringSync(Page);
    let release: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', () => {});
    const hydration = hydrateSPA({
      root,
      registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
      hydrate: { deferUntilIdle: true },
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    root.querySelector<HTMLInputElement>('#control')!.focus();
    await userEvent.keyboard('{Enter}');
    release!();
    await hydration;

    expect(onSubmit).toHaveBeenCalledTimes(submits);
  }
);
