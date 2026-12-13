import { composeRefs, type Ref } from "@askrjs/askr/foundations/utilities";

// Keep the indicator in the scrolling coordinate space of the links.
// The router and consumer remain the sole owners of selection.
export function indicatorRef(ref: Ref<HTMLElement> | undefined) {
  return composeRefs(ref, (nav: HTMLElement | null) => {
    const view = nav?.ownerDocument.defaultView;
    if (!nav || !view?.ResizeObserver || !view.MutationObserver) return;
    const position = () => {
      const active = nav.querySelector<HTMLElement>(
        ':scope > :is([data-active="true"],[aria-current="page"])',
      );
      if (!active) {
        nav.removeAttribute("data-indicator");
        return;
      }
      const left = active.offsetLeft,
        width = active.offsetWidth;
      nav.style.setProperty("--_indicator-left", left + "px");
      nav.style.setProperty("--_indicator-width", width + "px");
      nav.setAttribute("data-indicator", "");
    };
    const resize = new view.ResizeObserver(position);
    const sync = () => {
      resize.disconnect();
      resize.observe(nav);
      for (const child of nav.children) resize.observe(child);
      position();
    };
    const observer = new view.MutationObserver(sync);
    observer.observe(nav, {
      childList: true,
      subtree: true,
      attributeFilter: ["aria-current", "data-active"],
    });
    sync();
    return () => {
      observer.disconnect();
      resize.disconnect();
    };
  });
}
