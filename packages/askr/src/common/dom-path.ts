/** Hydration mismatch description: where it is, and what differed. */
export interface HydrationMismatchInfo {
  /** Selector-like path to the first differing node, e.g. `main > div:nth-child(2) > p`. */
  path: string;
  /** What the client expected at that position. */
  expected: string;
  /** What the server markup had there. */
  actual: string;
}

/**
 * Each element's place among its parent's element children, read once per
 * parent: walking the siblings for every path takes quadratic time.
 */
export type SiblingPositions = WeakMap<Node, Map<Node, number>>;

function positionsIn(
  parent: Node,
  element: Node,
  cache?: SiblingPositions
): Map<Node, number> {
  let positions = cache?.get(parent);
  if (positions?.has(element)) return positions;
  positions = new Map();
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) positions.set(child, positions.size + 1);
  }
  cache?.set(parent, positions);
  return positions;
}

/**
 * A selector-like path from the children of `root` down to `node`. An element
 * with sibling elements carries `:nth-child(n)`; a text node is `#text`.
 */
export function domPath(
  node: Node,
  root: Node | null = null,
  cache?: SiblingPositions
): string {
  const segments: string[] = [];
  let templates: HTMLTemplateElement[] | null = null;
  for (
    let current: Node | null = node;
    current &&
    current !== root &&
    (current.parentNode || current.nodeType === 11);
    current = current.parentNode
  ) {
    // A template's content has no parent: go on from the template.
    if (current.nodeType === 11) {
      templates ??= templatesIn(root);
      const content: Node = current;
      current = templates.find((each) => each.content === content) ?? current;
      if (current === content) break;
    }
    if (current.nodeType === 1) {
      const element = current as Element;
      const tag = element.localName;
      const positions = positionsIn(element.parentNode!, element, cache);
      const position = positions.get(element);
      const total = positions.size;
      segments.push(total > 1 ? `${tag}:nth-child(${position})` : tag);
    } else if (current.nodeType === 3) {
      segments.push('#text');
    }
  }
  return segments.reverse().join(' > ');
}

/** The templates below `root`, those in other templates' content included. */
function templatesIn(
  root: Node | null,
  out: HTMLTemplateElement[] = []
): HTMLTemplateElement[] {
  const found = (root as ParentNode | null)?.querySelectorAll('template');
  for (const template of Array.from(found ?? [])) {
    if (!template.content) continue;
    out.push(template);
    templatesIn(template.content, out);
  }
  return out;
}

const TEXT_LIMIT = 40;

/** `<tag>` for an element and `"text"` for a text node. */
export function describeNode(node: Node | null | undefined): string {
  if (!node) return 'nothing';
  if (node.nodeType === 1) return `<${(node as Element).localName}>`;
  if (node.nodeType === 3) return describeText((node as Text).data);
  return `#${node.nodeName.toLowerCase()}`;
}

export function describeText(data: string): string {
  const text =
    data.length > TEXT_LIMIT ? `${data.slice(0, TEXT_LIMIT)}...` : data;
  return `"${text}"`;
}

/** The message of a hydration mismatch error. */
export function formatHydrationMismatch(
  info: HydrationMismatchInfo,
  reason: string
): string {
  return `[Askr] Hydration mismatch detected at ${info.path || '(root)'}: expected ${info.expected} but found ${info.actual}. ${reason}`;
}
