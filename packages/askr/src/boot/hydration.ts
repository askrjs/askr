import { isProductionEnvironment } from '../common/env';
import { belowFold } from '../common/portal';
import { SSR_RENDER_DATA_ATTR } from '../common/hydration-bookkeeping';
import {
  pageRenderEnvelope,
  isPageRenderEnvelope,
  type PageRenderEnvelope,
} from '../common/page-render-envelope';
import type { ResolvedRoute } from '../common/router';
import type { ComponentFunction } from '../common/component';
import type { BootAppRouteSource, HydrateSPAConfig } from './types';
import { reviveDeferredValue } from '../common/deferred-value';
import { reportUncaughtErrorLater } from '../common/report-error';
import {
  RenderDepthError,
  clarifyRenderOverflow,
} from '../common/render-depth';
import type { AppRenderRuntime } from '../common/app-render-runtime';
import type { HydrationInteractionReplay } from './hydration-interaction-replay';

const DEFERRED_PAYLOAD = '__askr_deferred__';
const SSR_STYLE_REGISTRY_ATTR = 'data-askr-style-registry';

const SECTION = /^(?:tbody|thead|tfoot|colgroup)$/;
/** What closes a `tbody`, `thead` or `tfoot` the parser is in. */
const ENDS_SECTION = /^(?:caption|col|colgroup|tbody|thead|tfoot)$/;

/** Whether the parser would close `parent` to insert `content`. */
function closesParent(parent: Element, content: DocumentFragment): boolean {
  if (!SECTION.test(parent.localName)) return false;
  let first = content.firstElementChild;
  while (first && /^(?:template|script|style)$/.test(first.localName)) {
    first = first.nextElementSibling;
  }
  if (!first) return false;
  return parent.localName === 'colgroup'
    ? first.localName !== 'col'
    : ENDS_SECTION.test(first.localName);
}

/** Move what `section` cannot hold, and all that follows, out after it. */
function closeSection(section: Element): void {
  const columns = section.localName === 'colgroup';
  let child = section.firstElementChild;
  while (
    child &&
    (columns
      ? /^(?:col|template)$/.test(child.localName)
      : !ENDS_SECTION.test(child.localName))
  ) {
    child = child.nextElementSibling;
  }
  if (!child) return;
  let moved: ChildNode;
  do section.after((moved = section.lastChild!));
  while (moved !== child);
}

/** The arranging `ssr/deferred-patch.ts` does after the last patch. */
function arrangeTable(rowsMarker: string, table: Element): void {
  // The `tbody` or `colgroup` that the next row or column joins.
  let group = null as Element | null;
  let parserMade = false;
  let next: ChildNode | null;
  for (let node = table.firstChild; node; node = next) {
    if (node.nodeType !== 1) {
      next = node.nextSibling;
      if ((node as Comment).data === rowsMarker) {
        parserMade = true;
        node.remove();
      } else group?.append(node);
      continue;
    }
    const element = node as Element;
    const name = element.localName;
    if (SECTION.test(name)) closeSection(element);
    next = element.nextSibling;
    const wrapper = name === 'tr' ? 'tbody' : name === 'col' && 'colgroup';
    if (wrapper) {
      if (group?.localName !== wrapper) {
        element.before((group = document.createElement(wrapper)));
      }
      group!.append(element);
    } else if (parserMade && (name === 'tbody' || name === 'colgroup')) {
      if (!element.firstElementChild) {
        // Its pending content gave way to something it cannot hold.
        next = element.firstChild ?? next;
        while (element.firstChild) element.before(element.firstChild);
        element.remove();
      } else if (group?.localName === name) {
        while (element.firstChild) group.append(element.firstChild);
        element.remove();
      } else group = element;
    } else if (
      group &&
      (name === 'template' ||
        (group.localName === 'tbody' &&
          (name === 'script' || name === 'style')))
    ) {
      group.append(element);
    } else group = null;
    parserMade = false;
  }
}

/**
 * Apply the streamed patches whose scripts never ran, as when a content
 * security policy blocked them. The scripts' own version is in
 * `ssr/deferred-patch.ts`.
 */
export function applyDeferredStreamPatches(rootElement: Element): void {
  // A response still streaming groups its table rows after its last patch.
  // Do it now, while the tables under this root are not yet the renderer's.
  for (const key of Object.keys(window)) {
    if (!key.startsWith('askr:')) continue;
    const responses = window as unknown as Record<
      string,
      { group?(root: Element): void } | undefined
    >;
    responses[key]?.group?.(rootElement);
  }

  // The response appends its patches to the root; a `<template>` anywhere else
  // belongs to the page's own markup.
  const patches: HTMLTemplateElement[] = [];
  const scripts = new Map<string, Element[]>();
  function add<T>(index: Map<string, T[]>, key: string, node: T): void {
    const matches = index.get(key);
    if (matches) matches.push(node);
    else index.set(key, [node]);
  }
  for (const child of rootElement.children) {
    const id = child.getAttribute('data-askr-deferred-apply');
    if (id !== null && child.localName === 'script') add(scripts, id, child);
    else if (child.hasAttribute('data-askr-deferred-patch')) {
      patches.push(child as HTMLTemplateElement);
    }
  }
  if (!patches.length) return;

  // Boundary comments by their text (`askr:<id>`, `/askr:<id>`).
  const markers = new Map<string, ChildNode[]>();
  // A template's content is a tree of its own: the template that holds each.
  const templates = new Map<Node, Element>();
  function indexMarkers(parent: ParentNode) {
    const comments = document.createTreeWalker(parent, NodeFilter.SHOW_COMMENT);
    while (comments.nextNode()) {
      const comment = comments.currentNode as Comment;
      add(markers, comment.data, comment);
    }
    for (const template of parent.querySelectorAll('template')) {
      // A patch is applied from its content, not to it; SVG's has none.
      if (
        !template.content ||
        template.hasAttribute('data-askr-deferred-patch')
      ) {
        continue;
      }
      templates.set(template.content, template);
      indexMarkers(template.content);
    }
  }
  function inRoot(node: Node): boolean {
    if (rootElement.contains(node)) return true;
    const template = templates.get(node.getRootNode());
    return !!template && inRoot(template);
  }
  // Replacing a placeholder can detach earlier candidates or introduce a new
  // nested target before an existing one. Preserve the first live match.
  function firstLive(data: string, after?: Node): ChildNode | undefined {
    let first: ChildNode | undefined;
    for (const candidate of markers.get(data) ?? []) {
      if (!inRoot(candidate)) continue;
      if (
        after &&
        !(
          after.compareDocumentPosition(candidate) &
          Node.DOCUMENT_POSITION_FOLLOWING
        )
      ) {
        continue;
      }
      if (
        !first ||
        first.compareDocumentPosition(candidate) &
          Node.DOCUMENT_POSITION_PRECEDING
      ) {
        first = candidate;
      }
    }
    return first;
  }

  // Tables with a boundary, with the comment that marks what the parser made.
  const tables = new Map<Element, string>();

  /** A patch of a page streamed by 0.7.0, whose boundary is an element. */
  function applyElementBoundary(template: HTMLTemplateElement, id: string) {
    rootElement
      .querySelector(`askr-resolve[data-askr-deferred="${id}"]`)
      ?.replaceWith(template.content.cloneNode(true));
  }

  indexMarkers(rootElement);
  // One range, reused: see `ssr/deferred-patch.ts` for why it is rarely used.
  const range = document.createRange();
  const applied = new Set<string>();
  for (const template of patches) {
    const id = template.getAttribute('data-askr-deferred-patch')!;
    // 0.7.0 ids were predictable, so no comment is ever taken for theirs.
    const elementBoundary = /^d:[\d.]+$/.test(id);
    const token = id.slice(0, id.lastIndexOf(':'));
    const start = elementBoundary ? undefined : firstLive(`askr:${id}`);
    const end = start && firstLive(`/askr:${id}`, start);
    if (start && end) {
      const content = template.content.cloneNode(true) as DocumentFragment;
      // Foreign content is written inside one or two wrapper elements.
      const depth = template.getAttribute('data-askr-deferred-wrap');
      if (depth) {
        const outer = content.firstChild as Element;
        const inner = depth === '2' ? (outer.firstChild as Element) : outer;
        while (inner.firstChild) outer.before(inner.firstChild);
        outer.remove();
      }
      indexMarkers(content);
      let table = start.parentElement;
      if (table && table.localName !== 'table') table = table.parentElement;
      if (table?.localName === 'table') {
        tables.set(table, `askr:${token.split(':')[0]}:rows`);
      }
      // The element the parser made around pending rows or columns.
      let made: Element | null = null;
      const holder = end.parentElement;
      const closes = !!holder && closesParent(holder, content);
      if (start.parentNode === end.parentNode) {
        while (start.nextSibling !== end) start.nextSibling!.remove();
      } else {
        range.setStartAfter(start);
        range.setEndBefore(end);
        range.deleteContents();
        range.setStart(template.content, 0);
        if (holder && /^(tbody|colgroup)$/.test(holder.localName)) {
          made = holder;
        }
      }
      // Put it where it stays: moving it later reloads frames.
      if (closes && made) made.before(content);
      else if (closes && !end.nextSibling) holder!.after(content);
      else end.before(content);
      made?.before(document.createComment(`askr:${token.split(':')[0]}:rows`));
      start.remove();
      end.remove();
    } else if (elementBoundary) {
      applyElementBoundary(template, id);
    }
    template.remove();
    // The apply script and, under the response's token, the function's.
    applied.add(id);
    applied.add(token);
  }
  tables.forEach(arrangeTable);
  for (const id of applied) {
    for (const script of scripts.get(id) ?? []) script.remove();
  }
}

function hydrationReviver(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const payload = value as {
    [DEFERRED_PAYLOAD]?: string;
    value?: unknown;
    error?: unknown;
  };
  if (payload[DEFERRED_PAYLOAD] === 'fulfilled') {
    return reviveDeferredValue('fulfilled', payload.value, undefined);
  }
  if (payload[DEFERRED_PAYLOAD] === 'rejected') {
    return reviveDeferredValue('rejected', undefined, payload.error);
  }
  return value;
}

function parseHydrationRenderData(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  if (
    !isPageRenderEnvelope(value) ||
    !Object.prototype.hasOwnProperty.call(value, 'deferredPaths')
  ) {
    // Existing published pages do not carry location metadata.
    return JSON.parse(raw, hydrationReviver);
  }
  const payload = value as PageRenderEnvelope & { deferredPaths: unknown };
  const paths = payload.deferredPaths;
  if (
    !Array.isArray(paths) ||
    paths.some(
      (path: unknown) =>
        !Array.isArray(path) ||
        path.some((key: unknown) => typeof key !== 'string')
    )
  ) {
    throw new TypeError('Invalid deferred hydration locations.');
  }
  // Children are serialized after their parents, so revive deepest values
  // first, before a parent is wrapped in its immutable Deferred value.
  for (let index = paths.length - 1; index >= 0; index--) {
    const path = paths[index] as string[];
    let parent: unknown = value;
    for (const key of path.slice(0, -1)) {
      if (
        !parent ||
        typeof parent !== 'object' ||
        !Object.prototype.hasOwnProperty.call(parent, key)
      ) {
        throw new TypeError('Missing deferred hydration location.');
      }
      parent = (parent as Record<string, unknown>)[key];
    }
    const key = path[path.length - 1];
    if (
      path.length === 0 ||
      !parent ||
      typeof parent !== 'object' ||
      !Object.prototype.hasOwnProperty.call(parent, key)
    ) {
      throw new TypeError('Missing deferred hydration location.');
    }
    const record = parent as Record<string, unknown>;
    Object.defineProperty(record, key, {
      value: hydrationReviver(key, record[key]),
    });
  }
  delete (payload as Partial<typeof payload>).deferredPaths;
  return payload;
}

type MountOrUpdateRoot = (
  rootElement: Element,
  componentFn: ComponentFunction,
  options?: { cleanupStrict?: boolean; appRuntime?: AppRenderRuntime }
) => void;

export type HydrationRuntimeHooks = {
  mountOrUpdate: MountOrUpdateRoot;
  registerAppNavigation: (
    rootElement: Element,
    path: string,
    source: BootAppRouteSource
  ) => Promise<void>;
  registerRootCleanupCallback: (
    rootElement: Element,
    callback: () => void
  ) => () => void;
  activateHydrationBoundary: (
    rootElement: Element,
    boundary: Element
  ) => boolean;
};

/**
 * Relocate the SSR style registry carrier out of the hydration root.
 *
 * `@askrjs/server` prepends the collected styles to the page body, so they land
 * as a direct child of the mount root. That extra element makes the root's
 * child list disagree with the rendered tree, which costs the app in-place
 * adoption and discards the carried CSS during reconciliation. The carrier is
 * transport rather than application markup, so move it into `<head>`, where it
 * still applies and no longer participates in reconciliation.
 *
 * Deferred style patches resolve the carrier with a document-wide query, so
 * they keep working from its new position.
 */
export function adoptSsrStyleCarriers(rootElement: Element): void {
  const head = document.head;
  if (!head) return;
  for (const child of Array.from(rootElement.children)) {
    if (
      child instanceof HTMLStyleElement &&
      child.hasAttribute(SSR_STYLE_REGISTRY_ATTR)
    ) {
      head.append(child);
    }
  }
}

export function takeHydrationRenderData(
  rootElement: Element
): PageRenderEnvelope | null {
  for (const child of Array.from(rootElement.children)) {
    if (
      child instanceof HTMLScriptElement &&
      child.getAttribute(SSR_RENDER_DATA_ATTR) === 'true'
    ) {
      const raw = child.textContent ?? '';
      child.remove();
      if (!raw) {
        return pageRenderEnvelope(undefined);
      }

      try {
        return pageRenderEnvelope(parseHydrationRenderData(raw));
      } catch (err) {
        const error = new Error(
          '[Askr] Failed to parse embedded SSR render data during hydration.'
        );
        (error as Error & { cause?: unknown }).cause = err;
        throw error;
      }
    }
  }

  return null;
}

export function markSkippedElements(
  root: Element,
  skipSelectors: string[]
): void {
  if (skipSelectors.length === 0) {
    return;
  }

  const uniqueSelectors = Array.from(new Set(skipSelectors));
  const selectorList = uniqueSelectors.join(', ');
  const elements = root.querySelectorAll(selectorList);
  elements.forEach((el) => el.setAttribute('data-skip-hydrate', 'true'));
}

function collectDeferredBelowFoldBoundaries(
  root: Element,
  foldY: number
): Element[] {
  const boundaries: Element[] = [];
  const stack: Element[] = [];

  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    stack.push(root.children[index]);
  }

  while (stack.length > 0) {
    const element = stack.pop()!;

    if (element.hasAttribute('data-skip-hydrate')) {
      continue;
    }

    const rect = element.getBoundingClientRect();
    if (rect.top >= foldY) {
      element.setAttribute('data-skip-hydrate', 'true');
      belowFold.add(element);
      boundaries.push(element);
      continue;
    }

    for (let index = element.children.length - 1; index >= 0; index -= 1) {
      stack.push(element.children[index]);
    }
  }

  return boundaries;
}

function activateVisibleDeferredBoundaries(
  root: Element,
  boundaries: Element[],
  foldY: number,
  activate: HydrationRuntimeHooks['activateHydrationBoundary'],
  reportedDepthErrors: WeakSet<Element>
): { activated: boolean; remaining: number } {
  let activated = false;
  let remaining = 0;
  // Visible, with nothing to activate yet: content of a writer that waits, at
  // a host above the fold.
  let unready: Element[] = [];
  let progressed = false;

  const tryActivate = (element: Element): void => {
    try {
      if (activate(root, element)) {
        activated = progressed = true;
        reportedDepthErrors.delete(element);
      } else {
        unready.push(element);
      }
    } catch (error) {
      // The renderer restores the marker and provisional state on failure;
      // the next reveal event is therefore a safe retry point.
      const clarified = clarifyRenderOverflow(error);
      if (
        clarified instanceof RenderDepthError &&
        !reportedDepthErrors.has(element)
      ) {
        reportedDepthErrors.add(element);
        reportUncaughtErrorLater(clarified);
      }
    }
  };

  for (const element of boundaries) {
    if (!element.hasAttribute('data-skip-hydrate')) {
      continue;
    }
    if (element.getBoundingClientRect().top < foldY) tryActivate(element);
  }

  // A writer activated after its content has handed that content over only
  // now, so ask again for as long as something else is activated.
  while (progressed && unready.length > 0) {
    progressed = false;
    const again = unready;
    unready = [];
    for (const element of again) {
      if (element.hasAttribute('data-skip-hydrate')) tryActivate(element);
    }
  }

  for (const element of boundaries) {
    if (element.hasAttribute('data-skip-hydrate')) remaining += 1;
  }

  return { activated, remaining };
}

function queueIdleWork(work: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const run = () => {
      try {
        work();
        resolve();
      } catch (error) {
        reject(error);
      }
    };

    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(run, { timeout: 2000 });
      return;
    }

    setTimeout(run, 0);
  });
}

export function shouldVerifyHydrationMarkup(config: HydrateSPAConfig): boolean {
  const explicit = config.hydrate?.verifyMarkup;
  if (typeof explicit === 'boolean') {
    return explicit;
  }

  return !isProductionEnvironment();
}

export async function applySelectiveHydration(
  rootElement: Element,
  resolved: ResolvedRoute,
  path: string,
  cleanupStrict: boolean | undefined,
  hydrateOptions: NonNullable<HydrateSPAConfig['hydrate']>,
  source: BootAppRouteSource,
  hooks: HydrationRuntimeHooks,
  interactionReplay: HydrationInteractionReplay
): Promise<void> {
  const hasBelowFoldDeferral = !!hydrateOptions.deferBelowFold;
  let releaseSelectiveHydrationResources = () => {};
  let registerSelectiveHydrationCleanup = () => {};

  if (hydrateOptions.skipSelectors?.length) {
    markSkippedElements(rootElement, hydrateOptions.skipSelectors);
  }

  let deferredBoundaries: Element[] = [];
  const reportedDepthErrors = new WeakSet<Element>();
  if (hydrateOptions.deferBelowFold) {
    const foldY = hydrateOptions.foldThreshold ?? window.innerHeight;
    deferredBoundaries = collectDeferredBelowFoldBoundaries(rootElement, foldY);
    interactionReplay.registerDeferredBoundaries(deferredBoundaries);

    let selectiveHydrationResourcesReleased = false;
    let unregisterRootCleanupCallback = () => {};

    function handleScroll() {
      const { remaining } = activateVisibleDeferredBoundaries(
        rootElement,
        deferredBoundaries,
        foldY,
        hooks.activateHydrationBoundary,
        reportedDepthErrors
      );

      if (remaining === 0) {
        releaseSelectiveHydrationResources();
      }
    }

    releaseSelectiveHydrationResources = () => {
      if (selectiveHydrationResourcesReleased) {
        return;
      }

      selectiveHydrationResourcesReleased = true;
      unregisterRootCleanupCallback();
      window.removeEventListener('scroll', handleScroll);
      interactionReplay.clearDeferredBoundaries();
    };

    interactionReplay.setOnDeferredBoundariesDrained(
      releaseSelectiveHydrationResources
    );

    registerSelectiveHydrationCleanup = () => {
      unregisterRootCleanupCallback = hooks.registerRootCleanupCallback(
        rootElement,
        releaseSelectiveHydrationResources
      );
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
  }

  if (hydrateOptions.deferUntilIdle && !hasBelowFoldDeferral) {
    await queueIdleWork(() => {
      hooks.mountOrUpdate(
        rootElement,
        (() => resolved.handler(resolved.params)) as ComponentFunction,
        {
          cleanupStrict,
          appRuntime: source?.runtime,
        }
      );
    });
    await hooks.registerAppNavigation(rootElement, path, source);
    return;
  }

  try {
    hooks.mountOrUpdate(
      rootElement,
      (() => resolved.handler(resolved.params)) as ComponentFunction,
      {
        cleanupStrict,
        appRuntime: source?.runtime,
      }
    );
    registerSelectiveHydrationCleanup();
    await hooks.registerAppNavigation(rootElement, path, source);
  } catch (error) {
    releaseSelectiveHydrationResources();
    throw error;
  }

  if (hydrateOptions.deferUntilIdle && deferredBoundaries.length > 0) {
    await queueIdleWork(() => {
      try {
        const { remaining } = activateVisibleDeferredBoundaries(
          rootElement,
          deferredBoundaries,
          Number.POSITIVE_INFINITY,
          hooks.activateHydrationBoundary,
          reportedDepthErrors
        );
        if (remaining === 0) releaseSelectiveHydrationResources();
      } catch (error) {
        releaseSelectiveHydrationResources();
        throw error;
      }
    });
  }

  if (deferredBoundaries.length === 0) {
    releaseSelectiveHydrationResources();
  }
}
