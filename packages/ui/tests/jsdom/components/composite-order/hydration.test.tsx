import { expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { Menu, MenuContent, MenuItem } from '../../../../src/components/menu';
import { flushUpdates } from '../../test-utils';

function Screen() {
  return (
    <Menu id="order">
      <MenuContent>
        <div>
          <MenuItem>ka</MenuItem>
        </div>
        <MenuItem>kb</MenuItem>
        <div>
          <MenuItem>kc</MenuItem>
        </div>
        <MenuItem>kd</MenuItem>
      </MenuContent>
    </Menu>
  );
}

async function settle() {
  for (let turn = 0; turn < 10; turn += 1) await flushUpdates();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function describe(root: HTMLElement) {
  return Array.from(root.querySelectorAll('button'), (node) => ({
    id: node.id,
    index: node.getAttribute('data-roving-index'),
    tabIndex: node.getAttribute('tabindex'),
  }));
}

test('should hydrate wrapped items and then follow page order', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const registry = createRouteRegistry(() => route('/', Screen));
  try {
    root.innerHTML = renderToString({ url: window.location.href, registry });
    const server = describe(root);
    const nodes = Array.from(root.querySelectorAll('button'));

    await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
    await settle();

    expect(Array.from(root.querySelectorAll('button'))).toEqual(nodes);
    expect(describe(root)).toEqual(server);

    nodes[0]!.focus();
    const seen: string[] = [];
    for (let step = 0; step < 4; step += 1) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowDown',
          bubbles: true,
          cancelable: true,
        })
      );
      await settle();
      seen.push(document.activeElement!.textContent!);
    }
    expect(seen).toEqual(['kb', 'kc', 'kd', 'ka']);
    expect(new Set(describe(root).map((item) => item.id)).size).toBe(4);
  } finally {
    cleanupApp(root);
    root.remove();
  }
});
