import { registerSSRStyle } from '@askrjs/askr';
import { watch } from '@askrjs/askr/resources';

type StyleValue = number | string | null | undefined;

const SWEEP_THRESHOLD = 512;
type DynamicRule = {
  key: string;
  rule: string;
  selector: string;
  index: number;
};
type Registry = {
  element: HTMLStyleElement;
  sheet: CSSStyleSheet | null;
  rules: Map<string, DynamicRule>;
  order: DynamicRule[];
  sweepIndex: number;
};
const registries = new WeakMap<Document, Map<string, Registry>>();

function escapeCssString(value: string) {
  return [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      if (character === '\\' || character === '"') return `\\${character}`;
      if (code <= 31 || code === 127) return `\\${code.toString(16)} `;
      return character;
    })
    .join('');
}

function getRegistry(
  nonce: string | undefined,
  ownerDocument?: Document
): Registry | null {
  const targetDocument =
    ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
  if (!targetDocument) {
    return null;
  }
  const key = nonce ?? '';
  let documentRegistries = registries.get(targetDocument);
  if (!documentRegistries) {
    documentRegistries = new Map();
    registries.set(targetDocument, documentRegistries);
  }
  const current = documentRegistries.get(key);
  if (current?.element.isConnected) return current;

  const created = targetDocument.createElement('style');
  created.setAttribute('data-askr-dynamic-styles', 'true');
  if (nonce !== undefined) created.nonce = nonce;
  (targetDocument.head ?? targetDocument.documentElement).appendChild(created);
  const registry: Registry = {
    element: created,
    sheet: created.sheet,
    rules: new Map(),
    order: [],
    sweepIndex: 0,
  };
  documentRegistries.set(key, registry);
  return registry;
}

function rebuildSheet(registry: Registry) {
  registry.element.textContent = registry.order
    .map(({ rule }) => rule)
    .join('\n');
  registry.sheet = registry.element.sheet;
}

// Reattaching a style element can replace its CSSStyleSheet with an empty
// one. Restore the registry before using a saved rule index, even on a no-op.
function currentSheet(registry: Registry) {
  const sheet = registry.element.sheet;
  if (sheet && sheet !== registry.sheet) {
    rebuildSheet(registry);
    return registry.sheet;
  }
  return sheet;
}

function deleteRule(registry: Registry, entry: DynamicRule) {
  const sheet = currentSheet(registry);
  sheet?.deleteRule(entry.index);
  registry.rules.delete(entry.key);
  registry.order.splice(entry.index, 1);
  if (registry.sweepIndex > entry.index) registry.sweepIndex--;
  for (let i = entry.index; i < registry.order.length; i++) {
    registry.order[i]!.index = i;
  }
  if (!sheet) rebuildSheet(registry);
}

function hasTarget(doc: Document, selector: string) {
  // Progress and overlays commonly target a single, unescaped id.
  const id = /^\[id="([A-Za-z0-9_:-]+)"\]$/.exec(selector);
  return id
    ? doc.getElementById(id[1]!) !== null
    : doc.querySelector(selector) !== null;
}

// Advance faster than new entries arrive so we revisit earlier rules even
// during continuous growth. Ordinary unmounts release their own rules.
function sweepUnusedRule(registry: Registry) {
  for (let probe = 0; probe < 2; probe++) {
    if (registry.sweepIndex >= registry.order.length) registry.sweepIndex = 0;
    const candidate = registry.order[registry.sweepIndex++]!;
    if (!hasTarget(registry.element.ownerDocument, candidate.selector)) {
      deleteRule(registry, candidate);
      return;
    }
  }
}

function buildDynamicStyleRule(
  selector: string,
  declarations: Record<string, StyleValue>
) {
  let body = '';
  let declarationCount = 0;

  for (const name in declarations) {
    if (!Object.prototype.hasOwnProperty.call(declarations, name)) {
      continue;
    }

    const value = declarations[name];

    if (value === undefined || value === null) {
      continue;
    }

    if (!/^(?:--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9-]*)$/.test(name)) {
      throw new TypeError(`Invalid dynamic CSS property: ${name}`);
    }
    const serialized = String(value);
    if (/[;{}]/.test(serialized)) {
      throw new TypeError(`Unsafe dynamic CSS value for ${name}`);
    }
    const declaration = `${name}: ${serialized};`;

    if (declarationCount === 0) {
      body = declaration;
    } else {
      body += ` ${declaration}`;
    }

    declarationCount += 1;
  }

  if (!declarationCount) {
    return null;
  }

  return `${selector} { ${body} }`;
}

export function dynamicAttributeSelector(name: string, value: string) {
  if (!/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name)) {
    throw new TypeError(`Invalid dynamic style attribute: ${name}`);
  }
  return `[${name}="${escapeCssString(value)}"]`;
}

function publishSerializedRule(
  key: string,
  selector: string,
  rule: string | null,
  nonce?: string,
  ownerDocument?: Document
) {
  if (!rule) {
    removeDynamicStyleRule(key, ownerDocument);
    return;
  }

  const targetDocument =
    ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
  if (!targetDocument) {
    registerSSRStyle(`askr-dynamic:${nonce ?? ''}:${key}`, rule);
    return;
  }

  const registry = getRegistry(nonce, targetDocument);
  if (!registry) return;
  const sheet = currentSheet(registry);
  const previous = registry.rules.get(key);
  if (previous?.rule === rule) return;
  if (!previous && registry.rules.size >= SWEEP_THRESHOLD) {
    sweepUnusedRule(registry);
  }

  const index = previous?.index ?? registry.order.length;
  if (sheet) {
    // Insert first so a rejected replacement leaves the original intact.
    sheet.insertRule(rule, index);
    if (previous) sheet.deleteRule(index + 1);
  }
  const entry = { key, rule, selector, index };
  registry.rules.set(key, entry);
  registry.order[index] = entry;
  if (!sheet) rebuildSheet(registry);
}

/** Publish validated browser or server CSS immediately. */
export function setDynamicStyleRule(
  key: string,
  selector: string,
  declarations: Record<string, StyleValue>,
  nonce?: string,
  ownerDocument?: Document
) {
  publishSerializedRule(
    key,
    selector,
    buildDynamicStyleRule(selector, declarations),
    nonce,
    ownerDocument
  );
}

function prepareRule(
  key: string,
  selector: string,
  declarations: Record<string, StyleValue>,
  nonce?: string,
  ownerDocument?: Document
) {
  const rule = buildDynamicStyleRule(selector, declarations);
  if (rule) registerSSRStyle(`askr-dynamic:${nonce ?? ''}:${key}`, rule);
  return {
    rule,
    publish: () =>
      publishSerializedRule(key, selector, rule, nonce, ownerDocument),
  };
}

/** Validate and collect server CSS now, then publish DOM CSS after commit. */
export function prepareDynamicStyleRule(
  key: string,
  selector: string,
  declarations: Record<string, StyleValue>,
  nonce?: string,
  ownerDocument?: Document
) {
  return prepareRule(key, selector, declarations, nonce, ownerDocument).publish;
}

/**
 * Publish a default that every rule of the page outranks, layered or not: the
 * first layer a document declares is its weakest, so the sheet goes in front.
 */
export function setFallbackStyleRule(
  root: Document | ShadowRoot,
  selector: string,
  declarations: Record<string, StyleValue>,
  nonce?: string
) {
  const parent = 'head' in root ? root.head : root;
  const added = parent.querySelectorAll(
    ':scope > style[data-askr-fallback-styles]'
  );
  for (const style of added) {
    if (style.getAttribute('data-askr-fallback-styles') === selector) return;
  }
  const element = parent.ownerDocument!.createElement('style');
  element.setAttribute('data-askr-fallback-styles', selector);
  if (nonce !== undefined) element.nonce = nonce;
  element.textContent = `@layer askr-fallback { ${buildDynamicStyleRule(selector, declarations)} }`;
  parent.prepend(element);
}

/** Publish render-derived browser CSS only after its render commits. */
export function setCommittedDynamicStyleRule(
  key: string,
  selector: string,
  declarations: Record<string, StyleValue>,
  nonce?: string,
  ownerDocument?: Document
) {
  const { rule, publish } = prepareRule(
    key,
    selector,
    declarations,
    nonce,
    ownerDocument
  );
  watch(() => [key, selector, rule, nonce] as const, publish);
}

export function removeDynamicStyleRule(key: string, ownerDocument?: Document) {
  const targetDocument =
    ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
  if (!targetDocument) return;
  const documentRegistries = registries.get(targetDocument);
  if (!documentRegistries) return;
  for (const [nonce, registry] of documentRegistries) {
    const entry = registry.rules.get(key);
    if (!entry) continue;
    deleteRule(registry, entry);
    if (registry.rules.size === 0) {
      registry.element.remove();
      documentRegistries.delete(nonce);
    }
  }
}

export function removeDynamicStyleRuleWhenUnused(
  key: string,
  selector: string,
  ownerDocument?: Document
) {
  const removeIfUnused = () => {
    const targetDocument =
      ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
    if (!targetDocument || !hasTarget(targetDocument, selector)) {
      removeDynamicStyleRule(key, ownerDocument);
    }
  };

  if (typeof queueMicrotask === 'function') {
    queueMicrotask(removeIfUnused);
  } else {
    setTimeout(removeIfUnused, 0);
  }
}
