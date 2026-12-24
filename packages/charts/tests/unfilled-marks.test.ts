import { describe, expect, it, vi } from "vite-plus/test";

import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";
import { constant } from "../src/expressions";
import { defaultPlotTheme, renderPlotMarks } from "../src/render";

const rows = [{ id: "a", x: 1, y: 2, name: "A" }];

function render(kind: PlotDescriptor["kind"], props: Record<string, unknown>) {
  const scene = compilePlotScene({
    rows,
    rowKey: "id",
    label: "Unfilled",
    descriptors: [{ kind, props: { x: "x", y: "y", ...props } }],
    width: 320,
    height: 180,
  });
  const context = {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  };
  renderPlotMarks(context as unknown as CanvasRenderingContext2D, scene, defaultPlotTheme);
  return context;
}

describe("a mark with no fill", () => {
  it("should outline a point without filling it", () => {
    const context = render("Point", { fill: constant("none"), stroke: constant("#2563eb") });

    expect(context.stroke).toHaveBeenCalledTimes(1);
    expect(context.fill).not.toHaveBeenCalled();
  });

  it("should draw no text", () => {
    const context = render("Text", { text: "name", fill: constant("none") });

    expect(context.fillText).not.toHaveBeenCalled();
  });
});
