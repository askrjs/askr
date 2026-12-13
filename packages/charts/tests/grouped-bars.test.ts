import { describe, expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import { bin, constant, count, normalize, stack, sum } from "../src/expressions";
import type { PlotDescriptor } from "../src/descriptors";

const rows = [
  { day: "Mon", channel: "Web", orders: 12 },
  { day: "Tue", channel: "Store", orders: -4 },
  { day: "Tue", channel: "Web", orders: 16 },
];

function chart(
  props = {},
  extras: PlotDescriptor[] = [],
  data: { day: string; channel: string | null; orders: number }[] = rows,
) {
  return compilePlotScene({
    rows: data,
    rowKey: (_, i) => i,
    label: "Orders",
    width: 480,
    height: 320,
    descriptors: [
      ...extras,
      { kind: "Bar", props: { x: "day", y: "orders", group: "channel", ...props } },
    ],
  });
}

describe("grouped bars", () => {
  it.each(["vertical", "horizontal"])(
    "reserves missing %s slots and hits only the actual bars",
    (orientation) => {
      const scene = chart({ orientation });
      const horizontal = orientation === "horizontal";
      const axis = horizontal ? "y" : "x";
      const scale = scene.scales[axis]!;
      const size = horizontal ? "height" : "width";
      const [monday, store, web] = scene.marks;
      if (monday?.kind !== "bar" || store?.kind !== "bar" || web?.kind !== "bar")
        throw new Error("Expected three bars");
      expect(scene.legends[0]?.items.map((item) => item.label)).toEqual(["Web", "Store"]);
      expect(web.fill).toBe(monday.fill);
      expect(store.fill).not.toBe(web.fill);
      expect(web[axis] + web[size]).toBeLessThan(store[axis]);
      expect(web[axis] - Number(scale.map("Tue"))).toBeCloseTo(
        monday[axis] - Number(scale.map("Mon")),
      );
      expect(monday[size]).toBeCloseTo(scale.bandwidth! / 2 - 2);
      for (const [i, mark] of scene.marks.entries()) {
        if (mark.kind !== "bar") throw new Error("Expected a bar");
        const { x, y, width, height } = mark;
        expect(scene.hits[i]?.shape).toMatchObject({ x, y, width, height });
      }
    },
  );

  it("uses explicit legend order and reserves absent series", () => {
    const scene = chart({}, [
      { kind: "Scale", props: { channel: "color", domain: ["Store", "Wholesale", "Web"] } },
    ]);
    const [, store, web] = scene.marks;
    if (store?.kind !== "bar" || web?.kind !== "bar") throw new Error("Expected bars");
    expect(web.x - store.x).toBeCloseTo((2 * scene.scales.x!.bandwidth!) / 3);
  });

  it("sums repeated values per group, excluding missing keys from lineage", () => {
    const scene = chart(
      { y: sum("orders"), fill: constant("#003456") },
      [],
      [...rows, rows[0]!, { day: "Tue", channel: null, orders: 100 }],
    );
    expect(scene.marks).toHaveLength(3);
    expect(scene.marks[0]).toMatchObject({
      channels: { y: 24 },
      sourceKeys: [0, 3],
      fill: "#003456",
    });
    expect(scene.omittedRowCount).toBe(1);
  });

  it("treats numeric group IDs as categories, including within bins", () => {
    const group = (row: (typeof rows)[number]) => (row.channel === "Web" ? 1 : 2);
    const scene = chart({ group, x: bin("orders", { thresholds: 1 }), y: count() });
    expect(scene.scales.color?.type).toBe("ordinal-color");
    expect(scene.marks.reduce((n, m) => n + Number(m.channels.y), 0)).toBe(rows.length);
  });

  it.each([
    { stack: true },
    { normalize: true },
    { y: stack("orders") },
    { y: normalize("orders") },
    { fill: "day" },
  ])("rejects ambiguous encodings %o", (props) => {
    expect(() => chart(props)).toThrow(TypeError);
  });
});

it.each(["horizontal", "vertical"])(
  "anchors automatic labels on the matching %s group",
  (orientation) => {
    const horizontal = orientation === "horizontal";
    const valueAxis = horizontal ? "x" : "y";
    const scene = chart({ orientation }, [
      { kind: "Scale", props: { channel: valueAxis, domain: [-10, 24] } },
      {
        kind: "Text",
        props: {
          x: horizontal ? "orders" : "day",
          y: horizontal ? "day" : "orders",
          fill: "channel",
          text: "orders",
          placement: "auto",
        },
      },
    ]);
    const labels = scene.marks.filter((mark) => mark.kind === "text");
    expect(labels).toHaveLength(rows.length);
    for (const label of labels) {
      const bar = scene.marks.find((mark) => mark.key === label.key && mark.kind === "bar");
      if (bar?.kind !== "bar") throw new Error("Expected matching bar");
      expect(label.series).toBe(bar.series);
      if (horizontal) expect(label.y).toBeCloseTo(bar.y + bar.height / 2);
      else expect(label.x).toBeCloseTo(bar.x + bar.width / 2);
    }
  },
);
