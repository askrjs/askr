import { expect, it, vi } from 'vite-plus/test';
import { applyDeferredStreamPatches } from '../../../src/boot/hydration';

it('should apply a backlog of patches with bounded root scans', () => {
  const root = document.createElement('div');
  const ids = Array.from({ length: 64 }, (_, i) => 't:' + i);
  root.innerHTML = ids
    .map(
      (id) =>
        `<!--askr:${id}-->wait<!--/askr:${id}--><template data-askr-deferred-patch="${id}"><b>${id}</b></template><script data-askr-deferred-apply="${id}"></script>`
    )
    .join('');
  const scans = vi.spyOn(root, 'querySelectorAll');
  applyDeferredStreamPatches(root);
  expect(Array.from(root.children, (node) => node.textContent)).toEqual(ids);
  expect(scans.mock.calls.length).toBeLessThanOrEqual(3);
});

it('should resolve introduced boundaries in document order and ignore detached fallbacks', () => {
  const root = document.createElement('div');
  root.innerHTML = `
    <!--askr:outer--><!--askr:inner-->fallback<!--/askr:inner--><!--/askr:outer-->
    <!--askr:inner-->later<!--/askr:inner-->
    <template data-askr-deferred-patch="outer"><section><!--askr:inner--><!--/askr:inner--></section></template>
    <template data-askr-deferred-patch="inner"><b>first</b></template>
    <template data-askr-deferred-patch="inner"><i>second</i></template>
    <template data-askr-deferred-patch="missing">unused</template>
    <script data-askr-deferred-apply="inner"></script>
    <script data-askr-deferred-apply="missing"></script>
    <script data-askr-deferred-apply="unrelated"></script>`;
  applyDeferredStreamPatches(root);
  expect(root.querySelector('section > b')?.textContent).toBe('first');
  expect(root.querySelector(':scope > i')?.textContent).toBe('second');
  expect(root.querySelectorAll('template')).toHaveLength(0);
  expect(root.innerHTML).not.toContain('askr:');
  expect(
    Array.from(
      root.querySelectorAll('script'),
      (s) => s.dataset.askrDeferredApply
    )
  ).toEqual(['unrelated']);
});

it('should replace a placeholder whose markers ended up in different parents', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<table><!--askr:t:0--><tbody><tr><td>wait</td></tr><!--/askr:t:0--></tbody></table>' +
    '<template data-askr-deferred-patch="t:0"><tr><td>one</td></tr></template>';
  applyDeferredStreamPatches(root);
  expect(root.querySelector('table')?.textContent).toBe('one');
  expect(root.querySelector('table tr')?.textContent).toBe('one');
});

it('should unwrap a foreign-content patch into its parent namespace', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<svg><!--askr:t:0--><!--/askr:t:0--></svg>' +
    '<template data-askr-deferred-patch="t:0" data-askr-deferred-wrap="1"><svg><circle></circle><rect></rect></svg></template>';
  applyDeferredStreamPatches(root);
  expect(
    Array.from(root.querySelector('svg')!.children, (node) => [
      node.localName,
      node.namespaceURI,
    ])
  ).toEqual([
    ['circle', 'http://www.w3.org/2000/svg'],
    ['rect', 'http://www.w3.org/2000/svg'],
  ]);
});

it('should apply a page streamed by 0.7.0, nested boundaries included', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<main><askr-resolve data-askr-deferred="d:0">wait</askr-resolve></main>' +
    '<template data-askr-deferred-patch="d:0"><b>outer</b><askr-resolve data-askr-deferred="d:0.0">more</askr-resolve></template>' +
    '<script data-askr-deferred-apply="d:0"></script>' +
    '<template data-askr-deferred-patch="d:0.0"><i>inner</i></template>' +
    '<script data-askr-deferred-apply="d:0.0"></script>';
  applyDeferredStreamPatches(root);
  expect(root.innerHTML).toBe('<main><b>outer</b><i>inner</i></main>');
});

it('should put rows into the tbody the parser made beside them', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<table><!--askr:x:0--><!--/askr:x:0--><!--askr:x:rows--><tbody><tr><td>static</td></tr></tbody></table>' +
    '<template data-askr-deferred-patch="x:0"><tr><td>late</td></tr></template>';
  applyDeferredStreamPatches(root);
  expect(
    Array.from(root.querySelectorAll('table > tbody > tr'), (row) => [
      row.textContent,
    ]).flat()
  ).toEqual(['late', 'static']);
});

it('should apply a 0.7.0 patch to its element, never to comments', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<div><!--askr:d:0--><b>mine</b><!--/askr:d:0--></div>' +
    '<askr-resolve data-askr-deferred="d:0">wait</askr-resolve>' +
    '<template data-askr-deferred-patch="d:0"><i>late</i></template>';
  applyDeferredStreamPatches(root);
  expect(root.innerHTML).toBe(
    '<div><!--askr:d:0--><b>mine</b><!--/askr:d:0--></div><i>late</i>'
  );
});
