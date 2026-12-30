import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { createRoot, type Root } from '../../../src/core/dom/root';
import { Signal } from '../../../src/core/reactive/graph';
import { jsx } from '../../../src/index';
import { renderToStringSync } from '../../../src/ssr';
import {
  createTestContainer,
  flushScheduler,
} from '../../../test-utils/render/test-renderer';

describe('fresh DOM creation', () => {
  let container: HTMLElement;
  let cleanup: () => void;
  let root: Root;

  beforeEach(() => {
    ({ container, cleanup } = createTestContainer());
  });

  afterEach(() => {
    root?.dispose();
    cleanup();
  });

  it('should patch a single text child in place and handle empty transitions', () => {
    root = createRoot(container);
    root.render(<p>{''}</p>);
    const p = container.firstElementChild!;
    const text = p.firstChild!;
    expect(text.nodeType).toBe(Node.TEXT_NODE);
    root.render(<p>{0}</p>);
    expect(p.firstChild).toBe(text);
    expect(text.textContent).toBe('0');
    root.render(<p>{false}</p>);
    expect(p.childNodes).toHaveLength(0);
    root.render(<p>{42n}</p>);
    expect(container.firstChild).toBe(p);
    expect(p.textContent).toBe('42');
  });

  it('should retain keyed children when a singleton becomes a list and back', () => {
    root = createRoot(container);
    const field = <input key="kept" />;
    root.render(<section>{field}</section>);
    const input = container.querySelector('input')!;
    input.value = 'typed';
    root.render(<section>{[<input key="new" />, field]}</section>);
    expect(container.querySelectorAll('input')[1]).toBe(input);
    root.render(<section>{field}</section>);
    expect(container.querySelector('input')).toBe(input);
    expect(input.value).toBe('typed');
  });

  it('should consume nested iterables once and reject duplicate keys before rendering siblings', () => {
    root = createRoot(container);
    const Child = vi.fn(() => <i />);
    const iterate = vi.fn(function* () {
      yield <Child key={0} />;
      yield [false, <span key="other" />, <Child key={0} />];
    });
    const list = { [Symbol.iterator]: iterate };
    expect(() => root.render(<div>{list}</div>)).toThrow(/duplicate key/i);
    expect(iterate).toHaveBeenCalledTimes(1);
    expect(Child).not.toHaveBeenCalled();
    expect(container.childNodes).toHaveLength(0);
  });

  it('should flush initial values in order around handlers and live bindings', () => {
    root = createRoot(container);
    const order: string[] = [];
    const title = new Signal('first');
    const click = vi.fn();
    const button = jsx('button', {
      get className() {
        order.push('class');
        return 'item';
      },
      get onClick() {
        order.push('handler');
        return click;
      },
      title: () => {
        order.push('binding');
        return title.read();
      },
      'aria-pressed': false,
      'data-id': '1',
    });
    root.render(button);
    const el = container.querySelector('button')!;
    expect(order).toEqual(['class', 'handler', 'binding']);
    expect(el.className).toBe('item');
    expect(el.getAttribute('aria-pressed')).toBe('false');
    expect(el.dataset.id).toBe('1');
    el.click();
    title.write('next');
    flushScheduler();
    expect(el.title).toBe('next');
    root.render(null);
    el.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('should read a batch before writing to a custom element and never retry a throwing getter', () => {
    const written = vi.fn();
    customElements.define(
      'x-fresh-order',
      class extends HTMLElement {
        static observedAttributes = ['class'];
        attributeChangedCallback() {
          written();
        }
      }
    );
    root = createRoot(container);
    const read = vi.fn(() => {
      throw new Error('prop getter');
    });
    const element = jsx('x-fresh-order', {
      class: 'item',
      get title() {
        return read();
      },
    });
    expect(() => root.render(element)).toThrow('prop getter');
    expect(read).toHaveBeenCalledTimes(1);
    expect(written).not.toHaveBeenCalled();
    root.render(<x-fresh-order class="item" />);
    expect(written).toHaveBeenCalledTimes(1);
  });

  it('should attach a single SVG child in the document of its template', () => {
    root = createRoot(container);
    root.render(
      <template>
        <svg>
          <circle class="point" />
        </svg>
      </template>
    );
    const content = container.querySelector('template')!.content;
    const point = content.querySelector('circle')!;
    expect(point.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(point.getAttribute('class')).toBe('point');
    expect(point.ownerDocument).toBe(content.ownerDocument);
  });

  it('should discard a partially built tree and attach refs only on successful retry', () => {
    root = createRoot(container);
    root.render(<p>kept</p>);
    const previous = container.firstChild;
    const click = vi.fn();
    const ref = vi.fn<(el: HTMLButtonElement | null) => void>();
    const fail = vi.fn(() => {
      throw new Error('failed child');
    });
    const view = (broken: boolean) => (
      <section>
        <button class="a" onClick={click} ref={ref}>
          {broken ? fail : 'ready'}
        </button>
      </section>
    );
    expect(() => root.render(view(true))).toThrow('failed child');
    expect(fail).toHaveBeenCalledTimes(1);
    expect(ref).not.toHaveBeenCalled();
    expect(container.firstChild).toBe(previous);
    root.render(view(false));
    const button = container.querySelector('button')!;
    expect(ref.mock.calls).toEqual([[button]]);
    button.click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('should adopt server nodes and remove unexpected content only on commit', () => {
    const Page = () => (
      <section>
        <i class="item" />
        <span>{0}</span>
      </section>
    );
    container.innerHTML = renderToStringSync(Page);
    const icon = container.querySelector('i')!;
    const text = container.querySelector('span')!.firstChild;
    icon.textContent = 'extra';
    root = createRoot(container, { hydrate: true });
    const pending = root.prepare(<Page />);
    expect(icon.textContent).toBe('extra');
    pending.commit();
    expect(container.querySelector('i')).toBe(icon);
    expect(icon.childNodes).toHaveLength(0);
    expect(container.querySelector('span')!.firstChild).toBe(text);
  });
});
