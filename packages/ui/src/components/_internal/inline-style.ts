type Declarations = Record<string, number | string | null | undefined>;

// The property names this module has set on each element.
const written = new WeakMap<Element, string[]>();
// The elements written for each component that several rules apply to.
const writtenParts = new WeakMap<Element, Set<Element>>();
const attached = new WeakSet<Element>();
const firstWrites = new WeakMap<Element, () => void>();

// The dynamic style rules live in the document's head, which does not reach
// into shadow trees or other documents.
function isOutsideDocument(element: Element) {
  const root = element.getRootNode();
  return root !== document && (root.nodeType === 9 || 'host' in root);
}

// Hydration compares the markup at the end of the commit that attaches an
// element, so its first styles land a microtask later: still ahead of the next
// paint and of the lists' measurements. Later writes are immediate.
function writeAfterAttach(element: Element, write: () => void) {
  if (attached.has(element)) {
    write();
    return;
  }
  if (!firstWrites.has(element)) {
    queueMicrotask(() => {
      attached.add(element);
      firstWrites.get(element)!();
      firstWrites.delete(element);
    });
  }
  firstWrites.set(element, write);
}

function write(element: Element, declarations: Declarations) {
  const { style } = element as HTMLElement;
  const names = Object.keys(declarations).filter(
    (name) => declarations[name] !== undefined && declarations[name] !== null
  );
  for (const name of written.get(element) ?? []) {
    if (!names.includes(name)) style.removeProperty(name);
  }
  for (const name of names) {
    style.setProperty(name, String(declarations[name]));
  }
  written.set(element, names);
}

/**
 * Sets the declarations of an element the document's rules cannot style, through
 * CSSOM so that a strict Content Security Policy allows it. An element that has
 * been written once stays written, wherever it moves.
 */
export function setInlineStyle(element: Element, declarations: Declarations) {
  if (typeof document === 'undefined') return;
  if (!written.has(element) && !isOutsideDocument(element)) return;
  writeAfterAttach(element, () => write(element, declarations));
}

/**
 * `setInlineStyle` for rules that several elements share: every element of the
 * component rooted at `host` gets the declarations of all rules it matches.
 */
export function setInlineRuleStyles(
  host: Element,
  component: string,
  rules: Iterable<{ selector: string; declarations: Declarations }>
) {
  if (typeof document === 'undefined') return;
  // A component that moves back into the document keeps its values current.
  if (!writtenParts.has(host) && !isOutsideDocument(host)) return;
  const current = [...rules];
  writeAfterAttach(host, () => {
    const matched = new Map<Element, Declarations>();
    for (const { selector, declarations } of current) {
      for (const element of host.querySelectorAll(selector)) {
        // A nested list or table writes its own elements.
        if (element.closest(component) !== host) continue;
        matched.set(element, { ...matched.get(element), ...declarations });
      }
    }
    // An element that no rule matches any more loses what was written.
    for (const element of writtenParts.get(host) ?? []) {
      if (!matched.has(element)) write(element, {});
    }
    for (const [element, declarations] of matched) write(element, declarations);
    writtenParts.set(host, new Set(matched.keys()));
  });
}
