import {
  comparePortalWriterOrder,
  createSSRPortalAnchorToken,
  isNamedKey,
  PORTAL_CYCLE_MESSAGE,
  SSR_PORTAL_WRITER_TOKEN,
} from '../common/portal';
import type { SSRPortalSlot, SSRPortalWrite } from '../common/render-context';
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

/** Replace portal host tokens with their portal's final content. */
export function resolvePortals(
  html: string,
  ctx: RenderContext,
  renderWrite: (write: SSRPortalWrite, hostToken: string) => string,
  /** Hand a failure to a boundary of a writer; false when none takes it. */
  capture: (error: Error, writers: unknown[], hostToken: string) => boolean
): string {
  let resolved = html;
  // For each host rendered by portal content: the portals whose content it is
  // in, and who wrote that content, innermost first.
  const within = new Map<
    string,
    { slots: ReadonlySet<SSRPortalSlot>; writers: unknown[] }
  >();
  const rendered = new Set<string>();
  // The writers that a host tells apart.
  const labelled = new Set<string>();
  for (;;) {
    let found = false;
    for (const slot of ctx.ssrPortals.slots.values()) {
      const explicit = slot.hosts.filter((host) => !host.automatic);
      for (const host of slot.hosts) {
        if (rendered.has(host.token)) continue;
        found = true;
        rendered.add(host.token);
        // A host that a boundary fallback discarded shows nothing, so nothing
        // renders for it; an explicit one still counts as the host.
        if (!resolved.includes(host.token)) continue;
        const outer = within.get(host.token);
        // It would show the content that rendered it, which renders it again.
        if (outer?.slots.has(slot)) {
          const error = new Error(PORTAL_CYCLE_MESSAGE);
          if (!capture(error, outer.writers, host.token)) throw error;
          resolved = resolved.replace(host.token, '');
          continue;
        }
        const around = new Set(outer?.slots).add(slot);
        // A patch has no host of its own: hydration finds each writer's
        // content there by its key.
        const patch = host.automatic && ctx.patch !== undefined;
        // With several writers, or streamed boundaries that may still add some,
        // the range names where each writer's content starts.
        const split =
          !patch &&
          (slot.writers.size > 1 || ctx.deferredBoundaries.length > 0);
        const active = host.automatic ? explicit.length === 0 : true;
        const content = active
          ? [...slot.writers.values()]
              .sort((left, right) =>
                comparePortalWriterOrder(
                  left.owner as Owner | null,
                  right.owner as Owner | null,
                  left.order,
                  right.order
                )
              )
              .map((write) => {
                const output = renderWrite(write, host.token);
                for (const [token] of output.matchAll(
                  /<!--askr-portal:\d+-->/g
                )) {
                  within.set(token, {
                    slots: around,
                    writers: [write.owner, ...(outer?.writers ?? [])],
                  });
                }
                if (!patch && !split) return output;
                if (write.key) labelled.add(write.key);
                return `<!--askr-writer:${write.key ?? ''}-->${output}`;
              })
              .join('')
          : '';
        // The range tells hydration which nodes are this host's, so an explicit
        // host has one even when empty.
        const kind = patch ? ':p' : split ? ':s' : '';
        const range = `<!--askr-range-start${kind}-->${content}<!--askr-range-end-->`;
        // An unused automatic host renders nothing; a used one whose content
        // is empty keeps its token as the hydration anchor.
        const hostContent = !host.automatic
          ? range
          : !active || !slot.hasValue
            ? ''
            : content === ''
              ? host.token
              : range;
        resolved = resolved.replace(host.token, () => hostContent);
      }
    }
    if (found) continue;
    // Once one is told apart, hydration counts them all. A streamed patch
    // cannot see the host, which was split to wait for it.
    const marked = ctx.patch !== undefined || [...labelled].some(isNamedKey);
    return resolved.replace(SSR_PORTAL_WRITER_TOKEN, (_, key: string) =>
      marked ? createSSRPortalAnchorToken(key) : ''
    );
  }
}
