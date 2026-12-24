import {
  Fragment,
  jsx as createSvgNode,
  jsxs as createSvgFragment,
} from "@askrjs/askr/jsx-runtime";
import type { JSXElement } from "@askrjs/askr/jsx-runtime";
import { IconBase } from "@askrjs/askr/foundations/icon";
import type { LogoAttribute, LogoNode, LogoProps, LogoTag } from "./types";

const createDynamicSvgNode = createSvgNode as (
  type: string,
  props: Record<string, unknown>,
  key?: string | number,
) => JSXElement;

const SAFE_TAGS = new Set<LogoTag>([
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "rect",
]);
const SAFE_ATTRIBUTES = new Set<LogoAttribute>([
  "clipRule",
  "cx",
  "cy",
  "d",
  "fill",
  "fillRule",
  "height",
  "opacity",
  "points",
  "r",
  "rx",
  "ry",
  "stroke",
  "strokeWidth",
  "transform",
  "width",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
]);

function safeLogoNode(displayName: string, logoNode: LogoNode): LogoNode {
  if (!Array.isArray(logoNode)) {
    throw new TypeError(`${displayName}: logo definition must be an array.`);
  }
  return Object.freeze(
    logoNode.map((entry) => {
      if (!Array.isArray(entry) || entry.length !== 2) {
        throw new TypeError(`${displayName}: logo definition contains a malformed SVG entry.`);
      }
      const [tag, attrs] = entry;
      if (!SAFE_TAGS.has(tag)) {
        throw new TypeError(`${displayName}: unsupported logo SVG tag: ${tag}`);
      }
      if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) {
        throw new TypeError(`${displayName}: logo SVG attributes must be an object.`);
      }
      const safeAttrs: Record<string, string> = {};
      for (const [name, value] of Object.entries(attrs)) {
        if (typeof value !== "string") {
          throw new TypeError(`${displayName}: logo SVG attribute ${name} must be a string.`);
        }
        if (!SAFE_ATTRIBUTES.has(name as LogoAttribute)) {
          throw new TypeError(`${displayName}: unsupported logo SVG attribute: ${name}`);
        }
        if ((name === "fill" || name === "stroke") && /\burl\s*\(/i.test(value)) {
          throw new TypeError(`${displayName}: logo SVG ${name} cannot contain a URL reference.`);
        }
        safeAttrs[name] = value;
      }
      return Object.freeze([tag, Object.freeze(safeAttrs)] as const);
    }),
  );
}

/**
 * Builds a brand logo icon component from a set of SVG shape descriptors.
 *
 * Validates the given `logoNode` against an allow-list of safe SVG tags and
 * attributes (rejecting any `url(...)` references in `fill`/`stroke`), then
 * returns a component that renders those shapes wrapped in `IconBase`,
 * matching the sizing/color conventions of other Askr icons.
 *
 * @param displayName - Name used for the icon (`iconName`) and set as the
 *   returned component's `displayName`.
 * @param logoNode - Read-only list of `[tag, attributes]` pairs describing
 *   the logo's SVG shapes.
 * @returns A component accepting {@link LogoProps} that renders the logo.
 * @throws {TypeError} If `logoNode` contains an unsupported tag/attribute,
 *   a non-string attribute value, or a `url(...)` reference in `fill`/`stroke`.
 */
export function createLogo(displayName: string, logoNode: LogoNode) {
  const safeNode = safeLogoNode(displayName, logoNode);
  function Logo(props: LogoProps) {
    const shapes = safeNode.map(([tag, attrs], index) =>
      createDynamicSvgNode(tag, attrs as Record<string, unknown>, index),
    );
    // The root only takes `color` as its stroke; shapes filled with `currentColor` need it too.
    // Anything that could end the declaration would add others to the style, and a
    // reference such as `url(...)` would be loaded. Neither is a color.
    const color = /[;{}\\]|\/\*|url\(/i.test(props.color ?? "") ? undefined : props.color;
    const children =
      color === undefined
        ? createSvgFragment(Fragment, { children: shapes })
        : createDynamicSvgNode("g", { style: `color:${color}`, children: shapes });

    return IconBase({
      ...props,
      color,
      iconName: displayName,
      children,
    });
  }

  Logo.displayName = displayName;
  return Logo;
}
