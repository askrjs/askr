/**
 * Portal content of a server-rendered page whose writers, or what they write,
 * are below the fold.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import { state } from '../../../src/index';
import {
  DefaultPortal,
  Portal,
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

describe('a portal host in content written below the fold', () => {
  it('keeps the text typed into its field', async () => {
    const Panel = definePortal();
    const Slot = definePortal();
    await start(() => (
      <main>
        <footer class="below">
          <Panel.render>
            <Slot />
          </Panel.render>
        </footer>
        <Panel />
        <Slot.render>
          <input id="a" />
        </Slot.render>
      </main>
    ));
    const input = container.querySelector('input');

    scrollDown();

    expect(fields()).toEqual([['a', 'typed a']]);
    expect(container.querySelector('input')).toBe(input);
  });

  it('keeps it while the writer of that host waits too', async () => {
    let clicks = 0;
    const Panel = definePortal();
    const Slot = definePortal();
    await start(() => (
      <main>
        <footer class="below">
          <Panel.render>
            <p>panel</p>
            <Slot />
          </Panel.render>
        </footer>
        <Panel />
        <footer class="below">
          <Slot.render>
            <input id="a" />
            <button onClick={() => clicks++}>go</button>
          </Slot.render>
        </footer>
      </main>
    ));

    container.querySelector('button')!.click();
    flushScheduler();
    scrollDown();

    expect(clicks).toBe(1);
    expect(fields()).toEqual([['a', 'typed a']]);
  });
});

describe('a boundary inside content that a host above the fold shows', () => {
  /** A writer below the fold, whose footer stands at the host above it. */
  async function page(levels = 1) {
    const heard: string[] = [];
    let set!: (value: number) => void;
    const footer = (level: number): JSXElement => (
      <footer class="below">
        {level > 1 ? (
          <Portal>{footer(level - 1)}</Portal>
        ) : (
          <>
            <b>{() => tick()}</b>
            <input id="a" onKeyDown={() => heard.push('key')} />
            <button onClick={() => heard.push('click')}>go</button>
          </>
        )}
      </footer>
    );
    let tick!: () => number;
    await start(() => {
      const [value, setValue] = state(0);
      tick = value;
      set = setValue;
      return (
        <main>
          <DefaultPortal />
          <footer class="below">
            <Portal>{footer(levels)}</Portal>
          </footer>
        </main>
      );
    });
    const shown = () => {
      set(tick() + 1);
      flushScheduler();
      return container.querySelector('b')!.textContent;
    };
    return { heard, shown };
  }

  it.each([1, 2])(
    'should be activated by the scroll that activates its writer (%i)',
    async (levels) => {
      const { shown } = await page(levels);
      const input = container.querySelector('input')!;
      input.focus();

      scrollDown();

      expect(container.querySelector('[data-skip-hydrate]')).toBeNull();
      expect(shown()).toBe('1');
      expect(container.querySelector('input')).toBe(input);
      expect(input.value).toBe('typed a');
      expect(document.activeElement).toBe(input);
    }
  );

  it.each([
    ['click', 'button', new MouseEvent('click', { bubbles: true })],
    ['key', 'input', new KeyboardEvent('keydown', { bubbles: true })],
  ])('should be activated by a %s', async (name, selector, event) => {
    const { heard, shown } = await page();
    // Nothing has revealed or used the content yet.
    expect(
      container.querySelector('b')!.closest('[data-skip-hydrate]')
    ).not.toBeNull();

    container.querySelector(selector)!.dispatchEvent(event);
    flushScheduler();

    expect(heard).toEqual([name]);
    expect(shown()).toBe('1');
    expect(fields()).toEqual([['a', 'typed a']]);
  });
});
