import { expectAssignable, expectError, expectType } from 'tsd';
import {
  Fragment as RootFragment,
  createElement,
  createRef,
  type Props,
  type Ref,
  jsx as rootJsx,
  jsxs as rootJsxs,
} from '@askrjs/askr';

const buttonRef = createRef<HTMLButtonElement>();
expectType<Ref<HTMLButtonElement>>(buttonRef);
const inputRef = createRef<HTMLInputElement>();
const videoRef = createRef<HTMLVideoElement>();
import {
  Fragment,
  jsx,
  jsxs,
  type JSX as RuntimeJSX,
  type JSXComponent,
  type JSXElement,
  type JSXElementType,
} from '@askrjs/askr/jsx-runtime';
import {
  jsxDEV,
  type JSX as DevRuntimeJSX,
} from '@askrjs/askr/jsx-dev-runtime';

// The classic fallback for a key written after a spread.
declare const spreadProps: Record<string, unknown>;
expectType<JSXElement>(
  createElement('li', { ...spreadProps, key: 'row' }, 'text')
);
expectType<JSXElement>(createElement(RootFragment, null));

expectAssignable<typeof jsx>(rootJsx);
expectAssignable<typeof jsxs>(rootJsxs);
expectAssignable<symbol>(RootFragment);
expectAssignable<symbol>(Fragment);
expectAssignable<JSXElement>({} as RuntimeJSX.Element);
expectAssignable<JSXElement>({} as DevRuntimeJSX.Element);
expectType<unknown>({} as RuntimeJSX.ElementChildrenAttribute['children']);
expectType<RuntimeJSX.IntrinsicElements['output']>(
  {} as DevRuntimeJSX.IntrinsicElements['output']
);
expectType<RuntimeJSX.IntrinsicElements['rect']>(
  {} as DevRuntimeJSX.IntrinsicElements['rect']
);

const rootProps: Props = {
  id: 'demo',
  children: 'child',
  role: 'button',
};
expectAssignable<Props>(rootProps);

const Badge = ({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: 'neutral' | 'danger';
}) => <span class={tone}>{label}</span>;

const callButton = jsx('button', {
  class: () => 'primary',
  disabled: () => false,
  style: () => ({
    color: 'red',
    zIndex: 1,
    '--gap': '4px',
  }),
  onClick: (event) => {
    expectType<MouseEvent>(event);
  },
  onKeyDown: (event) => {
    expectType<KeyboardEvent>(event);
  },
  onMouseMove: (event) => {
    expectType<MouseEvent>(event);
  },
  onMouseOut: (event) => {
    expectType<MouseEvent>(event);
  },
  onMouseOver: (event) => {
    expectType<MouseEvent>(event);
  },
  onPointerDownCapture: (event) => {
    expectType<PointerEvent>(event);
  },
  ref: (element) => {
    expectType<HTMLButtonElement | null>(element);
  },
  value: 'save',
  children: 'go',
});
expectType<JSXElement>(callButton);
jsx('div', {
  onFocusIn: (event) => expectType<FocusEvent>(event),
  onAnimationEnd: (event) => expectType<AnimationEvent>(event),
  onTransitionEnd: (event) => expectType<TransitionEvent>(event),
  onDragStart: (event) => expectType<DragEvent>(event),
  onCopy: (event) => expectType<ClipboardEvent>(event),
  onGotPointerCapture: (event) => expectType<PointerEvent>(event),
  onAnimationEndCapture: (event) => expectType<AnimationEvent>(event),
});
expectError(jsx('button', { ref: inputRef }));
expectError(<button ref={inputRef} />);
expectAssignable<JSXElement>(<input ref={inputRef} />);
expectAssignable<JSXElement>(
  <input type="range" min={0} max={() => 100} step={0.5} />
);
expectAssignable<JSXElement>(
  <input type="date" min="2026-01-01" max="2026-12-31" step="any" />
);
expectError(jsx('input', { max: true }));
expectAssignable<JSXElement>(<video ref={videoRef} />);
expectError(<video ref={inputRef} />);
expectError(jsx('video', { ref: inputRef }));
jsx('video', { ref: videoRef });

const callInput = jsx('input', {
  autocomplete: 'off',
  maxlength: 120,
  minlength: 3,
  name: 'firstName',
  placeholder: 'Ada',
  readonly: false,
  required: true,
  value: () => 'Ada',
  checked: () => true,
  onInput: (event) => {
    expectType<InputEvent>(event);
  },
  onChange: (event) => {
    expectType<Event>(event);
  },
});
expectType<JSXElement>(callInput);

const callLink = jsx('a', {
  href: '/docs',
  rel: 'noreferrer',
  target: '_blank',
  children: 'Docs',
});
expectType<JSXElement>(callLink);

const callForm = jsx('form', {
  action: '/subscribe',
  method: 'POST',
  noValidate: true,
  children: 'form',
});
expectType<JSXElement>(callForm);

const callLabel = jsx('label', {
  htmlFor: 'email',
  children: 'Email',
});
expectType<JSXElement>(callLabel);

const callSection = jsx('section', {
  class: 'shell',
  role: 'region',
  'data-pane': 'main',
  children: jsx('div', {
    className: () => 'body',
    children: jsx('span', { children: 'Body copy' }),
  }),
});
expectType<JSXElement>(callSection);

const callSelect = jsx('select', {
  name: 'role',
  required: true,
  value: 'viewer',
  children: jsx('option', { value: 'viewer', children: 'Viewer' }),
});
expectType<JSXElement>(callSelect);

const callOrderedList = jsx('ol', {
  start: 2,
  reversed: true,
  type: 'A',
  children: jsx('li', { value: 2, children: 'Second' }),
});
expectType<JSXElement>(callOrderedList);

const callTable = jsxs('table', {
  class: 'grid',
  children: [
    jsx('caption', { children: 'Users' }),
    jsx('thead', {
      children: jsx('tr', {
        children: jsx('th', { scope: 'col', children: 'Name' }),
      }),
    }),
    jsx('tbody', {
      children: jsx('tr', {
        children: jsx('td', {
          colSpan: 2,
          children: 'Ada',
        }),
      }),
    }),
  ],
});
expectType<JSXElement>(callTable);

const callTableHeader = jsx('th', {
  scope: 'col',
  abbr: 'User name',
  children: 'Name',
});
expectType<JSXElement>(callTableHeader);

const callTableCell = jsx('td', {
  colSpan: () => 2,
  rowSpan: 1,
  headers: 'user-name',
  children: 'Ada',
});
expectType<JSXElement>(callTableCell);

const callOutput = jsx('output', {
  htmlFor: 'price quantity',
  name: 'total',
  form: 'cart',
  children: '60',
});
expectType<JSXElement>(callOutput);

const callSemanticText = jsx('em', {
  children: jsx('strong', {
    children: jsx('small', { children: 'important' }),
  }),
});
expectType<JSXElement>(callSemanticText);

const callFigure = jsx('figure', {
  children: [
    jsx('figcaption', { children: 'Snippet' }),
    jsx('pre', {
      children: jsx('code', { children: 'const total = 60;' }),
    }),
  ],
});
expectType<JSXElement>(callFigure);

const callSvg = jsx('svg', {
  viewBox: '0 0 24 24',
  width: 24,
  height: 24,
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  xmlns: 'http://www.w3.org/2000/svg',
  children: [
    jsx('title', { children: 'Status icon' }),
    jsx('g', {
      stroke: 'currentColor',
      children: jsx('path', {
        d: 'M4 12h16',
        fillRule: 'evenodd',
        clipRule: 'evenodd',
      }),
    }),
    jsx('circle', {
      cx: 12,
      cy: 12,
      r: 10,
      fill: 'none',
    }),
  ],
});
expectType<JSXElement>(callSvg);

const callSvgRect = jsx('rect', {
  x: 2,
  y: 2,
  width: 20,
  height: 20,
  rx: 4,
  ry: 4,
  strokeWidth: () => 2,
});
expectType<JSXElement>(callSvgRect);

const button = jsx('button', {
  class: 'primary',
  disabled: false,
  style: { color: 'red' },
  onClick: () => {},
  ref: { current: null },
  children: 'go',
});
expectType<JSXElement>(button);

const badge = jsx(Badge, {
  label: 'Alert',
  tone: 'danger',
});
expectType<JSXElement>(badge);
expectAssignable<JSXComponent>(Badge);
expectAssignable<JSXElementType>(Badge);

declare const publicElement: JSXElement;
if (typeof publicElement.type === 'function') {
  expectType<unknown>(publicElement.type(publicElement.props));
  expectType<unknown>(publicElement.type({ children: 'child' }));
}

const fragment = jsxs(Fragment, {
  children: [jsx('span', { children: 'a' }), jsx('span', { children: 'b' })],
});
expectType<JSXElement>(fragment);

const devButton = jsxDEV(
  'button',
  {
    class: 'secondary',
    style: { color: 'blue' },
    children: 'dev',
  },
  'key'
);
expectType<JSXElement>(devButton);

expectAssignable<JSXElement>(<div class="demo">demo</div>);
expectAssignable<JSXElement>(
  <input type="checkbox" indeterminate={() => true} />
);
expectAssignable<JSXElement>(
  <div prop:customState={{ open: true }} attr:data-mode="raw" />
);
expectAssignable<JSXElement>(
  <x-chart prop:series={[1, 2]} attr:theme="dark" />
);
expectAssignable<JSXElement>(jsx('input', { 'prop:defaultValue': 'x' }));
expectAssignable<JSXElement>(<Badge label="Alert" tone="danger" />);
expectAssignable<JSXElement>(
  <main class="page-shell" data-layout="app">
    <header role="banner">
      <h1>Dashboard</h1>
    </header>
    <section aria-label="content">
      <article>
        <p>Welcome</p>
      </article>
    </section>
    <footer>Footer</footer>
  </main>
);
expectAssignable<JSXElement>(
  <button
    class={() => 'demo'}
    disabled={false}
    style={() => ({ color: 'red', zIndex: 1 })}
    onClick={(event) => {
      expectType<MouseEvent>(event);
    }}
    onInput={(event) => {
      expectType<InputEvent>(event);
    }}
    onMouseOver={(event) => {
      expectType<MouseEvent>(event);
    }}
    onPointerDownCapture={(event) => {
      expectType<PointerEvent>(event);
    }}
    ref={(element: HTMLButtonElement | null) => {
      expectType<HTMLButtonElement | null>(element);
    }}
    type="button"
  >
    click
  </button>
);
expectAssignable<JSXElement>(
  <form action="/submit" method="POST" noValidate>
    <input
      autocomplete="off"
      maxLength={254}
      minLength={3}
      name="email"
      placeholder="you@example.com"
      readOnly={false}
      required
      type="email"
    />
    <textarea maxlength={4000} minlength={10} readOnly={false} rows={6} />
    <button type="submit">Submit</button>
  </form>
);
expectAssignable<JSXElement>(
  <table class="people-table">
    <caption>People</caption>
    <thead>
      <tr>
        <th scope="col" abbr="User name">
          Name
        </th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td colSpan={2} rowSpan={1} headers="user-name">
          Ada
        </td>
      </tr>
    </tbody>
  </table>
);
expectAssignable<JSXElement>(
  <output htmlFor="price quantity" name="total" form="cart">
    60
  </output>
);
expectAssignable<JSXElement>(
  <blockquote>
    <p>
      This is <em>important</em> and <strong>intentional</strong>.
    </p>
  </blockquote>
);
expectAssignable<JSXElement>(
  <figure>
    <figcaption>Snippet</figcaption>
    <pre>
      <code>const total = 60;</code>
    </pre>
  </figure>
);
expectAssignable<JSXElement>(
  <svg
    viewBox="0 0 24 24"
    width={24}
    height={24}
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    xmlns="http://www.w3.org/2000/svg"
  >
    <title>Status icon</title>
    <g stroke="currentColor">
      <path d="M4 12h16" fillRule="evenodd" clipRule="evenodd" />
      <circle cx={12} cy={12} r={10} fill="none" />
      <rect x={2} y={2} width={20} height={20} rx={4} ry={4} />
    </g>
  </svg>
);
expectAssignable<JSXElement>(
  <ol start={2} reversed type="A">
    <li value={2}>Second</li>
  </ol>
);
expectAssignable<JSXElement>(
  <a href="/docs" rel="noreferrer" target="_blank">
    docs
  </a>
);
expectAssignable<JSXElement>(
  <>
    <span>a</span>
    <span>b</span>
  </>
);

// null clears an injected handler through mergeProps, so handlers accept it.
expectAssignable<JSXElement>(<button onClick={null} onKeyDown={null} />);
expectError(jsx('button', { onClick: 'nope' }));
expectError(jsx('button', { onMouseOver: 'nope' }));
expectError(jsx('button', { href: '/docs' }));
expectError(jsx('button', { disabled: 'yes' }));
expectError(jsx('button', { ref: 123 }));
expectError(jsx('a', { href: 123 }));
expectError(jsx('div', { style: ['red'] }));
expectError(jsx('div', { href: '/docs' }));
expectError(jsx('section', { disabled: true }));
expectError(jsx('span', { checked: true }));
expectError(jsx('article', { src: '/hero.png' }));
expectError(jsx('ul', { href: '/docs' }));
expectError(jsx('table', { disabled: true }));
expectError(jsx('caption', { src: '/hero.png' }));
expectError(jsx('td', { method: 'POST' }));
expectError(jsx('td', { colSpan: '2' }));
expectError(jsx('td', { scope: 'col' }));
expectError(jsx('th', { checked: true }));
expectError(jsx('th', { scope: 'column' }));
expectError(jsx('th', { abbr: 123 }));
expectError(jsx('output', { htmlFor: 5 }));
expectError(jsx('output', { href: '/docs' }));
expectError(jsx('output', { form: true }));
expectError(jsx('ol', { start: 'first' }));
expectError(jsx('li', { value: '2' }));
expectError(jsx('p', { method: 'POST' }));
expectError(jsx('div', { rowSpan: 2 }));
expectError(jsx('em', { disabled: true }));
expectError(jsx('code', { src: '/snippet.txt' }));
expectError(jsx('pre', { checked: true }));
expectError(jsx('small', { href: '/docs' }));
expectError(jsx('figure', { htmlFor: 'email' }));
expectError(jsx('svg', { href: '/docs' }));
expectError(jsx('svg', { strokeWidth: true }));
expectError(jsx('circle', { cx: true }));
expectError(jsx('path', { d: 5 }));
expectError(jsx('rect', { width: false }));
expectError(jsx('g', { checked: true }));
expectError(jsx('form', { method: 123 }));
expectError(jsx('input', { value: () => ({ bad: true }) }));
expectError(jsx('input', { checked: 'yes' }));
expectError(jsx('input', { indeterminate: 'yes' }));
expectError(jsx('div', { 'attr:data-mode': { raw: true } }));
expectError(jsx('input', { maxlength: '120' }));
expectError(jsx('input', { readonly: 'true' }));
expectError(jsx('input', { required: 'true' }));
expectError(jsx('textarea', { minlength: '10' }));
expectError(jsx('textarea', { readonly: 'true' }));
jsx('img', { draggable: false, spellCheck: false, contentEditable: true });
jsx('div', { style: { width: 10, opacity: 0.5 } });
jsx('textarea', { writingSuggestions: false });
jsx('path', {
  strokeDasharray: '4 2',
  strokeOpacity: 0.5,
  markerEnd: 'url(#m)',
});
expectError(jsx('path', { strokeDasharray: true }));
expectError(jsx('div', { draggable: 1 }));
expectError(jsx('label', { htmlFor: 5 }));
expectError(jsx(Badge, { label: 42 }));

// `key` identifies an element among its siblings for every element type,
// including function components whose props do not declare it.
function KeyedRow(props: { id: number }) {
  return <li>{props.id}</li>;
}
expectType<RuntimeJSX.Element>(<KeyedRow key={1} id={1} />);
expectType<RuntimeJSX.Element>(<KeyedRow key="one" id={1} />);
expectError(<KeyedRow key={null} id={1} />);
expectError(<div key={null} />);
expectError(<div key={Symbol('internal')} />);
expectError(<KeyedRow key={{}} id={1} />);
expectError(<KeyedRow key={1} />);
expectAssignable<RuntimeJSX.IntrinsicAttributes>({ key: 1 });
expectAssignable<DevRuntimeJSX.IntrinsicAttributes>({ key: 'one' });
expectError(jsx('div', { key: Symbol('internal') }));

const internalFrameProps: Props = { key: Symbol('internal') };
expectAssignable<Props>(internalFrameProps);

// MathML elements are intrinsic; their refs are MathMLElement.
const mathRef = createRef<MathMLElement>();
expectType<RuntimeJSX.Element>(
  <math ref={mathRef}>
    <mi>x</mi>
    <mtext>text</mtext>
  </math>
);

// A reactive prop is a value or a function returning one; a nested plain
// function is not unwrapped by the renderer, so it is rejected.
expectError(<p title={() => () => 'plain'} />);

// MathML tags missing from lib.dom are still intrinsic.
expectType<RuntimeJSX.Element>(
  <math>
    <mi>
      <mglyph />
    </mi>
    <menclose />
    <none />
    <mlabeledtr />
  </math>
);

// Submit inputs share the button form overrides.
expectType<RuntimeJSX.Element>(
  <input type="submit" formAction="/save" formNoValidate />
);

// Raw HTML is available on every intrinsic element.
expectType<RuntimeJSX.Element>(
  <option dangerouslySetInnerHTML={{ __html: 'A&nbsp;B' }} />
);
expectType<RuntimeJSX.Element>(<p dangerouslySetInnerHTML={{ __html: '' }} />);
expectError(<p dangerouslySetInnerHTML="<b>raw</b>" />);

// A submit button can override its form's submission.
expectType<RuntimeJSX.Element>(
  <button
    type="submit"
    formAction="/save"
    formMethod="post"
    formEncType="multipart/form-data"
    formNoValidate
    formTarget="_blank"
  />
);
