import { afterEach, describe, expect, it } from 'vite-plus/test';
import { state, type State } from '../../../src';
import { render } from '../../../src/testing';
import { createRoot } from '../../../src/core/dom/root';

/**
 * A `value` or `checked` prop of an input or textarea that is `null` or
 * `undefined` was never written, so later renders must leave the control's live
 * state alone.
 */
describe('absent form control values', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function mount<T>(initial: T, view: (current: T, read: () => T) => unknown) {
    let current!: State<T>;
    let revision!: State<number>;
    const app = render(() => {
      current = state<T>(initial);
      revision = state(0);
      return (
        <form data-revision={revision()}>
          {view(current(), current) as never}
        </form>
      );
    });
    cleanups.push(app.cleanup);
    return {
      form: app.container.querySelector('form')!,
      set(value: T) {
        current.set(() => value);
        app.flush();
      },
      rerender() {
        revision.set(revision() + 1);
        app.flush();
      },
    };
  }

  for (const absent of [undefined, null]) {
    for (const reactive of [false, true]) {
      const kind = `${reactive ? 'reactive ' : ''}${absent}`;

      it(`should keep edits to controls whose values are ${kind}`, () => {
        const value = (reactive ? () => absent : absent) as never;
        const view = mount(null, () => (
          <>
            <input name="text" value={value} />
            <textarea name="area" value={value} />
            <input name="box" type="checkbox" value={value} checked={value} />
            <input name="radio" type="radio" value={value} checked={value} />
          </>
        ));
        const [text, area, box, radio] = Array.from(view.form.elements) as [
          HTMLInputElement,
          HTMLTextAreaElement,
          HTMLInputElement,
          HTMLInputElement,
        ];

        // Mounting writes nothing.
        expect(box.value).toBe('on');
        expect(radio.value).toBe('on');
        for (const control of [text, box, radio]) {
          expect(control.hasAttribute('value')).toBe(false);
        }

        text.value = 'typed';
        area.value = 'written';
        box.checked = true;
        radio.checked = true;
        view.rerender();
        view.rerender();

        expect(Array.from(new FormData(view.form))).toEqual([
          ['text', 'typed'],
          ['area', 'written'],
          ['box', 'on'],
          ['radio', 'on'],
        ]);
      });
    }
  }

  it('should keep edits when a value moves between null and undefined', () => {
    const view = mount<null | undefined>(undefined, (value) => (
      <input value={value as never} />
    ));
    const input = view.form.querySelector('input')!;
    input.value = 'typed';
    view.set(null);
    view.set(undefined);
    expect(input.value).toBe('typed');
  });

  it('should keep edits when an undefined value prop is removed or added', () => {
    const view = mount(true, (present) => (
      <input
        type="text"
        {...(present ? { value: undefined, checked: undefined } : {})}
      />
    ));
    const input = view.form.querySelector('input')!;
    input.value = 'typed';
    view.set(false);
    expect(input.value).toBe('typed');
    view.set(true);
    expect(input.value).toBe('typed');
  });

  for (const reactive of [false, true]) {
    const kind = reactive ? 'reactive' : 'static';

    it(`should remove the ${kind} value it wrote once it is undefined`, () => {
      const view = mount<string | undefined>('saved', (value, read) => {
        const prop = (reactive ? read : value) as never;
        return (
          <>
            <input name="text" value={prop} />
            <textarea name="area" value={prop} />
            <input name="box" type="checkbox" value={prop} checked />
            <input name="radio" type="radio" value={prop} checked />
          </>
        );
      });
      const [text, area, box, radio] = Array.from(view.form.elements) as [
        HTMLInputElement,
        HTMLTextAreaElement,
        HTMLInputElement,
        HTMLInputElement,
      ];

      view.set(undefined);
      expect([text.value, area.value]).toEqual(['', '']);
      expect([box.value, radio.value]).toEqual(['on', 'on']);
      for (const control of [text, box, radio]) {
        expect(control.hasAttribute('value')).toBe(false);
      }

      text.value = 'typed';
      area.value = 'written';
      view.rerender();
      expect([text.value, area.value]).toEqual(['typed', 'written']);

      view.set('saved');
      expect([text.value, area.value, box.value]).toEqual([
        'saved',
        'saved',
        'saved',
      ]);
    });

    it(`should uncheck a ${kind} checked control once it is undefined`, () => {
      const view = mount<boolean | undefined>(true, (value, read) => (
        <input type="checkbox" checked={(reactive ? read : value) as never} />
      ));
      const box = view.form.querySelector('input')!;
      view.set(undefined);
      expect(box.checked).toBe(false);
      box.checked = true;
      view.rerender();
      expect(box.checked).toBe(true);
    });
  }

  it('should keep typed text while value stays false', () => {
    const view = mount(null, () => <input value={false as never} />);
    const input = view.form.querySelector('input')!;
    input.value = 'typed';
    view.rerender();
    expect(input.value).toBe('typed');
  });

  it('should restore default button labels when their value is removed', () => {
    const view = mount<string | undefined>('Go', (value) => (
      <>
        <input type="submit" value={value} />
        <input type="button" value={value} />
      </>
    ));
    view.set(undefined);
    for (const button of view.form.querySelectorAll('input')) {
      expect(button.hasAttribute('value')).toBe(false);
    }
  });

  it('should keep correcting edits to a controlled value', () => {
    const view = mount(false, (checked) => (
      <>
        <input name="text" value="saved" />
        <input name="box" type="checkbox" checked={checked} />
      </>
    ));
    const [text, box] = Array.from(view.form.elements) as HTMLInputElement[];
    text!.value = 'typed';
    box!.checked = true;
    view.rerender();
    expect(text!.value).toBe('saved');
    expect(box!.checked).toBe(false);
  });

  // Selects are not covered by the rule above.
  for (const absent of [undefined, null]) {
    it(`should clear the selection of a select whose value is ${absent}`, () => {
      const view = mount(null, () => (
        <select value={absent as never}>
          <option value="a">A</option>
          <option value="b" selected={undefined}>
            B
          </option>
        </select>
      ));
      const select = view.form.querySelector('select')!;
      expect(select.selectedIndex).toBe(-1);
      select.value = 'b';
      view.rerender();
      expect(select.selectedIndex).toBe(-1);
      expect(select.getAttribute('value')).toBe('');
    });
  }

  it('should deselect an option whose selected prop stays undefined', () => {
    const view = mount(null, () => (
      <select multiple>
        <option selected={undefined}>a</option>
      </select>
    ));
    const option = view.form.querySelector('option')!;
    option.selected = true;
    view.rerender();
    expect(option.selected).toBe(false);
  });

  it('should restore a valueless checkbox after a discarded value write', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const view = (value: string | undefined, mode: string) => [
      <input key="box" type="checkbox" value={value} />,
      <span key="span" data-mode={mode} />,
    ];
    root.render(view(undefined, 'old'));
    const box = container.querySelector('input')!;
    const span = container.querySelector('span')!;
    const set = span.setAttribute.bind(span);
    span.setAttribute = (name, next) => {
      if (next === 'reject') throw new Error('write failed');
      set(name, next);
    };

    expect(() => root.render(view('yes', 'reject'))).toThrow('write failed');
    expect(box.value).toBe('on');
    expect(box.hasAttribute('value')).toBe(false);
    root.dispose();
  });

  it('should keep pre-hydration edits to controls with undefined values', () => {
    const container = document.createElement('div');
    container.innerHTML = '<input><textarea></textarea><input type="checkbox">';
    const [text, box] = Array.from(container.querySelectorAll('input'));
    const area = container.querySelector('textarea')!;
    text!.value = 'typed';
    area.value = 'written';
    box!.checked = true;

    const root = createRoot(container, { hydrate: true });
    root.render([
      <input key="text" value={undefined} />,
      <textarea key="area" value={undefined} />,
      <input key="box" type="checkbox" value={undefined} checked={undefined} />,
    ]);

    expect([text!.value, area.value]).toEqual(['typed', 'written']);
    expect([box!.checked, box!.value]).toEqual([true, 'on']);
    root.dispose();
  });
});
