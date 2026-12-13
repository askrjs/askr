import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";
import { serializePlotSvg } from "../src/export";
import { createHitIndex } from "../src/hit-index";

const xy = { x: "x", y: "y" };
const text = { kind: "Text", props: { ...xy, placement: "auto", text: "label" } } as const;
const point = { kind: "Point", props: { ...xy, r: 5 } } as const;
const rows = Array.from({ length: 32 }, (_, i) => ({ x: 5, y: 5, label: `Value ${i}` }));
function plot(descriptors: PlotDescriptor[], width = 360, data = rows) {
  return compilePlotScene({
    rows: data,
    rowKey: (_, i) => i,
    width,
    height: 220,
    label: "Readings",
    measureText: (value) => value.length * 9,
    descriptors: [
      { kind: "Scale", props: { channel: "x", domain: [0, 10] } },
      { kind: "Scale", props: { channel: "y", domain: [0, 10] } },
      ...descriptors,
    ],
  });
}

describe("automatic label placement", () => {
  it("keeps labels clear of markers and one another across layers, preserving underlying keys", () => {
    const scene = plot([text, point, text]);
    expect(scene.visibleRowCount).toBe(rows.length);
    expect(scene.omittedRowCount).toBe(0);
    const labels = scene.hits.filter((hit) => hit.mark === "text");
    expect(labels.length).toBeGreaterThan(1);
    expect(labels.length).toBeLessThan(rows.length);
    expect(labels[0]?.key).toBe(0);
    const index = createHitIndex(scene.hits, scene);
    for (const hit of labels) {
      const box = hit.shape;
      if (box.kind !== "text") throw new Error("Expected text geometry");
      expect(index.queryRect(box.x, box.y, box.x + box.width, box.y + box.height)).toEqual([hit]);
      expect(hit.markOrdinal).toBe(0);
    }
    expect(scene.marks.filter((mark) => mark.kind === "text").length).toBe(labels.length);
    expect(serializePlotSvg(scene).match(/data-mark="text"/g)).toHaveLength(labels.length);
    expect(plot([text, point, text]).hits).toEqual(scene.hits);
  });

  it("moves away from a fixed annotation, even when the fixed layer comes last", () => {
    const fixed = {
      kind: "Text",
      props: { ...xy, y: () => 6, text: "label", align: "center", baseline: "middle" },
    } as const;
    const scene = plot([text, point, fixed], 360, rows.slice(0, 1));
    const auto = scene.marks.find((mark) => mark.kind === "text" && mark.channels.y === 5);
    const anchor = scene.marks.find((mark) => mark.kind === "point");
    if (auto?.kind !== "text" || !anchor) throw new Error("Expected label and point");
    expect(auto.y).toBeGreaterThan(anchor.y);
  });

  it("reflows large type at both edges and suppresses a label too wide to display intact", () => {
    const data = [
      { x: 0, y: 10, label: "First" },
      { x: 10, y: 0, label: "Last" },
    ];
    const scene = plot(
      [{ kind: "Text", props: { ...text.props, font: "bold 24px system-ui" } }, point],
      280,
      data,
    );
    expect(scene.hits.filter((h) => h.mark === "text")).toHaveLength(2);
    const { x, y, width, height } = scene.plotArea;
    for (const { shape } of scene.hits) {
      if (shape.kind !== "text") continue;
      expect(shape.height).toBeGreaterThanOrEqual(24);
      expect(shape.x).toBeGreaterThanOrEqual(x);
      expect(shape.y).toBeGreaterThanOrEqual(y);
      expect(shape.x + shape.width).toBeLessThanOrEqual(x + width);
      expect(shape.y + shape.height).toBeLessThanOrEqual(y + height);
    }
    const tiny = plot([text, point], 150, [{ x: 5, y: 5, label: "This observation will not fit" }]);
    expect(tiny.hits.map((h) => h.mark)).toEqual(["point"]);
    expect(tiny.sourceRowRecords[0]?.visible).toBe(true);
  });

  it("keeps fixed placement opt-in compatible and rejects unknown placement modes", () => {
    const manual = { kind: "Text", props: { ...xy, text: "label" } } as const;
    expect(plot([manual]).marks).toEqual(
      plot([{ kind: "Text", props: { ...manual.props, placement: "fixed" } }]).marks,
    );
    expect(() => plot([{ kind: "Text", props: { ...text.props, placement: "around" } }])).toThrow(
      TypeError,
    );
  });
});
