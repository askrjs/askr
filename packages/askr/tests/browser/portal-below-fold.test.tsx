import { afterEach, expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { state } from '@askrjs/askr';
import {
  DefaultPortal,
  Portal,
  definePortal,
} from '@askrjs/askr/foundations/structures';
import type { JSXElement } from '@askrjs/askr/jsx-runtime';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Serve `page`, type into its fields, and start it, deferring below the fold. */
async function start(page: () => JSXElement): Promise<HTMLDivElement> {
  const { container, cleanup } = createTestContainer();
  cleanups.push(() => {
    cleanupApp(container);
    cleanup();
    window.scrollTo(0, 0);
  });
  window.history.replaceState({}, '', '/');
  container.innerHTML = renderToStringSync(page);
  for (const input of container.querySelectorAll('input')) {
    input.value = `typed ${input.id}`;
  }
  await hydrateSPA({
    root: container,
    registry: routeRegistryFromTable([{ path: '/', handler: page }]),
    hydrate: { deferBelowFold: true },
  });
  return container;
}

// Each page starts with text: the margin of a first child would move the whole
// page below the fold, and then nothing in it waits on its own.
const BELOW = { marginTop: '300vh' };

// Runs first: an earlier page leaves the window scrolled for the next.
test('content of a writer below the fold updates once scrolled to', async () => {
  let set!: (value: number) => void;
  const root = await start(() => {
    const [tick, setTick] = state(0);
    set = setTick;
    return (
      <main>
        <p>top</p>
        <DefaultPortal />
        <footer style={BELOW}>
          end
          <Portal>
            <footer style={BELOW}>
              <b>{() => tick()}</b>
              <input id="a" />
            </footer>
          </Portal>
        </footer>
      </main>
    );
  });
  const input = root.querySelector('input')!;
  input.focus({ preventScroll: true });
  expect(root.querySelectorAll('[data-skip-hydrate]')).toHaveLength(2);

  // One scroll, and so one look at what is revealed: the writer comes into
  // view, past its content.
  root.querySelectorAll('footer')[1].scrollIntoView();
  await frame();
  await frame();
  const scrolled = window.scrollY;
  set(1);
  await frame();

  expect(root.querySelector('b')!.textContent).toBe('1');
  expect(root.querySelector('input')).toBe(input);
  expect(input.value).toBe('typed a');
  expect(document.activeElement).toBe(input);
  expect(window.scrollY).toBe(scrolled);
});

test('a click, a key and a submission reach content two boundaries deep', async () => {
  const heard: string[] = [];
  const Modal = definePortal();
  const root = await start(() => (
    <main>
      <p>top</p>
      <footer style={BELOW}>
        <Modal.render>
          <p>first</p>
        </Modal.render>
        <Modal.render>
          <form
            style={BELOW}
            onSubmit={(event: Event) => {
              event.preventDefault();
              heard.push('submit');
            }}
          >
            <input id="a" onKeyDown={() => heard.push('keydown')} />
            <button type="button" onClick={() => heard.push('click')}>
              go
            </button>
          </form>
        </Modal.render>
      </footer>
      <Modal />
    </main>
  ));

  root.querySelector('button')!.click();
  root
    .querySelector('input')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  root.querySelector('form')!.requestSubmit();
  await frame();

  expect(heard).toEqual(['click', 'keydown', 'submit']);
});

test('a host in content written below the fold keeps typed text', async () => {
  const Panel = definePortal();
  const Slot = definePortal();
  const root = await start(() => (
    <main>
      <p>top</p>
      <footer style={BELOW}>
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
  const input = root.querySelector('input')!;
  input.focus({ preventScroll: true });

  root.querySelector('footer')!.scrollIntoView();
  window.dispatchEvent(new Event('scroll'));
  await frame();

  expect(root.querySelector('input')).toBe(input);
  expect(input.value).toBe('typed a');
  expect(document.activeElement).toBe(input);
});

test('writers above and below the fold stay in source order', async () => {
  const Other = definePortal();
  const Toasts = definePortal();
  const root = await start(() => (
    <main>
      <p>top</p>
      <Other.render>{null}</Other.render>
      <Toasts.render>
        <input id="a" />
      </Toasts.render>
      <footer style={BELOW}>
        <Toasts.render>
          <input id="b" />
        </Toasts.render>
      </footer>
      <Other />
      <Toasts />
    </main>
  ));

  root.querySelector('footer')!.scrollIntoView();
  window.dispatchEvent(new Event('scroll'));
  await frame();

  expect(Array.from(root.querySelectorAll('input'), (i) => i.value)).toEqual([
    'typed a',
    'typed b',
  ]);
});
