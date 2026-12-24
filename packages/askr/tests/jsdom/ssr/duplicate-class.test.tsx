import { describe, expect, it } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('class and className on one element', () => {
  it.each([
    [{ class: 'a', className: 'b' }, 'b'],
    [{ className: 'b', class: 'a' }, 'a'],
    [{ class: 'a', className: undefined }, 'a'],
    [{ class: 'a', className: () => 'b' }, 'b'],
    [{ class: 'a', className: [false] }, 'a'],
    [{ class: 'a', className: '' }, ''],
  ])('should render %o once, as the client does', (props, expected) => {
    const Component = () => <div {...(props as object)} />;
    const html = renderToStringSync(Component);

    expect(html.match(/ class=/g)).toHaveLength(1);
    const server = document.createElement('div');
    server.innerHTML = html;
    expect(server.querySelector('div')!.getAttribute('class')).toBe(expected);

    const { container, cleanup } = createTestContainer();
    createIsland({ root: container, component: Component });
    flushScheduler();
    expect(container.querySelector('div')!.getAttribute('class')).toBe(
      expected
    );
    cleanupApp(container);
    cleanup();
  });
});
