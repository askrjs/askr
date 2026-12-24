import {
  comparePortalWriterOrder,
  createSSRPortalAnchorToken,
  isNamedKey,
  PORTAL_CYCLE_MESSAGE,
  SSR_PORTAL_WRITER_TOKEN,
} from '../common/portal';
import {
  atPortalPosition,
  portalHostPosition,
  nestedWritePosition,
  type SSRPortalPosition,
} from '../common/ssr-portals';
import type {
  SSRPortalHostRegistration,
  SSRPortalSlot,
  SSRPortalWrite,
} from '../common/render-context';
import type { Owner } from '../core/reactive/owner';
import type { RenderContext } from './context';

export function capturePortalWrites(ctx: RenderContext): () => void {
  const saved = new Map<object, Map<unknown, SSRPortalWrite>>();
  for (const [key, slot] of ctx.ssrPortals.slots) {
    saved.set(key, new Map(slot.writers));
  }
  return () => {
    for (const [key, slot] of ctx.ssrPortals.slots) {
      slot.writers = new Map(saved.get(key) ?? []);
      const ordered = [...slot.writers.values()].sort((left, right) =>
        comparePortalWriterOrder(
          left.owner as Owner | null,
          right.owner as Owner | null,
          left.order,
          right.order
        )
      );
      const latest = ordered[ordered.length - 1];
      slot.hasValue = latest !== undefined;
      slot.value = latest?.value;
      slot.owner = latest?.owner;
    }
  };
}

/**
 * Portal content may write portal content this deep, as in the browser, where
 * each level is one more update of the hosts in a flush.
 */
const MAX_CONTENT_DEPTH = 50;

const PORTAL_DEPTH_MESSAGE = `[Askr] Portal content writes more portal content without end: it is ${MAX_CONTENT_DEPTH} levels deep.`;

const HOST_PREFIX = '<!--askr-portal:';
const HOST_TOKENS = /<!--askr-portal:\d+-->/g;

const depths = new WeakMap<SSRPortalPosition, number>();

/** How many writes of portal content led to the write at `position`. */
function contentDepth(position: SSRPortalPosition): number {
  let depth = depths.get(position);
  if (depth === undefined) {
    depth = 0;
    for (const item of position) {
      if (typeof item !== 'number') {
        depth = Math.max(depth, contentDepth(item) + 1);
      }
    }
    depths.set(position, depth);
  }
  return depth;
}

function comparePositions(
  left: SSRPortalPosition,
  right: SSRPortalPosition
): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const a = left[index];
    const b = right[index];
    const order =
      typeof a === 'number'
        ? a - (b as number)
        : comparePositions(a, b as SSRPortalPosition);
    if (order) return order;
  }
  return left.length - right.length;
}

function compareWrites(left: SSRPortalWrite, right: SSRPortalWrite): number {
  const a = nestedWritePosition(left);
  const b = nestedWritePosition(right);
  if (!a && !b) return left.order - right.order;
  return comparePositions(a ?? [left.order], b ?? [right.order]);
}

/** A host that stands in the output. */
interface HostOutput {
  /**
   * The portals whose content it is in, and who wrote that content, innermost
   * first; absent for a host in the tree.
   */
  readonly slots?: ReadonlySet<SSRPortalSlot>;
  readonly writers?: unknown[];
  /** Each writer's content at this host. */
  readonly content: Map<SSRPortalWrite, string>;
  /** It shows its own portal's content, which is a failure. */
  cycle?: boolean;
}

/** Replace portal host tokens with their portal's final content. */
export function resolvePortals(
  html: string,
  ctx: RenderContext,
  renderWrite: (write: SSRPortalWrite, hostToken: string) => string,
  /** Hand a failure to a boundary of a writer; false when none takes it. */
  capture: (error: Error, writers: unknown[], hostToken: string) => boolean
): string {
  const outputs = new Map<string, HostOutput>();
  const place = (
    markup: string,
    slots?: ReadonlySet<SSRPortalSlot>,
    writers?: unknown[]
  ): void => {
    for (const [token] of markup.matchAll(HOST_TOKENS)) {
      outputs.set(token, { slots, writers, content: new Map() });
    }
  };
  place(html);
  const fail = (message: string, writers: unknown[], token: string): void => {
    const error = new Error(message);
    if (!capture(error, writers, token)) throw error;
  };

  // Render what each host shows that has not been rendered yet. Content may
  // write to any portal, also one whose hosts are done, and may render hosts.
  const renderPending = (automatic: boolean): boolean => {
    let rendered = false;
    for (const slot of ctx.ssrPortals.slots.values()) {
      for (const host of slot.hosts) {
        if (host.automatic !== automatic) continue;
        // A host that a boundary fallback discarded shows nothing, so nothing
        // renders for it; an explicit one still counts as the host.
        const output = outputs.get(host.token);
        if (!output || output.cycle) continue;
        if (automatic && slot.hosts.some((other) => !other.automatic)) continue;
        // It would show the content that rendered it, which renders it again.
        if (output.slots?.has(slot)) {
          output.cycle = rendered = true;
          fail(PORTAL_CYCLE_MESSAGE, output.writers!, host.token);
          continue;
        }
        const pending: SSRPortalWrite[] = [];
        for (const write of slot.writers.values()) {
          if (!output.content.has(write)) pending.push(write);
        }
        if (!pending.length) continue;
        rendered = true;
        const around = new Set(output.slots).add(slot);
        for (const write of pending.sort(compareWrites)) {
          const writers = (): unknown[] => [
            write.owner,
            ...(output.writers ?? []),
          ];
          const nested = nestedWritePosition(write);
          if (nested && contentDepth(nested) >= MAX_CONTENT_DEPTH) {
            output.content.set(write, '');
            fail(PORTAL_DEPTH_MESSAGE, writers(), host.token);
            continue;
          }
          // Made only for content that writes or renders a host.
          let position: SSRPortalPosition | undefined;
          const markup = atPortalPosition(
            ctx.ssrPortals,
            () =>
              (position ??= [
                ...portalHostPosition(host),
                nested ?? [write.order],
              ]),
            () => renderWrite(write, host.token)
          );
          output.content.set(write, markup);
          if (markup.includes(HOST_PREFIX)) place(markup, around, writers());
        }
      }
    }
    return rendered;
  };
  // An automatic host yields to an explicit one, which content may render.
  while (renderPending(false) || renderPending(true));

  // The writers that a host tells apart.
  const labelled = new Set<string>();
  const hosts = new Map<
    string,
    [slot: SSRPortalSlot, host: SSRPortalHostRegistration]
  >();
  for (const slot of ctx.ssrPortals.slots.values()) {
    for (const host of slot.hosts) hosts.set(host.token, [slot, host]);
  }
  const fill = (markup: string): string =>
    markup.replace(HOST_TOKENS, (token) => {
      const output = outputs.get(token);
      const found = hosts.get(token);
      if (!output || !found) return token;
      hosts.delete(token);
      if (output.cycle) return '';
      const [slot, host] = found;
      // A patch has no host of its own: hydration finds each writer's content
      // there by its key.
      const patch = host.automatic && ctx.patch !== undefined;
      // With several writers, or streamed boundaries that may still add some,
      // the range names where each writer's content starts.
      const split =
        !patch && (slot.writers.size > 1 || ctx.deferredBoundaries.length > 0);
      const active =
        !host.automatic || slot.hosts.every((other) => other.automatic);
      const content = active
        ? [...slot.writers.values()]
            .sort(compareWrites)
            .map((write) => {
              const inner = fill(output.content.get(write) ?? '');
              if (!patch && !split) return inner;
              if (write.key) labelled.add(write.key);
              return `<!--askr-writer:${write.key ?? ''}-->${inner}`;
            })
            .join('')
        : '';
      // The range tells hydration which nodes are this host's, so an explicit
      // host has one even when empty.
      const kind = patch ? ':p' : split ? ':s' : '';
      const range = `<!--askr-range-start${kind}-->${content}<!--askr-range-end-->`;
      // An unused automatic host renders nothing; a used one whose content is
      // empty keeps its token as the hydration anchor.
      if (!host.automatic) return range;
      if (!active || !slot.hasValue) return '';
      return content === '' ? token : range;
    });
  const resolved = fill(html);
  // Once one is told apart, hydration counts them all. A streamed patch cannot
  // see the host, which was split to wait for it.
  const marked = ctx.patch !== undefined || [...labelled].some(isNamedKey);
  return resolved.replace(SSR_PORTAL_WRITER_TOKEN, (_, key: string) =>
    marked ? createSSRPortalAnchorToken(key) : ''
  );
}
