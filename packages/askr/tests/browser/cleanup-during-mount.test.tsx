import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { cleanupApp, createSPA, hasApp } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';

// `cleanupApp` from code the browser runs in the middle of the first commit.

let originalUrl = '';
let root: HTMLElement;

class Leaver extends HTMLElement {
  connectedCallback() {
    if (root.contains(this)) cleanupApp(root);
  }
}
customElements.define('x-browser-leaver', Leaver);

beforeEach(() => {
  originalUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState({}, '', '/');
  root = document.body.appendChild(document.createElement('div'));
});

afterEach(() => {
  cleanupApp(root);
  root.remove();
  window.history.replaceState({}, '', originalUrl);
});

const focus = (el: Element | null) => (el as HTMLElement | null)?.focus();

test.each([
  [
    'a focus handler',
    () => <input ref={focus} onFocus={() => cleanupApp(root)} />,
  ],
  [
    'a connectedCallback',
    () => (
      <div>
        <x-browser-leaver />
        <p>after</p>
      </div>
    ),
  ],
])('cleanupApp from %s leaves nothing mounted', async (_from, App) => {
  await createSPA({
    root,
    registry: createRouteRegistry(() => route('/', App as never)),
  });

  expect(root.innerHTML).toBe('');
  expect(hasApp(root)).toBe(false);
});
