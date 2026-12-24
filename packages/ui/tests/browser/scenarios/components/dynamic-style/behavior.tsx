import { cleanupApp, hydrateSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route } from '@askrjs/askr/router';
import { renderToString } from '@askrjs/askr/ssr';
import { CspNonceScope, state } from '@askrjs/askr';
import { VirtualTable } from '../../../../../src/components/virtual-table';
import { VirtualList } from '../../../../../src/components/virtual-list';
import { Slider, SliderThumb } from '../../../../../src/components/slider';
import {
  Progress,
  ProgressIndicator,
} from '../../../../../src/components/progress';
import { mount as mountShadow } from '../../_mount';
import { stylesheetText } from '../../../../style-rules';
import {
  dynamicAttributeSelector,
  removeDynamicStyleRule,
  removeDynamicStyleRuleWhenUnused,
  setDynamicStyleRule,
} from '../../../../../src/components/_internal/dynamic-style';

/**
 * The dynamic style registry is a module, not a component, so each scenario
 * drives it directly in the page and reports what the document holds at each
 * step. The spec asserts on those observations.
 */

function settleMicrotask(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve));
}

function errorMessage(action: () => unknown): string | null {
  try {
    action();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function boundedCacheFull() {
  return {
    run: () => {
      const nonce = 'YWN0aXZlLXJ1bGVzLXRlc3Q=';
      const targets: HTMLElement[] = [];
      const keys: string[] = [];

      try {
        for (let index = 0; index <= 512; index += 1) {
          const key = `active-rule:${index}`;
          const value = String(index);
          const selector = dynamicAttributeSelector('data-active-rule', value);
          const target = document.createElement('div');
          target.setAttribute('data-active-rule', value);
          document.body.appendChild(target);
          targets.push(target);
          keys.push(key);
          setDynamicStyleRule(
            key,
            selector,
            { height: `${index + 1}px` },
            nonce
          );
        }

        return stylesheetText(
          Array.from(
            document.querySelectorAll<HTMLStyleElement>(
              'style[data-askr-dynamic-styles]'
            )
          ).find((style) => style.nonce === nonce)
        );
      } finally {
        for (const target of targets) target.remove();
        for (const key of keys) removeDynamicStyleRule(key);
      }
    },
  };
}

export function refSwapThenUnmount() {
  return {
    run: async () => {
      const key = 'test:dynamic-style-ref-swap';
      const attr = 'data-dynamic-style-test';
      const selector = dynamicAttributeSelector(attr, 'target');
      const target = document.createElement('div');
      target.setAttribute(attr, 'target');
      document.body.appendChild(target);
      const readValue = () =>
        getComputedStyle(target)
          .getPropertyValue('--test-dynamic-value')
          .trim();

      try {
        setDynamicStyleRule(key, selector, { '--test-dynamic-value': '42%' });
        const afterSet = readValue();

        removeDynamicStyleRuleWhenUnused(key, selector);
        await settleMicrotask();
        const afterRefSwap = readValue();

        target.remove();
        removeDynamicStyleRuleWhenUnused(key, selector);
        await settleMicrotask();
        const rulesAfterUnmount = stylesheetText(
          document.querySelector('style[data-askr-dynamic-styles]')
        );

        return { afterSet, afterRefSwap, rulesAfterUnmount };
      } finally {
        target.remove();
        removeDynamicStyleRule(key);
      }
    },
  };
}

export function breakoutInput() {
  return {
    run: () => {
      const invalidAttributeError = errorMessage(() =>
        dynamicAttributeSelector('bad name', 'value')
      );
      const selector = dynamicAttributeSelector(
        'data-test',
        'x"]{} body{color:red'
      );
      const unsafeValueError = errorMessage(() =>
        setDynamicStyleRule('unsafe', selector, {
          '--value': '1; } body { color: red',
        })
      );
      return { invalidAttributeError, selector, unsafeValueError };
    },
  };
}

export function nonceRegistries() {
  return {
    run: () => {
      const first = 'MDEyMzQ1Njc4OWFiY2RlZg';
      const second = 'ZmVkY2JhOTg3NjU0MzIxMA';
      setDynamicStyleRule(
        'nonce:first',
        '.nonce-first',
        { color: 'red' },
        first
      );
      setDynamicStyleRule(
        'nonce:second',
        '.nonce-second',
        { color: 'blue' },
        second
      );

      const styles = Array.from(
        document.querySelectorAll<HTMLStyleElement>(
          'style[data-askr-dynamic-styles]'
        )
      );
      const hasFirst = styles.some((style) => style.nonce === first);
      const hasSecond = styles.some((style) => style.nonce === second);
      const firstRules = stylesheetText(
        styles.find((style) => style.nonce === first)
      );

      removeDynamicStyleRule('nonce:first');
      removeDynamicStyleRule('nonce:second');
      const remaining = Array.from(
        document.querySelectorAll<HTMLStyleElement>(
          'style[data-askr-dynamic-styles]'
        )
      ).filter(
        (style) => style.nonce === first || style.nonce === second
      ).length;

      return { hasFirst, hasSecond, firstRules, remaining };
    },
  };
}

export function inShadowRoot(root: HTMLElement) {
  const host = document.createElement('div');
  root.append(host);
  const target = document.createElement('div');
  host.attachShadow({ mode: 'open' }).append(target);
  const items = Array.from({ length: 200 }, (_, index) => index);
  mountShadow(
    <>
      <VirtualList
        style={{ height: '200px', overflowY: 'auto' }}
        items={items}
        rowHeight={50}
        getKey={(item) => item}
        rowComponent={({ item }) => <span>{item}</span>}
      />
      <Slider defaultValue={25}>
        <SliderThumb aria-label="Volume" />
      </Slider>
      <Progress value={40} aria-label="Loading">
        <ProgressIndicator />
      </Progress>
    </>,
    target
  );
  const shadow = host.shadowRoot!;
  return {
    read: () => {
      const list = shadow.querySelector('[data-slot="virtual-list"]')!;
      const variable = (slot: string, name: string) =>
        getComputedStyle(shadow.querySelector(`[data-slot="${slot}"]`)!)
          .getPropertyValue(name)
          .trim();
      return {
        height: list.scrollHeight,
        row: shadow
          .querySelector('[data-slot="virtual-list-row"]')!
          .getBoundingClientRect().height,
        slider: variable('slider', '--ak-slider-percentage'),
        progress: variable('progress', '--ak-progress-percentage'),
      };
    },
  };
}

function percentage(node: Element) {
  return node.ownerDocument
    .defaultView!.getComputedStyle(node)
    .getPropertyValue('--ak-progress-percentage')
    .trim();
}

function progress(value: number, label: string, style?: string) {
  return (
    <Progress id={label} value={value} aria-label={label} style={style}>
      <ProgressIndicator />
    </Progress>
  );
}

function shadowTarget(parent: Element) {
  const host = document.createElement('div');
  parent.append(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const target = shadow.appendChild(document.createElement('div'));
  return { host, shadow, target };
}

/** Progress bars mounted one at a time, each in its own shadow root. */
export function manyShadowRoots(root: HTMLElement) {
  const bars: ShadowRoot[] = [];
  return {
    mount: (value: number) => {
      const { shadow, target } = shadowTarget(root);
      mountShadow(progress(value, `bar-${value}`), target);
      bars.push(shadow);
    },
    read: () =>
      bars.map((shadow) =>
        percentage(shadow.querySelector('[data-slot="progress"]')!)
      ),
  };
}

/** A progress bar that renders off the document and changes place. */
export function movingProgress(root: HTMLElement) {
  const { host, target } = shadowTarget(root);
  host.remove();
  const frame = document.createElement('iframe');
  root.append(frame);
  let update: (value: number, style?: string) => void = () => {};
  const Bar = () => {
    const props = state({ value: 40, style: 'color: rgb(1, 2, 3)' });
    update = (value, style = props().style) => props.set({ value, style });
    return progress(props().value, 'moving', props().style);
  };
  const container = mountShadow(<Bar />, target);
  const node = () => container.querySelector('[data-slot="progress"]')!;

  return {
    connect: () => root.append(host),
    toFrame: () => frame.contentDocument!.body.append(container),
    toDocument: () => root.append(container),
    update: (value: number, style?: string) => update(value, style),
    read: () => ({
      value: percentage(node()),
      color: node().ownerDocument.defaultView!.getComputedStyle(node()).color,
    }),
  };
}

export function strictPolicy(root: HTMLElement) {
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = "style-src 'nonce-c3RyaWN0'";
  document.head.append(meta);
  const { shadow, target } = shadowTarget(root);
  const items = Array.from({ length: 200 }, (_, index) => index);
  mountShadow(
    <CspNonceScope value="c3RyaWN0">
      <VirtualList
        style={{ height: '200px', overflowY: 'auto' }}
        items={items}
        rowHeight={50}
        getKey={(item) => item}
        rowComponent={({ item }) => <span>{item}</span>}
      />
    </CspNonceScope>,
    target
  );
  return {
    read: () => ({
      height: shadow.querySelector('[data-slot="virtual-list"]')!.scrollHeight,
      row: shadow
        .querySelector('[data-slot="virtual-list-row"]')!
        .getBoundingClientRect().height,
    }),
  };
}

export function tableInShadowRoot(root: HTMLElement) {
  let setWidth: (width: number | undefined) => void = () => {};
  const { shadow, target } = shadowTarget(root);
  const rows = Array.from({ length: 1000 }, (_, index) => index);
  const Rows = () => {
    const width = state<number | undefined>(120);
    setWidth = (next) => width.set(next);
    return (
      <VirtualTable
        aria-label="Rows"
        style={{ height: '200px', overflowY: 'auto' }}
        rows={rows}
        rowHeight={40}
        headerHeight={30}
        getKey={(row) => row}
        columns={[
          {
            id: 'n',
            header: 'N',
            width: width(),
            cellComponent: ({ row }) => <span>{row}</span>,
          },
        ]}
      />
    );
  };
  mountShadow(<Rows />, target);
  const box = (selector: string) =>
    shadow.querySelector(selector)!.getBoundingClientRect();
  return {
    setWidth: (width?: number) => setWidth(width),
    columnWidths: () =>
      [...shadow.querySelectorAll<HTMLElement>('col, th')].map(
        (node) => node.style.width
      ),
    scroll: (top: number) => {
      shadow.querySelector('[data-slot="virtual-table"]')!.scrollTop = top;
    },
    read: () => ({
      content: shadow.querySelector('[data-slot="virtual-table"]')!
        .scrollHeight,
      header: box('th').height,
      row: box('[data-slot="virtual-table-row"]').height,
      column: box('col').width || box('th').width,
      head: getComputedStyle(shadow.querySelector('thead')!).position,
    }),
  };
}

function ServerPage() {
  return (
    <div>
      {progress(40, 'served')}
      <VirtualList
        style={{ height: '100px', overflowY: 'auto' }}
        items={[1, 2, 3, 4, 5, 6, 7, 8]}
        rowHeight={30}
        getKey={(item) => item}
        rowComponent={({ item }) => <span>{item}</span>}
      />
    </div>
  );
}

/** Server markup parsed into a declarative shadow root, then hydrated. */
export function hydratedShadowRoot(root: HTMLElement) {
  const registry = createRouteRegistry(() => {
    route('/', () => <ServerPage />);
  });
  return {
    run: async (verifyMarkup: boolean) => {
      window.history.replaceState({}, '', '/');
      const html = renderToString({ url: '/', registry });
      const wrap = root.appendChild(document.createElement('div'));
      (wrap as unknown as { setHTMLUnsafe(value: string): void }).setHTMLUnsafe(
        `<div><template shadowrootmode="open"><div>${html}</div></template></div>`
      );
      const shadow = wrap.firstElementChild!.shadowRoot!;
      const target = shadow.firstElementChild as HTMLElement;
      try {
        await hydrateSPA({
          root: target,
          registry,
          ...(verifyMarkup ? { hydrate: { verifyMarkup } } : {}),
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        return {
          value: percentage(shadow.querySelector('[data-slot="progress"]')!),
          content: shadow.querySelector('[data-slot="virtual-list"]')!
            .scrollHeight,
        };
      } finally {
        cleanupApp(target);
      }
    },
  };
}
