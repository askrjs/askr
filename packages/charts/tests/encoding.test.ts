import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";
import { bin, count, sum } from "../src/expressions";
import { createHitIndex, projectHitRegions } from "../src/hit-index";

function compile<Row>(rows: readonly Row[], descriptors: PlotDescriptor[], width = 640) {
  return compilePlotScene({
    rows,
    descriptors,
    rowKey: (_, index) => index,
    label: "Measurements",
    width,
    height: 360,
  });
}

const xy = { x: "x", y: "y" };

describe("missing measurements", () => {
  it.each(["value", "fill"])("leaves a gap for a missing heatmap %s", (channel) => {
    const rows = [0, null, 1, NaN, undefined, Infinity, 3].map((value, i) => ({
      x: String(i),
      y: "Mon",
      value,
    }));
    const scene = compile(rows, [{ kind: "Cell", props: { ...xy, [channel]: "value" } }]);
    expect(scene.scales.x?.domain).toEqual(rows.map(({ x }) => x));
    expect(scene.scales.color?.domain).toEqual([0, 3]);
    expect(scene.marks.map(({ key }) => key)).toEqual([0, 2, 6]);
    expect(scene.hits.map(({ key }) => key)).toEqual([0, 2, 6]);
    expect(scene.sourceRowRecords.filter(({ visible }) => visible).map(({ key }) => key)).toEqual([
      0, 2, 6,
    ]);
    expect(scene.omittedRowCount).toBe(4);
    expect(scene.diagnostics).toMatchObject([{ code: "missing-channel", count: 4 }]);
  });

  it("returns an empty scene when every heatmap value is missing", () => {
    const scene = compile(
      [{ x: "A", y: "Mon", value: null }],
      [
        { kind: "Cell", props: { ...xy, value: "value" } },
        { kind: "Legend", props: {} },
      ],
    );
    expect(scene.empty).toBe(true);
    expect(scene.legends).toEqual([]);
    expect(scene.omittedRowCount).toBe(1);
  });

  it("allows plain cells without any color encoding", () => {
    const scene = compile([{ x: "A", y: "Mon" }], [{ kind: "Cell", props: xy }]);
    expect(scene.marks).toHaveLength(1);
    expect(scene.omittedRowCount).toBe(0);
  });

  it("breaks both outlines and filled bands at an absent observation", () => {
    const rows = [1, 2, null, 4, 5].map((y, x) => ({ x, y }));
    const scene = compile(rows, [
      { kind: "Line", props: xy },
      { kind: "Area", props: xy },
    ]);
    const line = scene.marks.find((mark) => mark.kind === "line");
    const areas = scene.marks.filter(({ kind }) => kind === "area");
    const runs = [
      [0, 1],
      [3, 4],
    ];
    expect(line?.segments.map((segment) => segment.map(({ key }) => key))).toEqual(runs);
    expect(areas.map(({ sourceKeys }) => sourceKeys)).toEqual(runs);
    expect(scene.visibleRowCount).toBe(4);
    expect(scene.omittedRowCount).toBe(1);
    const middle = scene.scales.x!.map(2) as number;
    for (const regions of [scene.hits, projectHitRegions(scene.hits, scene.marks)]) {
      const hits = createHitIndex(regions, scene);
      expect(hits.queryRect(middle - 10, 0, middle + 10, scene.height)).toEqual([]);
    }
  });

  it("keeps an explicit line break free of phantom hits", () => {
    const rows = [1, 2, 3, 4, 5].map((y, x) => ({ x, y }));
    const scene = compile(rows, [
      { kind: "Line", props: { ...xy, defined: (_: unknown, i: number) => i !== 2 } },
    ]);
    const hits = createHitIndex(scene.hits, scene);
    const x = scene.scales.x!.map(2) as number;
    const y = scene.scales.y!.map(3) as number;
    expect(hits.query(x, y)).toBeNull();
    expect(
      hits.query(scene.scales.x!.map(1) as number, scene.scales.y!.map(2) as number)?.key,
    ).toBe(1);
    expect(scene.omittedRowCount).toBe(0);
  });

  it("breaks a ribbon at a missing lower bound without extending the domain", () => {
    const rows = [1, 2, NaN, 4, 5].map((low, x) => ({ x, low, y: x === 2 ? 1000 : 6 }));
    const scene = compile(rows, [{ kind: "Area", props: { ...xy, y2: "low" } }]);
    expect(scene.marks.map(({ sourceKeys }) => sourceKeys)).toEqual([
      [0, 1],
      [3, 4],
    ]);
    expect(scene.scales.y?.domain).toEqual([0, 6]);
    expect(scene.omittedRowCount).toBe(1);
  });

  it("preserves a missing stack entry as a gap in its own area series only", () => {
    const rows = [1, 2, null, 4, 5].flatMap((y, x) => [
      { x, y, group: "A" },
      { x, y: 3, group: "B" },
    ]);
    const scene = compile(rows, [
      { kind: "Area", props: { ...xy, stack: "group", fill: "group" } },
    ]);
    expect(scene.marks.map(({ sourceKeys }) => sourceKeys)).toEqual([
      [0, 2],
      [6, 8],
      [1, 3, 5, 7, 9],
    ]);
    expect(scene.scales.y?.domain).toEqual([0, 8]);
    expect(scene.omittedRowCount).toBe(1);
  });

  it.each([false, true])("breaks an area at an all-missing aggregate (binned %s)", (binned) => {
    const rows = [1, 2, null, 4, 5].map((y, x) => ({ x, y }));
    const x = binned ? bin("x", { domain: [0, 5], interval: 1 }) : "x";
    const scene = compile(rows, [{ kind: "Area", props: { x, y: sum("y") } }]);
    expect(scene.marks.map(({ sourceKeys }) => sourceKeys?.length)).toEqual([2, 2]);
    expect(scene.omittedRowCount).toBe(1);
  });
});

describe("bar geometry", () => {
  it("preserves histogram bins when reversing a quantitative axis", () => {
    const rows = Array.from({ length: 7 }, (_, x) => ({ x }));
    const histogram = (reverse: boolean) =>
      compile(rows, [
        { kind: "Scale", props: { channel: "x", reverse } },
        { kind: "Bar", props: { x: bin("x", { thresholds: 3 }), y: count() } },
      ]);
    const forward = histogram(false);
    const backward = histogram(true);
    expect(forward.marks).toHaveLength(3);
    expect(backward.marks).toHaveLength(3);
    for (const bar of forward.marks) {
      const mirror = backward.marks.find(({ key }) => key === bar.key);
      if (bar.kind !== "bar" || mirror?.kind !== "bar") throw new Error("Expected bars");
      expect(mirror.width).toBeCloseTo(bar.width);
      expect(mirror.x + mirror.width).toBeCloseTo(
        backward.plotArea.x + backward.plotArea.width - (bar.x - forward.plotArea.x),
      );
    }
  });

  it.each(["linear", "time", "point"])("fits edge bars on an inferred %s domain", (type) => {
    const rows = [3, 1, 2].map((value) => ({
      x: type === "time" ? new Date(2026, 1, value) : type === "point" ? String(value) : value,
      y: value,
    }));
    const scene = compile(rows, [
      { kind: "Scale", props: { channel: "x", type } },
      { kind: "Bar", props: xy },
    ]);
    expect(scene.marks).toHaveLength(3);
    for (const bar of scene.marks) {
      if (bar.kind !== "bar") throw new Error("Expected bar");
      expect(bar.x).toBeGreaterThanOrEqual(scene.plotArea.x);
      expect(bar.x + bar.width).toBeLessThanOrEqual(scene.plotArea.x + scene.plotArea.width);
      expect(bar.width).toBeGreaterThan(10);
      expect(bar.x + bar.width / 2).toBeCloseTo(scene.scales.x!.map(bar.row!.x) as number);
    }
  });

  it("centers horizontal bars on the vertical scale without clipping", () => {
    const rows = [1, 2, 3].map((x) => ({ x, y: 2 * x }));
    const scene = compile(rows, [{ kind: "Bar", props: { ...xy, orientation: "horizontal" } }]);
    expect(scene.marks).toHaveLength(3);
    for (const bar of scene.marks) {
      if (bar.kind !== "bar") throw new Error("Expected bar");
      expect(bar.y).toBeGreaterThanOrEqual(scene.plotArea.y);
      expect(bar.y + bar.height).toBeLessThanOrEqual(scene.plotArea.y + scene.plotArea.height);
      expect(bar.y + bar.height / 2).toBeCloseTo(scene.scales.y!.map(bar.row!.x) as number);
    }
  });

  it("respects the tightest spacing between distinct coordinates on an irregular axis", () => {
    const rows = [50, 1, 50, 49, 0].map((x, y) => ({ x, y }));
    const scene = compile(rows, [{ kind: "Bar", props: { ...xy, inset: 0 } }], 400);
    const gap = Number(scene.scales.x!.map(1)) - Number(scene.scales.x!.map(0));
    expect(scene.marks).toHaveLength(rows.length);
    for (const bar of scene.marks) {
      if (bar.kind !== "bar") throw new Error("Expected bar");
      expect(bar.width).toBeGreaterThan(1);
      expect(bar.width).toBeLessThan(gap);
    }
  });
});
