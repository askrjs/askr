import { describe, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { hydrateSPA } from '@askrjs/askr/boot';
import { navigate } from '@askrjs/askr/router';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { routeRegistryFromTable } from '../router-test-utils';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('a controlled field in a routed app', () => {
  test('should follow a value that comes from the URL', async () => {
    const Page = () => <p>none</p>;
    const Search = ({ q }: { q?: string }) => (
      <input value={q ?? ''} onInput={() => {}} />
    );
    const { container: root, cleanup } = createTestContainer();
    window.history.replaceState({}, '', '/search/first');
    root.innerHTML = renderToStringSync(() => <Search q="first" />);
    try {
      await hydrateSPA({
        root,
        registry: routeRegistryFromTable([
          { path: '/', handler: Page },
          {
            path: '/search/{q}',
            handler: (params) => <Search q={params.q} />,
          },
        ]),
        hydrate: { verifyMarkup: false },
      });
      await navigate('/search/second');
      await tick();
      const input = root.querySelector('input')!;
      expect(input.value).toBe('second');
      await userEvent.type(input, 'x');
      await tick();
      expect(input.value).toBe('second');
    } finally {
      cleanup();
      window.history.replaceState({}, '', '/');
    }
  });

  test('should restore what was typed before hydration and then refused', async () => {
    const Page = () => <input value="12" onInput={() => {}} />;
    const { container: root, cleanup } = createTestContainer();
    window.history.replaceState({}, '', '/');
    root.innerHTML = renderToStringSync(Page);
    try {
      const hydration = hydrateSPA({
        root,
        registry: routeRegistryFromTable([{ path: '/', handler: Page }]),
      });
      const input = root.querySelector('input')!;
      input.value = '12x';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await hydration;
      await tick();
      expect(input.value).toBe('12');
    } finally {
      cleanup();
    }
  });
});
