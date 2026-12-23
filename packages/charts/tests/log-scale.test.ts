import { describe, expect, it } from "vite-plus/test";

import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";
import { bin, count, stack } from "../src/expressions";
import { createHitIndex } from "../src/hit-index";
import type { PrimitiveKind } from "../src/model";
import type { PlotScene, SceneMark } from "../src/scene-model";

interface Row {
  id: string;
  group: string;
  series: string;
  y: number;
  low: number;
}

const descriptor = (kind: PrimitiveKind, props: Record<string, unknown>): PlotDescriptor => ({
  kind,
  props,
});
const log = (channel: "x" | "y" = "y", props: Record<string, unknown> = {}) =>
  descriptor("Scale", { channel, type: "log", ...props });
const bar = (props: Record<string, unknown> = {}) =>
  descriptor("Bar", { x: "group", y: "y", ...props });
const area = (props: Record<string, unknown> = {}) =>
  descriptor("Area", { x: "group", y: "y", ...props });

function rows(values: readonly number[], series = "one"): Row[] {
  return values.map((y, index) => ({
    id: `${series}-${index}`,
    group: `g${index}`,
    series,
    y,
    low: y / 2,
  }));
}

function compile(data: readonly Row[], descriptors: readonly PlotDescriptor[]) {
  return compilePlotScene({
    rows: data,
    rowKey: "id",
    label: "Log",
    descriptors,
    width: 600,
    height: 300,
  });
}

type BarMark = Extract<SceneMark<Row>, { width: number }>;
type AreaMark = Extract<SceneMark<Row>, { baseline: readonly unknown[] }>;

const barsOf = (scene: PlotScene<Row>) =>
  scene.marks.filter((mark): mark is BarMark => mark.kind === "bar");
const areasOf = (scene: PlotScene<Row>) =>
  scene.marks.filter((mark): mark is AreaMark => mark.kind === "area");

const floorOf = (scene: PlotScene<Row>) => scene.plotArea.y + scene.plotArea.height;

describe("bars and areas on a log scale", () => {
  it("should draw every positive bar up from the bottom of the plot", () => {
    const scene = compile(rows([10, 100, 1000]), [bar(), log()]);
    const bars = barsOf(scene);

    expect(bars).toHaveLength(3);
    for (const mark of bars) {
      expect(mark.height).toBeGreaterThan(0);
      expect(mark.y + mark.height).toBeCloseTo(floorOf(scene), 6);
    }
    expect(bars[0]!.height).toBeLessThan(bars[1]!.height);
    expect(bars[1]!.height).toBeLessThan(bars[2]!.height);
    expect(scene.omittedRowCount).toBe(0);
    expect(scene.diagnostics).toEqual([]);
  });

  it("should draw a positive area up from the bottom of the plot", () => {
    const scene = compile(rows([10, 100, 1000]), [area(), log()]);
    const [mark] = areasOf(scene);

    expect(mark!.points).toHaveLength(3);
    for (const [index, point] of mark!.points.entries()) {
      expect(mark!.baseline[index]!.y).toBeCloseTo(floorOf(scene), 6);
      expect(point.y).toBeLessThan(mark!.baseline[index]!.y);
    }
    expect(scene.omittedRowCount).toBe(0);
    expect(scene.diagnostics).toEqual([]);
  });

  it.each([
    ["bar", bar()],
    ["area", area()],
    ["area with an explicit zero baseline", area({ baseline: 0 })],
  ])("should start a %s at the minimum of an explicit domain", (_, mark) => {
    const scene = compile(rows([10, 100]), [mark, log("y", { domain: [1, 1000] })]);
    const scale = scene.scales.y!;
    const floor = scale.map(1) as number;
    const [first] = scene.marks;

    const [rectangle] = barsOf(scene);
    const [region] = areasOf(scene);
    const bottom =
      first!.kind === "bar" ? rectangle!.y + rectangle!.height : region!.baseline[0]!.y;
    expect(bottom).toBeCloseTo(floor, 6);
    expect(scene.hits).toHaveLength(2);
    expect(scene.omittedRowCount).toBe(0);
  });

  it("should not draw bars below an explicit domain", () => {
    const scene = compile(rows([10, 500]), [bar(), log("y", { domain: [100, 1000] })]);
    const bars = barsOf(scene);

    expect(bars.map((mark) => mark.key)).toEqual(["one-1"]);
    expect(bars[0]!.y + bars[0]!.height).toBeCloseTo(floorOf(scene), 6);
  });

  it("should grow bars down from the top of a reversed scale", () => {
    const scene = compile(rows([10, 1000]), [bar(), log("y", { reverse: true })]);

    for (const mark of barsOf(scene)) {
      expect(mark.y).toBeCloseTo(scene.plotArea.y, 6);
      expect(mark.height).toBeGreaterThan(0);
    }
  });

  it("should draw horizontal bars from the left of the plot", () => {
    const scene = compile(rows([10, 100, 1000]), [
      descriptor("Bar", { x: "group", y: "y", orientation: "horizontal" }),
      log("x"),
    ]);
    const bars = barsOf(scene);

    expect(bars).toHaveLength(3);
    for (const mark of bars) {
      expect(mark.x).toBeCloseTo(scene.plotArea.x, 6);
      expect(mark.width).toBeGreaterThan(0);
    }
    expect(scene.omittedRowCount).toBe(0);
    expect(scene.diagnostics).toEqual([]);
  });

  it("should draw every grouped bar", () => {
    const data = [...rows([10, 100], "a"), ...rows([20, 200], "b")];
    const scene = compile(data, [bar({ group: "series" }), log()]);

    expect(barsOf(scene)).toHaveLength(4);
    expect(scene.omittedRowCount).toBe(0);
  });

  it("should stack bars from the bottom and omit non-positive segments", () => {
    const data = [...rows([10, 0, -5], "a"), ...rows([30, 40, 50], "b")];
    const scene = compile(data, [bar({ y: stack("y"), fill: "series" }), log()]);
    const bars = new Map(barsOf(scene).map((mark) => [mark.key, mark]));

    expect([...bars.keys()].sort()).toEqual(["a-0", "b-0", "b-1", "b-2"]);
    expect(bars.get("a-0")!.y + bars.get("a-0")!.height).toBeCloseTo(floorOf(scene), 6);
    // The upper segment sits on the lower one.
    expect(bars.get("b-0")!.y + bars.get("b-0")!.height).toBeCloseTo(bars.get("a-0")!.y, 6);
    for (const key of ["b-1", "b-2"])
      expect(bars.get(key)!.y + bars.get(key)!.height).toBeCloseTo(floorOf(scene), 6);
    expect(scene.omittedRowCount).toBe(2);
  });

  it("should stack areas from the bottom and leave a gap for non-positive values", () => {
    const data = [...rows([10, 20, 0], "a"), ...rows([30, 40, 50], "b")];
    const scene = compile(data, [area({ y: stack("y"), fill: "series" }), log()]);
    const areas = areasOf(scene);
    const lower = areas.find((mark) => mark.series?.endsWith(":a"))!;

    expect(lower.points.map((point) => point.key)).toEqual(["a-0", "a-1"]);
    for (const point of lower.baseline) expect(point.y).toBeCloseTo(floorOf(scene), 6);
    expect(scene.hits.map((hit) => hit.key).sort()).toEqual(["a-0", "a-1", "b-0", "b-1", "b-2"]);
    expect(scene.omittedRowCount).toBe(1);
  });

  it("should draw an area between positive y and y2 values without widening the domain", () => {
    const scene = compile(rows([10, 100, 1000]), [area({ y2: "low" }), log()]);
    const [mark] = areasOf(scene);

    expect(scene.scales.y!.domain).toEqual([5, 1000]);
    expect(mark!.baseline[0]!.y).toBeCloseTo(floorOf(scene), 6);
    expect(mark!.baseline[2]!.y).toBeCloseTo(scene.scales.y!.map(500) as number, 6);
  });

  it.each([
    ["bar", bar()],
    ["area", area()],
  ])("should omit only the non-positive values of a %s", (_, mark) => {
    const scene = compile(rows([10, 0, -3, 100]), [mark, log()]);

    expect(scene.hits.map((hit) => hit.key)).toEqual(["one-0", "one-3"]);
    expect(scene.omittedRowCount).toBe(2);
    expect(scene.diagnostics.map((entry) => entry.count)).toEqual([2]);
  });

  it("should draw histogram counts", () => {
    const scene = compile(rows([1, 2, 3, 50]), [
      descriptor("Bar", { x: bin("y", { thresholds: [0, 10, 100] }), y: count() }),
      log(),
    ]);

    expect(barsOf(scene).map((mark) => mark.height > 0)).toEqual([true, true]);
    expect(scene.omittedRowCount).toBe(0);
  });

  it("should hit test the drawn bar and report its own value", () => {
    const scene = compile(rows([10, 1000]), [bar(), log()]);
    const [first] = barsOf(scene);
    const index = createHitIndex(scene.hits, scene);
    const hit = index
      .queryAll(first!.x + first!.width / 2, first!.y + first!.height / 2)
      .find((region) => region.key === "one-0");

    expect(hit?.channels.y).toBe(10);
  });
});
