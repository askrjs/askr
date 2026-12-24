/**
 * The development markup check, on a streamed response that the browser parsed
 * and patched with its own scripts.
 */
import { afterEach, expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '../../src/boot';
import { reviveDeferredValue, type Deferred } from '../../src/router/deferred';
import { createTestContainer } from '../../test-utils/render/test-renderer';
import { portalsRegistry } from './fixtures/streaming/portals';

const cleanups: Array<() => void> = [];
const path = window.location.pathname;

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  window.history.replaceState({}, '', path);
});

/** Stream the page and let a document of its own run the response. */
async function serve(): Promise<HTMLDivElement> {
  window.history.replaceState({}, '', '/__stream/portals');
  const html = await (await fetch('/__stream/portals')).text();
  const frame = document.body.appendChild(document.createElement('iframe'));
  cleanups.push(() => frame.remove());
  const loaded = new Promise((resolve) => (frame.onload = resolve));
  frame.srcdoc = `<!doctype html><div id="root">${html}</div>`;
  await loaded;
  const { container, cleanup } = createTestContainer();
  cleanups.push(() => {
    cleanupApp(container);
    cleanup();
  });
  container.innerHTML =
    frame.contentDocument!.getElementById('root')!.innerHTML;
  return container;
}

const start = (root: HTMLDivElement) =>
  hydrateSPA({
    root,
    registry: portalsRegistry(
      reviveDeferredValue('fulfilled', 'cell', undefined) as Deferred<string>
    ),
    hydrate: { verifyMarkup: true },
  });

test('a streamed page with portals passes the markup check', async () => {
  const root = await serve();

  await start(root);

  expect(root.textContent).toBe('nameddefaultcell');
});

test('other portal content than the server streamed is reported', async () => {
  const root = await serve();
  root.querySelector('b')!.textContent = 'edited';

  await expect(start(root)).rejects.toThrow(/> b/);
});
