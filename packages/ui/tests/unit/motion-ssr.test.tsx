import { renderToStringSync } from '@askrjs/askr/ssr';
import { expect, it } from 'vite-plus/test';
import {
  MotionList,
  MotionPresence,
  MotionScope,
} from '../../src/components/motion';

it('composes one motion host with its native props and nearest scope', () => {
  const html = renderToStringSync(() => (
    <MotionScope motion="subtle">
      <MotionPresence present={() => true} asChild>
        <article title="Example">Shown</article>
      </MotionPresence>
    </MotionScope>
  ));
  expect(html).toContain('<article');
  expect(html).toContain('data-ak-motion="subtle"');
  expect(html).toContain('title="Example"');
  expect(html).not.toContain('<div');
});
it('rejects duplicate list keys', () => {
  expect(() =>
    renderToStringSync(() => (
      <MotionList each={[1, 1]} by={(n) => n}>
        {(n) => <b>{n}</b>}
      </MotionList>
    ))
  ).toThrow(TypeError);
});
