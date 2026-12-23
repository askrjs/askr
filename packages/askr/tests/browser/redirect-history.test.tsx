import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { cleanupApp, createSPA } from '@askrjs/askr/boot';
import {
  createRouteRegistry,
  currentRoute,
  navigate,
  redirect,
  route,
} from '@askrjs/askr/router';

// @askr-allow-real-timers -- browser history traversals settle asynchronously.

interface Entry {
  url: string | null;
  index: number;
}

/** The Navigation API shows the real session history: entries and position. */
const history = () =>
  (
    window as unknown as {
      navigation: { currentEntry: Entry; entries(): Entry[] };
    }
  ).navigation;

let originalUrl = '';
let root: HTMLElement;

beforeEach(() => {
  originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  root = document.body.appendChild(document.createElement('div'));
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

const path = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

function Page() {
  const current = currentRoute<Record<never, string>, { from?: string }>();
  return (
    <main data-page={current.path} style={{ height: '3000px' }}>
      {current.hasState ? current.state?.from : ''}
    </main>
  );
}

async function at(expected: string): Promise<void> {
  await expect.poll(path).toBe(expected);
  await expect
    .poll(() => root.querySelector('main')?.getAttribute('data-page'))
    .toBe(expected.split('?')[0]);
}

/** The URLs up to and including the current entry, newest last. */
const behind = (count: number) =>
  history()
    .entries()
    .slice(
      history().currentEntry.index - count + 1,
      history().currentEntry.index + 1
    )
    .map((entry) => new URL(entry.url!).pathname);

async function boot(): Promise<void> {
  window.history.pushState({ askrIndex: 0 }, '', '/start');
  await createSPA({
    root,
    registry: createRouteRegistry(() => {
      for (const name of ['/start', '/home', '/login', '/other']) {
        route(name, Page);
      }
      route('/admin', Page, { policies: [() => redirect('/chain')] });
      route('/chain', Page, { policies: [async () => redirect('/login')] });
      route('/self', Page, { policies: [() => redirect('/home')] });
    }),
  });
  navigate('/home');
  await at('/home');
}

test('should return to the departing page, and its scroll, after a redirected push', async () => {
  await boot();
  window.scrollTo(0, 800);
  await expect.poll(() => window.scrollY).toBe(800);
  const index = history().currentEntry.index;

  navigate('/admin', { state: { from: 'menu' } });
  await at('/login');

  expect(history().currentEntry.index).toBe(index + 1);
  expect(history().entries()).toHaveLength(index + 2);
  expect(behind(3)).toEqual(['/start', '/home', '/login']);
  expect(root.textContent).toBe('menu');
  expect(window.scrollY).toBe(0);

  window.history.back();
  await at('/home');
  await expect.poll(() => window.scrollY).toBe(800);
  expect(history().currentEntry.index).toBe(index);

  window.history.forward();
  await at('/login');
  expect(root.textContent).toBe('menu');
});

// The next two also pass without the redirect change. They hold its limits in
// a real session history, which jsdom only models: making redirects push must
// not stack a duplicate, or push while replacing or traversing.
test('should keep the entry count when redirected to the current page or replacing', async () => {
  await boot();
  const index = history().currentEntry.index;

  navigate('/self');
  await vi.waitFor(() => expect(history().currentEntry.url).toContain('/home'));
  expect(history().currentEntry.index).toBe(index);
  expect(behind(2)).toEqual(['/start', '/home']);

  navigate('/admin', { replace: true });
  await at('/login');
  expect(history().currentEntry.index).toBe(index);
  expect(behind(2)).toEqual(['/start', '/login']);
});

test('should replace a redirected entry reached with Back', async () => {
  await boot();
  // A traversal onto an entry whose route redirects, with entries around it.
  window.history.pushState({}, '', '/admin');
  window.history.pushState({}, '', '/other');
  const index = history().currentEntry.index;

  window.history.back();
  await at('/login');

  expect(history().currentEntry.index).toBe(index - 1);
  expect(history().entries()).toHaveLength(index + 1);
  expect(behind(2)).toEqual(['/home', '/login']);
});
