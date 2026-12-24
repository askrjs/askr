import {
  comparePortalWriterOrder,
  createSSRPortalAnchorToken,
  isNamedKey,
  PORTAL_CYCLE_MESSAGE,
  SSR_PORTAL_WRITER_TOKEN,
  SSR_NESTED_PORTALS,
} from '../common/portal';
import { verifiesOneFill } from '../common/render-context';
import {
  atPortalPosition,
  capturePortalWrites,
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

/** Take back the portal writes of a boundary subtree that failed. */
export function captureSlotWrites(ctx: RenderContext): () => void {
  const restore = capturePortalWrites(ctx);
  return () => {
    for (const slot of restore()) {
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

const HOST_PREFIX = '<!--askr-portal:';
const HOST_TOKENS = /<!--askr-portal:\d+-->/g;

/**
 * What each pair of positions came to. Positions hold the positions of the
 * content around them, which many share, so each pair is worked out once.
 */
const compared = new WeakMap<
  SSRPortalPosition,
  WeakMap<SSRPortalPosition, number>
>();

function comparePositions(
  left: SSRPortalPosition,
  right: SSRPortalPosition
): number {
  if (left === right) return 0;
  let known = compared.get(left);
  if (!known) compared.set(left, (known = new WeakMap()));
  let order = known.get(right);
  if (order === undefined) {
    order = compareItems(left, right);
    known.set(right, order);
  }
  return order;
}

function compareItems(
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

/**
 * How a render fills its hosts. Each is filled once, in the order of its
 * portal, unless content wrote content that this leaves out: such a page is
 * rendered again, to fill hosts until nothing is left to write. A stream fills
 * its hosts in parts, which hydration can only take when each is filled once,
 * so a page that turns out to stream then is rendered once more and stays so.
 */
const passes = new WeakMap<RenderContext, 'nested' | 'stream'>();

function compareOwners(left: SSRPortalWrite, right: SSRPortalWrite): number {
  return comparePortalWriterOrder(
    left.owner as Owner | null,
    right.owner as Owner | null,
    left.order,
    right.order
  );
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
  /**
   * What was so when it was first rendered, which is what a stream goes by:
   * boundaries that later content holds are not known to it.
   */
  filled?: { split: boolean; used: boolean };
}

/**
 * Replace portal host tokens with their portal's final content, or return null
 * to have the tree rendered again.
 */
export function resolvePortals(
  html: string,
  ctx: RenderContext,
  renderWrite: (write: SSRPortalWrite, hostToken: string) => string,
  /** Hand a failure to a boundary of a writer; false when none takes it. */
  capture: (error: Error, writers: unknown[], hostToken: string) => boolean
): string | null {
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

  let nestedWrites = 0;
  const pass = passes.get(ctx);
  const once = pass !== 'nested';
  const sortWrites = once ? compareOwners : compareWrites;

  // Render what each host shows that has not been rendered yet. Content may
  // write to any portal, also one whose hosts are done, and may render hosts.
  const renderPending = (automatic: boolean): boolean => {
    let rendered = false;
    for (const slot of ctx.ssrPortals.slots.values()) {
      for (const host of slot.hosts) {
        if (!once && host.automatic !== automatic) continue;
        // A host that a boundary fallback discarded shows nothing, so nothing
        // renders for it; an explicit one still counts as the host.
        const output = outputs.get(host.token);
        if (!output || output.cycle || (once && output.filled)) continue;
        if (host.automatic && slot.hosts.some((other) => !other.automatic)) {
          continue;
        }
        // It would show the content that rendered it, which renders it again.
        if (output.slots?.has(slot)) {
          output.cycle = rendered = true;
          fail(PORTAL_CYCLE_MESSAGE, output.writers!, host.token);
          continue;
        }
        output.filled ??= {
          split: slot.writers.size > 1 || ctx.deferredBoundaries.length > 0,
          used: slot.hasValue,
        };
        const pending: SSRPortalWrite[] = [];
        for (const write of slot.writers.values()) {
          if (!output.content.has(write)) pending.push(write);
        }
        if (!pending.length) continue;
        rendered = true;
        const around = new Set(output.slots).add(slot);
        for (const write of pending.sort(sortWrites)) {
          const writers = (): unknown[] => [
            write.owner,
            ...(output.writers ?? []),
          ];
          const nested = nestedWritePosition(write);
          if (nested) nestedWrites++;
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
  const streams = ctx.patch !== undefined || ctx.deferredBoundaries.length > 0;
  const leftOut = (): boolean =>
    [...ctx.ssrPortals.slots.values()].some(
      (slot) =>
        slot.hosts.length > 0 &&
        [...slot.writers.values()].some(nestedWritePosition)
    );
  if (streams ? !once : !pass && !verifiesOneFill() && leftOut()) {
    passes.set(ctx, streams ? 'stream' : 'nested');
    return null;
  }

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
      const { filled } = output;
      const shown = [...(once ? output.content.keys() : slot.writers.values())];
      const split =
        !patch &&
        (once && filled
          ? filled.split
          : shown.length > 1 || ctx.deferredBoundaries.length > 0);
      // Content rendered after a filled host may have rendered an explicit one.
      const active =
        !host.automatic ||
        (once && !!filled) ||
        slot.hosts.every((other) => other.automatic);
      const content = active
        ? shown
            .sort(sortWrites)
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
      if (!active || !(once ? filled?.used : slot.hasValue)) return '';
      return content === '' ? token : range;
    });
  const resolved = fill(html);
  const portalWriter = (): boolean =>
    [...ctx.ssrPortals.slots.values()].some((slot) =>
      [...slot.writers.values()].some(
        (write) => !!write.key && !isNamedKey(write.key)
      )
    );
  // Once one is told apart, hydration counts them all. A streamed patch cannot
  // see the host, which was split to wait for it. Below the fold, hydration
  // finds what content wrote by the writers' places.
  const marked =
    ctx.patch !== undefined ||
    (!once && nestedWrites > 0 && (labelled.size > 0 || portalWriter())) ||
    [...labelled].some(isNamedKey);
  const output = resolved.replace(SSR_PORTAL_WRITER_TOKEN, (_, key: string) =>
    marked ? createSSRPortalAnchorToken(key) : ''
  );
  // Tells hydration to look for what content wrote.
  return !once && nestedWrites > 0
    ? `${output}<!--${SSR_NESTED_PORTALS}-->`
    : output;
}
