import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { batch, state, type State } from '../../../src';
import { cleanupApp, createIsland, hasApp } from '../../../src/boot';
import {
  DefaultPortal,
  Portal,
  definePortal,
} from '../../../src/foundations/structures/portal';
import { task } from '../../../src/resources';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/**
 * Once an island's first view is in the document, every later failure is
 * reported like an uncaught error and the island stays mounted.
 */
describe('island failures after the first commit', () => {
  let container: HTMLDivElement;
  let release: () => void;
  let reported: string[];
  const onError = (event: ErrorEvent) => {
    event.preventDefault();
    reported.push((event.error as Error).message);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const Broken = (): never => {
    throw new Error('broken content');
  };

  beforeEach(() => {
    ({ container, cleanup: release } = createTestContainer());
    reported = [];
    window.addEventListener('error', onError);
  });

  afterEach(() => {
    release();
    window.removeEventListener('error', onError);
  });

  async function mount(component: () => unknown): Promise<void> {
    createIsland({ root: container, component: component as never });
    flushScheduler();
    await settle();
  }

  it('should report a failing ref', async () => {
    await mount(() => (
      <p
        ref={(element: Element | null) => {
          if (element) throw new Error('ref failed');
        }}
      >
        content
      </p>
    ));

    expect(reported).toEqual(['ref failed']);
    expect(container.textContent).toBe('content');
    expect(hasApp(container)).toBe(true);
  });

  it.each([
    ['directly', (write: () => void) => write()],
    ['inside batch()', (write: () => void) => batch(write)],
  ])(
    'should report a failing write made %s in a ref',
    async (_how, perform) => {
      await mount(() => {
        const step = state(0);
        if (step() === 1) throw new Error('render failed');
        return <p ref={() => perform(() => step.set(1))}>content</p>;
      });

      expect(reported).toEqual(['render failed']);
      expect(container.textContent).toBe('content');
      expect(hasApp(container)).toBe(true);
    }
  );

  it('should report a failing task', async () => {
    await mount(() => {
      task(() => {
        throw new Error('task failed');
      });
      return <p>content</p>;
    });

    expect(reported).toEqual(['task failed']);
    expect(container.textContent).toBe('content');
  });

  it('should still throw when the first render fails and leave nothing', async () => {
    expect(() => createIsland({ root: container, component: Broken })).toThrow(
      'broken content'
    );
    expect(hasApp(container)).toBe(false);
    expect(container.innerHTML).toBe('');

    await mount(() => <p>second</p>);
    expect(container.textContent).toBe('second');
    expect(reported).toEqual([]);
  });

  const Named = definePortal();
  it.each([
    [
      'the automatic portal host',
      () => (
        <Portal>
          <Broken />
        </Portal>
      ),
      () => (
        <Portal>
          <b>new</b>
        </Portal>
      ),
    ],
    [
      'an explicit portal host',
      () => (
        <>
          <DefaultPortal />
          <Portal>
            <Broken />
          </Portal>
        </>
      ),
      () => (
        <>
          <DefaultPortal />
          <Portal>
            <b>new</b>
          </Portal>
        </>
      ),
    ],
    [
      'a named portal',
      () => (
        <>
          <Named />
          {Named.render({ children: <Broken /> })}
        </>
      ),
      () => (
        <>
          <Named />
          {Named.render({ children: <b>new</b> })}
        </>
      ),
    ],
  ])(
    'should replace an island whose content failed in %s',
    async (_host, First, Second) => {
      await mount(First);
      expect(reported).toEqual(['broken content']);

      await mount(Second);

      expect(reported).toEqual(['broken content']);
      expect(container.textContent).toBe('new');
    }
  );

  it('should replace an island whose portal content failed on an update', async () => {
    let fail!: State<boolean>;
    function Content() {
      fail = state(false);
      if (fail()) throw new Error('update failed');
      return <i>old</i>;
    }
    await mount(() => (
      <Portal>
        <Content />
      </Portal>
    ));
    fail.set(true);
    expect(() => flushScheduler()).toThrow('update failed');

    await mount(() => <p>second</p>);

    expect(container.textContent).toBe('second');
    expect(reported).toEqual([]);
  });

  it('should replace an island whose ref failed', async () => {
    await mount(() => (
      <p
        ref={(element: Element | null) => {
          if (element) throw new Error('ref failed');
        }}
      >
        first
      </p>
    ));
    await mount(() => <p>second</p>);

    expect(container.textContent).toBe('second');
    cleanupApp(container);
    expect(container.innerHTML).toBe('');
  });
});
