/**
 * Portal content of a server-rendered page whose writers, or what they write,
 * are below the fold.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import {
  definePortal,
  _resetDefaultPortal,
} from '../../../src/foundations/structures/portal';
import { renderToStringSync } from '../../../src/ssr';
import type { JSXElement } from '../../../src/common/jsx';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

let container: HTMLDivElement;
let cleanup: () => void;
let top: number;
const rect = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  _resetDefaultPortal();
  ({ container, cleanup } = createTestContainer());
  window.history.replaceState({}, '', '/');
  top = 1000;
  Element.prototype.getBoundingClientRect = function () {
    return { top: this.classList.contains('below') ? top : 0 } as DOMRect;
  };
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = rect;
  cleanupApp(container);
  cleanup();
});

/** Serve `page`, type into its fields, and start it with the fold in place. */
async function start(page: () => JSXElement): Promise<void> {
  container.innerHTML = renderToStringSync(page);
  for (const input of container.querySelectorAll('input')) {
    input.value = `typed ${input.id}`;
  }
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { deferBelowFold: true, foldThreshold: 100 },
  });
  flushScheduler();
}

/** Reach the lower part of the page. */
function scrollDown(): void {
  top = 0;
  window.dispatchEvent(new Event('scroll'));
  flushScheduler();
}

const fields = () =>
  Array.from(container.querySelectorAll('input'), (i) => [i.id, i.value]);

describe('a boundary inside portal content below the fold', () => {
  /** A page whose second writer, below the fold, wrote `content`. */
  const written = (content: () => JSXElement) => {
    const Modal = definePortal();
    return () => (
      <main>
        <footer class="below">
          <Modal.render>
            <p>first</p>
          </Modal.render>
          <Modal.render>{content()}</Modal.render>
        </footer>
        <Modal />
      </main>
    );
  };

  it('answers the first click in it', async () => {
    let clicks = 0;
    await start(
      written(() => (
        <footer class="below">
          <button onClick={() => clicks++}>go</button>
        </footer>
      ))
    );

    container.querySelector('button')!.click();
    flushScheduler();

    expect(clicks).toBe(1);
  });

  it('receives the keys, input and submission made in it', async () => {
    const heard: string[] = [];
    await start(
      written(() => (
        <footer class="below">
          <form
            onSubmit={(event: Event) => {
              event.preventDefault();
              heard.push('submit');
            }}
          >
            <input
              id="a"
              onKeyDown={() => heard.push('keydown')}
              onInput={() => heard.push('input')}
            />
          </form>
        </footer>
      ))
    );
    const input = container.querySelector('input')!;

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'a', bubbles: true })
    );
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    container.querySelector('form')!.requestSubmit();
    flushScheduler();

    expect(heard).toEqual(['keydown', 'input', 'submit']);
  });

  it('answers a click through two portals', async () => {
    let clicks = 0;
    const Outer = definePortal();
    const Inner = definePortal();
    await start(() => (
      <main>
        <footer class="below">
          <Outer.render>
            <p>first</p>
          </Outer.render>
          <Outer.render>
            <footer class="below">
              <Inner.render>
                <p>second</p>
              </Inner.render>
              <Inner.render>
                <footer class="below">
                  <button onClick={() => clicks++}>go</button>
                </footer>
              </Inner.render>
              <Inner />
            </footer>
          </Outer.render>
        </footer>
        <Outer />
      </main>
    ));

    container.querySelector('button')!.click();
    flushScheduler();

    expect(clicks).toBe(1);
  });
});

describe('writers of a portal above and below the fold', () => {
  it('stay in source order beside a writer that renders nothing', async () => {
    const Other = definePortal();
    const Toasts = definePortal();
    await start(() => (
      <main>
        <Other.render>{null}</Other.render>
        <Toasts.render>
          <input id="a" />
        </Toasts.render>
        <footer class="below">
          <Toasts.render>
            <input id="b" />
          </Toasts.render>
        </footer>
        <Other />
        <Toasts />
      </main>
    ));

    scrollDown();

    expect(fields()).toEqual([
      ['a', 'typed a'],
      ['b', 'typed b'],
    ]);
  });
});
