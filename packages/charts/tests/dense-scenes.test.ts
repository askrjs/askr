import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";
import { serializePlotData } from "../src/export";
import type { PlotView } from "../src/model";

function compile<Row extends { id: number }>(
  rows: readonly Row[],
  descriptors: readonly PlotDescriptor[],
  view?: PlotView,
) {
  return compilePlotScene({
    rows,
    descriptors,
    view,
    rowKey: (row) => row.id,
    label: "Samples",
    width: 400,
    height: 240,
  });
}

const xy = { x: "x", y: "y" };

describe("dense chart scenes", () => {
  it("keeps peaks, troughs, source order and separate runs in a dense line", () => {
    const rows = Array.from({ length: 150_000 }, (_, id) => ({
      id,
      x: id,
      y: id === 75200 ? null : id === 75001 ? 500 : id === 75002 ? -300 : 0,
      series: "load",
    }));
    let reads = 0;
    const stroke = (row: (typeof rows)[number]) => {
      reads++;
      return row.series;
    };
    const scene = compile(rows, [{ kind: "Line", props: { ...xy, stroke } }]);
    expect(reads).toBe(rows.length);
    const line = scene.marks[0];
    if (line?.kind !== "line") throw new Error("Expected a line");
    expect(line.segments).toHaveLength(2);
    const first = line.segments[0]!.map(({ key }) => key);
    expect(first).toContain(75001);
    expect(first).toContain(75002);
    expect(first.indexOf(75001)).toBeLessThan(first.indexOf(75002));
    expect(first[first.length - 1]).toBe(75199);
    expect(line.segments[1]![0]!.key).toBe(75201);
    expect(line.points.length).toBeLessThanOrEqual(4 * (scene.plotArea.width + 3));
    expect(scene.visibleRowCount).toBe(rows.length - 1);
    expect(scene.omittedRowCount).toBe(1);
    expect(scene.hits.find(({ key }) => key === 75002)?.row).toBe(rows[75002]);
    expect(scene.hits.some(({ key }) => key === 75200)).toBe(false);
  });

  it("keeps both boundaries of a 100k ribbon paired at each retained sample", () => {
    const rows = Array.from({ length: 100_000 }, (_, id) => ({
      id,
      x: id,
      y: id === 50001 ? 100 : id === 50002 ? 50 : 75,
      low: id === 50003 ? -20 : id === 50004 ? 30 : 10,
    }));
    const scene = compile(rows, [{ kind: "Area", props: { ...xy, y2: "low" } }]);
    const area = scene.marks[0];
    if (area?.kind !== "area") throw new Error("Expected a ribbon");
    const keys = area.points.map(({ key }) => key);
    expect(keys).toEqual(expect.arrayContaining([50001, 50002, 50003, 50004]));
    expect(area.baseline.map(({ key }) => key)).toEqual(keys);
    expect(area.points.length).toBeLessThanOrEqual(6 * (scene.plotArea.width + 1));
    expect(scene.visibleRowCount).toBe(rows.length);
  });

  it("retains encoded radii when the largest bubble arrives last at a shared pixel", () => {
    const rows = Array.from({ length: 10_001 }, (_, id) => ({
      id,
      x: 2,
      y: 3,
      radius: id === 10_000 ? 10 : 1,
    }));
    const scene = compile(rows, [{ kind: "Point", props: { ...xy, r: "radius" } }]);
    const largest = scene.marks.find(({ key }) => key === 10_000);
    expect(largest).toMatchObject({ kind: "point", radius: 10 });
  });

  it.each(["Line", "Area"] as const)(
    "counts coincident %s data independently of path reduction",
    (kind) => {
      const rows = Array.from({ length: 100 }, (_, id) => ({ id, x: 1, y: 2 }));
      const scene = compile(rows, [{ kind, props: xy }]);
      expect(scene.visibleRowCount).toBe(rows.length);
      expect(scene.hits).toHaveLength(1);
    },
  );

  it("keeps distinct series inspectable at the same pixel and all in-view samples exportable", () => {
    const rows = Array.from({ length: 100_000 }, (_, id) => ({
      id,
      x: 2,
      y: 3,
      series: id % 2 ? "worker" : "api",
    }));
    const scene = compile(rows, [{ kind: "Point", props: { ...xy, fill: "series" } }]);
    expect(scene.marks.map(({ row }) => row?.series)).toEqual(["api", "worker"]);
    expect(scene.hits.map(({ row }) => row.series)).toEqual(["api", "worker"]);
    expect(scene.visibleRowCount).toBe(rows.length);
    expect(scene.sourceRowRecords.every(({ visible }) => visible)).toBe(true);
  });

  it.each(["Line", "Area"] as const)(
    "keeps %s viewport intersections out of data and inspection",
    (kind) => {
      const rows = Array.from({ length: 11 }, (_, id) => ({ id, x: id, y: id }));
      const scene = compile(rows, [{ kind, props: xy }], { x: [1.25, 8.75] });
      const mark = scene.marks[0];
      if (mark?.kind !== "line" && mark?.kind !== "area") throw new Error("Expected a path");
      expect(mark.points[0]?.x).toBeCloseTo(scene.plotArea.x);
      expect(mark.points[mark.points.length - 1]?.x).toBeCloseTo(
        scene.plotArea.x + scene.plotArea.width,
      );
      expect(scene.hits.map(({ key }) => key)).toEqual([2, 3, 4, 5, 6, 7, 8]);
      const data = serializePlotData(scene, { format: "json", rows: "source", scope: "visible" });
      expect(JSON.parse(data)).toEqual(rows.slice(2, 9));
    },
  );

  it("preserves a viewport crossing without exposing offscreen rows or synthesized targets", () => {
    const rows = [
      { id: 1, x: 0, y: 1 },
      { id: 2, x: 10, y: 2 },
    ];
    const scene = compile(
      rows,
      [
        { kind: "Line", props: xy },
        { kind: "Area", props: xy },
      ],
      { x: [4, 6] },
    );
    expect(scene.marks).toHaveLength(2);
    expect(scene.marks.every((mark) => mark.sourceKeys?.length === 0 && mark.row === null)).toBe(
      true,
    );
    expect(scene.hits).toHaveLength(0);
    expect(scene.visibleRowCount).toBe(0);
  });

  it("does not count observations outside a vertical viewport as visible", () => {
    const rows = Array.from({ length: 11 }, (_, id) => ({ id, x: id, y: id }));
    const scene = compile(rows, [{ kind: "Line", props: xy }], { y: [3, 5] });
    expect(scene.hits.map(({ key }) => key)).toEqual([3, 4, 5]);
    expect(scene.visibleRowCount).toBe(3);
  });
});
