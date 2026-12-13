import type { PlotScene } from "../scene-model";
import type { RootProps } from "../model";

export function plotInstructions<Row>(scene: PlotScene<Row>, canActivate: boolean): string {
  const instructions: string[] = [];
  if (scene.hits.length > 0) {
    instructions.push("Use the arrow keys to inspect marks.");
    if (canActivate) {
      instructions.push("Press Enter or Space to activate a focused mark.");
    }
    if (scene.interactions.brush) {
      instructions.push("Press Shift+Space to add or remove a focused mark from the selection.");
    }
    if (scene.interactions.zoom) {
      instructions.push("Use the plus and minus keys to zoom and Home to reset the view.");
      if (scene.interactions.zoom.pan) {
        instructions.push("Use Shift plus the arrow keys to pan.");
      }
    }
  }
  instructions.push("Use the View data control for a table.");
  return instructions.join(" ");
}

// Container size, fonts and the active view may change which marks survived
// layout after the initial HTML was produced.
export function syncPlotSemantics<Row>(
  frame: HTMLElement,
  scene: PlotScene<Row>,
  props: RootProps<Row>,
) {
  const root = frame.closest('[data-slot="plot-root"]');
  const graphic = frame.querySelector<HTMLElement>('[data-slot="plot-graphic"]');
  const empty = frame.querySelector<HTMLElement>('[data-slot="plot-empty-state"]');
  if (!root || !graphic || !empty) return;

  if (empty.hidden === scene.empty) {
    empty.hidden = !scene.empty;
    const ids = new Set(graphic.getAttribute("aria-describedby")?.split(/\s+/));
    if (scene.empty) ids.add(empty.id);
    else ids.delete(empty.id);
    graphic.setAttribute("aria-describedby", [...ids].join(" "));
  }

  const inspectable = scene.hits.length > 0;
  if (inspectable !== graphic.hasAttribute("tabindex")) {
    if (inspectable) graphic.tabIndex = 0;
    else graphic.removeAttribute("tabindex");
    graphic.setAttribute("role", props.meter?.role ?? (inspectable ? "group" : "img"));
    const instructions = root.querySelector('[data-slot="plot-instructions"]');
    if (instructions) instructions.textContent = plotInstructions(scene, Boolean(props.onActivate));
  }
  const summary = root.querySelector('[data-slot="plot-summary"]');
  if (summary && summary.textContent !== scene.summary) summary.textContent = scene.summary;
}
