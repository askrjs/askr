import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { state, type State } from '../../../src';
import { render } from '../../../src/testing';
import { createRoot } from '../../../src/core/dom/root';
import { renderToStringSync } from '../../../src/ssr';

/**
 * A select whose `value` prop is `null` or `undefined` has nothing selected
 * until the user chooses. Their choice then stays while its option exists.
 */
describe('select with an absent value', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  interface Model {
    value: string | string[] | null | undefined;
    options: string[];
    revision: number;
  }

  type Mode = 'static' | 'spread' | 'reactive';

  function mount(
    initial: Partial<Model>,
    {
      mode = 'static' as Mode,
      multiple = false,
      keyed = true,
      selectedOption = '',
      placeholder = false,
    } = {}
  ) {
    let model!: State<Model>;
    const app = render(() => {
      model = state<Model>({
        value: null,
        options: ['a', 'b'],
        revision: 0,
        ...initial,
      });
      const { value, options, revision } = model();
      const props =
        mode === 'reactive'
          ? { value: () => model().value }
          : mode === 'spread'
            ? { value }
            : null;
      const children = (
        <>
          {placeholder ? <option value="">Choose</option> : null}
          {options.map((option, index) => (
            <option
              key={keyed ? option : index}
              value={option}
              selected={option === selectedOption ? true : undefined}
            >
              {option}
            </option>
          ))}
        </>
      );
      return (
        <form data-revision={revision}>
          {props ? (
            <select name="choice" required multiple={multiple} {...props}>
              {children}
            </select>
          ) : (
            <select name="choice" required multiple={multiple} value={value}>
              {children}
            </select>
          )}
        </form>
      );
    });
    cleanups.push(app.cleanup);
    const form = app.container.querySelector('form')!;
    const select = form.querySelector('select')!;
    const update = (next: Partial<Model>) => {
      model.set({ ...model(), ...next });
      app.flush();
    };
    return {
      form,
      select,
      update,
      rerender: () => update({ revision: model().revision + 1 }),
      selected: () =>
        Array.from(select.options)
          .filter((option) => option.selected)
          .map((option) => option.value),
      submitted: () => new FormData(form).getAll('choice'),
      choose(...values: string[]) {
        for (const option of select.options) {
          option.selected = values.includes(option.value);
        }
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      },
    };
  }

  for (const mode of ['static', 'spread', 'reactive'] as const) {
    for (const multiple of [false, true]) {
      const kind = `${mode} ${multiple ? 'multiple' : 'single'}`;
      const written = (value: string) => (multiple ? [value] : value);

      for (const absent of [null, undefined]) {
        it(`should select nothing in late options (${kind}, ${absent})`, () => {
          const view = mount(
            { value: absent, options: [] },
            { mode, multiple }
          );
          view.update({ options: ['a', 'b', 'c'] });

          expect(view.selected()).toEqual([]);
          expect(view.submitted()).toEqual([]);
          expect(view.form.checkValidity()).toBe(false);
          view.rerender();
          expect(view.selected()).toEqual([]);
        });
      }

      for (const keyed of [true, false]) {
        it(`should clear a written value whose options are replaced (${kind}, keyed=${keyed})`, () => {
          const view = mount(
            { value: written('b') },
            { mode, multiple, keyed }
          );
          view.update({ value: null, options: ['c', 'd'] });

          expect(view.selected()).toEqual([]);
          expect(view.form.checkValidity()).toBe(false);
        });
      }

      it(`should keep the user's choice while its option exists (${kind})`, () => {
        const view = mount({}, { mode, multiple });
        view.choose('b');
        view.rerender();
        expect(view.submitted()).toEqual(['b']);
        view.update({ options: ['c', 'b', 'a'] });
        expect(view.submitted()).toEqual(['b']);
        view.update({ options: ['c', 'd'] });
        expect(view.selected()).toEqual([]);
        view.update({ options: ['b', 'd'] });
        expect(view.selected()).toEqual([]);
      });

      it(`should not undo a script's selection (${kind})`, () => {
        const view = mount({ options: ['a', 'b', 'c'] }, { mode, multiple });
        view.choose('b');
        view.select.selectedIndex = -1;
        view.rerender();
        expect(view.selected()).toEqual([]);
        view.choose('b');
        view.select.value = 'c';
        view.update({ options: ['c', 'b', 'a'] });
        expect(view.selected()).toEqual([]);
      });

      it(`should forget the choice once a value is written (${kind})`, () => {
        const view = mount({}, { mode, multiple });
        view.choose('b');
        view.update({ value: written('a') });
        view.update({ value: null });
        expect(view.selected()).toEqual([]);
      });

      it(`should forget the choice when the form resets (${kind})`, () => {
        const view = mount({}, { mode, multiple });
        view.choose('b');
        view.form.reset();
        view.rerender();
        expect(view.selected()).toEqual([]);
      });

      it(`should keep a choice whose reset is cancelled (${kind})`, () => {
        const view = mount({}, { mode, multiple });
        view.choose('b');
        view.form.addEventListener('reset', (event) => event.preventDefault());
        view.form.reset();
        view.rerender();
        view.form.reset();
        view.rerender();
        expect(view.selected()).toEqual(['b']);
      });

      it(`should keep a choice made after a reset (${kind})`, () => {
        const view = mount({ options: ['a', 'b', 'c'] }, { mode, multiple });
        view.choose('b');
        view.form.reset();
        view.choose('c');
        view.rerender();
        expect(view.selected()).toEqual(['c']);
      });
    }
  }

  for (const bound of [false, true]) {
    for (const multiple of [false, true]) {
      const kind = `${bound ? 'bound' : 'static'}, ${multiple ? 'multiple' : 'single'}`;

      it(`should keep a choice when an option component changes selected (${kind})`, () => {
        let marked!: State<boolean>;
        function Option({ value }: { value: string }) {
          const own = state(false);
          if (value === 'b') marked = own;
          return (
            <option value={value} selected={bound ? () => own() : own()}>
              {value}
            </option>
          );
        }
        const app = render(() => (
          <select multiple={multiple} value={undefined}>
            <Option value="a" />
            <Option value="b" />
          </select>
        ));
        cleanups.push(app.cleanup);
        const select = app.container.querySelector('select')!;
        const selected = () =>
          Array.from(select.options)
            .filter((option) => option.selected)
            .map((option) => option.value);
        select.options[1].selected = true;
        select.dispatchEvent(new Event('change', { bubbles: true }));

        for (const next of [true, false]) {
          marked.set(next);
          app.flush();
          expect(selected()).toEqual(['b']);
        }
      });
    }
  }

  it('should clear an option marked selected when a multiple value is cleared', () => {
    const view = mount(
      { value: ['b'] },
      { multiple: true, selectedOption: 'a' }
    );
    view.update({ value: null });
    expect(view.selected()).toEqual([]);
    view.rerender();
    expect(view.selected()).toEqual([]);
  });

  it('should select a placeholder option until the user chooses', () => {
    const view = mount({ options: [] }, { placeholder: true });
    view.update({ options: ['a', 'b'] });
    expect(view.selected()).toEqual(['']);
    view.choose('b');
    view.update({ options: ['a'] });
    expect(view.selected()).toEqual(['']);
  });

  it('should keep the remaining choices of a multiple select', () => {
    const view = mount({ options: ['a', 'b', 'c'] }, { multiple: true });
    view.choose('a', 'c');
    view.update({ options: ['c', 'b'] });
    expect(view.selected()).toEqual(['c']);
  });

  it('should show the placeholder, not an option, after a reset', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    root.render(
      <form>
        <select name="choice" required value={undefined}>
          <option value="a">A</option>
          <option value="">Choose</option>
          <option value="b">B</option>
        </select>
      </form>
    );
    const form = container.querySelector('form')!;
    const select = form.querySelector('select')!;
    select.value = 'b';
    select.dispatchEvent(new Event('input', { bubbles: true }));
    form.reset();

    expect(select.value).toBe('');
    expect(new FormData(form).getAll('choice')).toEqual(['']);
    root.dispose();
    container.remove();
  });

  it('should keep a choice when the form handles input by rendering', () => {
    let count!: State<number>;
    const app = render(() => {
      count = state(0);
      return (
        <form
          data-count={count()}
          onInputCapture={() => count.set(count() + 1)}
        >
          <select value={undefined}>
            <option value="a">A</option>
            <option value="b">B</option>
          </select>
        </form>
      );
    });
    cleanups.push(app.cleanup);
    const select = app.container.querySelector('select')!;
    app.container
      .querySelector('form')!
      .addEventListener('input', () => app.flush(), true);
    select.value = 'b';
    select.dispatchEvent(new Event('input', { bubbles: true }));
    app.flush();

    expect(count()).toBe(1);
    expect(select.value).toBe('b');
  });

  it('should not bring back a chosen option that was removed', () => {
    const view = mount({ options: ['a', 'b', 'c'] }, { multiple: true });
    view.choose('a', 'b');
    view.update({ options: ['a', 'c'] });
    view.update({ options: ['a', 'b', 'c'] });
    expect(view.selected()).toEqual(['a']);
  });

  it('should keep the chosen one of two options with the same value', () => {
    const view = mount({ options: ['a', 'b'] }, { keyed: false });
    view.update({ options: ['a', 'a'] });
    view.select.selectedIndex = 1;
    view.select.dispatchEvent(new Event('input', { bubbles: true }));
    view.rerender();
    expect(view.select.selectedIndex).toBe(1);
  });

  it('should follow a chosen value to its new option in an unkeyed list', () => {
    const view = mount({ options: ['a', 'b'] }, { keyed: false });
    view.choose('b');
    view.update({ options: ['b', 'c'] });
    expect(view.selected()).toEqual(['b']);
    expect(view.select.selectedIndex).toBe(0);
    view.update({ options: ['c', 'd'] });
    expect(view.selected()).toEqual([]);
  });

  it('should not mistake a disabled option group for a choice', () => {
    const Grouped = () => (
      <select value={undefined}>
        <optgroup label="Unavailable" disabled>
          <option value="a">A</option>
        </optgroup>
        <option value="b">B</option>
        <option value="c" disabled>
          C
        </option>
      </select>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToStringSync(Grouped);
    const root = createRoot(container, {
      hydrate: true,
      hydrateOptions: { strict: true },
    });
    root.render(<Grouped />);

    expect(container.querySelector('select')!.selectedIndex).toBe(-1);
    root.dispose();
  });

  for (const [how, chosen] of [
    ['reset', ''],
    ['removal', 'b'],
  ] as const) {
    it(`should track a choice made before hydration through a ${how}`, () => {
      const App = (props: { revision: number }) => (
        <form data-revision={props.revision}>
          <select value={undefined}>
            <option value="a">A</option>
            <option value="b">B</option>
          </select>
        </form>
      );
      const container = document.createElement('div');
      container.innerHTML = renderToStringSync(() => <App revision={0} />);
      const select = container.querySelector('select')!;
      select.value = 'b';
      document.body.append(container);
      const root = createRoot(container, { hydrate: true });
      root.render(<App revision={0} />);
      if (how === 'reset') container.querySelector('form')!.reset();
      root.render(<App revision={1} />);

      expect(select.value).toBe(chosen);
      root.dispose();
      container.remove();
    });
  }

  it('should drop a hydration choice the markup cannot be parsed for', () => {
    const App = () => (
      <select value={undefined}>
        <option value="a">A</option>
        <option value="b">B</option>
      </select>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToStringSync(App);
    const select = container.querySelector('select')!;
    select.value = 'b';
    // A Trusted Types policy rejects strings here.
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString() {
          throw new TypeError('This document requires TrustedHTML');
        }
      }
    );
    const root = createRoot(container, { hydrate: true });
    root.render(<App />);

    expect(select.selectedIndex).toBe(-1);
    root.dispose();
    vi.unstubAllGlobals();
  });

  const Page = () => (
    <select value={undefined}>
      <option value="a">A</option>
      <option value="b">B</option>
    </select>
  );

  for (const chosen of ['', 'b']) {
    it(`should hydrate strictly and keep the choice "${chosen}"`, () => {
      const container = document.createElement('div');
      container.innerHTML = renderToStringSync(Page);
      const select = container.querySelector('select')!;
      if (chosen) select.value = chosen;

      const root = createRoot(container, {
        hydrate: true,
        hydrateOptions: { strict: true },
      });
      root.render(<Page />);

      expect(container.querySelector('select')).toBe(select);
      expect(select.value).toBe(chosen);
      root.dispose();
    });
  }

  it('should restore the choice after a discarded value write', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const view = (value: string | null, mode: string) => [
      <select key="select" value={value}>
        <option value="a">A</option>
        <option value="b">B</option>
      </select>,
      <span key="span" data-mode={mode} />,
    ];
    root.render(view(null, 'old'));
    const select = container.querySelector('select')!;
    select.value = 'b';
    select.dispatchEvent(new Event('change'));
    const span = container.querySelector('span')!;
    const set = span.setAttribute.bind(span);
    span.setAttribute = (name, next) => {
      if (next === 'reject') throw new Error('write failed');
      set(name, next);
    };

    expect(() => root.render(view('a', 'reject'))).toThrow('write failed');
    expect(select.value).toBe('b');
    root.render(view(null, 'new'));
    expect(select.value).toBe('b');
    root.dispose();
  });
});
