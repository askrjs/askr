import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '../../../src/index';
import { cleanupApp, createSPA, hydrateSPA } from '../../../src/boot';
import { definePortal, Portal } from '../../../src/foundations';
import { renderToString } from '../../../src/ssr';
import { routeRegistryFromTable } from '../../router-test-utils';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('templates at the edges', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
    window.history.pushState({}, '', '/');
  });

  afterEach(() => {
    cleanupApp(container);
    cleanup();
    vi.restoreAllMocks();
  });

  const content = () => container.querySelector('template')!.content;
  const paragraphs = () =>
    Array.from(content().querySelectorAll('p'), (p) => p.textContent);
  const routes = (App: () => unknown) =>
    routeRegistryFromTable([{ path: '/', handler: App as never }]);

  async function hydrate(App: () => unknown) {
    const registry = routes(App);
    container.innerHTML = renderToString({ url: '/', registry });
    const onMismatch = vi.fn();
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: true, onMismatch },
    });
    flushScheduler();
    return onMismatch;
  }

  it('should keep the content when an update fails', async () => {
    let set!: (value: number) => void;
    function Bomb(props: { on: boolean }) {
      if (props.on) throw new Error('boom');
      return null;
    }
    const App = () => {
      const step = state(0);
      set = (value) => step.set(value);
      return (
        <template>
          {step() ? <p>new</p> : null}
          <p>{step() ? 'changed' : 'old'}</p>
          <Bomb on={step() === 1} />
        </template>
      );
    };
    await createSPA({ root: container, registry: routes(App) });

    expect(() => {
      set(1);
      flushScheduler();
    }).toThrow('boom');
    expect(paragraphs()).toEqual(['old']);
    expect(container.querySelector('template')!.childNodes.length).toBe(0);

    set(2);
    flushScheduler();
    expect(paragraphs()).toEqual(['new', 'changed']);
  });

  it.each(['a client render', 'hydration'])(
    'should take a portal writer in a template after %s',
    async (how) => {
      let set!: (value: string) => void;
      const Layer = definePortal();
      const Writer = () => {
        const label = state('one');
        set = (value) => label.set(value);
        return (
          <>
            <Portal>
              <b>{label()}</b>
            </Portal>
            {Layer.render({ children: <i>{label()}</i> })}
          </>
        );
      };
      const App = () => (
        <main>
          <template>
            <Writer />
          </template>
          <Layer />
        </main>
      );
      if (how === 'hydration') await hydrate(App);
      else await createSPA({ root: container, registry: routes(App) });
      flushScheduler();
      set('two');
      flushScheduler();
      expect(container.querySelector('i')!.textContent).toBe('two');
      expect(container.querySelector('b')!.textContent).toBe('two');
    }
  );

  it('should take over a portal host in a template', async () => {
    let set!: (value: string) => void;
    const Layer = definePortal();
    const Writer = () => {
      const label = state('one');
      set = (value) => label.set(value);
      return Layer.render({ children: <p>{label()}</p> });
    };
    const App = () => (
      <main>
        <Writer />
        <template>
          <Layer />
        </template>
      </main>
    );
    const onMismatch = await hydrate(App);
    expect(onMismatch).not.toHaveBeenCalled();
    set('two');
    flushScheduler();
    expect(paragraphs()).toEqual(['two']);
  });

  it('should verify text that starts with a newline', async () => {
    const onMismatch = await hydrate(() => (
      <div>
        <template>
          <pre>{'\ntext'}</pre>
        </template>
      </div>
    ));
    expect(onMismatch).not.toHaveBeenCalled();
    expect(content().querySelector('pre')!.textContent).toBe('\ntext');
  });

  it('should name the template in the path of a mismatch', async () => {
    let server = true;
    const App = () => (
      <div>
        <template>{server ? <p>row</p> : <i>row</i>}</template>
      </div>
    );
    const registry = routes(App);
    container.innerHTML = renderToString({ url: '/', registry });
    server = false;
    const onMismatch = vi.fn();
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: false, onMismatch },
    });
    expect(onMismatch.mock.calls[0]![0].path).toBe('div > template > p');
  });
});
