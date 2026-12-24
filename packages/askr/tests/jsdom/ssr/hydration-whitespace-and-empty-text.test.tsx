import { afterEach, describe, expect, it } from 'vite-plus/test';
import { cleanupApp, createIsland } from '@askrjs/askr/boot';
import { renderToStringSync } from '@askrjs/askr/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('hydrating whitespace and empty text children', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  const Seven = () => [7, ''];

  it.each([
    [
      'a newline between two elements',
      () => (
        <pre>
          <span>a</span>
          {'\n'}
          <span>b</span>
        </pre>
      ),
    ],
    [
      'newlines around text',
      () => (
        <pre>
          {'\n  '}
          <span>a</span>
          {'b'}
          {'\n'}
        </pre>
      ),
    ],
    [
      'an empty string before adjacent text',
      () => (
        <div>
          <Seven />
          {7}
          <div />
        </div>
      ),
    ],
    [
      'an empty string between elements',
      () => (
        <p>
          <b />
          {''}
          <i />
        </p>
      ),
    ],
  ])('should report nothing for %s', (_name, Page) => {
    const { container, cleanup } = createTestContainer();
    cleanups.push(() => {
      cleanupApp(container);
      cleanup();
    });
    container.innerHTML = renderToStringSync(Page as never);
    const text = container.textContent;
    const elements = Array.from(container.querySelectorAll('*'));
    const reports: unknown[] = [];

    createIsland({
      root: container,
      component: Page as never,
      hydrate: { onMismatch: (info) => reports.push(info) },
    });
    flushScheduler();

    expect(reports).toEqual([]);
    expect(container.textContent).toBe(text);
    expect(Array.from(container.querySelectorAll('*'))).toEqual(elements);
  });
});
