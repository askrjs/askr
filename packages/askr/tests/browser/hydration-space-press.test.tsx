/**
 * A Space that goes down before its boundary can be activated presses the
 * button once, even when the release finds it active.
 */
import { expect, it, vi } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { cleanupApp, hydrateSPA } from '../../src/boot';
import { createRouteRegistry, route } from '../../src/router/route';
import { renderToStringSync } from '../../src/ssr';

it('a Space over a failed activation presses the button once', async () => {
  history.replaceState({}, '', '/');
  let client = false;
  let failures = 1;
  let presses = 0;
  function Fragile() {
    if (client && failures-- > 0) throw new Error('not yet');
    return <i>r</i>;
  }
  const Page = () => (
    <main>
      <footer class="below">
        <Fragile />
        <button type="button" onClick={() => presses++}>
          go
        </button>
      </footer>
    </main>
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const rect = Element.prototype.getBoundingClientRect;
  const root = document.createElement('div');
  document.body.append(root);
  root.innerHTML = renderToStringSync(Page);
  client = true;
  Element.prototype.getBoundingClientRect = function () {
    return { top: this.classList.contains('below') ? 5000 : 0 } as DOMRect;
  };
  await hydrateSPA({
    root,
    registry: createRouteRegistry(() => route('/', Page)),
    hydrate: { verifyMarkup: false, deferBelowFold: true, foldThreshold: 100 },
  });
  Element.prototype.getBoundingClientRect = rect;
  let clicks = 0;
  const count = () => void clicks++;
  window.addEventListener('click', count);

  root.querySelector('button')!.focus();
  await userEvent.keyboard(' ');

  expect([presses, clicks]).toEqual([1, 1]);
  window.removeEventListener('click', count);
  cleanupApp(root);
  root.remove();
});
