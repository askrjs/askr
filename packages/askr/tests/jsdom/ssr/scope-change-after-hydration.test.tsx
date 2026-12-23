import { afterEach, describe, expect, it } from 'vite-plus/test';
import { defineScope, readScope, state } from '../../../src';
import { hydrateSPA } from '../../../src/boot';
import { renderToStringSync } from '../../../src/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { routeRegistryFromTable } from '../../router-test-utils';

const Theme = defineScope('none');

describe('scope changes after hydration', () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => cleanup?.());

  it('should update readers below hydrated elements', async () => {
    let setTheme!: (value: string) => void;
    function Reader() {
      return <span>{readScope(Theme)}</span>;
    }
    function ThemeProvider(props: { children?: unknown }) {
      const [theme, update] = state('light');
      setTheme = (value) => update(value);
      return <Theme value={theme()}>{props.children}</Theme>;
    }
    function App() {
      return (
        <ThemeProvider>
          <div>
            <Reader />
            <p>{() => readScope(Theme)}</p>
          </div>
        </ThemeProvider>
      );
    }
    const test = createTestContainer();
    cleanup = test.cleanup;
    const { container } = test;
    container.innerHTML = renderToStringSync(() => <App />);
    const span = container.querySelector('span');
    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    flushScheduler();
    expect(container.querySelector('span')).toBe(span);

    setTheme('dark');
    flushScheduler();
    expect(container.querySelector('span')!.textContent).toBe('dark');
    expect(container.querySelector('p')!.textContent).toBe('dark');
  });

  it('should read the provider from a bound prop on the server and after hydration', async () => {
    let setTheme!: (value: string) => void;
    function App() {
      const [theme, update] = state('light');
      setTheme = (value) => update(value);
      return (
        <Theme value={theme()}>
          <div data-theme={() => readScope(Theme)}>
            <textarea value={() => readScope(Theme)} />
          </div>
        </Theme>
      );
    }
    const test = createTestContainer();
    cleanup = test.cleanup;
    const { container } = test;
    container.innerHTML = renderToStringSync(() => <App />);
    const div = container.querySelector('div')!;
    const textarea = container.querySelector('textarea')!;
    expect(div.getAttribute('data-theme')).toBe('light');
    expect(textarea.value).toBe('light');

    await hydrateSPA({
      root: container,
      registry: routeRegistryFromTable([{ path: '/', handler: App }]),
    });
    flushScheduler();
    expect(container.querySelector('div')).toBe(div);
    expect(div.getAttribute('data-theme')).toBe('light');

    setTheme('dark');
    flushScheduler();
    expect(div.getAttribute('data-theme')).toBe('dark');
    expect(textarea.value).toBe('dark');
  });
});
