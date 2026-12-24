import { afterEach, expect, test } from 'vite-plus/test';
import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { VirtualTable } from '../../../../src/components/virtual-table';

const rows = ['a', 'b', 'c'];

function People() {
  return (
    <VirtualTable
      aria-label="People"
      style={{ height: '200px' }}
      rows={rows}
      rowHeight={20}
      headerHeight={20}
      defaultSelectedRowKey="b"
      getKey={(row) => row}
      columns={[
        {
          id: 'name',
          header: 'Name',
          cellComponent: ({ row }) => <span>{row}</span>,
        },
      ]}
    />
  );
}

let root: HTMLElement | undefined;
afterEach(() => {
  if (root) cleanupApp(root);
  root?.remove();
  root = undefined;
});

test('should hydrate the selected row reference the server rendered', async () => {
  const registry = createRouteRegistry(() => {
    route('/', () => (
      <>
        <People />
        <People />
      </>
    ));
  });
  window.history.replaceState({}, '', '/');
  root = document.createElement('div');
  root.innerHTML = renderToString({ url: '/', registry });
  document.body.append(root);
  const read = () =>
    Array.from(root!.querySelectorAll('[role="grid"]'), (grid) =>
      grid.getAttribute('aria-activedescendant')
    );
  const server = read();

  await hydrateSPA({ root, registry, hydrate: { verifyMarkup: true } });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(read()).toEqual(server);
  expect(new Set(server).size).toBe(2);
  for (const id of server) {
    expect(document.getElementById(id!)?.getAttribute('aria-selected')).toBe(
      'true'
    );
  }
});
