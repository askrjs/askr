/**
 * Hydration: rendering over server markup with a cursor.
 *
 * While a root's first render hydrates, each container element has a cursor
 * at its next unclaimed child. Creating a text or element node first tries to
 * claim the node under the cursor: an element with the same tag, or a text
 * node (split when the server merged adjacent texts). A node that does not
 * match is created fresh instead. When a container's children are rendered,
 * one commit operation puts the claimed and created nodes in order and
 * removes whatever the server rendered that the client did not. Attributes the
 * client never mentions stay on adopted elements (outside verify mode).
 */

import type { Props } from '../../common/props';
import {
  describeNode,
  describeText,
  domPath,
  type HydrationMismatchInfo,
  type SiblingPositions,
} from '../../common/dom-path';
import { ATTRIBUTE_PROP_PREFIX } from '../../common/dom-properties';
import { getPublicAttributeName } from '../../common/attr-names';
import {
  booleanAttributeValue,
  isSkippedProp,
  keepsFalseValue,
} from '../../common/prop-classification';
import {
  isSSRPortalHydrationAnchor,
  isSSRPortalWriterAnchor,
  type PortalPart,
  portalKey,
  isNamedKey,
  SSR_NESTED_PORTALS,
} from '../../common/portal';
import { RENDERER_BOOKKEEPING_ATTRS } from '../../common/hydration-bookkeeping';
import { getRenderedAttributeName } from './element-attributes';
import { parseEventProp } from './events';
import type { Pass } from './pass';
import { CommitMutationError } from './pass';

export interface HydrationOptions {
  /** The server rendered what portal content wrote to a portal. */
  readonly nestedPortals?: boolean;
  /** Verify mode: adopted elements lose every attribute the client omits. */
  readonly strict: boolean;
  /** Told about each server node that does not match what the client renders. */
  readonly onMismatch?: (info: HydrationMismatchInfo) => void;
  /** Server nodes already reported, so one mismatch is reported once. */
  readonly reported?: WeakSet<Node>;
  /** Mismatch paths start below this node (the application root). */
  readonly root?: Node;
}

/** Server nodes of a portal writer that waits to be activated. */
export interface WaitingPart {
  /** The writer's name, or null when the range names none. */
  readonly key: string | null;
  /** Null when the range names no writer. */
  readonly anchor: Comment | null;
  readonly nodes: Node[];
  /** The names of the parts after it. */
  readonly later: ReadonlySet<string>;
  /** Streamed content, which stands in the boundary and not in the host. */
  readonly away?: boolean;
}

/**
 * Whether the server rendered what portal content wrote. Its render leaves a
 * comment then; without it hydration has no such content to look for.
 */
export function rendersNestedPortals(root: Node): boolean {
  for (let node = root.lastChild; node; node = node.previousSibling) {
    if (node.nodeType === 8 && (node as Comment).data === SSR_NESTED_PORTALS) {
      return true;
    }
  }
  return false;
}

export const DEFAULT_HYDRATION_OPTIONS: HydrationOptions = { strict: false };

interface RangeRun {
  readonly at: Node | null | undefined;
  readonly ranges: HydrationCursor[];
  readonly full: HydrationCursor[];
  readonly hosts: Array<() => readonly PortalPart[]>;
}

export class HydrationCursor {
  private readonly next = new Map<Node, Node | null>();
  // What follows is made when first needed: a portal writer has a cursor of
  // its own, and most use none of it.
  /** Per container: the server node each upcoming claim should take. */
  private plans?: Map<Node, Array<Node | null | undefined>>;
  /**
   * For the paths of this cursor's reports. A boundary activated later has a
   * cursor of its own, so it does not see where siblings used to be.
   */
  private positions?: SiblingPositions;
  /** Whether what this cursor claims is content of a portal's writers. */
  portal = false;
  /** Whether this cursor claims inside a server range. */
  ranged = false;
  /** Where each writer's content stands, in a range the server split. */
  split: Array<{ from: Node; to: Node; key: string }> | null = null;
  /** In such a range: the cursor of each client writer that has one. */
  assigned: Map<number, HydrationCursor> | null = null;
  /** Whether this range or a part of it gave away a node. */
  used = { claimed: false };
  /** From a server node: where a search for resource slots ends without one. */
  private bare?: Map<Node, Node>;
  /** Per container: the adjacent ranges that hosts at one position share. */
  private runs?: Map<Node, RangeRun>;

  constructor(
    private readonly stopAt: Node | null = null,
    private readonly successors = new WeakMap<Node, Node | null>(),
    readonly options: HydrationOptions = DEFAULT_HYDRATION_OPTIONS,
    /** Portal hosts that render once the writers are known. */
    readonly deferred: Array<() => void> = [],
    /**
     * Take the writers that the content of hosts added; false when a host has
     * none to take.
     */
    readonly settling: Array<() => boolean> = [],
    /** Work for once every host has rendered all it is going to. */
    readonly finishing: Array<() => void> = [],
    /** `tbody` and `colgroup` elements of the parser whose content is claimed. */
    readonly wrappers = new Set<Node>()
  ) {}

  /** Run the deferred renders, including those that they add. */
  runDeferred(): void {
    let again = true;
    for (let i = 0, j = 0; again;) {
      while (i < this.deferred.length) this.deferred[i++]();
      again = false;
      for (const settle of this.settling) {
        again = settle() || again;
        // A host it rendered has to render before another adds writers to it.
        while (i < this.deferred.length) this.deferred[i++]();
      }
      // Finishing may defer more, which comes first.
      if (!again && j < this.finishing.length) {
        this.finishing[j++]();
        again = true;
      }
    }
    this.deferred.length = 0;
    this.settling.length = 0;
    this.finishing.length = 0;
  }

  get strict(): boolean {
    return this.options.strict;
  }

  /** Report a server node hydration removes because the client rendered nothing there. */
  reportRemoved(node: Node): void {
    if (
      node.nodeType === 1 ||
      (node.nodeType === 3 && !isInsignificantWhitespace(node as Text))
    ) {
      this.mismatch(node.parentNode ?? node, node, 'nothing');
    }
  }

  /** Report the server node at the cursor that the client does not render. */
  private mismatch(
    container: Node,
    node: Node | null,
    expected: string,
    actual?: string
  ): void {
    const { onMismatch, reported } = this.options;
    if (!onMismatch || !node || reported?.has(node)) return;
    reported?.add(node);
    onMismatch({
      path: domPath(
        node,
        this.options.root ?? null,
        (this.positions ??= new WeakMap())
      ),
      expected,
      actual: actual ?? describeNode(node),
    });
  }

  /**
   * Detached text suffixes retain the server sibling that follows them. The
   * last node of an entered wrapper is followed by what follows the wrapper.
   */
  private followingSibling(node: Node): Node | null {
    if (this.successors.has(node)) return this.successors.get(node)!;
    const parent = node.parentNode;
    return (
      node.nextSibling ??
      (parent && this.wrappers.has(parent)
        ? this.followingSibling(parent)
        : null)
    );
  }

  /** Consume private SSR metadata emitted immediately before a component output. */
  claimResourceSlots(container: Node): string[] | null {
    let node = this.next.has(container)
      ? this.next.get(container)!
      : container.firstChild;
    const start = node;
    // Writers beside each other look past the same anchors.
    const stop = start && this.bare?.get(start);
    if (stop) node = stop;
    for (; node && node !== this.stopAt; node = this.followingSibling(node)) {
      if (node.nodeType === 3 && isInsignificantWhitespace(node as Text)) {
        continue;
      }
      if (node.nodeType !== 8) {
        (this.bare ??= new Map()).set(start!, node);
        return null;
      }
      const match = /^askr-resource:(r:\d+(?:,r:\d+)*)$/.exec(
        (node as Comment).data
      );
      if (match) {
        this.advance(container, node);
        return match[1]!.split(',');
      }
      // Range comments delimit reserved portal output, so they belong to the
      // cursor protocol and must not be skipped by resource metadata lookup.
      if (isRangeMarker(node)) {
        (this.bare ??= new Map()).set(start!, node);
        return null;
      }
    }
    return null;
  }

  /**
   * Take the anchor of the `<Portal>` rendering here: the first untaken one
   * between the content around the cursor. The cursor stays, since hosts
   * reserve ranges on both sides of a writer in either order.
   */
  claimAnchor(container: Node, portal: boolean): Comment | undefined {
    const at = this.next.has(container)
      ? this.next.get(container)!
      : container.firstChild;
    let first: Node | null = at;
    // Where the search of this run of anchors may resume, for each kind.
    let run: Node[] | undefined;
    const kind = portal ? 1 : 0;
    let back = at ? at.previousSibling : container.lastChild;
    for (let depth = 0; back; first = back, back = back.previousSibling) {
      if (back.nodeType !== 8) {
        if (!depth && !isWhitespace(back)) break;
      } else if ((back as Comment).data === RANGE_END) depth++;
      else if (depth) depth -= isRangeStart(back) ? 1 : 0;
      else if (isRangeMarker(back)) break;
      else if ((run = claimedAnchors.get(back))) {
        first = run[kind]!;
        break;
      }
    }
    for (let node = first; node; node = node.nextSibling) {
      if (node.nodeType !== 8) {
        if (!isWhitespace(node)) break;
      } else if (isRangeStart(node)) node = rangeEnd(node);
      else if (isRangeMarker(node)) break;
      else if (claimedAnchors.has(node)) {
        // Writers claim in order, so skip the anchors they took before.
        if (run) continue;
        run = claimedAnchors.get(node)!;
        if (claimedAnchors.has(run[kind]!)) node = run[kind]!;
      } else if (
        isSSRPortalWriterAnchor(node) &&
        isNamedKey(portalKey(node)) !== portal
      ) {
        run ??= [first!, first!];
        run[kind] = node;
        claimedAnchors.set(node, run);
        return node;
      }
    }
    // The client has a writer that the server did not.
    (portal ? extraWriters : unmarkedWriters).add(
      this.options.root ?? container
    );
    return undefined;
  }

  /** Server nodes reserved for a portal host whose writer has not hydrated. */
  heldNodes(container: Node, whole = false): Node[] {
    if (!this.stopAt) return [];
    const from = this.next.has(container)
      ? this.next.get(container)!
      : container.firstChild;
    return this.nodesBetween(from, this.stopAt, whole);
  }

  /**
   * `whole` keeps the comments too, but for portal anchors, which stay where
   * they are: content kept for later is claimed by the ranges inside it.
   */
  private nodesBetween(
    from: Node | null,
    to: Node | null,
    whole = false
  ): Node[] {
    const nodes: Node[] = [];
    for (let node = from; node && node !== to;) {
      if (node.nodeType !== 8 || (whole && !isSSRPortalHydrationAnchor(node))) {
        nodes.push(node);
      }
      node = this.followingSibling(node);
    }
    return nodes;
  }

  /**
   * Reserve the server nodes at `container`'s cursor for a render that runs
   * later. A server range (`askr-range-start` ... `askr-range-end`) is skipped
   * as a whole; the returned cursor claims inside it, or from the reserved
   * position onward when there is no range.
   */
  reserve(container: Node): HydrationCursor {
    let node = this.next.has(container)
      ? this.next.get(container)!
      : container.firstChild;
    // Comments before the range, such as a writer's anchor, do not hide it.
    while (
      node &&
      node !== this.stopAt &&
      (isPatchStart(node) ||
        (node.nodeType === 8 && !isRangeMarker(node)) ||
        (node.nodeType === 3 && isInsignificantWhitespace(node as Text)))
    ) {
      node = this.followingSibling(
        isPatchStart(node) ? this.skipPatch(node) : node
      );
    }
    const start =
      node && node !== this.stopAt && node.nodeType === 8
        ? RANGE_START.exec((node as Comment).data)
        : null;
    if (start) {
      let depth = 0;
      let end: Node | null = node;
      const writers: Comment[] = [];
      for (; end && end !== this.stopAt; end = this.followingSibling(end)) {
        if (!isRangeMarker(end)) continue;
        const { data } = end as Comment;
        if (RANGE_START.test(data)) depth++;
        else if (data !== RANGE_END) {
          if (depth === 1) writers.push(end as Comment);
        } else if (--depth === 0) break;
      }
      if (end && end !== this.stopAt) {
        this.next.set(container, this.followingSibling(end));
        const inner = this.within(end);
        inner.next.set(container, this.followingSibling(node!));
        inner.ranged = true;
        if (start[1] === ':s') {
          inner.split = writers.map((from, index) => ({
            from,
            to: writers[index + 1] ?? end!,
            key: from.data.slice(from.data.indexOf(':') + 1),
          }));
        }
        return inner;
      }
    }
    const later = this.within(this.stopAt);
    later.next.set(container, node);
    return later;
  }

  /**
   * Give writers their server nodes. In a range the server split, a writer
   * claims the part with its name, and a writer in a streamed patch the content
   * of that name there, at one host of a portal only. Returns the names taken
   * from this range.
   */
  assignParts(container: Node, host: () => readonly PortalPart[]): Set<object> {
    const writers = host();
    // By host that reaches a part claimed here: its writers.
    const ids: HostWriters = new Map();
    this.portal = true;
    const split = this.split;
    const assigned = new Map<number, HydrationCursor>();
    const taken = new Set<object>();
    const root = this.options.root ?? container;
    let index: ReturnType<typeof indexWriters> | undefined;
    // By name, so that many writers do not each search all the parts.
    const named = new Map<string, NonNullable<typeof split>>();
    for (const part of split ?? []) {
      const same = named.get(part.key);
      if (same) same.push(part);
      else named.set(part.key, [part]);
    }
    // A range that names no writer holds what the only one wrote. With more
    // here, or one the server did not have, nothing says whose it is.
    const unknown = !split && (writers.length > 1 || extraWriters.has(root));
    for (const { id, anchor } of writers) {
      const key = anchor ? portalKey(anchor) : '';
      const streamed = key.includes('/');
      if (!split && !streamed) {
        if (unknown) assigned.set(id, this.claimingNothing(container));
        continue;
      }
      // An anchor may have gone to another's writer: claim nothing by name.
      const { agree, content } = (index ??= indexWriters(
        root,
        this.options.nestedPortals
      ));
      const own = agree || !key ? named.get(key)?.shift() : undefined;
      if (own) taken.add(own);
      let from = streamed && agree ? content.get(key) : undefined;
      // Two hosts of a portal would take the same nodes, and one lose them.
      if (from && !own && !takesStreamed(this.options, from, id, host, ids)) {
        from = undefined;
      }
      const part = own ?? (from && patchPart(from, this.options.reported));
      assigned.set(
        id,
        part
          ? this.claimingFrom(
              container,
              this.followingSibling(part.from),
              part.to
            )
          : this.claimingNothing(container)
      );
    }
    this.assigned = split || assigned.size ? assigned : null;
    return taken;
  }

  /** Whether the writers under the root are still those the server had. */
  writersAgree(): boolean {
    return indexWriters(this.options.root!, this.options.nestedPortals).agree;
  }

  /** A cursor over the server nodes from `from` up to `to`. */
  claimingFrom(
    container: Node,
    from: Node | null,
    to: Node | null
  ): HydrationCursor {
    const cursor = this.within(to);
    cursor.next.set(container, from);
    cursor.used = this.used;
    return cursor;
  }

  /**
   * The server content of writers that wait to be activated, by their names,
   * in the order it stands in. It stays until each of them writes.
   */
  waitingParts(
    container: Node,
    taken: ReadonlySet<object>,
    known: number,
    defaultHost: boolean
  ): WaitingPart[] {
    const root = this.options.root ?? container;
    const { waiting, content } = indexWriters(root, this.options.nestedPortals);
    let parts: WaitingPart[] = [];
    if (this.split) {
      parts = this.split.flatMap((part, index, split) => {
        const anchor = waiting.get(part.key);
        if (!anchor || taken.has(part)) return [];
        const nodes = this.nodesBetween(
          this.followingSibling(part.from),
          part.to,
          true
        );
        const later = new Set(split.slice(index + 1).map(({ key }) => key));
        return [{ key: part.key, anchor, nodes, later }];
      });
    } else if (!known && this.ranged) {
      // A range that names no writer is that of the only one, and no comment
      // says which boundary it waits in.
      this.used.claimed = true;
      const nodes = this.heldNodes(container, true);
      // Only a `<Portal>` says where it waits: by its anchor, which is not named.
      const own =
        defaultHost && [...waiting].find(([key]) => !isNamedKey(key))?.[1];
      parts = [{ key: null, anchor: own || null, nodes, later: new Set() }];
    }
    for (const [key, anchor] of waiting) {
      const from = key.includes('/') && content.get(key);
      if (!from) continue;
      const part = patchPart(from);
      const nodes = this.nodesBetween(part.from.nextSibling, part.to, true);
      parts.push({ key, anchor, nodes, later: new Set(), away: true });
    }
    return parts.filter((part) =>
      part.nodes.some((node) => node.nodeType !== 8)
    );
  }

  /**
   * Reserve the range of a host that renders later; the result takes it, or
   * null. Adjacent ranges are shared by the hosts that reach them, so that an
   * empty host on one side only does not move the others: they pair up in
   * order, or else each host with writers takes the first range with content
   * that no host before it took a node from. A split range says whose it is, so
   * a host none of whose writers it names leaves it.
   */
  reserveHost(
    container: Node,
    writers: () => readonly PortalPart[]
  ): () => HydrationCursor | null {
    let run = this.runs?.get(container);
    if (!run || run.at !== this.next.get(container)) {
      const ranges: HydrationCursor[] = [];
      for (;;) {
        const range = this.reserve(container);
        if (!range.ranged) break;
        ranges.push(range);
      }
      run = {
        at: this.next.get(container),
        ranges,
        full: ranges.filter((range) =>
          this.options.nestedPortals
            ? range.holdsContent(container)
            : range.peek(container)
        ),
        hosts: [],
      };
      (this.runs ??= new Map()).set(container, run);
    }
    const { ranges, full, hosts } = run;
    for (const range of ranges) {
      for (const { from } of range.split ?? []) {
        reachedBy(this.options, from).hosts.add(writers);
      }
    }
    const index = hosts.push(writers) - 1;
    return () => {
      const own = ranges.length === hosts.length ? ranges[index] : null;
      // As many on both sides can still be other hosts: a writer's host passes
      // over an empty range, unless a boundary may still fill it.
      const written = writers();
      if (own && (own.split || full.includes(own) || !written.length)) {
        return own;
      }
      if (!written.length) return null;
      const names = new Set(
        written.map(({ anchor }) => anchor && portalKey(anchor))
      );
      return (
        full.find(
          (range) =>
            !range.used.claimed &&
            (range.split?.some((part) => names.has(part.key)) ?? true)
        ) ?? own
      );
    };
  }

  /**
   * Whether the server wrote something here: nodes, or the places of writers
   * whose content went to another host.
   */
  holdsContent(container: Node): boolean {
    if (this.peek(container)) return true;
    let node = this.next.get(container) ?? null;
    for (; node && node !== this.stopAt; node = this.followingSibling(node)) {
      if (isSSRPortalWriterAnchor(node)) return true;
    }
    return false;
  }

  /** The server nodes left here are replaced as expected: do not report them. */
  expectRebuild(container: Node): void {
    for (const node of this.heldNodes(container)) {
      this.options.reported?.add(node);
    }
  }

  /** A cursor that claims no server node. */
  claimingNothing(container: Node): HydrationCursor {
    return this.claimingFrom(container, null, null);
  }

  private within(stopAt: Node | null): HydrationCursor {
    const cursor = new HydrationCursor(
      stopAt,
      this.successors,
      this.options,
      this.deferred,
      this.settling,
      this.finishing,
      this.wrappers
    );
    cursor.portal = this.portal;
    return cursor;
  }

  /** `wanted` keeps the formatting whitespace a client text is looking for. */
  private peek(container: Node, wanted?: string): Node | null {
    let node = this.next.has(container)
      ? this.next.get(container)!
      : container.firstChild;
    node = this.content(node, wanted);
    return node === this.stopAt ? null : node;
  }

  /**
   * Past what carries no content of the render: comments, whitespace and the
   * ranges a streamed patch wrote, which only their writers claim.
   */
  private content(node: Node | null, wanted?: string): Node | null {
    while (
      node &&
      node !== this.stopAt &&
      (node.nodeType === 8 ||
        (node.nodeType === 3 &&
          isInsignificantWhitespace(node as Text) &&
          !(wanted && (node as Text).data.startsWith(wanted))))
    ) {
      node = this.followingSibling(
        isPatchStart(node) ? this.skipPatch(node) : node
      );
    }
    return node;
  }

  /** The end of a streamed range, whose nodes may be built anew. */
  private skipPatch(start: Node): Node {
    const end = rangeEnd(start);
    for (let node = start; node !== end; node = node.nextSibling!) {
      if (node.nodeType !== 8) this.options.reported?.add(node);
    }
    return end;
  }

  /**
   * Follow the plan for `container`: false when the next client node has no
   * server counterpart, otherwise move the cursor to the planned server node.
   */
  private takePlanned(container: Node): boolean {
    const plan = this.plans?.get(container);
    if (!plan) return true;
    const step = plan.pop();
    if (plan.length === 0) this.plans!.delete(container);
    if (step === null) return false;
    if (step !== undefined) this.next.set(container, step);
    return true;
  }

  /**
   * Match the client's `expected` child list against the server nodes at
   * `container`'s cursor, so an extra node on either side costs only itself.
   * `expected` holds an element's tag and namespace, or `null` for a text.
   * Without a plan the cursor claims greedily, node by node.
   */
  plan(
    container: Node,
    expected: ReadonlyArray<{ tag: string; ns: string | null } | null>
  ): void {
    // A plan sees the parser's `tbody` and not the rows in it.
    if ((container as Element).localName === 'table') {
      const tags = ['tr', 'col'].filter((tag) =>
        expected.some((token) => token?.tag === tag)
      );
      const wrapped = Array.from((container as Element).children).some(
        (child) => tags.some((tag) => isParserWrapper(container, child, tag))
      );
      if (wrapped) return;
    }
    const server: Node[] = [];
    let node = this.peek(container);
    while (node && node !== this.stopAt) {
      if (node.nodeType === 1 || node.nodeType === 3) server.push(node);
      node = this.content(this.followingSibling(node));
    }
    // Adjacent client texts are one server text node.
    const tokens: Array<{ tag: string; ns: string | null } | null> = [];
    const owner: number[] = [];
    for (let i = 0; i < expected.length; i++) {
      if (expected[i] === null && i > 0 && expected[i - 1] === null) {
        owner.push(tokens.length - 1);
        continue;
      }
      owner.push(tokens.length);
      tokens.push(expected[i]);
    }
    const matched = alignChildren(tokens, server);
    if (!matched) return;
    const plan: Array<Node | null | undefined> = [];
    for (let i = 0; i < expected.length; i++) {
      const token = owner[i];
      const target = matched[token];
      const continuation = i > 0 && owner[i - 1] === token;
      plan.push(continuation ? (target === null ? null : undefined) : target);
    }
    // Taken from the end: removing from the front copies the whole plan.
    (this.plans ??= new Map()).set(container, plan.reverse());
  }

  private advance(container: Node, node: Node): void {
    this.used.claimed = true;
    this.next.set(container, this.followingSibling(node));
  }

  claimElement(
    container: Node,
    tag: string,
    namespace: string | null,
    props: Props = {}
  ): Element | null {
    const planned = this.takePlanned(container);
    let node = this.peek(container);
    if (node && isParserWrapper(container, node, tag)) {
      // Rows and columns written directly in a table are claimed where the
      // parser put them, and `syncChildren` moves them to the table.
      this.wrappers.add(node);
      this.next.set(container, node.firstChild);
      node = this.peek(container);
    }
    if (!planned || !node || node.nodeType !== 1) {
      this.mismatch(container, node, `<${tag}>`);
      return null;
    }
    const el = node as Element;
    // Which writer wrote what is told by position, which misleads where the
    // browser has other writers. A field is not given to one it does not name.
    if (!isElementMatch(el, tag, namespace)) {
      this.mismatch(container, node, `<${tag}>`);
      return null;
    }
    const other = this.portal ? otherField(el, props) : null;
    if (other) {
      this.mismatch(container, node, other.expected, other.actual);
      return null;
    }
    this.advance(container, el);
    return el;
  }

  /**
   * Claim a text node for `text`. A server text that begins with `text` is
   * split so the remainder stays claimable by the next text; any other
   * server text is claimed and corrected at commit.
   */
  claimText(container: Node, text: string): Text | null {
    // The server writes nothing for an empty text, and no plan includes one.
    if (text === '') return null;
    const planned = this.takePlanned(container);
    const node = this.peek(container, text);
    if (!planned || !node || node.nodeType !== 3) {
      this.mismatch(container, node, describeText(text));
      return null;
    }
    const textNode = node as Text;
    if (textNode.data.length > text.length && textNode.data.startsWith(text)) {
      // The adopted node is live DOM. Keep the unclaimed suffix detached so
      // a discarded render never changes the server tree; syncChildren places
      // it only when the hydration pass commits.
      const remainder = document.createTextNode(
        textNode.data.slice(text.length)
      );
      this.used.claimed = true;
      this.successors.set(remainder, this.followingSibling(textNode));
      this.next.set(container, remainder);
      return textNode;
    }
    this.advance(container, textNode);
    return textNode;
  }
}

function isElementMatch(
  el: Element,
  tag: string,
  namespace: string | null
): boolean {
  const expectedNs = namespace ?? 'http://www.w3.org/1999/xhtml';
  const matchesTag =
    expectedNs === 'http://www.w3.org/1999/xhtml'
      ? el.localName === tag.toLowerCase()
      : el.localName === tag;
  return matchesTag && (el.namespaceURI ?? expectedNs) === expectedNs;
}

/** What holds text the user typed, or a choice they made. */
function holdsUserState(el: Element): boolean {
  const name = el.localName;
  if (name === 'input' || name === 'textarea' || name === 'select') return true;
  const editable = el.getAttribute('contenteditable');
  return editable !== null && editable !== 'false';
}

/** An attribute value as it reads once the parser has had the markup. */
function parsed(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/[\0\uD800-\uDFFF]/gu, '\uFFFD');
}

/**
 * Attribute `name` as `props` have the server write it, or `null` when they
 * write none; `undefined` for a value that is read later.
 */
function servedAttribute(
  props: Props,
  name: string
): string | null | undefined {
  for (const key in props) {
    const written = getPublicAttributeName(key);
    if (written.toLowerCase() !== name || isSkippedProp(key)) continue;
    const value = props[key];
    if (typeof value === 'function') return undefined;
    if (typeof value === 'object' && value !== null) return undefined;
    if (value === undefined || value === null) continue;
    if (value === false && !keepsFalseValue(written)) continue;
    return parsed(
      value === true ? booleanAttributeValue(written) : String(value)
    );
  }
  return null;
}

/**
 * Where `el` is not the field `props` render: the attributes that tell fields
 * apart, as both sides have them.
 */
function otherField(
  el: Element,
  props: Props
): { expected: string; actual: string } | null {
  if (!holdsUserState(el)) return null;
  const type = (el as HTMLInputElement).type;
  const names =
    type === 'radio' || type === 'checkbox'
      ? ['id', 'name', 'type', 'value']
      : ['id', 'name', 'type'];
  let expected = '';
  let actual = '';
  for (const name of names) {
    const want = servedAttribute(props, name);
    const attribute = el.getAttribute(name);
    const have = attribute === null ? null : parsed(attribute);
    if (want === undefined || want === have) continue;
    if (want !== null) expected += ` ${name}=${JSON.stringify(want)}`;
    if (have !== null) actual += ` ${name}=${JSON.stringify(have)}`;
  }
  if (!expected && !actual) return null;
  return {
    expected: `<${el.localName}${expected}>`,
    actual: `<${el.localName}${actual}>`,
  };
}

/**
 * Whether `node` is what the HTML parser puts around a `tag` written directly
 * in a `table`.
 */
function isParserWrapper(container: Node, node: Node, tag: string): boolean {
  const wrapper = tag === 'tr' ? 'tbody' : tag === 'col' ? 'colgroup' : null;
  if (!wrapper || (container as Element).localName !== 'table') return false;
  const el = node as Element;
  return (
    el.localName === wrapper &&
    !el.attributes.length &&
    Array.from(el.children).some((child) => child.localName === tag)
  );
}

/**
 * Move the content of the parser's wrappers into `container`, where the client
 * renders it. Returns how to put it back.
 */
function unwrap(container: Node, wrappers: readonly Node[]): () => void {
  const contents = wrappers.map((wrapper) => Array.from(wrapper.childNodes));
  const focused = focusedElement(container);
  // An editor's selection is the document's, which a removed node loses.
  const selection = (focused as HTMLElement | null)?.isContentEditable
    ? container.ownerDocument!.getSelection()
    : null;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  const target = container as Node & {
    moveBefore?: (node: Node, child: Node | null) => void;
  };
  for (const wrapper of wrappers) {
    while (wrapper.firstChild) {
      // Where the engine has it, a move that keeps focus and selection.
      if (target.moveBefore && wrapper.isConnected) {
        target.moveBefore(wrapper.firstChild, wrapper);
      } else target.insertBefore(wrapper.firstChild, wrapper);
    }
    target.removeChild(wrapper);
  }
  restoreFocus(focused);
  if (anchorNode && focusNode) {
    selection!.setBaseAndExtent(
      anchorNode,
      anchorOffset!,
      focusNode,
      focusOffset!
    );
  }
  return () => {
    wrappers.forEach((wrapper, index) => {
      restoreChildren(wrapper, contents[index]);
    });
  };
}

function tokenMatches(
  token: { tag: string; ns: string | null } | null,
  node: Node
): boolean {
  return token === null
    ? node.nodeType === 3
    : node.nodeType === 1 &&
        isElementMatch(node as Element, token.tag, token.ns);
}

/** Largest table the alignment will fill (cells). */
const MAX_ALIGNMENT_CELLS = 250_000;

/**
 * Pair client tokens with server nodes by a longest common subsequence after
 * trimming the common prefix and suffix. Returns, per token, its server node
 * or `null`; or `undefined` when the lists are too large to align.
 */
function alignChildren(
  tokens: ReadonlyArray<{ tag: string; ns: string | null } | null>,
  server: readonly Node[]
): Array<Node | null> | undefined {
  const result: Array<Node | null> = Array.from(
    { length: tokens.length },
    () => null
  );
  let start = 0;
  while (
    start < tokens.length &&
    start < server.length &&
    tokenMatches(tokens[start], server[start])
  ) {
    result[start] = server[start];
    start++;
  }
  let endT = tokens.length;
  let endS = server.length;
  while (
    endT > start &&
    endS > start &&
    tokenMatches(tokens[endT - 1], server[endS - 1])
  ) {
    result[endT - 1] = server[endS - 1];
    endT--;
    endS--;
  }
  const n = endT - start;
  const m = endS - start;
  if (n === 0 || m === 0) return result;
  if ((n + 1) * (m + 1) > MAX_ALIGNMENT_CELLS) return undefined;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = tokenMatches(tokens[start + i], server[start + j])
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (
      tokenMatches(tokens[start + i], server[start + j]) &&
      table[i * width + j] === table[(i + 1) * width + j + 1] + 1
    ) {
      result[start + i] = server[start + j];
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return result;
}

type HostWriters = Map<() => readonly PortalPart[], Set<number>>;

const claimedAnchors = new WeakMap<Node, Node[]>();
/**
 * Per hydration, by the comment before a writer's content: the hosts that reach
 * it in a range of their own, and by writer the host that took it streamed.
 */
const reached = new WeakMap<
  HydrationOptions,
  WeakMap<
    Node,
    {
      hosts: Set<() => readonly PortalPart[]>;
      taken: Map<number, () => readonly PortalPart[]>;
    }
  >
>();

function reachedBy(options: HydrationOptions, from: Node) {
  let nodes = reached.get(options);
  if (!nodes) reached.set(options, (nodes = new WeakMap()));
  let at = nodes.get(from);
  if (!at) nodes.set(from, (at = { hosts: new Set(), taken: new Map() }));
  return at;
}

/** False when another host of the writer's portal has the content at `from`. */
function takesStreamed(
  options: HydrationOptions,
  from: Node,
  id: number,
  host: () => readonly PortalPart[],
  ids: HostWriters
): boolean {
  const { hosts, taken } = reachedBy(options, from);
  for (const other of hosts) {
    if (other === host) continue;
    let theirs = ids.get(other);
    if (!theirs) {
      ids.set(other, (theirs = new Set(other().map((part) => part.id))));
    }
    if (theirs.has(id)) return false;
  }
  if (!taken.has(id)) taken.set(id, host);
  return taken.get(id) === host;
}
/** Roots where a `<Portal>` found no anchor, and where another writer did. */
const extraWriters = new WeakSet<Node>();
const unmarkedWriters = new WeakSet<Node>();
const attempted = new WeakSet<Node>();

/** A root is hydrating: forget what an attempt that failed had claimed. */
export function beginHydration(root: Node): void {
  if (!attempted.has(root)) {
    attempted.add(root);
    return;
  }
  extraWriters.delete(root);
  unmarkedWriters.delete(root);
  const comments = root.ownerDocument!.createTreeWalker(root, 128);
  while (comments.nextNode()) claimedAnchors.delete(comments.currentNode);
}

/** What one walk over `root` says about its portal writers. */
function indexWriters(root: Node, nestedPortals: boolean | undefined) {
  /** The anchors of the writers that wait to be activated, by name. */
  const waiting = new Map<string, Comment>();
  /** The comment before each writer's content, by name. */
  const content = new Map<string, Node>();
  let unclaimed = false;
  let named = false;
  /** For each host range the walk is in: the writer whose part it is in. */
  const ranges: string[] = [];
  /** Anchors inside portal content, with the writers whose content they are in. */
  const nested: Array<[key: string, within: string[]]> = [];
  /** The writers whose content writes; '' for one that no comment names. */
  const writing = new Set<string>();
  /** The writers that portal content holds. */
  const inContent = new Set<Node>();
  const walker = root.ownerDocument!.createTreeWalker(root, 128);
  for (let node; (node = walker.nextNode() as Comment | null);) {
    // Ranges are only followed for content that content wrote.
    if (nestedPortals && RANGE_START.test(node.data)) ranges.push('');
    else if (node.data === RANGE_END) ranges.pop();
    else if (node.data.startsWith(WRITER_PREFIX)) {
      const key = node.data.slice(WRITER_PREFIX.length);
      if (ranges.length) ranges[ranges.length - 1] = key;
      if (!content.has(key)) content.set(key, node);
    } else if (isSSRPortalWriterAnchor(node)) {
      const key = portalKey(node);
      named ||= isNamedKey(key);
      for (const writer of ranges) writing.add(writer);
      if (ranges.length) inContent.add(node);
      // One that is not activated yet will take its own.
      if (node.parentElement?.closest('[data-skip-hydrate]')) {
        waiting.set(key, node);
      } else if (ranges.length) {
        // In a range stands portal content, whose writers may be yet to come.
        nested.push([key, [...ranges]]);
      } else unclaimed ||= !claimedAnchors.has(node);
    }
  }
  // What a waiting writer's content writes waits with it, level by level.
  for (let found = true; found;) {
    found = false;
    for (const [key, within] of nested) {
      const writer = within.find((name) => waiting.has(name));
      if (writer !== undefined && !waiting.has(key)) {
        waiting.set(key, waiting.get(writer)!);
        found = true;
      }
    }
  }
  // Whether each writer took its own anchor. Otherwise one may have gone to
  // another's writer. Writers other than `<Portal>` have none unless named.
  const agree =
    !unclaimed &&
    !extraWriters.has(root) &&
    !(named && unmarkedWriters.has(root));
  return { waiting, content, agree, writing, inContent };
}

const writersByHydration = new WeakMap<
  HydrationOptions,
  ReturnType<typeof indexWriters>
>();

/**
 * Whether a writer in `element` has server content that writes to a portal.
 * Nothing says where such content waits, so its writer is not left to wait.
 */
export function writesThroughContent(
  root: Node,
  element: Element,
  options: HydrationOptions
): boolean {
  let index = writersByHydration.get(options);
  if (!index) {
    writersByHydration.set(options, (index = indexWriters(root, true)));
  }
  const { writing, inContent } = index;
  if (!writing.size) return false;
  const walker = element.ownerDocument.createTreeWalker(element, 128);
  for (let node; (node = walker.nextNode());) {
    if (
      isSSRPortalWriterAnchor(node) &&
      (inContent.has(node) || writing.has(portalKey(node)) || writing.has(''))
    ) {
      return true;
    }
  }
  return false;
}

const RANGE_START = /^askr-range-start(:[sp])?$/;
const RANGE_END = 'askr-range-end';
/** Where a writer's part starts in a split range. */
const WRITER_PREFIX = 'askr-writer:';

function isRangeMarker(node: Node): boolean {
  if (node.nodeType !== 8) return false;
  const data = (node as Comment).data;
  return (
    data === RANGE_END ||
    RANGE_START.test(data) ||
    data.startsWith(WRITER_PREFIX)
  );
}

export function isFormattingWhitespace(text: string): boolean {
  return text.trim() === '' && text.includes('\n');
}

function isRangeStart(node: Node): boolean {
  return RANGE_START.test((node as Comment).data);
}

function isPatchStart(node: Node): boolean {
  return node.nodeType === 8 && (node as Comment).data === 'askr-range-start:p';
}

/** The comment that closes the range `from` opens. */
function rangeEnd(from: Node): Node {
  let to = from;
  for (let depth = 0; to.nextSibling; to = to.nextSibling) {
    if (to.nodeType !== 8) continue;
    if (isRangeStart(to)) depth++;
    else if ((to as Comment).data === RANGE_END && --depth === 0) break;
  }
  return to;
}

/**
 * The content named `key` in a streamed range: what follows its comment. The
 * key holds the response's token, so page content cannot name one.
 */
function patchPart(
  from: Node,
  reported?: WeakSet<Node>
): { from: Node; to: Node | null } {
  let to = from.nextSibling;
  for (let depth = 0; to; to = to.nextSibling) {
    if (to.nodeType !== 8) reported?.add(to);
    else if (isRangeStart(to)) depth++;
    else if (depth) depth -= (to as Comment).data === RANGE_END ? 1 : 0;
    else if (isRangeMarker(to)) break;
  }
  return { from, to };
}

function isWhitespace(node: Node): boolean {
  return node.nodeType === 3 && isInsignificantWhitespace(node as Text);
}

function isInsignificantWhitespace(node: Text): boolean {
  return isFormattingWhitespace(node.data);
}

/**
 * Put `container`'s content in the order `expected`, removing any server
 * node that was not claimed. Nodes after `stopAt` are left alone.
 *
 * Portal range markers are removed first: moving an adopted element past one
 * would take the focus from it.
 */
export function syncChildren(
  pass: Pass,
  container: Node,
  expected: readonly Node[],
  stopAt: Node | null = null,
  cursor?: HydrationCursor
): void {
  // SSR portal anchors stay where the server put them. Hydration normally
  // claims nodes in their existing order, so avoid copying every container's
  // children into an undo snapshot when no DOM write is needed.
  const markers = new Set<Node>();
  const skipAnchors = (node: Node | null): Node | null => {
    while (node && node !== stopAt) {
      if (isRangeMarker(node)) markers.add(node);
      else if (!isSSRPortalHydrationAnchor(node)) break;
      node = node.nextSibling;
    }
    return node;
  };
  let at = skipAnchors(container.firstChild);
  let alreadySynchronized = true;
  for (const node of expected) {
    if (node !== at) {
      alreadySynchronized = false;
      break;
    }
    at = skipAnchors(node.nextSibling);
  }
  // Only a table has them, and the set holds those of every table.
  const wrappers =
    (container as Element).localName === 'table' && cursor?.wrappers.size
      ? Array.from((container as Element).children).filter((child) =>
          cursor.wrappers.has(child)
        )
      : [];
  if (alreadySynchronized && (!at || at === stopAt)) {
    if (markers.size) removeMarkers(pass, container, markers);
    return;
  }

  const previous = Array.from(container.childNodes);
  let rewrap: (() => void) | undefined;
  pass.onReversibleCommit(() => {
    restoreChildren(container, previous);
    rewrap?.();
  });

  try {
    if (wrappers.length) rewrap = unwrap(container, wrappers);
    for (let node = container.firstChild; node && node !== stopAt;) {
      const next = node.nextSibling;
      if (isRangeMarker(node)) container.removeChild(node);
      node = next;
    }
    const wanted = new Set(expected);
    const discard = (node: Node) => {
      cursor?.reportRemoved(node);
      container.removeChild(node);
    };
    at = skipAnchors(container.firstChild);
    const focused = container.ownerDocument?.activeElement;
    for (const node of expected) {
      // Unclaimed nodes go first: moving an adopted one past them would take
      // the focus from it.
      while (at && at !== stopAt && at !== node && !wanted.has(at)) {
        const next = skipAnchors(at.nextSibling);
        discard(at);
        at = next;
      }
      if (node !== at && node.parentNode === container) {
        if (node.contains(focused!)) at = makeWay(container, at, node, stopAt);
      }
      if (node === at) {
        at = skipAnchors(at.nextSibling);
      } else {
        container.insertBefore(node, at);
      }
    }
    while (at && at !== stopAt) {
      const next = at.nextSibling;
      if (!isSSRPortalHydrationAnchor(at)) discard(at);
      at = next;
    }
  } catch (error) {
    throw new CommitMutationError(error);
  }
}

/** Remove the range markers of a container that needs no other change. */
function removeMarkers(
  pass: Pass,
  container: Node,
  markers: ReadonlySet<Node>
): void {
  const removed: Array<[Node, Node | null]> = [];
  pass.onReversibleCommit(() => {
    for (let index = removed.length - 1; index >= 0; index--) {
      container.insertBefore(...removed[index]);
    }
  });
  try {
    for (const marker of markers) {
      const next = marker.nextSibling;
      container.removeChild(marker);
      removed.push([marker, next]);
    }
  } catch (error) {
    throw new CommitMutationError(error);
  }
}

/**
 * Move what stands between the cursor and the focused `node` behind it, since
 * moving `node` would take the focus. Does nothing unless `node` follows.
 */
function makeWay(
  container: Node,
  at: Node | null,
  node: Node,
  stopAt: Node | null
): Node | null {
  const between: Node[] = [];
  let next = at;
  for (; next && next !== stopAt && next !== node; next = next.nextSibling) {
    if (!isSSRPortalHydrationAnchor(next)) between.push(next);
  }
  if (next !== node) return at;
  for (const other of between) container.insertBefore(other, stopAt);
  return node;
}

/** What has the focus where `node` stands, which may be a shadow root. */
export function focusedElement(node: Node): Element | null {
  return (node.getRootNode() as Document | ShadowRoot).activeElement ?? null;
}

/**
 * Give the focus back to `element` if moving content lost it. A focus that the
 * application set meanwhile stays.
 */
export function restoreFocus(element: Element | null | undefined): void {
  if (!element?.isConnected) return;
  const { activeElement, body } = element.ownerDocument;
  // The body is where a lost focus lands.
  if (element === body) return;
  if (!activeElement || activeElement === body) {
    (element as HTMLElement).focus?.({ preventScroll: true });
  }
}

function restoreChildren(container: Node, previous: readonly Node[]): void {
  for (let index = 0; index < previous.length; index++) {
    const current = container.childNodes[index] ?? null;
    if (current !== previous[index]) {
      container.insertBefore(previous[index], current);
    }
  }
  while (container.childNodes.length > previous.length) {
    container.removeChild(container.lastChild!);
  }
}

/** Attribute names `props` renders on `el`. */
function renderedAttributes(el: Element, props: Props): Set<string> {
  const names = new Set<string>();
  if (el.localName === 'option') {
    const parent = el.parentElement;
    const select =
      parent?.localName === 'optgroup' ? parent.parentElement : parent;
    if (select?.localName === 'select' && select.hasAttribute('value')) {
      names.add('selected');
    }
  }
  for (const key in props) {
    if (isSkippedProp(key) || parseEventProp(key)) continue;
    const value = props[key];
    if (typeof value !== 'function') {
      if (value === null || value === undefined) continue;
      if (value === false && !keepsFalseValue(key)) continue;
    }
    if (key === 'className') {
      names.add('class');
      continue;
    }
    const name = key.startsWith(ATTRIBUTE_PROP_PREFIX)
      ? key.slice(ATTRIBUTE_PROP_PREFIX.length)
      : key;
    names.add(getRenderedAttributeName(el, name));
  }
  return names;
}

/** Attribute names for props the client names but does not render. */
function retiredAttributes(el: Element, props: Props): Set<string> {
  const names = new Set<string>();
  for (const key in props) {
    if (isSkippedProp(key) || parseEventProp(key)) continue;
    const value = props[key];
    if (typeof value === 'function') continue;
    if (value !== null && value !== undefined) {
      if (value !== false || keepsFalseValue(key)) continue;
    }
    if (key === 'className') {
      names.add('class');
      continue;
    }
    const name = key.startsWith(ATTRIBUTE_PROP_PREFIX)
      ? key.slice(ATTRIBUTE_PROP_PREFIX.length)
      : key;
    names.add(getRenderedAttributeName(el, name));
  }
  return names;
}

/**
 * Remove server attributes from an adopted element. Attributes the client
 * never mentions (a theme attribute, a browser extension's marker) stay; the
 * renderers' own bookkeeping goes, and so does an attribute the client names
 * with an empty value. Verify mode (`strict`) removes everything the client
 * does not render, so a mismatched attribute is visible.
 */
export function removeUnrenderedAttributes(
  el: Element,
  props: Props,
  strict: boolean,
  beforeRemove?: (attributes: readonly Attr[]) => void
): void {
  let removed: Attr[];
  if (strict) {
    const keep = renderedAttributes(el, props);
    removed = Array.from(el.attributes).filter(
      (attribute) => !keep.has(attribute.name)
    );
  } else {
    const retired = retiredAttributes(el, props);
    const rendered = renderedAttributes(el, props);
    removed = Array.from(el.attributes).filter(
      (attribute) =>
        (RENDERER_BOOKKEEPING_ATTRS.includes(attribute.name) &&
          !rendered.has(attribute.name)) ||
        retired.has(attribute.name)
    );
  }
  beforeRemove?.(removed);
  for (const attribute of removed) el.removeAttribute(attribute.name);
}
