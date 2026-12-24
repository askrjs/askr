import { afterEach, expect, test, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { hydrateSPA } from '@askrjs/askr/boot';
import {
  DefaultPortal,
  definePortal,
  Portal,
} from '@askrjs/askr/foundations/structures';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { defer, Resolve, reviveDeferredValue } from '../../src/router/deferred';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllGlobals();
});

const Named = definePortal();
let clicks = 0;

function Form() {
  return (
    <form>
      <input id="a" />
      <button type="button" id="b" onClick={() => clicks++}>
        add
      </button>
    </form>
  );
}

const PAGES: Array<[string, () => JSXElement]> = [
  [
    'no portal',
    () => (
      <main>
        <Form />
      </main>
    ),
  ],
  [
    'a host after its writer',
    () => (
      <main>
        <section>
          <Portal>
            <Form />
          </Portal>
        </section>
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'a writer beside its host',
    () => (
      <main>
        <Portal>
          <Form />
        </Portal>
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'the automatic host',
    () => (
      <main>
        <p>x</p>
        <Portal>
          <Form />
        </Portal>
      </main>
    ),
  ],
  [
    'a named portal',
    () => (
      <main>
        <Named />
        <Named.render>
          <Form />
        </Named.render>
      </main>
    ),
  ],
];

function serve(Page: () => JSXElement) {
  const { container: root, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  window.history.replaceState({}, '', '/');
  root.innerHTML = renderToStringSync(Page);
  return root;
}

const registry = (Page: () => JSXElement) =>
  routeRegistryFromTable([{ path: '/', handler: Page }]);

test.each(PAGES)(
  'should keep the value, focus and selection with %s',
  async (_name, Page) => {
    const root = serve(Page);
    const input = root.querySelector<HTMLInputElement>('#a')!;
    await userEvent.type(input, 'typed');
    input.setSelectionRange(1, 3);

    await hydrateSPA({ root, registry: registry(Page) });

    expect(root.querySelector('#a')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
  }
);

test.each(PAGES)(
  'should deliver a click and typing made while hydrating with %s',
  async (_name, Page) => {
    clicks = 0;
    const root = serve(Page);
    let release: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
      release = () => callback({ didTimeout: false, timeRemaining: () => 50 });
      return 1;
    });
    vi.stubGlobal('cancelIdleCallback', () => {});
    const hydration = hydrateSPA({
      root,
      registry: registry(Page),
      hydrate: { deferUntilIdle: true, verifyMarkup: false },
    });
    const input = root.querySelector<HTMLInputElement>('#a')!;
    try {
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      await userEvent.click(root.querySelector('#b')!);
      await userEvent.type(input, 'typed');
    } finally {
      release?.();
      await hydration;
    }

    expect(root.querySelector('#a')).toBe(input);
    expect(input.value).toBe('typed');
    expect(document.activeElement).toBe(input);
    expect(clicks).toBe(1);
  }
);

test('should keep focus and text in a streamed field that changes element', async () => {
  const value = reviveDeferredValue('fulfilled', 'late', undefined);
  const page = () => (
    <main>
      <Resolve value={value} pending={<p>wait</p>}>
        {(id) => (
          <Portal>
            <input id={id} />
          </Portal>
        )}
      </Resolve>
      <section>
        <DefaultPortal />
        <p />
        <p />
      </section>
    </main>
  );
  const { container, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  // The page as it stands once the streamed patch has been applied; a browser
  // cannot run the streaming server.
  container.innerHTML =
    '<main><!--askr-portal-anchor:t:0/0--><!--askr-range-start:p-->' +
    '<!--askr-writer:t:0/0--><input id="late"><!--askr-range-end-->' +
    '<section><!--askr-range-start:s--><!--askr-range-end--><p></p><p></p>' +
    '</section></main>';
  const input = container.querySelector<HTMLInputElement>('#late')!;
  await userEvent.type(input, 'typed');
  input.setSelectionRange(1, 3);

  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { verifyMarkup: false },
  });

  expect(container.querySelector('section input')).toBe(input);
  expect(input.value).toBe('typed');
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
});

test('should work in a hydrated writer while another waits below the fold', async () => {
  const log: string[] = [];
  const field = (id: string) => (
    <input id={id} onInput={() => log.push(`input ${id}`)} />
  );
  const Page = () => (
    <main>
      <Portal>{field('seen')}</Portal>
      <footer id="below" style={{ marginTop: '4000px' }}>
        <Portal>{field('unseen')}</Portal>
      </footer>
      <DefaultPortal />
    </main>
  );
  const { container: root, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  root.innerHTML = renderToStringSync(Page);
  const seen = root.querySelector<HTMLInputElement>('#seen')!;
  await userEvent.type(seen, 'early');

  await hydrateSPA({
    root,
    registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
    hydrate: { deferBelowFold: true, verifyMarkup: false },
  });
  await userEvent.type(seen, ' late');

  expect(root.querySelector('#seen')).toBe(seen);
  expect(seen.value).toBe('early late');
  expect(log).toContain('input seen');
});

const INNER: Array<[string, () => JSXElement]> = [
  [
    'DefaultPortal after the writers',
    () => (
      <main>
        <Portal>
          <input id="outer" />
          <Portal>
            <input id="inner" />
          </Portal>
        </Portal>
        <DefaultPortal />
      </main>
    ),
  ],
  [
    'DefaultPortal before the writers',
    () => (
      <main>
        <DefaultPortal />
        <Portal>
          <input id="outer" />
          <Portal>
            <input id="inner" />
          </Portal>
        </Portal>
      </main>
    ),
  ],
  [
    'the automatic host',
    () => (
      <main>
        <Portal>
          <input id="outer" />
          <Portal>
            <input id="inner" />
          </Portal>
        </Portal>
      </main>
    ),
  ],
  [
    'a named portal',
    () => (
      <main>
        <Named />
        <Named.render>
          <input id="outer" />
          <Named.render>
            <input id="inner" />
          </Named.render>
        </Named.render>
      </main>
    ),
  ],
];

test.each(INNER)(
  'should show and adopt inner portal content with %s',
  async (_name, Page) => {
    const root = serve(Page);
    const inputs = [...root.querySelectorAll('input')];
    expect(inputs.map((input) => input.id).sort()).toEqual(['inner', 'outer']);
    for (const input of inputs) await userEvent.type(input, input.id);
    const focused = inputs[inputs.length - 1]!;
    focused.setSelectionRange(1, 3);
    const mismatches: unknown[] = [];

    await hydrateSPA({
      root,
      registry: registry(Page),
      hydrate: {
        verifyMarkup: false,
        onMismatch: (info) => {
          mismatches.push(info);
          return 'continue';
        },
      },
    });

    expect(mismatches).toEqual([]);
    expect([...root.querySelectorAll('input')]).toEqual(inputs);
    for (const input of inputs) expect(input.value).toBe(input.id);
    expect(document.activeElement).toBe(focused);
    expect([focused.selectionStart, focused.selectionEnd]).toEqual([1, 3]);
  }
);
