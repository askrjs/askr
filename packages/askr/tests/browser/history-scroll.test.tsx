import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { cleanupApp, createSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, navigate, route } from '@askrjs/askr/router';

// @askr-allow-real-timers -- browser history traversals settle asynchronously.

let originalUrl = '';
let root: HTMLElement;

beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'));
  originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.history.pushState({ askrIndex: 0 }, '', '/scroll-start');
  // The shared setup silences scrollTo; this suite needs the page to scroll.
  window.scrollTo = ((x: number, y: number) => {
    document.scrollingElement!.scrollLeft = x;
    document.scrollingElement!.scrollTop = y;
  }) as typeof window.scrollTo;
});

afterEach(() => {
  cleanupApp(root);
  root.remove();
  window.history.replaceState({}, '', originalUrl);
  window.scrollTo(0, 0);
});

/** Two frames, so that the scroll events of what came before have fired. */
const painted = () =>
  new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  );

async function at(page: string): Promise<void> {
  await vi.waitFor(() =>
    expect(root.querySelector('[data-page]')?.textContent).toBe(page)
  );
  await painted();
}

async function scrollTo(offset: number): Promise<void> {
  window.scrollTo(0, offset);
  await painted();
}

async function traverse(delta: number): Promise<void> {
  const popped = new Promise((resolve) =>
    window.addEventListener('popstate', resolve, { once: true })
  );
  window.history.go(delta);
  await popped;
}

async function boot(): Promise<void> {
  const Page = ({ name }: { name: string }) => (
    <main style={{ height: '4000px' }}>
      <p data-page={name}>{name}</p>
      <a href="#x" style={{ position: 'fixed', top: '0' }}>
        jump
      </a>
      <div id="x" style={{ position: 'absolute', top: '1500px' }}>
        x
      </div>
    </main>
  );
  await createSPA({
    root,
    registry: createRouteRegistry(() => {
      route('/scroll-start', () => <Page name="start" />);
      route('/scroll-a', () => <Page name="a" />);
      route('/scroll-b', () => <Page name="b" />);
    }),
  });
  navigate('/scroll-a');
  await at('a');
}

// First, while nothing in this document has scrolled yet.
test('should return to the top when nothing scrolled before the anchor link', async () => {
  await boot();
  navigate('/scroll-b');
  await at('b');
  await traverse(-1);
  await at('a');

  root.querySelector<HTMLAnchorElement>('a')!.click();
  await vi.waitFor(() => expect(window.scrollY).toBeGreaterThan(1000));
  await painted();
  await traverse(-1);

  await vi.waitFor(() => expect(window.location.hash).toBe(''));
  await painted();
  expect(window.scrollY).toBe(0);
});

test('should return to the offset an anchor link was followed from', async () => {
  await boot();
  await scrollTo(100);
  navigate('/scroll-b');
  await at('b');
  await traverse(-1);
  await at('a');
  expect(window.scrollY).toBe(100);
  await scrollTo(300);

  root.querySelector<HTMLAnchorElement>('a')!.click();
  await vi.waitFor(() => expect(window.scrollY).toBeGreaterThan(1000));
  await painted();
  await traverse(-1);

  await vi.waitFor(() => expect(window.location.hash).toBe(''));
  await painted();
  expect(window.scrollY).toBe(300);
});

test('should restore the offset an entry was last left at by traversal', async () => {
  await boot();
  await scrollTo(100);
  navigate('/scroll-b');
  await at('b');
  await traverse(-1);
  await at('a');
  await scrollTo(500);
  await traverse(-1);
  await at('start');
  await traverse(1);
  await at('a');

  expect(window.scrollY).toBe(500);
});
