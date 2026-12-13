export type ThemeRoot = Document | ShadowRoot;

/** Use the committed element's style boundary, including in other windows. */
export function themeRoot(element: Element): ThemeRoot {
  const root = element.getRootNode();
  return root.nodeType === 11 && "host" in root ? (root as ShadowRoot) : element.ownerDocument;
}
