import { describe, expect, it } from 'vite-plus/test';
import { state } from '../../../src/index';
import { cleanupApp, hydrateSPA } from '../../../src/boot';
import { renderToString } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('conditional siblings after hydration', () => {
  it('should keep the server input when a sibling appears after hydration', async () => {
    let on!: ReturnType<typeof state<boolean>>;
    const App = () => {
      on = state(false);
      return (
        <form>
          {on() ? <input id="a" /> : null}
          <input id="b" />
        </form>
      );
    };
    const { container, cleanup } = createTestContainer();
    const registry = routeRegistryFromTable([{ path: '/', handler: App }]);
    container.innerHTML = renderToString({ url: '/', registry });
    const input = (id: string) =>
      container.querySelector<HTMLInputElement>(`#${id}`)!;
    const b = input('b');
    b.value = 'typed';
    window.history.pushState({}, '', '/');
    await hydrateSPA({ root: container, registry });
    flushScheduler();
    try {
      on.set(true);
      flushScheduler();
      expect(input('b')).toBe(b);
      expect(b.value).toBe('typed');
      expect(input('a').value).toBe('');
    } finally {
      cleanupApp(container);
      cleanup();
    }
  });
});
