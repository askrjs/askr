import type { SSRData } from './context';
import type {
  ResolvedRoute,
  RouteRegistry,
  RouteRenderResult,
} from '../common/router';
import type { DataRuntime } from '../data/types';
import { SSR_RENDER_DATA_ATTR } from '../common/ssr';
import { renderResolvedForHydrationSync } from './render-resolved';
import type { PageRenderEnvelope } from '../common/page-render-envelope';
import {
  getHydrationRenderUrl,
  STREAMED_BOUNDARIES,
} from '../common/page-render-envelope';
import {
  withHydrationVerificationRender,
  withStreamedPlaces,
} from '../common/render-context';
import { rendersNestedPortals } from '../common/portal';
import { getRouteRenderContext } from '../router/resolution';
import { currentAuth } from '../router/auth';
import { readHydratedLayoutData } from '../router/route-hydration';
import {
  describeNode,
  describeText,
  domPath,
  type HydrationMismatchInfo,
} from '../common/dom-path';

const SSR_STYLE_REGISTRY_SELECTOR = 'style[data-askr-style-registry]';

import { RENDERER_BOOKKEEPING_ATTRS } from '../common/hydration-bookkeeping';

/**
 * Parsed declarations in a canonical order. Each parsed longhand is unique, so
 * order carries no meaning here, but the DOM renderer may reorder properties
 * it rewrites.
 */
function normalizeStyleDeclarations(style: CSSStyleDeclaration): string {
  const declarations: string[] = [];
  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);
    const priority = style.getPropertyPriority(name);
    declarations.push(
      `${name}: ${style.getPropertyValue(name)}${priority ? ` !${priority}` : ''};`
    );
  }
  return declarations.sort().join(' ');
}

/**
 * Serialize markup in a form that is stable across the SSR serializer and the
 * DOM renderer: transport carriers, comments (range anchors) and the
 * key and `data-skip-hydrate` bookkeeping the renderers add are dropped, and style
 * attributes are re-serialized through the CSSOM so `color:red;` and the
 * DOM's `color: red;` compare equal.
 */
function normalizeHydrationHtml(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  normalizeHydrationTree(template.content);
  return template.innerHTML;
}

/** A template's content is a tree of its own, which no query enters. */
function normalizeHydrationTree(tree: DocumentFragment): void {
  for (const nested of tree.querySelectorAll('template')) {
    // A template in SVG has no content.
    if (nested.content) normalizeHydrationTree(nested.content);
  }
  for (const carrier of Array.from(
    tree.querySelectorAll(
      `script[${SSR_RENDER_DATA_ATTR}],${SSR_STYLE_REGISTRY_SELECTOR}`
    )
  )) {
    carrier.remove();
  }
  for (const name of RENDERER_BOOKKEEPING_ATTRS) {
    for (const element of Array.from(tree.querySelectorAll(`[${name}]`))) {
      element.removeAttribute(name);
    }
  }
  for (const element of Array.from(tree.querySelectorAll('[style]'))) {
    const style = (element as HTMLElement | SVGElement).style;
    if (!style) continue;
    const cssText = normalizeStyleDeclarations(style);
    if (cssText) element.setAttribute('style', cssText);
    else element.removeAttribute('style');
  }
  const comments = document.createTreeWalker(tree, NodeFilter.SHOW_COMMENT);
  const found: Node[] = [];
  while (comments.nextNode()) found.push(comments.currentNode);
  for (const comment of found) comment.parentNode?.removeChild(comment);
}

/**
 * Whether the client renders the same URL the server markup was rendered
 * for. A static page opened with a client-only query or hash is verified
 * against its queryless render URL, then hydration applies the browser URL on
 * purpose, so its client output legitimately differs.
 */
function clientRendersServerUrl(
  url: string,
  envelope: PageRenderEnvelope | undefined
): boolean {
  const live = new URL(url, 'http://localhost');
  const renderUrl = getHydrationRenderUrl(envelope);
  const rendered = new URL(renderUrl ?? live.pathname, 'http://localhost');
  return rendered.search === live.search && rendered.hash === live.hash;
}

/**
 * Capture the server markup under `root` before the client renderer touches
 * it, normalized for {@link verifyClientHydrationMarkup}. Returns `null` when
 * the client output is not expected to reproduce it because the page is
 * hydrated at a different URL than it was rendered for. A streamed response
 * puts portal content elsewhere than the client does, so for one of those,
 * whose markup `page` was checked against, it is a render of the whole page.
 */
export function captureServerHydrationMarkup(
  root: Element,
  url: string,
  envelope?: PageRenderEnvelope,
  page?: HydrationCheck
): string | null {
  if (!clientRendersServerUrl(url, envelope)) {
    return null;
  }
  return normalizeHydrationHtml(
    page && streamedPlaces(envelope)
      ? renderExpected(page)
      : serializeHydrationMarkup(root)
  );
}

/** Where the `Resolve`s stand that the response streamed, if it matters. */
function streamedPlaces(envelope?: PageRenderEnvelope): Set<string> | null {
  const places = envelope?.framework[STREAMED_BOUNDARIES];
  return Array.isArray(places) ? new Set(places as string[]) : null;
}

let serializerRestoresLeadingNewline: boolean | null = null;

/**
 * Whether this host's serializer writes the extra newline the HTML
 * serialization algorithm requires after a `<pre>`, `<textarea>` or
 * `<listing>` start tag when the content starts with one. Browsers do; a
 * host that does not would lose that newline on every parse of its output.
 */
function hostSerializerRestoresLeadingNewline(): boolean {
  if (serializerRestoresLeadingNewline === null) {
    const probe = document.createElement('template');
    const pre = document.createElement('pre');
    pre.appendChild(document.createTextNode('\nx'));
    probe.content.appendChild(pre);
    serializerRestoresLeadingNewline = probe.innerHTML.startsWith('<pre>\n\n');
  }
  return serializerRestoresLeadingNewline;
}

/**
 * The markup under `root` as the HTML serialization algorithm writes it, so
 * that parsing it reproduces the live DOM. When the host serializer omits the
 * newline that the parser drops after `<pre>`/`<textarea>`/`<listing>` start
 * tags, it is added here from a clone.
 */
export function serializeHydrationMarkup(root: Element): string {
  if (hostSerializerRestoresLeadingNewline()) return root.innerHTML;
  const template = document.createElement('template');
  for (const child of Array.from(root.childNodes)) {
    template.content.appendChild(child.cloneNode(true));
  }
  restoreLeadingNewlines(template.content);
  return template.innerHTML;
}

function restoreLeadingNewlines(tree: DocumentFragment): void {
  for (const element of Array.from(
    tree.querySelectorAll('pre, textarea, listing')
  )) {
    const first = element.firstChild;
    if (first?.nodeType === 3 && (first as Text).data.startsWith('\n')) {
      (first as Text).data = '\n' + (first as Text).data;
    }
  }
  for (const nested of tree.querySelectorAll('template')) {
    if (nested.content) restoreLeadingNewlines(nested.content);
  }
}

/**
 * Whether client markup left by hydration (serialized with
 * {@link serializeHydrationMarkup}) matches the server markup captured before
 * it ran. Hydration reconciles the server DOM in place, so an SSR/client
 * renderer divergence shows up here even when a fresh server render
 * reproduces the server HTML exactly.
 */
export function verifyClientHydrationMarkup(
  clientHtml: string,
  serverMarkup: string
): boolean {
  return normalizeHydrationHtml(clientHtml) === serverMarkup;
}

function parseHydrationHtml(html: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

function significantChildren(parent: Node): Node[] {
  return Array.from(parent.childNodes).filter(
    (node) => node.nodeType === 1 || node.nodeType === 3
  );
}

/** Where the parser put `element`'s children. SVG's template has no content. */
function childrenOf(element: Element): Node {
  return element.localName === 'template'
    ? ((element as HTMLTemplateElement).content ?? element)
    : element;
}

/** An element's opening tag, which carries its attributes. */
function openingTag(element: Element): string {
  const shallow = element.cloneNode(false) as Element;
  const html = shallow.outerHTML;
  const end = html.lastIndexOf('</');
  const tag = end > 0 ? html.slice(0, end) : html;
  return tag.length > 120 ? `${tag.slice(0, 120)}...>` : tag;
}

function sameAttributes(a: Element, b: Element): boolean {
  if (a.attributes.length !== b.attributes.length) return false;
  for (const attribute of Array.from(a.attributes)) {
    if (b.getAttribute(attribute.name) !== attribute.value) return false;
  }
  return true;
}

function firstDifference(
  expected: Node,
  actual: Node,
  expectedRoot: Node,
  actualRoot: Node
): HydrationMismatchInfo | null {
  const want = significantChildren(expected);
  const have = significantChildren(actual);
  const length = Math.max(want.length, have.length);
  for (let index = 0; index < length; index += 1) {
    const e = want[index];
    const a = have[index];
    if (!e || !a) {
      return {
        path: domPath((a ?? e) as Node, a ? actualRoot : expectedRoot),
        expected: describeNode(e),
        actual: describeNode(a),
      };
    }
    if (e.nodeType !== a.nodeType) {
      return {
        path: domPath(a, actualRoot),
        expected: describeNode(e),
        actual: describeNode(a),
      };
    }
    if (e.nodeType === 3) {
      if ((e as Text).data !== (a as Text).data) {
        return {
          path: domPath(a, actualRoot),
          expected: describeText((e as Text).data),
          actual: describeText((a as Text).data),
        };
      }
      continue;
    }
    const ee = e as Element;
    const ae = a as Element;
    if (ee.localName !== ae.localName) {
      return {
        path: domPath(ae, actualRoot),
        expected: describeNode(ee),
        actual: describeNode(ae),
      };
    }
    if (!sameAttributes(ee, ae)) {
      return {
        path: domPath(ae, actualRoot),
        expected: openingTag(ee),
        actual: openingTag(ae),
      };
    }
    const nested = firstDifference(
      childrenOf(ee),
      childrenOf(ae),
      expectedRoot,
      actualRoot
    );
    if (nested) return nested;
  }
  return null;
}

/**
 * Where two normalized hydration documents first differ, or `null` when they
 * match. The path names the differing node in the actual (document) markup.
 */
export function findHydrationMismatch(
  expectedHtml: string,
  actualHtml: string
): HydrationMismatchInfo | null {
  if (expectedHtml === actualHtml) return null;
  const expected = parseHydrationHtml(expectedHtml);
  const actual = parseHydrationHtml(actualHtml);
  return (
    firstDifference(expected, actual, expected, actual) ?? {
      path: '',
      expected: 'the expected markup',
      actual: 'different markup',
    }
  );
}

/**
 * Where client markup left by hydration first differs from the server markup
 * captured before it ran, or `null` when they match.
 */
export function diffClientHydrationMarkup(
  clientHtml: string,
  serverMarkup: string
): HydrationMismatchInfo | null {
  return findHydrationMismatch(
    normalizeHydrationHtml(clientHtml),
    serverMarkup
  );
}

interface HydrationCheck {
  /** Puts the patches of a streamed response where they go. */
  applyPatches?: (root: Element) => void;
  root: Element;
  url: string;
  registry: RouteRegistry;
  resolved: ResolvedRoute;
  options?: {
    seed?: number;
    data?: SSRData;
    dataRuntime?: DataRuntime;
    envelope?: PageRenderEnvelope;
    cspNonce?: string;
  };
}

/**
 * The page as a fresh server render writes it, streamed at `places`. With
 * `fillsOnce`, it leaves out what portal content writes to a filled host.
 */
function renderExpected(
  opts: HydrationCheck,
  places = new Set<string>(),
  fillsOnce = false
): string {
  const { url, registry, resolved, options } = opts;
  const verificationUrl =
    getHydrationRenderUrl(options?.envelope) ??
    new URL(url, 'http://localhost').pathname;
  const authContext =
    getRouteRenderContext(resolved as RouteRenderResult)?.auth ?? currentAuth();
  return withHydrationVerificationRender(
    () =>
      withStreamedPlaces(places, () =>
        renderResolvedForHydrationSync(
          {
            url: verificationUrl,
            registry,
            handler: resolved.handler,
            params: resolved.params,
            options: {
              ...options,
              layoutData: readHydratedLayoutData(
                (resolved as RouteRenderResult).record,
                options?.envelope?.framework
              ),
            },
          },
          authContext
        )
      ),
    fillsOnce
  );
}

export function checkHydrationSyncForUrl(
  opts: HydrationCheck
): HydrationMismatchInfo | null {
  const places = streamedPlaces(opts.options?.envelope);
  // Without its comment, the server left nested portal content out.
  const fillsOnce = !rendersNestedPortals(opts.root);
  let expected = renderExpected(opts, places ?? undefined, fillsOnce);
  if (places) {
    // In a document of its own, where it loads nothing.
    const inert = document.implementation.createHTMLDocument('');
    const page = inert.createElement('div');
    page.innerHTML = expected;
    opts.applyPatches?.(page);
    expected = serializeHydrationMarkup(page);
  }

  return findHydrationMismatch(
    normalizeHydrationHtml(expected),
    normalizeHydrationHtml(serializeHydrationMarkup(opts.root))
  );
}

export function verifyHydrationSyncForUrl(opts: HydrationCheck): boolean {
  return checkHydrationSyncForUrl(opts) === null;
}
