import { expect, it, vi } from 'vite-plus/test';
import { applyDeferredStreamPatches } from '../../../src/boot/hydration';

it('should apply a backlog of patches with bounded root scans', () => {
  const root = document.createElement('div');
  const ids = Array.from({ length: 64 }, (_, i) => 'd:' + i);
  root.innerHTML = ids
    .map(
      (id) =>
        `<askr-resolve data-askr-deferred="${id}">wait</askr-resolve><template data-askr-deferred-patch="${id}"><b>${id}</b></template><script data-askr-deferred-apply="${id}"></script>`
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
    <askr-resolve data-askr-deferred="outer"><askr-resolve data-askr-deferred="inner">fallback</askr-resolve></askr-resolve>
    <askr-resolve data-askr-deferred="inner">later</askr-resolve>
    <template data-askr-deferred-patch="outer"><section><askr-resolve data-askr-deferred="inner"></askr-resolve><script data-askr-deferred-apply="inner"></script></section></template>
    <template data-askr-deferred-patch="inner"><b>first</b></template>
    <template data-askr-deferred-patch="inner"><i>second</i></template>
    <template data-askr-deferred-patch="missing">unused</template>
    <script data-askr-deferred-apply="inner"></script>
    <script data-askr-deferred-apply="missing"></script>
    <script data-askr-deferred-apply="unrelated"></script>`;
  applyDeferredStreamPatches(root);
  expect(root.querySelector('section > b')?.textContent).toBe('first');
  expect(root.querySelector(':scope > i')?.textContent).toBe('second');
  expect(root.querySelectorAll('template, askr-resolve')).toHaveLength(0);
  expect(
    Array.from(
      root.querySelectorAll('script'),
      (s) => s.dataset.askrDeferredApply
    )
  ).toEqual(['unrelated']);
});
