/** Children of a `<template>` live in its `content`, as a parser puts them. */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';
import { state } from '../../src';
import { cleanupApp, createSPA, hydrateSPA } from '../../src/boot';
import { routeRegistryFromTable } from '../router-test-utils';
import { renderToString } from '../../src/ssr';

let container: HTMLElement;
let set: (items: string[]) => void;
let defined = 0;

customElements.define(
  'template-probe',
  class extends HTMLElement {
    constructor() {
      super();
      defined++;
    }
  }
);

const App = () => {
  const items = state(['a', 'b']);
  set = (next) => items.set(next);
  return (
    <div>
      <template id="rows">
        <template-probe />
        <table>
          <tbody>
            {items().map((item) => (
              <tr key={item}>
                <td>{item}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <template>{items().join()}</template>
      </template>
      <template shadowrootmode="open">
        <p>{items().join()}</p>
      </template>
    </div>
  );
};
const registry = routeRegistryFromTable([{ path: '/', handler: App }]);

const rows = () => container.querySelector<HTMLTemplateElement>('#rows')!;
const cells = () =>
  Array.from(rows().content.querySelectorAll('td'), (td) => td.textContent);
const inner = () =>
  rows().content.querySelector('template')!.content.textContent;

function expectContent(items: string[]): void {
  expect(rows().childNodes.length).toBe(0);
  expect(cells()).toEqual(items);
  expect(inner()).toBe(items.join());
  const shadow = container.querySelector('template[shadowrootmode]')!;
  expect(shadow.childNodes.length).toBe(0);
  expect(
    (shadow as HTMLTemplateElement).content.querySelector('p')!.textContent
  ).toBe(items.join());
}

async function update(items: string[]): Promise<void> {
  set(items);
  await expect.poll(inner).toBe(items.join());
  expectContent(items);
}

describe('template content', () => {
  let path: string;

  beforeEach(() => {
    path = location.pathname + location.search;
    history.replaceState({}, '', '/');
    container = document.body.appendChild(document.createElement('div'));
    defined = 0;
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    history.replaceState({}, '', path);
  });

  it('should hold the children of a client render and its updates', async () => {
    await createSPA({ root: container, registry });
    expectContent(['a', 'b']);
    await update(['c', 'b', 'a']);
    await update([]);
    await update(['d']);
    // Content is inert: nothing in it is upgraded until it is used.
    expect(defined).toBe(0);
    document.importNode(rows().content, true);
    expect(defined).toBe(1);
  });

  it('should take over the content of server markup', async () => {
    container.innerHTML = renderToString({ url: '/', registry });
    const row = rows().content.querySelector('tr')!;
    const onMismatch = vi.fn();
    await hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: true, onMismatch },
    });
    expect(onMismatch).not.toHaveBeenCalled();
    expect(rows().content.querySelector('tr')).toBe(row);
    expectContent(['a', 'b']);
    await update(['b', 'a', 'c']);
    expect(rows().content.querySelectorAll('tr')[1]).toBe(row);
    expect(defined).toBe(0);
  });
});
