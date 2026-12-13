/** Read the live stylesheet, including rules inserted through the CSSOM. */
export function stylesheetText(element: Element | null | undefined): string {
  const style = element as HTMLStyleElement | null | undefined;
  return style?.sheet
    ? Array.from(style.sheet.cssRules, (rule) => rule.cssText).join('\n')
    : (style?.textContent ?? '');
}
