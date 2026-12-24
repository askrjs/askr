import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { state } from '../../../src/index';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';
import { createIsland } from '../../../test-utils/render/create-island';
import { allowFrameworkWarnings } from '../../setup-env';

// Numbers each instance by the order in which it first rendered.
let serial = 0;
let numbers = new WeakMap<object, number>();
function Item(props: { name: string }) {
  const [identity] = state({});
  const id = () => {
    if (!numbers.has(identity())) numbers.set(identity(), ++serial);
    return numbers.get(identity());
  };
  return (
    <li>
      {props.name}:{id()}
    </li>
  );
}

describe('conditional siblings of the same type', () => {
  let container: HTMLElement;
  let cleanup: () => void;

  beforeEach(() => {
    serial = 0;
    numbers = new WeakMap();
    ({ container, cleanup } = createTestContainer());
    document.body.appendChild(container);
  });

  afterEach(() => {
    cleanup();
    container.remove();
  });

  function mount(view: (on: boolean) => unknown, initial = false) {
    let on!: ReturnType<typeof state<boolean>>;
    createIsland({
      root: container,
      component: () => {
        on = state(initial);
        return view(on()) as never;
      },
    });
    flushScheduler();
    return (value: boolean) => {
      on.set(value);
      flushScheduler();
    };
  }

  const input = (id: string) =>
    container.querySelector<HTMLInputElement>(`#${id}`)!;
  const texts = () =>
    Array.from(container.querySelectorAll('li'), (li) => li.textContent);

  it.each([
    ['ternary', (on: boolean) => (on ? <input id="a" /> : null)],
    ['&&', (on: boolean) => on && <input id="a" />],
  ])(
    'should keep typed text, focus and selection with a %s sibling before',
    (_name, conditional) => {
      const set = mount((on) => (
        <form>
          {conditional(on)}
          <input id="b" />
        </form>
      ));
      const b = input('b');
      b.value = 'typed';
      b.focus();
      b.setSelectionRange(1, 3);

      for (const value of [true, false, true]) {
        set(value);
        expect(input('b')).toBe(b);
        expect(b.value).toBe('typed');
        expect(document.activeElement).toBe(b);
        expect([b.selectionStart, b.selectionEnd]).toEqual([1, 3]);
        if (value) expect(input('a').value).toBe('');
      }
    }
  );

  it('should keep component state when a conditional component comes first', () => {
    const set = mount((on) => (
      <ul>
        {on ? <Item name="new" /> : null}
        <Item name="old" />
      </ul>
    ));
    expect(texts()).toEqual(['old:1']);
    set(true);
    expect(texts()).toEqual(['new:2', 'old:1']);
    set(false);
    expect(texts()).toEqual(['old:1']);
  });

  it('should keep component state in a fragment, between and after siblings', () => {
    const set = mount((on) => (
      <ul>
        <>
          <Item name="first" />
          {on ? <Item name="between" /> : null}
          <Item name="last" />
          {on ? <Item name="after" /> : null}
        </>
      </ul>
    ));
    set(true);
    expect(texts()).toEqual(['first:1', 'between:3', 'last:2', 'after:4']);
    set(false);
    expect(texts()).toEqual(['first:1', 'last:2']);
  });

  it('should keep component state after a conditional element of another type', () => {
    const set = mount((on) => (
      <ul>
        {on ? <li>x</li> : null}
        <Item name="old" />
      </ul>
    ));
    set(true);
    expect(texts()).toEqual(['x', 'old:1']);
  });

  it('should not give a departing input to one appearing in another place', () => {
    const set = mount((on) => (
      <form>
        {on ? <input id="a" /> : null}
        {on ? null : <input id="b" />}
      </form>
    ));
    const b = input('b');
    b.value = 'typed';
    set(true);
    expect(input('a')).not.toBe(b);
    expect(input('a').value).toBe('');
  });

  it('should not give an input replaced by another element to a new sibling', () => {
    const set = mount((on) => (
      <form>
        {on ? <input id="a" /> : null}
        {on ? <span /> : <input id="b" />}
      </form>
    ));
    const b = input('b');
    set(true);
    expect(input('a')).not.toBe(b);
  });

  it('should keep a sibling of mapped items when the list grows', () => {
    // The missing-key warning is expected: these lists have no keys.
    allowFrameworkWarnings('Missing keys on dynamic lists');
    const set = mount((on) => (
      <ul>
        {(on ? ['x', 'y'] : ['x']).map((name) => (
          <Item name={name} />
        ))}
        <Item name="last" />
      </ul>
    ));
    expect(texts()).toEqual(['x:1', 'last:2']);
    set(true);
    expect(texts()).toEqual(['x:1', 'y:3', 'last:2']);
    set(false);
    expect(texts()).toEqual(['x:1', 'last:2']);
  });

  it('should keep the places of children passed through a component', () => {
    function Box(props: { children?: unknown }) {
      return (
        <ul>
          {props.children}
          <Item name="footer" />
        </ul>
      );
    }
    const set = mount((on) => (
      <Box>
        {on ? <Item name="new" /> : null}
        <Item name="old" />
      </Box>
    ));
    expect(texts()).toEqual(['old:1', 'footer:2']);
    set(true);
    expect(texts()).toEqual(['new:3', 'old:1', 'footer:2']);
  });

  it('should keep a text node beside conditional text', () => {
    const set = mount((on) => <p>{on ? 'x' : null} text</p>);
    const p = container.querySelector('p')!;
    const text = p.firstChild;
    set(true);
    expect(p.textContent).toBe('x text');
    expect(p.lastChild).toBe(text);
    set(false);
    expect(p.childNodes.length).toBe(1);
    expect(p.firstChild).toBe(text);
  });

  it('should reuse an element when a component returns a differently shaped tree', () => {
    const set = mount((on) =>
      on ? (
        <div>
          <h1>title</h1>
          <input id="a" />
        </div>
      ) : (
        <div>
          <input id="a" />
        </div>
      )
    );
    const a = input('a');
    for (const value of [true, false, true]) {
      set(value);
      expect(input('a')).toBe(a);
    }
  });

  it('should match arrays returned from a component by type and order', () => {
    // The missing-key warning is expected: these lists have no keys.
    allowFrameworkWarnings('Missing keys on dynamic lists');
    const set = mount(
      (on) => [on ? <Item name="new" /> : null, <Item name="old" />] as never
    );
    set(true);
    expect(texts()).toEqual(['new:1', 'old:2']);
  });

  it('should keep places after an update that failed', () => {
    function Guard(props: { fail: boolean }) {
      if (props.fail) throw new Error('boom');
      return null;
    }
    let shape!: ReturnType<typeof state<number>>;
    createIsland({
      root: container,
      component: () => {
        shape = state(0);
        // Shapes 1 and 2 move the input out of the only child place.
        return shape() === 0 ? (
          <div>
            <input id="a" />
          </div>
        ) : (
          <div>
            <h1>title</h1>
            <input id="a" />
            <Guard fail={shape() === 1} />
          </div>
        );
      },
    });
    flushScheduler();
    const a = input('a');
    shape.set(1);
    expect(() => flushScheduler()).toThrow('boom');
    shape.set(0);
    flushScheduler();
    shape.set(2);
    flushScheduler();
    expect(input('a')).toBe(a);
  });
});
