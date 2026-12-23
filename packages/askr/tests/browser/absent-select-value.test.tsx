import { afterEach, expect, test } from 'vite-plus/test';
import { userEvent } from 'vite-plus/test/browser';
import { state, type State } from '@askrjs/askr';
import { renderToStringSync } from '@askrjs/askr/ssr';
import { render } from '@askrjs/askr/testing';
import { createRoot } from '../../src/core/dom/root';
import { createTestContainer } from '../../test-utils/render/test-renderer';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

interface Model {
  value: string | string[] | null | undefined;
  options: string[];
}

function mount(
  initial: Model,
  { multiple = false, reactive = false, selectedOption = '' } = {}
) {
  let model!: State<Model>;
  const app = render(() => {
    model = state(initial);
    const { value, options } = model();
    return (
      <form>
        <select
          name="choice"
          required
          multiple={multiple}
          value={reactive ? () => model().value : value}
        >
          {options.map((option) => (
            <option
              key={option}
              value={option}
              selected={option === selectedOption ? true : undefined}
            >
              {option}
            </option>
          ))}
        </select>
        <button type="reset">Reset</button>
      </form>
    );
  });
  cleanups.push(app.cleanup);
  const form = app.container.querySelector('form')!;
  const select = form.querySelector('select')!;
  return {
    form,
    select,
    update(next: Partial<Model>) {
      model.set({ ...model(), ...next });
      app.flush();
    },
    selected: () =>
      Array.from(select.selectedOptions, (option) => option.value),
    /** What submitting the form sends, or `null` when validation blocks it. */
    submit() {
      let sent: FormDataEntryValue[] | null = null;
      form.onsubmit = (event) => {
        event.preventDefault();
        sent = new FormData(form).getAll('choice');
      };
      form.requestSubmit();
      return sent;
    },
  };
}

for (const multiple of [false, true]) {
  for (const reactive of [false, true]) {
    const kind = `${reactive ? 'reactive ' : ''}${multiple ? 'multiple' : 'single'}`;
    const written = (value: string) => (multiple ? [value] : value);

    test(`should not submit a ${kind} option nobody chose`, () => {
      const view = mount({ value: null, options: [] }, { multiple, reactive });
      view.update({ options: ['a', 'b', 'c'] });

      expect(view.selected()).toEqual([]);
      expect(view.submit()).toBeNull();
    });

    test(`should clear a dependent ${kind} select`, () => {
      const view = mount(
        { value: written('b'), options: ['a', 'b'] },
        { multiple, reactive }
      );
      view.update({ value: null, options: ['c', 'd'] });

      expect(view.selected()).toEqual([]);
      expect(view.submit()).toBeNull();
    });

    test(`should keep a ${kind} choice while its option exists`, async () => {
      const view = mount(
        { value: undefined, options: ['a', 'b'] },
        { multiple, reactive }
      );
      await userEvent.selectOptions(view.select, 'b');
      view.update({ options: ['c', 'b', 'a'] });
      expect(view.submit()).toEqual(['b']);
      view.update({ options: ['c', 'd'] });
      expect(view.selected()).toEqual([]);
      expect(view.submit()).toBeNull();
    });
  }
}

test('should clear an option marked selected with a cleared multiple value', () => {
  const view = mount(
    { value: ['b'], options: ['a', 'b'] },
    { multiple: true, selectedOption: 'a' }
  );
  view.update({ value: null });

  expect(view.selected()).toEqual([]);
  expect(view.submit()).toBeNull();
});

test('should forget the choice when the user resets the form', async () => {
  const view = mount({ value: null, options: ['a', 'b'] });
  await userEvent.selectOptions(view.select, 'b');
  await userEvent.click(view.form.querySelector('button')!);
  view.update({ options: ['a', 'b', 'c'] });

  expect(view.selected()).toEqual([]);
});

const Page = () => (
  <form>
    <select name="choice" required value={undefined}>
      <option value="a">A</option>
      <option value="b">B</option>
    </select>
  </form>
);

for (const chosen of ['', 'b']) {
  test(`should hydrate strictly with the choice "${chosen}"`, async () => {
    const { container, cleanup } = createTestContainer();
    cleanups.push(cleanup);
    container.innerHTML = renderToStringSync(Page);
    const select = container.querySelector('select')!;
    if (chosen) await userEvent.selectOptions(select, chosen);

    const root = createRoot(container, {
      hydrate: true,
      hydrateOptions: { strict: true },
    });
    cleanups.push(() => root.dispose());
    root.render(<Page />);

    expect(container.querySelector('select')).toBe(select);
    expect(select.value).toBe(chosen);
  });
}

interface FormOptions {
  options?: string[];
  multiple?: boolean;
  onInput?: boolean;
  onReset?: boolean;
  keyed?: boolean;
}

function mountForm({
  options = ['a', 'b'],
  multiple = false,
  onInput = false,
  onReset = false,
  keyed = true,
}: FormOptions = {}) {
  let model!: State<{ options: string[]; count: number }>;
  const app = render(() => {
    model = state({ options, count: 0 });
    const bump = () => model.set({ ...model(), count: model().count + 1 });
    return (
      <form
        data-count={model().count}
        onInputCapture={onInput ? bump : undefined}
        onReset={onReset ? bump : undefined}
      >
        <select name="choice" required multiple={multiple} value={undefined}>
          {model().options.map((option, index) => (
            <option key={keyed ? option : index} value={option}>
              {option || 'Choose'}
            </option>
          ))}
        </select>
        <button type="reset">Reset</button>
      </form>
    );
  });
  cleanups.push(app.cleanup);
  const form = app.container.querySelector('form')!;
  const select = form.querySelector('select')!;
  return {
    form,
    select,
    button: form.querySelector('button')!,
    update(next: string[] = model().options) {
      model.set({ options: next, count: model().count + 1 });
      app.flush();
    },
    selected: () =>
      Array.from(select.selectedOptions, (option) => option.value),
    submitted: () => new FormData(form).getAll('choice'),
    valid: () => form.checkValidity(),
  };
}

test('should forget a choice on a reset followed by a render in one task', async () => {
  const view = mountForm();
  await userEvent.selectOptions(view.select, 'b');
  view.form.reset();
  view.update();

  expect(view.selected()).toEqual([]);
  expect(view.valid()).toBe(false);
});

test('should forget a choice when the reset handler renders', async () => {
  const view = mountForm({ onReset: true });
  await userEvent.selectOptions(view.select, 'b');
  await userEvent.click(view.button);
  await expect.poll(() => view.form.dataset.count).toBe('1');
  view.update();

  expect(view.selected()).toEqual([]);
});

test('should keep a choice made again after a reset', async () => {
  const view = mountForm({ options: ['a', 'b', 'c'] });
  await userEvent.selectOptions(view.select, 'b');
  await userEvent.click(view.button);
  await userEvent.selectOptions(view.select, 'c');
  view.update();

  expect(view.submitted()).toEqual(['c']);
});

test('should show the placeholder after a reset', async () => {
  const view = mountForm({ options: ['a', '', 'b'] });
  await userEvent.selectOptions(view.select, 'b');
  await userEvent.click(view.button);

  expect(view.selected()).toEqual(['']);
  expect(view.submitted()).toEqual(['']);
});

test('should not submit a required select reset to its leading placeholder', async () => {
  const view = mountForm({ options: ['', 'a', 'b'] });
  await userEvent.selectOptions(view.select, 'b');
  view.update();
  expect(view.valid()).toBe(true);
  await userEvent.click(view.button);

  expect(view.valid()).toBe(false);
  view.update();
  expect(view.selected()).toEqual(['']);
  expect(view.valid()).toBe(false);
});

test('should keep a choice when the form handles input by rendering', async () => {
  const view = mountForm({ onInput: true });
  await userEvent.selectOptions(view.select, 'b');
  await expect.poll(() => view.form.dataset.count).toBe('1');

  expect(view.submitted()).toEqual(['b']);
});

test('should not bring back a chosen option that was removed', async () => {
  const view = mountForm({ options: ['a', 'b', 'c'], multiple: true });
  await userEvent.selectOptions(view.select, ['a', 'b']);
  view.update(['a', 'c']);
  view.update(['a', 'b', 'c']);

  expect(view.submitted()).toEqual(['a']);
});

test('should drop the answer of an unkeyed select reused for other options', async () => {
  const view = mountForm({ options: ['a', 'b'], keyed: false });
  await userEvent.selectOptions(view.select, 'b');
  view.update(['c', 'd']);

  expect(view.selected()).toEqual([]);
  expect(view.valid()).toBe(false);
});

test('should follow a choice inside a shadow root', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(
    host
      .attachShadow({ mode: 'open' })
      .appendChild(document.createElement('div'))
  );
  cleanups.push(() => {
    root.dispose();
    host.remove();
  });
  const view = (revision: number) => (
    <form data-revision={revision}>
      <select value={undefined}>
        <option value="a">A</option>
        <option value="b">B</option>
      </select>
    </form>
  );
  root.render(view(0));
  const form = host.shadowRoot!.querySelector('form')!;
  const select = form.querySelector('select')!;
  await userEvent.selectOptions(select, 'b');
  root.render(view(1));
  expect(select.value).toBe('b');
  form.reset();
  root.render(view(2));
  expect(select.selectedIndex).toBe(-1);
});

for (const how of ['reset', 'render'] as const) {
  test(`should track a choice made before hydration through a ${how}`, async () => {
    const App = (props: { revision: number }) => (
      <form data-revision={props.revision}>
        <select value={undefined}>
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
      </form>
    );
    const { container, cleanup } = createTestContainer();
    cleanups.push(cleanup);
    container.innerHTML = renderToStringSync(() => <App revision={0} />);
    const select = container.querySelector('select')!;
    await userEvent.selectOptions(select, 'b');
    const root = createRoot(container, { hydrate: true });
    cleanups.push(() => root.dispose());
    root.render(<App revision={0} />);
    if (how === 'reset') container.querySelector('form')!.reset();
    root.render(<App revision={1} />);

    expect(select.value).toBe(how === 'reset' ? '' : 'b');
  });
}

test('should not mistake a disabled option group for a choice', () => {
  const Grouped = () => (
    <select value={undefined}>
      <optgroup label="Unavailable" disabled>
        <option value="a">A</option>
      </optgroup>
      <option value="b">B</option>
    </select>
  );
  const { container, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  container.innerHTML = renderToStringSync(Grouped);
  const root = createRoot(container, {
    hydrate: true,
    hydrateOptions: { strict: true },
  });
  cleanups.push(() => root.dispose());
  root.render(<Grouped />);

  expect(container.querySelector('select')!.selectedIndex).toBe(-1);
});

interface Layout {
  disabled: boolean;
  fieldset: boolean;
  multiple: boolean;
  size?: number;
  /** One entry per child: an option, or an option group of them. */
  children: Array<OptionSpec | { disabled: boolean; options: OptionSpec[] }>;
}

interface OptionSpec {
  disabled: boolean;
  selected: boolean;
}

function layouts(count: number): Layout[] {
  let seed = 1;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const option = () => ({ disabled: rand(3) === 0, selected: rand(6) === 0 });
  const list = <T,>(make: () => T) => Array.from({ length: rand(4) }, make);
  const random = () => ({
    disabled: rand(4) === 0,
    fieldset: rand(4) === 0,
    multiple: rand(4) === 0,
    size: rand(5) === 0 ? rand(4) : undefined,
    children: [...list(child), ...list(child)],
  });
  const child = () =>
    rand(3) === 0
      ? { disabled: rand(2) === 0, options: list(option) }
      : option();
  const plain = { fieldset: false, multiple: false, disabled: false };
  const on = { disabled: false, selected: false };
  const off = { disabled: true, selected: false };
  return [
    { ...plain, disabled: true, children: [on, on] },
    { ...plain, fieldset: true, children: [on, on] },
    {
      ...plain,
      children: [
        off,
        { disabled: true, options: [on] },
        { disabled: false, options: [on] },
        on,
      ],
    },
    ...Array.from({ length: count }, random),
  ];
}

function layoutPage(layout: Layout) {
  let next = 0;
  const option = (spec: OptionSpec) => {
    const value = `o${next++}`;
    return (
      <option
        key={value}
        value={value}
        disabled={spec.disabled}
        selected={spec.selected ? true : undefined}
      >
        {value}
      </option>
    );
  };
  return (props: { revision: number }) => {
    next = 0;
    const select = (
      <select
        disabled={layout.disabled}
        multiple={layout.multiple}
        {...{ size: layout.size }}
        value={undefined}
      >
        {layout.children.map((child, index) =>
          'options' in child ? (
            <optgroup key={`g${index}`} label="g" disabled={child.disabled}>
              {child.options.map(option)}
            </optgroup>
          ) : (
            option(child)
          )
        )}
      </select>
    );
    return (
      <form data-revision={props.revision}>
        {layout.fieldset ? <fieldset disabled>{select}</fieldset> : select}
      </form>
    );
  };
}

test('should never count an untouched server select as chosen', () => {
  const { container, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  const chosen: string[] = [];
  for (const layout of layouts(600)) {
    const Page = layoutPage(layout);
    const host = container.appendChild(document.createElement('div'));
    host.innerHTML = renderToStringSync(() => <Page revision={0} />);
    const root = createRoot(host, { hydrate: true });
    root.render(<Page revision={0} />);
    root.render(<Page revision={1} />);
    if (host.querySelector('select')!.selectedIndex !== -1) {
      chosen.push(JSON.stringify(layout));
    }
    root.dispose();
    host.remove();
  }

  expect(chosen.slice(0, 3)).toEqual([]);
});

for (const [how, change] of [
  [
    'deselects everything',
    (select: HTMLSelectElement) => {
      select.selectedIndex = -1;
    },
  ],
  [
    'selects another option',
    (select: HTMLSelectElement) => {
      select.value = 'c';
    },
  ],
] as const) {
  for (const options of [undefined, ['c', 'b', 'a', 'd']]) {
    test(`should not undo a script that ${how}${options ? ' before options change' : ''}`, async () => {
      const view = mountForm({ options: ['a', 'b', 'c'] });
      await userEvent.selectOptions(view.select, 'b');
      change(view.select);
      view.update(options);
      view.update();

      expect(view.selected()).toEqual([]);
      expect(view.valid()).toBe(false);
    });
  }
}

test('should not undo a script that selects one more option', async () => {
  const view = mountForm({ options: ['a', 'b', 'c'], multiple: true });
  await userEvent.selectOptions(view.select, 'a');
  view.select.options[2].selected = true;
  view.update();

  expect(view.selected()).toEqual([]);
});

test('should keep a choice when a new option is marked selected', async () => {
  let model!: State<string[]>;
  const app = render(() => {
    model = state(['a', 'b']);
    return (
      <select value={undefined}>
        {model().map((option) => (
          <option
            key={option}
            value={option}
            selected={option === 'z' ? true : undefined}
          >
            {option}
          </option>
        ))}
      </select>
    );
  });
  cleanups.push(app.cleanup);
  const select = app.container.querySelector('select')!;
  await userEvent.selectOptions(select, 'b');
  model.set(['z', 'b', 'a']);
  app.flush();

  expect(select.value).toBe('b');
});

for (const before of ['omitted', 'written'] as const) {
  test(`should follow a choice after an ${before} value becomes bound`, async () => {
    // A shadow root of its own: no other select has been watched there.
    const host = document.body.appendChild(document.createElement('div'));
    const container = host
      .attachShadow({ mode: 'open' })
      .appendChild(document.createElement('div'));
    const root = createRoot(container);
    cleanups.push(() => {
      root.dispose();
      host.remove();
    });
    const view = (bound: boolean, revision: number) => (
      <form data-revision={revision}>
        <select
          {...(bound
            ? { value: () => undefined }
            : before === 'written'
              ? { value: 'a' }
              : {})}
        >
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
      </form>
    );
    root.render(view(false, 0));
    root.render(view(true, 1));
    const select = container.querySelector('select')!;
    await userEvent.selectOptions(select, 'b');
    root.render(view(true, 2));

    expect(select.value).toBe('b');
  });
}

test('should not count an untouched customizable select as chosen', () => {
  // Not among the typed JSX elements.
  const SelectedContent = 'selectedcontent' as 'span';
  const Page = () => (
    <select value={undefined}>
      <button>
        <SelectedContent />
      </button>
      <option disabled>Pick one</option>
      <optgroup label="g">
        <option value="x">X</option>
      </optgroup>
      <option value="a">A</option>
    </select>
  );
  const { container, cleanup } = createTestContainer();
  cleanups.push(cleanup);
  container.innerHTML = renderToStringSync(Page);
  const root = createRoot(container, { hydrate: true });
  cleanups.push(() => root.dispose());
  root.render(<Page />);
  root.render(<Page />);

  expect(container.querySelector('select')!.selectedIndex).toBe(-1);
});
