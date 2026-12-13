import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import { filteredHits, hitCenter, inspectionHits } from "../src/controller/selection";
import type { InspectionState } from "../src/controller/state";
import type { PlotDescriptor } from "../src/descriptors";
import { bin, count } from "../src/expressions";
import { createHitIndex, projectHitRegions, transformHitRegions } from "../src/hit-index";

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
const label = {
  kind: "Text",
  props: { ...point.props, text: "label", placement: "auto" },
} as const;
const scales = ["x", "y"].map((channel) => ({
  kind: "Scale" as const,
  props: { channel, domain: [0, 10] },
}));

describe("shared value inspection", () => {
  it.each(["Bar", "Point", "Line", "Area", "Rule"] as const)(
    "keeps independent %s layers on the same rows distinct in a projected frame",
    (kind) => {
      const { scene } = plot(
        [
          { x: 1, y: 2, z: 7 },
          { x: 9, y: 8, z: 3 },
        ],
        [...scales, { kind, props: { x: "x", y: "y" } }, { kind, props: { x: "x", y: "z" } }],
      );
      const projected = projectHitRegions(scene.hits, scene.marks);
      expect(projected).toHaveLength(4);
      expect(projected.map(hitCenter)).toEqual(scene.hits.map(hitCenter));
      const firstLayer = scene.marks.slice(0, scene.marks.length / 2);
      const remaining = projectHitRegions(scene.hits, firstLayer);
      expect(remaining.map((hit) => hit.markOrdinal)).toEqual([0, 0]);
    },
  );

  it("uses the presented geometry only once for a keyboard inspection", () => {
    const state = plot([{ x: 2, y: 5 }], [...scales, point]);
    expect(filteredHits(state)).toHaveLength(1);
    const projected = transformHitRegions(state.scene.hits, {
      scaleX: 1,
      scaleY: 1,
      translateX: 0,
      translateY: 12,
    });
    state.hitIndex = createHitIndex(projected, state.scene);
    const focused = filteredHits(state)[0]!;
    const { x, y } = hitCenter(focused);
    expect(inspectionHits(state, x, y, focused)).toEqual(projected);
  });

  it("inspects a shifted label directly without snapping unrelated readings to its column", () => {
    const state = plot(
      [
        { x: 0, y: 6, label: "Long warning" },
        { x: 0.75, y: 1, label: "" },
      ],
      [...scales, point, label, { kind: "Tooltip", props: { mode: "x" } }],
    );
    const reading = state.scene.hits[1]!;
    const annotation = state.scene.hits[2]!;
    const { x, y } = hitCenter(annotation);
    const pointerY = hitCenter(reading).y;
    expect(state.hitIndex.query(x, pointerY)).toBe(reading);
    expect(inspectionHits(state, x, pointerY)).toEqual([reading]);
    expect(inspectionHits(state, x, y)).toEqual([annotation]);
    expect(inspectionHits(state, x, y, annotation)).toEqual([annotation]);
  });

  it("keeps each annotation's alignment and layer when projecting a frame for the same row", () => {
    const fixed = {
      kind: "Text",
      props: { ...point.props, text: "label", y: () => 8, align: "left", baseline: "bottom" },
    } as const;
    const { scene } = plot([{ x: 5, y: 5, label: "Reading" }], [...scales, label, point, fixed]);
    const frame = scene.marks.map((mark) =>
      mark.kind === "text" ? { ...mark, x: mark.x + 12 } : mark,
    );
    const projected = projectHitRegions(scene.hits, frame);
    const labels = scene.hits.filter((hit) => hit.mark === "text");
    expect(labels).toHaveLength(2);
    for (const hit of labels) {
      const anchor = hitCenter(hit);
      const moved = projected.find((candidate) => candidate.id === hit.id)!;
      expect(hitCenter(moved).x).toBeCloseTo(anchor.x + 12);
      expect(hitCenter(moved).y).toBeCloseTo(anchor.y);
    }
    expect(
      projectHitRegions(
        scene.hits,
        frame.filter((mark) => mark.kind !== "text" || mark.align === "left"),
      ).filter((hit) => hit.mark === "text"),
    ).toHaveLength(1);
  });

  it("sizes text hits from the resolved font, including relative CSS units before mount", () => {
    const rows = [{ x: 5, y: 5, label: "Reading" }];
    const descriptors = [
      ...scales,
      { kind: "Text" as const, props: { ...label.props, font: "bold 1.5rem system-ui" } },
    ];
    const { scene } = plot(rows, descriptors);
    const [estimated] = scene.hits;
    expect(estimated?.shape).toMatchObject({ kind: "text", height: 32 });
    const mounted = compilePlotScene({
      rows,
      descriptors,
      rowKey: () => 0,
      width: 640,
      height: 320,
      label: "Measurements",
      measureText: Object.assign((value: string) => value.length * 10, { height: () => 46 }),
    });
    expect(mounted.hits[0]?.shape).toMatchObject({ kind: "text", width: 70, height: 46 });
  });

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
