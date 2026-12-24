/**
 * Every host of a portal shows content that arrives through a streamed
 * `Resolve`, as a client render does, and one of them keeps the server's.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { JSDOM } from 'jsdom';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import { reviveDeferredValue } from '../../../src/common/deferred-value';
import type { JSXElement } from '../../../src/common/jsx';
import {
  _resetDefaultPortal,
  DefaultPortal,
  definePortal,
  Portal,
} from '../../../src/foundations/structures/portal';
import { defer, Resolve } from '../../../src/router/deferred';
import { createRouteRegistry, route } from '../../../src/router/route';
import { renderRouteRequest } from '../../../src/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanupApp(container);
  cleanup();
});

type Page = (value: unknown) => () => JSXElement;

/** Stream `page`, type into what arrived, and start it. */
async function start(page: Page): Promise<HTMLInputElement[]> {
  let release!: () => void;
  const value = defer(
    new Promise<number>((resolve) => (release = () => resolve(1)))
  );
  const result = await renderRouteRequest({
    url: '/',
    registry: createRouteRegistry(() => {
      route('/', page(value));
    }),
  });
  if (result.kind !== 'render' || !result.stream)
    throw new Error('not streamed');
  const text = new Response(result.stream).text();
  release();
  const served = new JSDOM(`<div id="root">${await text}</div>`, {
    runScripts: 'dangerously',
  }).window.document;
  container.innerHTML = served.getElementById('root')!.innerHTML;
  const inputs = Array.from(container.querySelectorAll('input'));
  for (const input of inputs) input.value = `typed ${input.id}`;
  await hydrateSPA({
    root: container,
    registry: createRouteRegistry(() => {
      route('/', page(reviveDeferredValue('fulfilled', 1, undefined)));
    }),
    // The check renders the page whole, which fills hosts a stream cannot.
    hydrate: { verifyMarkup: false },
  });
  flushScheduler();
  return inputs;
}

const fields = (within: ParentNode) =>
  Array.from(within.querySelectorAll('input'), (input) => input.id);

/** The server's inputs are on the page, with what was typed. */
function expectKept(inputs: HTMLInputElement[]): void {
  expect(inputs.length).toBeGreaterThan(0);
  for (const input of inputs) {
    expect(container.contains(input)).toBe(true);
    expect(input.value).toBe(`typed ${input.id}`);
  }
}

describe('several hosts and streamed portal content', () => {
  it.each([2, 3])('shows it at all %i default hosts', async (count) => {
    const inputs = await start((value) => () => (
      <main>
        {Array.from({ length: count }, (_, index) => (
          <div key={index}>
            <DefaultPortal />
          </div>
        ))}
        <Resolve value={value as never} pending={<p>wait</p>}>
          {() => (
            <Portal>
              <input id="a" />
            </Portal>
          )}
        </Resolve>
      </main>
    ));

    for (const host of container.querySelectorAll('div')) {
      expect(fields(host)).toEqual(['a']);
    }
    expectKept(inputs);
  });

  it('shows it at both hosts of a definePortal(), one inside it', async () => {
    const Modal = definePortal();
    const inputs = await start((value) => () => (
      <main>
        <div>
          <Modal />
        </div>
        <Resolve value={value as never} pending={<p>wait</p>}>
          {() => (
            <section>
              <Modal />
              <Modal.render>
                <input id="a" />
              </Modal.render>
              <Modal.render>
                <input id="b" />
              </Modal.render>
            </section>
          )}
        </Resolve>
      </main>
    ));

    expect(fields(container.querySelector('div')!)).toEqual(['a', 'b']);
    expect(fields(container.querySelector('section')!)).toEqual(['a', 'b']);
    expectKept(inputs);
  });
});
