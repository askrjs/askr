import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const Masked = () => <input value="12" onInput={() => {}} />;

async function refusedIn(dom: JSDOM) {
  const root = dom.window.document.body.appendChild(
    dom.window.document.createElement('div')
  );
  createIsland({ root, component: Masked });
  try {
    await tick();
    const input = root.querySelector('input')!;
    input.value = '12x';
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await tick();
    expect(input.value).toBe('12');
  } finally {
    cleanupApp(root);
  }
}

describe('controlled fields and the window', () => {
  it('should be written back in a window that replaced an earlier one', async () => {
    await refusedIn(new JSDOM());
    await refusedIn(new JSDOM());
  });

  it('should render where there is no global window', async () => {
    vi.stubGlobal('window', undefined);
    const root = document.body.appendChild(document.createElement('div'));
    try {
      createIsland({ root, component: Masked });
      await tick();
      const input = root.querySelector('input')!;
      expect(input.value).toBe('12');
      input.value = '12x';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await tick();
      expect(input.value).toBe('12');
    } finally {
      cleanupApp(root);
      root.remove();
      vi.unstubAllGlobals();
    }
  });
});
