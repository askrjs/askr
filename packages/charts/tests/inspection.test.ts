import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import { filteredHits, hitCenter, inspectionHits } from "../src/controller/selection";
import type { InspectionState } from "../src/controller/state";
import type { PlotDescriptor } from "../src/descriptors";
import { bin, count } from "../src/expressions";
import { createHitIndex, transformHitRegions } from "../src/hit-index";

function plot<Row>(rows: readonly Row[], descriptors: PlotDescriptor[]): InspectionState<Row> {
  const scene = compilePlotScene({
    rows,
    descriptors,
    rowKey: (_, i) => i,
    width: 640,
    height: 320,
    label: "Measurements",
  });
  return {
    scene,
    hitIndex: createHitIndex(scene.hits, scene),
    hiddenSeries: new Set<string>(),
    config: {
      descriptors,
      sourceRows: rows,
      props: { data: rows, rowKey: (_: Row, i: number) => i, label: "Measurements" },
    },
  };
}

const point = { kind: "Point", props: { x: "x", y: "y" } } as const;

describe("shared value inspection", () => {
  it("chooses one timestamp at a midpoint and breaks ties by distance to the pointer", () => {
    const state = plot(
      [
        { x: 10, y: 2 },
        { x: 0, y: 9 },
        { x: 10, y: 4 },
        { x: 0, y: 6 },
      ],
      [point],
    );
    const a = hitCenter(state.scene.hits[0]!);
    const b = hitCenter(state.scene.hits[1]!);
    const x = (a.x + b.x) / 2;
    expect(inspectionHits(state, x, a.y).map((h) => h.key)).toEqual([0, 2]);
    expect(inspectionHits(state, x, b.y).map((h) => h.key)).toEqual([1, 3]);
    expect(inspectionHits(state, x - 0.01, a.y).map((h) => h.key)).toEqual([3, 1]);
  });

  it("keeps coincident values on separate x scales independent for pointer and keyboard", () => {
    const state = plot(
      [
        { x: 0, y: 10, b: 50 },
        { x: 2, y: 30, b: 70 },
      ],
      [point, { kind: "Point", props: { x: "x", y: "b", xScale: "other" } }],
    );
    const focused = state.scene.hits[2]!;
    const { x, y } = hitCenter(focused);
    expect(inspectionHits(state, x, y).map((h) => h.markOrdinal)).toEqual([1]);
    expect(inspectionHits(state, x, y, focused).map((h) => h.markOrdinal)).toEqual([1]);
  });

  it.each(["auto", "x"])("inspects the horizontal bar under the pointer in %s mode", (mode) => {
    const state = plot(
      [
        { label: "long", value: 100 },
        { label: "short", value: 20 },
      ],
      [
        { kind: "Bar", props: { x: "label", y: "value", orientation: "horizontal" } },
        { kind: "Tooltip", props: { mode } },
      ],
    );
    const long = hitCenter(state.scene.hits[0]!);
    const short = hitCenter(state.scene.hits[1]!);
    expect(inspectionHits(state, short.x, long.y).map((h) => h.key)).toEqual([0]);
    expect(inspectionHits(state, long.x, short.y)).toEqual([]);
  });

  it.each(["auto", "x", "mark"])("keeps the selected grouped bar first in %s mode", (mode) => {
    const state = plot(
      [
        { day: "Mon", channel: "Web", orders: 12 },
        { day: "Mon", channel: "Store", orders: 6 },
        { day: "Tue", channel: "Web", orders: 5 },
      ],
      [
        { kind: "Bar", props: { x: "day", y: "orders", group: "channel" } },
        { kind: "Tooltip", props: { mode } },
      ],
    );
    const web = state.scene.hits[0]!;
    const store = state.scene.hits[1]!;
    const { x, y } = hitCenter(store);
    expect(x).not.toBe(hitCenter(web).x);
    const cohort = mode === "mark" ? [store] : [store, web];
    expect(inspectionHits(state, x, y)).toEqual(cohort);
    expect(inspectionHits(state, x, y, store)).toEqual(cohort);
    state.hiddenSeries = new Set([web.series!]);
    expect(inspectionHits(state, x, y)).toEqual([store]);
  });

  it("shares only grouped bars with the same bin boundaries and x scale", () => {
    const bars = (thresholds: number, xScale = "x"): PlotDescriptor => ({
      kind: "Bar",
      props: { x: bin("score", { thresholds }), y: count(), group: "channel", xScale },
    });
    const state = plot(
      [0, 1, 8, 9].map((score, i) => ({ score, channel: i % 2 ? "Store" : "Web" })),
      [bars(2), bars(2, "other"), bars(1)],
    );
    const web = state.scene.hits[0]!;
    const store = state.scene.hits[1]!;
    const { x, y } = hitCenter(store);
    expect(inspectionHits(state, x, y, store)).toEqual([store, web]);
    const wide = state.scene.hits.filter((hit) => hit.markOrdinal === 2);
    expect(inspectionHits(state, x, y)).toEqual(wide);
  });

  it("rebuilds when filters or the displayed geometry change", () => {
    const state = plot(
      [
        { x: 0, y: 1, group: "one" },
        { x: 0, y: 2, group: "two" },
        { x: 2, y: 1, group: "two" },
      ],
      [{ kind: "Point", props: { ...point.props, fill: "group" } }],
    );
    const a = hitCenter(state.scene.hits[0]!);
    const b = hitCenter(state.scene.hits[2]!);
    expect(inspectionHits(state, a.x, a.y).map((h) => h.key)).toEqual([0, 1]);
    expect(filteredHits(state)).toHaveLength(3);
    state.hiddenSeries = new Set([state.scene.hits[0]!.series!]);
    expect(inspectionHits(state, a.x, a.y).map((h) => h.key)).toEqual([1]);
    expect(filteredHits(state)).toHaveLength(2);
    const projected = transformHitRegions(state.scene.hits, {
      scaleX: -1,
      scaleY: 1,
      translateX: a.x + b.x,
      translateY: 0,
    });
    state.hitIndex = createHitIndex(projected, state.scene);
    expect(inspectionHits(state, a.x, a.y).map((h) => h.key)).toEqual([2]);
  });

  it("keeps repeated pointer and keyboard inspection local on dense data", () => {
    const state = plot(
      Array.from({ length: 5000 }, (_, x) => ({ x, y: x % 137 })),
      [point],
    );
    let reads = 0;
    const hits = state.scene.hits.map((hit) => ({
      ...hit,
      get shape() {
        reads++;
        return hit.shape;
      },
      get key() {
        reads++;
        return hit.key;
      },
    }));
    state.scene = { ...state.scene, hits };
    state.hitIndex = createHitIndex(hits, state.scene);
    const center = hitCenter(hits[1500]!);
    expect(inspectionHits(state, center.x, center.y)[0]?.key).toBe(1500);
    expect(filteredHits(state)[1500]?.key).toBe(1500);
    reads = 0;
    const second = hitCenter(hits[3000]!);
    expect(inspectionHits(state, second.x, second.y)[0]?.key).toBe(3000);
    expect(filteredHits(state)[3000]?.key).toBe(3000);
    expect(reads).toBeLessThan(500);
  });
});
