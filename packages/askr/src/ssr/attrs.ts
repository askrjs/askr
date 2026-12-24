/**
 * HTML attribute rendering for SSR
 */

import type { Props } from '../common/props';
import {
  getPublicAttributeName,
  isCustomElementName,
} from '../common/attr-names';
import {
  booleanAttributeValue,
  isSkippedProp,
  keepsFalseValue,
  normalizeClassValue,
} from '../common/prop-classification';
import {
  isRawHtmlAttribute,
  isUnsafeUrlAttribute,
  rejectRawHtmlAttribute,
  rejectUnsafeUrlAttribute,
} from '../common/url';
import {
  ATTRIBUTE_PROP_PREFIX,
  isPropertyOnlyProp,
} from '../common/dom-properties';
import type { RenderSink } from './sink';
import { escapeAttr, needsEscapeAttr, styleObjToCss } from './escape';
import { untrack } from '../core/reactive/graph';
import { readValue } from '../core/reactive/readable';

const ESCAPED_ATTR_VALUE_CACHE_LIMIT = 512;
const escapedAttrValueCache = new Map<string, string>();

/** Private sibling-package cells contain already-resolved reference IDs only. */
export type ReferenceAttributeCell = { value: string | undefined };
type AttributeSink = Pick<RenderSink, 'write'> & {
  writeReferenceAttribute?: (
    name: string,
    cell: ReferenceAttributeCell
  ) => void;
};

export function readReferenceAttributeCell(cell: ReferenceAttributeCell) {
  const descriptor = cell && Object.getOwnPropertyDescriptor(cell, 'value');
  if (
    !descriptor ||
    !('value' in descriptor) ||
    (descriptor.value !== undefined && typeof descriptor.value !== 'string')
  ) {
    throw new TypeError(
      'SSR reference attribute cells require a string or undefined data value.'
    );
  }
  return descriptor.value as string | undefined;
}

export function renderReferenceAttributeCell(
  name: string,
  cell: ReferenceAttributeCell,
  sink: Pick<RenderSink, 'write'>
) {
  const value = readReferenceAttributeCell(cell);
  if (value === undefined) return;
  sink.write(' ' + name + '="' + getEscapedAttrValue(value) + '"');
}

function isEventHandler(key: string): boolean {
  return key.length >= 2 && key.slice(0, 2).toLowerCase() === 'on';
}

/**
 * A function or readable prop is reactive on the client; the server renders
 * its current value once, without subscribing to it. A function that returns
 * a readable renders the readable's value, as on the client.
 */
function resolvePropValue(value: unknown): unknown {
  return typeof value === 'function'
    ? untrack(() => readValue(value as () => unknown))
    : value;
}

/**
 * `props` with every function or readable attribute value read once, for an
 * element whose attributes are inspected before they are written. Returns
 * `props` itself when nothing needs reading.
 */
export function resolveReactiveAttributeProps(
  props: Props | undefined,
  referenceCells?: Record<string, ReferenceAttributeCell>
): Props | undefined {
  if (!props || typeof props !== 'object') return props;
  let resolved: Record<string, unknown> | null = null;
  const propsObj = props as Record<string, unknown>;
  for (const key in propsObj) {
    const value = propsObj[key];
    if (
      typeof value !== 'function' ||
      isSkippedProp(key) ||
      isEventHandler(key) ||
      (referenceCells &&
        Object.prototype.hasOwnProperty.call(referenceCells, key))
    ) {
      continue;
    }
    resolved ??= { ...propsObj };
    resolved[key] = resolvePropValue(value);
  }
  return (resolved as Props | null) ?? props;
}

function assertAttributeName(name: string): void {
  if (!/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(name)) {
    throw new TypeError(`Invalid SSR attribute name: ${JSON.stringify(name)}`);
  }
}

function getEscapedAttrValue(value: string): string {
  if (value.length > 64) {
    return escapeAttr(value);
  }

  const cached = escapedAttrValueCache.get(value);
  if (cached !== undefined) {
    return cached;
  }

  const escaped = escapeAttr(value);
  // Skip caching strings that required no escaping — same reference returned,
  // no point occupying cache slots with identity entries.
  if (escaped === value) return value;
  if (escapedAttrValueCache.size >= ESCAPED_ATTR_VALUE_CACHE_LIMIT) {
    escapedAttrValueCache.clear();
  }
  escapedAttrValueCache.set(value, escaped);
  return escaped;
}

/**
 * `class` and `className` name one attribute, and the client leaves the last
 * of them that has a value. The server writes that one only.
 */
function winningClassKey(props: Record<string, unknown>): string | undefined {
  let winner: string | undefined;
  for (const key in props) {
    if (key !== 'class' && key !== 'className') continue;
    const value = normalizeClassValue(resolvePropValue(props[key]));
    if (value !== null && value !== undefined && value !== false) winner = key;
  }
  return winner;
}

/**
 * Render attributes directly to a sink without intermediate string allocations.
 * This is the hot path for streaming SSR.
 *
 * Props the DOM renderer writes only as properties (`prop:*`, `indeterminate`,
 * object values on custom elements) have no markup and are left out; the
 * client applies them when it hydrates.
 */
export function renderAttrsDirect(
  props: Props | undefined,
  sink: AttributeSink,
  tagName = '',
  referenceCells?: Record<string, ReferenceAttributeCell>
): void {
  if (!props || typeof props !== 'object') return;
  const customElement = isCustomElementName(tagName);

  const propsObj = props as Record<string, unknown>;
  const classKey =
    'class' in propsObj && 'className' in propsObj
      ? winningClassKey(propsObj)
      : undefined;
  for (const key in propsObj) {
    // Skip special props
    if (isSkippedProp(key) || key === 'dangerouslySetInnerHTML') continue;

    // Skip event handlers
    if (isEventHandler(key)) continue;

    // Skip internal props
    if (key.charCodeAt(0) === 95) continue; // '_'

    if (
      referenceCells &&
      Object.prototype.hasOwnProperty.call(referenceCells, key)
    ) {
      if (
        key !== 'aria-labelledby' &&
        key !== 'aria-describedby' &&
        key !== 'aria-controls'
      ) {
        throw new TypeError(
          'SSR reference attribute cells only support derived ARIA references.'
        );
      }
      const cell = referenceCells[key];
      // Validate metadata in the original boundary; no caller function is late.
      readReferenceAttributeCell(cell);
      if (sink.writeReferenceAttribute) sink.writeReferenceAttribute(key, cell);
      else renderReferenceAttributeCell(key, cell, sink);
      continue;
    }

    if (classKey && (key === 'class' || key === 'className')) {
      if (key !== classKey) continue;
    }
    let value = resolvePropValue(propsObj[key]);
    if (key === 'class' || key === 'className')
      value = normalizeClassValue(value);
    if (isPropertyOnlyProp(tagName, key, value)) continue;
    // `attr:` renders text only; objects (even `attr:style`) are left out on
    // both sides rather than serialized differently.
    if (
      value !== null &&
      typeof value === 'object' &&
      key.startsWith(ATTRIBUTE_PROP_PREFIX)
    )
      continue;

    // Normalize public JSX prop names to their rendered HTML attribute names.
    const attrName = getPublicAttributeName(key, customElement);
    // `attr:` never smuggles an inline event handler past the check above.
    if (attrName !== key && isEventHandler(attrName)) continue;
    assertAttributeName(attrName);
    if (rejectRawHtmlAttribute(attrName)) continue;

    // Handle style objects
    if (attrName === 'style') {
      const css = typeof value === 'string' ? value : styleObjToCss(value);
      if (!css) continue;
      sink.write(' style="');
      // Escape inline - most style values don't need escaping
      if (needsEscapeAttr(css)) {
        sink.write(getEscapedAttrValue(css));
      } else {
        sink.write(css);
      }
      sink.write('"');
      continue;
    }

    // Boolean attributes render bare; ARIA state and data payloads keep "true".
    if (value === true) {
      sink.write(' ');
      sink.write(attrName);
      // A custom element is given `hidden` as a property, which renders bare.
      const booleanValue =
        customElement && attrName === 'hidden'
          ? ''
          : booleanAttributeValue(attrName);
      if (booleanValue) {
        sink.write('="');
        sink.write(booleanValue);
        sink.write('"');
      }
      continue;
    }

    if (
      value === null ||
      value === undefined ||
      (value === false && !keepsFalseValue(attrName))
    )
      continue;

    // Regular attributes
    const strValue = String(value);
    if (rejectUnsafeUrlAttribute(attrName, strValue)) continue;
    sink.write(' ');
    sink.write(attrName);
    sink.write('="');
    // escapeAttr returns the original string when nothing needs escaping,
    // so no separate needsEscapeAttr pre-scan is required.
    sink.write(getEscapedAttrValue(strValue));
    sink.write('"');
  }
}

/**
 * The value the HTML parser sees for attribute `name` (lower-case) on an
 * element whose attributes `renderAttrsDirect` writes, or `null` when it is
 * not written. Mirrors the emitted attributes: names compare
 * case-insensitively and the first written occurrence wins, as the parser
 * drops later duplicates.
 */
export function getRenderedAttributeValue(
  props: Props | undefined,
  name: string
): string | null {
  if (!props || typeof props !== 'object') return null;

  const propsObj = props as Record<string, unknown>;
  for (const key in propsObj) {
    if (isSkippedProp(key) || key === 'dangerouslySetInnerHTML') continue;
    if (isEventHandler(key)) continue;
    if (key.charCodeAt(0) === 95) continue;

    const attrName = getPublicAttributeName(key);
    if (attrName.toLowerCase() !== name) continue;

    let value = resolvePropValue(propsObj[key]);
    if (attrName === 'class') value = normalizeClassValue(value);
    if (attrName === 'style') {
      const css = typeof value === 'string' ? value : styleObjToCss(value);
      if (!css) continue;
      return css;
    }
    if (value === true) return booleanAttributeValue(attrName);
    if (
      value === null ||
      value === undefined ||
      (value === false && !keepsFalseValue(attrName))
    )
      continue;
    const strValue = String(value);
    if (isRawHtmlAttribute(attrName)) continue;
    if (isUnsafeUrlAttribute(attrName, strValue)) continue;
    return strValue;
  }
  return null;
}
