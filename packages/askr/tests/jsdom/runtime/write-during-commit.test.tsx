import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { batch, state } from '../../../src';
import { cleanupApp, createIsland, hasApp } from '../../../src/boot';
import { For } from '../../../src/control';
import { task } from '../../../src/resources';
import { ErrorBoundary } from '../../../src/components';
import { definePortal } from '../../../src/foundations';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

/**
 * A ref runs while its render is being committed, and what it does there can
 * run handlers at once: `focus()` and `click()` dispatch synchronously.
 */
describe('state writes during a commit', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => ({ container, cleanup } = createTestContainer()));
  afterEach(() => {
    cleanupApp(container);
    cleanup();
  });

  const listeners: Array<(event: ErrorEvent) => void> = [];
  afterEach(() => {
    for (const listener of listeners.splice(0)) {
      window.removeEventListener('error', listener);
    }
  });
  function captureReports(): unknown[] {
    const reported: unknown[] = [];
    const listener = (event: ErrorEvent) => {
      event.preventDefault();
      reported.push(event.error);
    };
    listeners.push(listener);
    window.addEventListener('error', listener);
    return reported;
  }

  const mount = (component: () => unknown) => {
    createIsland({ root: container, component: component as never });
    flushScheduler();
  };
  const text = (id: string) =>
    container.ownerDocument.querySelector(`[data-${id}]`)?.textContent;
  const focus = (el: Element | null) => (el as HTMLElement | null)?.focus();
  const click = (el: Element | null) => (el as HTMLElement | null)?.click();

  it('should show a focus handler write from the first mount', () => {
    let setCount!: (value: number) => void;
    function App() {
      const focused = state(false);
      const count = state(0);
      setCount = count.set;
      return (
        <div>
          <input ref={focus} onFocus={() => focused.set(true)} />
          <p data-out="true">{`${focused()} ${count()}`}</p>
        </div>
      );
    }
    mount(App);
    expect(text('out')).toBe('true 0');

    setCount(5);
    flushScheduler();
    expect(text('out')).toBe('true 5');
  });

  it('should show a click handler write from a ref in a child', () => {
    let setCount!: (value: number) => void;
    let childRenders = 0;
    function Child() {
      const clicks = state(0);
      childRenders++;
      return (
        <button
          data-out="true"
          ref={(el) => {
            if (clicks() === 0) click(el);
          }}
          onClick={() => clicks.set(clicks() + 1)}
        >
          {clicks()}
        </button>
      );
    }
    function App() {
      const count = state(0);
      setCount = count.set;
      return (
        <div>
          <Child />
          <p>{count()}</p>
        </div>
      );
    }
    mount(App);
    expect(text('out')).toBe('1');
    expect(childRenders).toBe(2);

    setCount(1);
    flushScheduler();
    click(container.querySelector('button'));
    flushScheduler();
    expect(text('out')).toBe('2');
  });

  it('should commit every ref before the handler write renders', () => {
    const log: string[] = [];
    function App() {
      const focused = state(false);
      log.push('render');
      return (
        <div>
          <input
            ref={(el) => {
              if (!el) return;
              log.push('ref input');
              focus(el);
              log.push(`after focus ${el.getAttribute('data-focused')}`);
            }}
            data-focused={String(focused())}
            onFocus={() => focused.set(true)}
          />
          <p
            ref={(el) => {
              if (el) log.push('ref p');
            }}
          />
        </div>
      );
    }
    mount(App);
    expect(log).toEqual([
      'render',
      'ref input',
      'after focus false',
      'ref p',
      'render',
      // The inline refs are new functions, so the second commit attaches them.
      'ref input',
      'after focus true',
      'ref p',
    ]);
  });

  it('should render before the task of the first mount runs', () => {
    const seen: string[] = [];
    function App() {
      const focused = state(false);
      task(() => {
        seen.push(container.querySelector('p')!.textContent!);
      });
      return (
        <div>
          <input ref={focus} onFocus={() => focused.set(true)} />
          <p>{String(focused())}</p>
        </div>
      );
    }
    mount(App);
    expect(seen).toEqual(['true']);
  });

  it('should show a batch() write made directly in a ref', () => {
    let done = false;
    function App() {
      const ready = state(false);
      return (
        <p
          data-out="true"
          ref={() => {
            if (done) return;
            done = true;
            batch(() => ready.set(true));
          }}
        >
          {String(ready())}
        </p>
      );
    }
    mount(App);
    expect(text('out')).toBe('true');
  });

  it('should show writes to new and mounted components during a rerender', () => {
    let show!: () => void;
    let bump!: () => void;
    function Field(props: { onFocus(): void }) {
      const focused = state(false);
      const count = state(0);
      bump = () => count.set(count() + 1);
      return (
        <label>
          <input
            ref={focus}
            onFocus={() => {
              focused.set(true);
              props.onFocus();
            }}
          />
          <span data-field="true">{`${focused()} ${count()}`}</span>
        </label>
      );
    }
    function App() {
      const open = state(false);
      const seen = state(0);
      show = () => open.set(true);
      return (
        <div>
          <p data-seen="true">{seen()}</p>
          {open() ? <Field onFocus={() => seen.set(seen() + 1)} /> : null}
        </div>
      );
    }
    mount(App);
    show();
    flushScheduler();
    expect(text('field')).toBe('true 0');
    expect(text('seen')).toBe('1');

    bump();
    flushScheduler();
    expect(text('field')).toBe('true 1');
  });

  it('should show writes for rows that are added and removed', () => {
    let setRows!: (rows: number[]) => void;
    const renders = new Map<number, number>();
    const bump = new Map<number, () => void>();
    function Row(props: { id: number }) {
      const focused = state(0);
      const count = state(0);
      renders.set(props.id, (renders.get(props.id) ?? 0) + 1);
      bump.set(props.id, () => count.set(count() + 1));
      return (
        <li>
          <input ref={focus} onFocus={() => focused.set(focused() + 1)} />
          <span data-row={String(props.id)}>{`${focused()} ${count()}`}</span>
        </li>
      );
    }
    function App() {
      const rows = state<number[]>([]);
      setRows = rows.set;
      return (
        <ul>
          <For each={rows} by={(id) => id}>
            {(id) => <Row id={id} />}
          </For>
        </ul>
      );
    }
    mount(App);
    setRows([1, 2, 3]);
    flushScheduler();
    expect(
      [1, 2, 3].map(
        (id) => container.querySelector(`[data-row="${id}"]`)!.textContent
      )
    ).toEqual(['1 0', '1 0', '1 0']);

    const removedRenders = renders.get(2);
    bump.get(2)!();
    setRows([1, 3, 4]);
    flushScheduler();
    bump.get(4)!();
    flushScheduler();
    expect(container.querySelector('[data-row="4"]')!.textContent).toBe('1 1');
    expect(renders.get(2)).toBe(removedRenders);
  });

  it('should show writes from content written to a portal', () => {
    const Layer = definePortal();
    let bump!: () => void;
    function Content() {
      const focused = state(false);
      const count = state(0);
      bump = () => count.set(count() + 1);
      return (
        <div>
          <input ref={focus} onFocus={() => focused.set(true)} />
          <span data-out="true">{`${focused()} ${count()}`}</span>
        </div>
      );
    }
    function App() {
      return (
        <div>
          <Layer />
          {Layer.render({ children: <Content /> })}
        </div>
      );
    }
    mount(App);
    expect(text('out')).toBe('true 0');
    bump();
    flushScheduler();
    expect(text('out')).toBe('true 1');
  });

  it('should show writes below an error boundary and in its fallback', () => {
    function Fallback() {
      const focused = state(false);
      return (
        <div>
          <input ref={focus} onFocus={() => focused.set(true)} />
          <span data-fallback="true">{String(focused())}</span>
        </div>
      );
    }
    function Fragile() {
      const broken = state(false);
      if (broken()) throw new Error('broken on focus');
      return <input ref={focus} onFocus={() => broken.set(true)} />;
    }
    function App() {
      return (
        <ErrorBoundary fallback={<Fallback />}>
          <Fragile />
        </ErrorBoundary>
      );
    }
    mount(App);
    expect(text('fallback')).toBe('true');
  });

  it('should report a render that fails after the write and keep working', async () => {
    let fix!: () => void;
    function App() {
      const broken = state(false);
      fix = () => broken.set(false);
      if (broken()) throw new Error('broken on focus');
      return (
        <input data-out="true" ref={focus} onFocus={() => broken.set(true)} />
      );
    }
    const reported = captureReports();
    createIsland({ root: container, component: App });
    expect(hasApp(container)).toBe(true);
    // The first render stays.
    const input = container.querySelector('input');
    expect(input).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(String(reported[0])).toContain('broken on focus');

    fix();
    flushScheduler();
    expect(container.querySelector('input')).toBe(input);
  });

  it('should report a failing update of a mounted island', async () => {
    function Ready() {
      return <p>ready</p>;
    }
    function Broken() {
      const broken = state(false);
      if (broken()) throw new Error('broken on update');
      return <input ref={focus} onFocus={() => broken.set(true)} />;
    }
    const reported = captureReports();
    createIsland({ root: container, component: Ready });
    createIsland({ root: container, component: Broken });
    expect(container.querySelector('input')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(String(reported[0])).toContain('broken on update');
  });

  it('should report a failing ref from an update of a mounted island', async () => {
    function Ready() {
      return <p>ready</p>;
    }
    function Broken() {
      return (
        <input
          ref={(el) => {
            if (el) throw new Error('ref failed');
          }}
        />
      );
    }
    const reported = captureReports();
    createIsland({ root: container, component: Ready });
    createIsland({ root: container, component: Broken });
    expect(container.querySelector('input')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(String(reported[0])).toContain('ref failed');
  });

  it('should report from an island when a ref writes state that cannot render', async () => {
    function Broken() {
      const broken = state(false);
      if (broken()) throw new Error('broken by ref');
      return <p ref={(el) => el && broken.set(true)}>first</p>;
    }
    const reported = captureReports();
    createIsland({ root: container, component: Broken });
    expect(container.textContent).toBe('first');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(String(reported[0])).toContain('broken by ref');
  });

  it('should leave no app behind when the first render throws', () => {
    function Broken(): never {
      throw new Error('first render');
    }
    expect(() => createIsland({ root: container, component: Broken })).toThrow(
      'first render'
    );
    expect(hasApp(container)).toBe(false);
  });

  it('should keep the outer components when a ref mounts another island', () => {
    const other = document.body.appendChild(document.createElement('div'));
    let setCount!: (value: number) => void;
    function Inner() {
      return <p>inner</p>;
    }
    function App() {
      const count = state(0);
      setCount = count.set;
      return (
        <div>
          <p data-out="true">{count()}</p>
          <span
            ref={(el) => {
              if (!el || count() !== 0) return;
              count.set(1);
              createIsland({ root: other, component: Inner });
            }}
          />
        </div>
      );
    }
    try {
      mount(App);
      expect(text('out')).toBe('1');
      expect(other.textContent).toBe('inner');
      setCount(2);
      flushScheduler();
      expect(text('out')).toBe('2');
    } finally {
      cleanupApp(other);
      other.remove();
    }
  });

  it('should render a write made while another app is torn down', async () => {
    const other = document.body.appendChild(document.createElement('div'));
    let closed!: () => void;
    function App() {
      const status = state('open');
      closed = () => status.set('closed');
      return <p data-out="true">{status()}</p>;
    }
    function Other() {
      return (
        <p
          ref={(el) => {
            if (!el) batch(() => closed());
          }}
        />
      );
    }
    try {
      mount(App);
      createIsland({ root: other, component: Other });
      cleanupApp(other);
      // Nothing flushes for the test here.
      await Promise.resolve();
      expect(text('out')).toBe('closed');
    } finally {
      other.remove();
    }
  });

  it('should stop a handler that writes at every render at the flush limit', async () => {
    let writes = 0;
    function App() {
      const count = state(0);
      return (
        <p
          ref={(el) => click(el)}
          onClick={() => {
            writes++;
            count.set(count() + 1);
          }}
          data-count={String(count())}
        >
          {count()}
        </p>
      );
    }
    const reported = captureReports();
    createIsland({ root: container, component: App });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(String(reported[0])).toContain('exceeded MAX_FLUSH_DEPTH (50)');
    expect(writes).toBeLessThan(60);
  });
});
