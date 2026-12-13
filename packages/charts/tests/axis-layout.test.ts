import { describe, expect, it, vi } from "vite-plus/test";
import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";

function plot(
  xs: readonly (Date | string | number)[],
  descriptors: readonly PlotDescriptor[],
  width = 640,
) {
  return compilePlotScene({
    rows: xs.map((x, id) => ({ x, id, y: id * 100 })),
    rowKey: "id",
    label: "Layout",
    descriptors,
    width,
    height: 200,
  });
}
const line = { kind: "Line", props: { x: "x", y: "y" } } as const;
const point = { kind: "Point", props: { x: "x", y: "y", r: 8 } } as const;

describe("chart layout", () => {
  it("fits the outer daily bars and markers and labels each observation once", () => {
    const days = [13, 14, 15].map((day) => new Date(Date.UTC(2026, 6, day)));
    const scene = plot(days, [
      { kind: "Scale", props: { channel: "x", type: "utc" } },
      { kind: "Bar", props: line.props },
      line,
      point,
    ]);
    expect(scene.axes[0]?.ticks.map((t) => t.label)).toEqual(["Jul 13", "Jul 14", "Jul 15"]);
    const area = scene.plotArea;
    for (const mark of scene.marks) {
      if (mark.kind === "bar") {
        expect(mark.width).toBeGreaterThan(10);
        expect(mark.x).toBeGreaterThanOrEqual(area.x);
        expect(mark.x + mark.width).toBeLessThanOrEqual(area.x + area.width);
      }
      if (mark.kind === "point") {
        expect(mark.y - mark.radius).toBeGreaterThanOrEqual(area.y);
        expect(mark.y + mark.radius).toBeLessThanOrEqual(area.y + area.height);
      }
    }
  });

  it.each([1, 1000, 60000, 86400000, 86400000 * 30])(
    "distinguishes time ticks for %i ms observations",
    (step) => {
      const dates = Array.from(
        { length: 11 },
        (_, i) => new Date(Date.UTC(2026, 6, 13) + i * step),
      );
      const ticks = plot(dates, [line], 800).axes[0]!.ticks;
      expect(ticks.length).toBeGreaterThan(1);
      expect(new Set(ticks.map((t) => t.label)).size).toBe(ticks.length);
      expect(ticks.every((t) => !t.label.includes("…"))).toBe(true);
    },
  );

  it("aligns the grid with the displayed axis unless an independent interval is specified", () => {
    const axis = { kind: "Axis", props: { axis: "y", grid: true, tickCount: 2 } } as const;
    const scene = plot([1, 2], [line, axis]);
    expect(scene.grids[0]?.positions).toEqual(scene.axes[0]?.ticks.map((t) => t.position));
    const custom = plot([1, 2], [line, axis, { kind: "Grid", props: { axis: "y", tickCount: 5 } }]);
    expect(custom.grids).toHaveLength(1);
    expect(custom.grids[0]?.positions).toHaveLength(6);
  });

  it("uses formatted labels to avoid collisions even on reversed scales", () => {
    const scene = plot(
      ["a", "b", "c", "d", "e", "f"],
      [
        line,
        { kind: "Scale", props: { channel: "x", type: "point", reverse: true } },
        { kind: "Axis", props: { axis: "x", tickFormat: (value: string) => "Service " + value } },
      ],
      320,
    );
    const ticks = scene.axes[0]!.ticks;
    expect(ticks.length).toBeGreaterThan(1);
    for (let index = 1; index < ticks.length; index++) {
      expect(Math.abs(ticks[index]!.position - ticks[index - 1]!.position)).toBeGreaterThan(63);
    }
  });

  it("allocates room for long category labels and rotated titles", () => {
    const scene = plot(
      ["International", "Domestic"],
      [
        { kind: "Bar", props: { ...line.props, orientation: "horizontal" } },
        { kind: "Axis", props: { axis: "y", label: "Route" } },
      ],
    );
    expect(scene.plotArea.x).toBeGreaterThan(110);
    expect(scene.axes[0]?.ticks.map((t) => t.label)).toContain("International");
  });

  it("fits complete interval names alongside bars at high zoom", () => {
    const labels = ["0–50ms", "51–100ms", "101–200ms", ">200ms"];
    const scene = plot(
      labels,
      [
        { kind: "Bar", props: { ...line.props, orientation: "horizontal" } },
        { kind: "Axis", props: { axis: "y" } },
      ],
      145,
    );
    expect(scene.axes[0]?.ticks.map((t) => t.label)).toEqual(labels);
    expect(scene.plotArea.width).toBeGreaterThan(45);
  });

  it("keeps the day visible on a single observation at high zoom", () => {
    const scene = plot(
      [new Date(Date.UTC(2026, 0, 15))],
      [
        line,
        point,
        { kind: "Scale", props: { channel: "x", type: "utc" } },
        { kind: "Axis", props: { axis: "x", tickFormat: () => "Jan 15" } },
      ],
      145,
    );
    expect(scene.axes[0]?.ticks.map((t) => t.label)).toEqual(["Jan 15"]);
  });
});

it("uses significant digits for very small values without repeating or moving the ticks", () => {
  const scene = compilePlotScene({
    rows: [1, 2, 3, 4].map((x) => ({ x, y: x * 1e-18 })),
    rowKey: "x",
    label: "Small signals",
    descriptors: [line, { kind: "Axis", props: { axis: "y", label: "Signal" } }],
    width: 220,
    height: 240,
  });
  const ticks = scene.axes[0]!.ticks;
  expect(ticks.length).toBeGreaterThan(1);
  expect(new Set(ticks.map((t) => t.label)).size).toBe(ticks.length);
  for (const tick of ticks) {
    expect(tick.position).toBeGreaterThanOrEqual(scene.plotArea.y - 0.01);
    expect(tick.position).toBeLessThanOrEqual(scene.plotArea.y + scene.plotArea.height + 0.01);
  }
});

it("formats mixed time and category labels by value", () => {
  const scene = plot(
    [new Date(0), "future", 123],
    [line, { kind: "Scale", props: { channel: "x", type: "point" } }],
  );
  expect(scene.axes[0]!.ticks.map((t) => t.label)).toEqual(
    expect.arrayContaining(["future", "123"]),
  );
});

it("keeps time labels distinct for two observations within the same month", () => {
  const days = [1, 30].map((d) => new Date(Date.UTC(2026, 6, d)));
  const scene = plot(days, [line, { kind: "Scale", props: { channel: "x", type: "utc" } }]);
  expect(new Set(scene.axes[0]!.ticks.map((t) => t.label)).size).toBe(2);
});

it("distinguishes sparse UTC observations 23 hours apart on the same day", () => {
  const dates = [0, 23].map((hour) => new Date(Date.UTC(2026, 3, 1, hour)));
  const scene = plot(dates, [line, { kind: "Scale", props: { channel: "x", type: "utc" } }]);
  expect(scene.axes[0]!.ticks.map((tick) => tick.label)).toEqual(["00:00", "23:00"]);
});

it("keeps daily labels across spring forward and distinguishes the repeated local hour", () => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const days = [8, 9].map((day) => new Date(2026, 2, day));
    const daily = plot(days, [line]).axes[0]!.ticks;
    expect(daily.map((tick) => tick.label)).toEqual(["Mar 8", "Mar 9"]);
    const hours = [5, 6].map((hour) => new Date(Date.UTC(2026, 10, 1, hour, 30)));
    const repeated = plot(hours, [line]).axes[0]!.ticks;
    expect(repeated).toHaveLength(2);
    expect(repeated.every((tick) => tick.label.includes("01:30"))).toBe(true);
    expect(repeated[0]!.label).not.toBe(repeated[1]!.label);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps the line, markers, and matching legend encodings consistent", () => {
  const scene = plot([1, 2, 3], [line, point]);
  expect(scene.marks[1]!.fill).toBe(scene.marks[0]!.stroke);
  const multi = plot(
    ["A", "B"],
    [
      { kind: "Line", props: { ...line.props, stroke: "x" } },
      { kind: "Point", props: { ...line.props, fill: "x" } },
    ],
  );
  expect(multi.legends[0]!.items).toMatchObject([
    { shape: "circle", dash: [] },
    { shape: "square", dash: [6, 3] },
  ]);
});

it("uses the same reversed multi-stop ramp in the cells and legend", () => {
  const scene = plot(
    ["A", "B", "C"],
    [
      {
        kind: "Scale",
        props: {
          channel: "color",
          type: "continuous-color",
          range: ["#fff", "#999", "#111"],
          reverse: true,
        },
      },
      { kind: "Cell", props: { x: "x", y: () => "Day", value: "y" } },
    ],
  );
  expect(scene.legends[0]?.ramp).toEqual(["#111", "#999", "#fff"]);
  expect(scene.marks.map((mark) => mark.fill)).toEqual(["#111", "rgb(153, 153, 153)", "#fff"]);
});

it("keeps edge annotations and their hit boxes inside the plotting area", () => {
  const scene = plot(
    [0, 1],
    [{ kind: "Text", props: { ...line.props, text: () => "Measurement" } }],
    270,
  );
  expect(scene.hits).toHaveLength(2);
  for (const { shape } of scene.hits) {
    if (shape.kind !== "text") throw new Error("Expected a text hit");
    expect(shape.x).toBeGreaterThanOrEqual(scene.plotArea.x);
    expect(shape.y).toBeGreaterThanOrEqual(scene.plotArea.y);
    expect(shape.x + shape.width).toBeLessThanOrEqual(scene.plotArea.x + scene.plotArea.width);
    expect(shape.y + shape.height).toBeLessThanOrEqual(scene.plotArea.y + scene.plotArea.height);
  }
});

it.each([
  [10_000_001, 10_000_005, 220],
  [1_000_000_001, 1_000_000_005, 320],
  [1_000_000_000_000_001, 1_000_000_000_000_005, 600],
  [1.200001, 1.200007, 220],
])("keeps quantitative ticks recoverable for a narrow range starting at %s", (low, high, width) => {
  const scene = compilePlotScene({
    rows: [
      { x: 1, y: low },
      { x: 2, y: high },
    ],
    rowKey: "x",
    label: "Signals",
    width,
    height: 260,
    descriptors: [line, { kind: "Axis", props: { axis: "y", label: "Signal" } }],
  });
  const ticks = scene.axes[0]!.ticks;
  expect(ticks.length).toBeGreaterThan(1);
  for (const tick of ticks) {
    expect(Number(tick.label.replace(/,/g, ""))).toBe(tick.value);
    expect(tick.label.length * 7 + 32).toBeLessThanOrEqual(scene.plotArea.x);
  }
  expect(scene.plotArea.width).toBeGreaterThan(width / 4);
});

it("preserves custom percentages on narrow quantitative axes", () => {
  const scene = plot(
    [1, 2],
    [
      line,
      { kind: "Scale", props: { channel: "y", type: "linear", domain: [99.5, 100], nice: false } },
      {
        kind: "Axis",
        props: { axis: "y", tickFormat: (value: number) => `${value.toFixed(2)}%` },
      },
    ],
    128,
  );
  const ticks = scene.axes[0]!.ticks;
  expect(ticks.length).toBeGreaterThan(1);
  for (const tick of ticks) {
    expect(tick.label).toBe(`${Number(tick.value).toFixed(2)}%`);
    expect(tick.label.length * 7 + 12).toBeLessThanOrEqual(scene.plotArea.x);
  }
});

it("keeps uncolored layers when all the measured cells are missing", () => {
  const scene = plot(
    ["A", "B"],
    [
      { kind: "Cell", props: { x: "x", y: "y", value: () => null } },
      { kind: "Point", props: { x: "x", y: "y" } },
      { kind: "Legend", props: {} },
    ],
  );
  expect(scene.legends).toEqual([]);
  expect(scene.marks.map((mark) => mark.kind)).toEqual(["point", "point"]);
});
