import { expect, it } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import { serializePlotSvg } from "../src/export";
import { constant } from "../src/expressions";

function gauge(innerRadius: number, valueText?: string, track = true, percent = 72) {
  const arc = { min: 0, max: 100, innerRadius };
  return compilePlotScene({
    descriptors: [
      ...(track ? [{ kind: "Arc" as const, props: { ...arc, value: constant(100) } }] : []),
      { kind: "Arc", props: { ...arc, value: "percent" } },
    ],
    rows: [{ id: "capacity", percent }],
    rowKey: "id",
    label: "Capacity",
    width: 460,
    height: 180,
    locale: "en",
    meter: { role: "meter", ...arc, value: percent, valueText },
    measureText: (text, font) => text.length * Number(font?.match(/(\d+)px/)?.[1] ?? 12) * 0.6,
  });
}

it("centers one readout in layered gauges without adding a data point or keyboard stop", () => {
  const scene = gauge(50, "72%");
  expect(scene.meterLabel).toMatchObject({ x: 230, y: 90, text: "72%" });
  expect(scene.hits).toHaveLength(2);
  expect(scene.marks).toHaveLength(2);
  expect(scene.visibleRowCount).toBe(1);
  expect(serializePlotSvg(scene).match(/>72%<\/text>/g)).toHaveLength(1);
});

it("preserves a zero reading with no visible wedge", () => {
  const scene = gauge(0.7, undefined, false, 0);
  expect(scene.meterLabel?.text).toBe("0");
  expect(scene.empty).toBe(false);
  expect(scene.hits).toHaveLength(0);
});

it("fits the complete value, escaping it in exports, or leaves the hole empty", () => {
  const bounded = gauge(42, "A & B");
  expect(serializePlotSvg(bounded)).toContain("A &amp; B");
  expect(gauge(25, "72 percent of storage used").meterLabel).toBeUndefined();
  expect(gauge(0, "72%").meterLabel).toBeUndefined();
});
