import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import { hitCenter } from "../src/controller/selection";
import { createHitIndex, projectHitRegions, transformHitRegions } from "../src/hit-index";

function plot(
  curve: "step" | "linear" | "monotone",
  kind: "Line" | "Area" = "Line",
  strokeWidth = 2,
  view?: { x: [number, number] },
) {
  return compilePlotScene({
    rows: [
      { x: 0, y: 1 },
      { x: 1, y: 9 },
      { x: 2, y: 1 },
    ],
    rowKey: "x",
    view,
    label: "Readings",
    width: 640,
    height: 420,
    descriptors: [
      { kind: "Scale", props: { channel: "x", domain: [0, 2] } },
      { kind: "Scale", props: { channel: "y", domain: [0, 10] } },
      { kind, props: { x: "x", y: "y", curve, strokeWidth } },
    ],
  });
}

describe.each(["scene", "transition"] as const)("curve inspection in the %s", (phase) => {
  function geometry(scene: ReturnType<typeof plot>) {
    const hits = phase === "scene" ? scene.hits : projectHitRegions(scene.hits, scene.marks);
    const index = createHitIndex(hits, scene);
    const x = (value: number) => Number(scene.scales.x!.map(value));
    const y = (value: number) => Number(scene.scales.y!.map(value));
    const offset = transformHitRegions(hits, {
      scaleX: 1,
      scaleY: 1,
      translateX: 3,
      translateY: 9,
    });
    for (const hit of offset) {
      expect(hitCenter(hit)).toEqual({ x: x(hit.row.x) + 3, y: y(hit.row.y) + 9 });
    }
    return (a: number, b: number) => index.query(x(a), y(b))?.key;
  }
  it("follows both plateaus and the vertical riser of a stepped line", () => {
    const keyAt = geometry(plot("step"));
    expect(keyAt(0.25, 1)).toBe(0);
    expect(keyAt(0.75, 9)).toBe(1);
    expect(keyAt(0.5, 2)).toBe(0);
    expect(keyAt(0.5, 8)).toBe(1);
    expect(keyAt(0.25, 3)).toBeUndefined();
  });
  it("tests the monotone path instead of its chord", () => {
    // With a zero tangent at the peak the first cubic has y=1+8(t+t²−t³).
    const line = geometry(plot("monotone"));
    expect(line(0.25, 3.375)).toBe(0);
    expect(line(0.75, 7)).toBeUndefined();
    const area = geometry(plot("monotone", "Area"));
    expect(area(0.75, 7.5)).toBe(1);
    expect(area(0.75, 8.5)).toBeUndefined();
  });
  it("keeps the risers and tangents in place after horizontal zoom", () => {
    const view: { x: [number, number] } = { x: [0.25, 1.75] };
    const steps = plot("step", "Line", 2, view);
    expect(steps.hits.map((hit) => hit.key)).toEqual([1]);
    expect(geometry(steps)(0.56, 9)).toBe(1);
    expect(geometry(plot("step", "Area", 2, view))(1.44, 8)).toBe(1);
    expect(geometry(plot("monotone", "Line", 2, view))(0.75, 8.125)).toBe(1);
  });
  it("includes the whole width of a heavy stroke", () => {
    const keyAt = geometry(plot("linear", "Line", 30));
    expect(keyAt(0.25, 3.35)).toBe(0);
    expect(keyAt(0.25, 4)).toBeUndefined();
  });
});
