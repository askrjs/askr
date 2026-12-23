import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { state } from "@askrjs/askr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createPlot, type PlotKey, type PlotView } from "../src";
import { compilePlotScene } from "../src/compiler";
import type { PlotDescriptor } from "../src/descriptors";

interface Row {
  id: number;
  group: string;
  x: number;
  y: number | null;
  other: number;
  time: Date;
}

const Plot = createPlot<Row>();
const WIDTH = 640;
const HEIGHT = 320;

function random(seed: number) {
  let value = seed;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 0x1_0000_0000;
  };
}

function row(id: number, x: number, y: number | null, group = "alpha"): Row {
  return { id, group, x, y, other: id % 11, time: new Date(Date.UTC(2026, 0, 1) + x * 60_000) };
}

/** Every x holds one row of each series. A few have no value, or a negative one. */
function makeRows(count: number, series: readonly string[], next: () => number): Row[] {
  return Array.from({ length: count }, (_, id) =>
    row(
      id,
      Math.floor(id / series.length),
      id % 97 === 5 ? null : id % 89 === 7 ? -1 - next() * 40 : 1 + next() * 40,
      series[id % series.length],
    ),
  );
}

interface Scenario {
  readonly mark: "Line" | "Area";
  readonly axis?: "x" | "y" | "xy";
  readonly view?: PlotView;
  readonly curve?: "linear" | "step" | "monotone";
  readonly series?: boolean;
  readonly stack?: boolean;
  readonly time?: boolean;
  readonly log?: boolean;
  readonly reversed?: boolean;
  readonly hidden?: string;
  readonly followLatest?: number;
}

function scales(scenario: Scenario, count: number) {
  const result: PlotDescriptor[] = [];
  const last = count - 1;
  if (scenario.log) result.push({ kind: "Scale", props: { name: "y", type: "log" } });
  if (scenario.reversed)
    result.push(
      { kind: "Scale", props: { name: "x", domain: [last, 0] } },
      { kind: "Scale", props: { name: "y", domain: [45, -45] } },
    );
  return result;
}

interface Position {
  readonly key: PlotKey;
  readonly series: string;
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}

/** Each plotted row, placed by the scales alone, in the order the marks are built. */
function positions(rows: readonly Row[], scenario: Scenario) {
  const followed = scenario.followLatest ? rows.slice(-scenario.followLatest) : rows;
  const x = scenario.time ? "time" : "x";
  const grouped = Boolean(scenario.series || scenario.stack);
  const props = {
    x,
    y: "y",
    ...(grouped && { fill: "group", stroke: "group" }),
    ...(scenario.stack && { stack: true }),
  };
  const scene = compilePlotScene({
    rows: followed,
    rowKey: "id",
    label: "Brush",
    width: WIDTH,
    height: HEIGHT,
    view: scenario.view,
    descriptors: [{ kind: scenario.mark, props }, ...scales(scenario, rows.length)],
  });
  const xScale = scene.scales.x!;
  const yScale = scene.scales.y!;
  const map = (scale: typeof xScale, value: number | Date) =>
    (scale.map(value) as number) + (scale.bandwidth ?? 0) / 2;
  const area = scene.plotArea;
  const domain = yScale.domain as number[];
  const floor = Math.min(domain[0]!, domain[domain.length - 1]!);
  // Positive and negative values stack away from zero separately.
  const totals = new Map<string, number>();
  const groups = new Map<string, Row[]>();
  for (const value of followed) {
    const name = grouped ? value.group : "";
    groups.set(name, [...(groups.get(name) ?? []), value]);
  }
  const result: Position[] = [];
  for (const [name, members] of groups) {
    let run: Position[] = [];
    const close = () => {
      result.push(...run.sort((left, right) => left.x - right.x));
      run = [];
    };
    for (const value of members) {
      // A log scale cannot place a non-positive value.
      if (value.y == null || (scenario.log && value.y <= 0)) {
        close();
        continue;
      }
      let from = scenario.log ? floor : 0;
      let to = value.y;
      if (scenario.stack) {
        const side = `${value.x}:${value.y < 0}`;
        from = totals.get(side) ?? 0;
        to = from + value.y;
        totals.set(side, to);
      }
      const px = map(xScale, scenario.time ? value.time : value.x);
      const top = map(yScale, to);
      const bottom = scenario.mark === "Area" ? map(yScale, from) : top;
      const inside =
        px >= area.x &&
        px <= area.x + area.width &&
        Math.max(top, bottom) >= area.y &&
        Math.min(top, bottom) <= area.y + area.height;
      if (inside) run.push({ key: value.id, series: name, x: px, top, bottom });
    }
    close();
  }
  return { area, rows: result };
}

type Drag = readonly [x0: number, y0: number, x1: number, y1: number];

/** A line row is its plotted point; an area row is its column from base to top. */
function inside(
  { area, rows }: ReturnType<typeof positions>,
  [startX, startY, endX, endY]: Drag,
  { axis = "xy", hidden }: Scenario,
): PlotKey[] {
  const x0 = axis === "y" ? area.x : Math.min(startX, endX);
  const x1 = axis === "y" ? area.x + area.width : Math.max(startX, endX);
  const y0 = axis === "x" ? area.y : Math.min(startY, endY);
  const y1 = axis === "x" ? area.y + area.height : Math.max(startY, endY);
  return rows
    .filter(
      (value) =>
        value.series !== hidden &&
        value.x >= x0 &&
        value.x <= x1 &&
        Math.max(value.top, value.bottom) >= y0 &&
        Math.min(value.top, value.bottom) <= y1,
    )
    .map((value) => value.key);
}

function drags({ area, rows }: ReturnType<typeof positions>, next: () => number): Drag[] {
  const point = (): [number, number] => [
    area.x + next() * area.width,
    area.y + next() * area.height,
  ];
  const result: Drag[] = [
    [area.x, area.y, area.x + area.width, area.y + area.height],
    // Out past the far edges of the plot, as a captured pointer may go.
    [area.x, area.y, WIDTH, HEIGHT],
    ...Array.from({ length: 8 }, (): Drag => [...point(), ...point()]),
  ];
  // Edges exactly on a row, and just past it.
  for (let index = 0; index < 6 && rows.length > 0; index += 1) {
    const value = rows[Math.floor(next() * rows.length)]!;
    const x = value.x + (index % 2 ? 0.01 : 0);
    result.push([x, value.top - 6, x + 9, value.top + 6]);
    const y = value.top + (index % 2 ? 0.01 : 0);
    result.push([value.x - 6, y, value.x + 6, y + 9]);
  }
  return result;
}

describe("plot brush over lines and areas", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    // Without the entrance animation, a drag meets the marks where they end up.
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(
    rows: readonly Row[],
    scenario: Scenario & { points?: boolean; controlled?: boolean },
  ) {
    cleanupApp(container);
    let selected: readonly PlotKey[] = [];
    let update!: (next: readonly Row[]) => void;
    const x = scenario.time ? "time" : "x";
    const grouped = scenario.series || scenario.stack ? "group" : undefined;
    createIsland({
      root: container,
      component: () => {
        const data = state(rows);
        update = data.set;
        return (
          <Plot.Root
            data={data()}
            rowKey="id"
            label="Brush"
            width={WIDTH}
            height={HEIGHT}
            defaultView={scenario.view}
            followLatest={scenario.followLatest}
            selection={scenario.controlled ? { keys: [] } : undefined}
            onSelectionChange={(selection) => {
              selected = selection.keys;
            }}
          >
            {scenario.mark === "Line" ? (
              <Plot.Line x={x} y="y" fill={grouped} stroke={grouped} curve={scenario.curve} />
            ) : (
              <Plot.Area
                x={x}
                y="y"
                fill={grouped}
                stroke={grouped}
                curve={scenario.curve}
                stack={scenario.stack}
              />
            )}
            {scenario.points ? <Plot.Point x={x} y="other" /> : null}
            {scenario.log ? <Plot.Scale name="y" type="log" /> : null}
            {scenario.reversed ? <Plot.Scale name="x" domain={[rows.length - 1, 0]} /> : null}
            {scenario.reversed ? <Plot.Scale name="y" domain={[45, -45]} /> : null}
            <Plot.Legend interactive />
            <Plot.Zoom />
            <Plot.Brush modifier="none" axis={scenario.axis} />
          </Plot.Root>
        );
      },
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    if (scenario.hidden) {
      const button = [...container.querySelectorAll("button")].find((candidate) =>
        candidate.textContent?.includes(scenario.hidden!),
      );
      button!.click();
      expect(button!.getAttribute("aria-pressed")).toBe("false");
    }
    const overlay = container.querySelector('[data-slot="plot-canvas-overlay"]')!;
    const pointer = (type: string, px: number, py: number) =>
      overlay.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: px, clientY: py }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    return {
      async append(next: readonly Row[]) {
        update(next);
        await new Promise((resolve) => setTimeout(resolve, 100));
      },
      wheel: (px: number, py: number) =>
        overlay.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, clientX: px, clientY: py, deltaY: -200 }),
        ),
      drag([x0, y0, x1, y1]: Drag): PlotKey[] {
        selected = [];
        pointer("pointerdown", x0, y0);
        pointer("pointermove", x1, y1);
        pointer("pointerup", x1, y1);
        return [...selected];
      },
    };
  }

  /** A drag must start inside the plot. */
  function reachable(oracle: ReturnType<typeof positions>, next: () => number): Drag[] {
    const { area } = oracle;
    const clampX = (value: number) => Math.min(area.x + area.width, Math.max(area.x, value));
    const clampY = (value: number) => Math.min(area.y + area.height, Math.max(area.y, value));
    return drags(oracle, next).map(([x0, y0, x1, y1]): Drag => [clampX(x0), clampY(y0), x1, y1]);
  }

  const three = ["alpha", "beta", "gamma"];
  const scenarios: [string, Partial<Scenario>][] = [
    ["a free brush", {}],
    ["an x brush", { axis: "x" }],
    ["a y brush", { axis: "y" }],
    ["a monotone curve", { curve: "monotone" }],
    ["a step curve", { curve: "step" }],
    ["several series", { series: true }],
    ["a hidden series", { series: true, hidden: "beta" }],
    ["a narrowed view", { view: { x: [20, 60], y: [5, 25] } }],
    ["a time scale", { time: true }],
    ["a log scale", { log: true }],
    ["reversed axes", { reversed: true }],
  ];

  describe.each(["Line", "Area"] as const)("on a %s", (mark) => {
    it.each(scenarios)(
      "should select exactly the rows a direct calculation finds, given %s",
      async (_name, partial) => {
        const scenario: Scenario = { ...partial, mark };
        for (const count of [1, 40, 300, 2_000]) {
          const next = random(count + 7);
          const rows = makeRows(count, scenario.series ? three : ["alpha"], next);
          const oracle = positions(rows, scenario);
          if (count === 1 && (scenario.hidden || scenario.view)) continue;
          const plot = await mount(rows, scenario);
          for (const drag of reachable(oracle, next)) {
            expect(plot.drag(drag), `${count}: ${drag.join(",")}`).toEqual(
              inside(oracle, drag, scenario),
            );
          }
        }
      },
      60_000,
    );

    it.each([2_000, 20_000, 100_000])(
      "should select all %i rows under a brush over the whole plot",
      async (count) => {
        const rows = Array.from({ length: count }, (_, id) => row(id, id, 5 + (id % 7)));
        const { area } = positions(rows, { mark });
        const plot = await mount(rows, { mark });
        const all: Drag = [area.x, area.y, area.x + area.width, area.y + area.height];

        expect(plot.drag(all)).toEqual(rows.map((value) => value.id));
      },
      60_000,
    );

    it("should give the same rows, once each, for a drag in every direction", async () => {
      const rows = makeRows(2_000, three, random(9));
      const scenario: Scenario = { mark, series: true };
      const oracle = positions(rows, scenario);
      const plot = await mount(rows, { ...scenario, points: true });
      const [x0, y0, x1, y1] = [150, 80, 400, 200];
      const results = [
        plot.drag([x0, y0, x1, y1]),
        plot.drag([x1, y0, x0, y1]),
        plot.drag([x0, y1, x1, y0]),
        plot.drag([x1, y1, x0, y0]),
      ];

      expect(new Set(results[0]).size).toBe(results[0]!.length);
      expect(results[0]).toEqual(
        expect.arrayContaining(inside(oracle, [x0, y0, x1, y1], scenario)),
      );
      for (const result of results) expect(result).toEqual(results[0]);
    });

    it("should leave out rows beyond the view under an x brush to the plot's edge", async () => {
      const rows = Array.from({ length: 101 }, (_, id) => row(id, id, 10));
      const view: PlotView = { x: [20.1, 59.9] };
      const { area } = positions(rows, { mark, view });
      const plot = await mount(rows, { mark, view, axis: "x" });

      expect(plot.drag([area.x + area.width / 2, area.y, WIDTH, area.y])).toEqual(
        rows.slice(40, 60).map((value) => value.id),
      );
    });

    it("should keep rows that share an x and report them in row order", async () => {
      const rows = [row(0, 0, 4), row(1, 5, 10), row(2, 5, 10), row(3, 10, 6)];
      const { area, rows: placed } = positions(rows, { mark });
      const plot = await mount(rows, { mark });
      const { x } = placed[1]!;

      expect(plot.drag([x - 5, area.y, x + 5, area.y + area.height])).toEqual([1, 2]);
    });

    it("should follow the latest rows of streaming data", async () => {
      const rows = makeRows(3_000, ["alpha"], random(4));
      const scenario: Scenario = { mark, followLatest: 2_000 };
      const plot = await mount(rows.slice(0, 2_500), scenario);
      for (const length of [2_500, 3_000]) {
        if (length === 3_000) await plot.append(rows);
        const oracle = positions(rows.slice(0, length), scenario);
        for (const drag of reachable(oracle, random(length))) {
          expect(plot.drag(drag)).toEqual(inside(oracle, drag, scenario));
        }
      }
    });

    it("should select the same rows at a device pixel ratio of 2", async () => {
      vi.stubGlobal("devicePixelRatio", 2);
      const rows = makeRows(2_000, ["alpha"], random(12));
      const oracle = positions(rows, { mark });
      const plot = await mount(rows, { mark });
      for (const drag of reachable(oracle, random(13))) {
        expect(plot.drag(drag)).toEqual(inside(oracle, drag, { mark }));
      }
    });

    it("should follow the rows while a wheel zoom has not yet redrawn them", async () => {
      const rows = makeRows(2_000, ["alpha"], random(21));
      const { area } = positions(rows, { mark });
      const next = random(22);
      const rects = Array.from({ length: 8 }, (): Drag => [
        area.x + next() * area.width,
        area.y + next() * area.height,
        area.x + next() * area.width,
        area.y + next() * area.height,
      ]);
      const plot = await mount(rows, { mark });
      plot.wheel(area.x + area.width * 0.4, area.y + area.height * 0.6);
      // The canvas shows how the gesture has moved the plot.
      const canvas = container.querySelector<HTMLCanvasElement>('[style*="matrix"]')!;
      const [a, , , d, e, f] = canvas.style.transform.match(/-?[\d.e-]+/g)!.map(Number);
      const oracle = positions(rows, { mark });
      const moved = {
        area: oracle.area,
        rows: oracle.rows.map((value) => ({
          ...value,
          x: value.x * a! + e!,
          top: value.top * d! + f!,
          bottom: value.bottom * d! + f!,
        })),
      };
      const results = rects.map((rect) => plot.drag(rect));

      expect(results.some((keys) => keys.length > 0)).toBe(true);
      expect(results).toEqual(rects.map((rect) => inside(moved, rect, { mark })));
    });

    it("should report every row to a controlled selection", async () => {
      const rows = Array.from({ length: 5_000 }, (_, id) => row(id, id, 5 + (id % 7)));
      const plot = await mount(rows, { mark, controlled: true });

      expect(plot.drag([56, 18, 620, 290])).toHaveLength(rows.length);
    });
  });

  it.each(["linear", "step", "monotone"] as const)(
    "should not select the ends of a %s segment that only crosses the brush",
    async (curve) => {
      const rows = [row(0, 0, 0), row(1, 10, 20)];
      const plot = await mount(rows, { mark: "Line", curve });
      const { rows: placed } = positions(rows, { mark: "Line", curve });
      const x = (placed[0]!.x + placed[1]!.x) / 2;
      const y = (placed[0]!.top + placed[1]!.top) / 2;

      expect(plot.drag([x - 40, y - 40, x + 40, y + 40])).toEqual([]);
    },
  );

  it.each(["Line", "Area"] as const)(
    "should leave out rows of a %s that have no plotted point",
    async (mark) => {
      const rows = [
        row(0, 0, 5),
        row(1, 1, null),
        row(2, 2, Number.NaN),
        { ...row(3, 3, 5), y: undefined as unknown as null },
        row(4, Number.NaN, 5),
        row(5, 5, 5),
      ];
      const plot = await mount(rows, { mark });

      expect(plot.drag([56, 18, 620, 290])).toEqual([0, 5]);
    },
  );

  it("should select a row of a stacked area by its own band", async () => {
    const rows = makeRows(600, three, random(31));
    const scenario: Scenario = { mark: "Area", stack: true };
    const oracle = positions(rows, scenario);
    const plot = await mount(rows, scenario);
    for (const drag of reachable(oracle, random(32))) {
      expect(plot.drag(drag), drag.join(",")).toEqual(inside(oracle, drag, scenario));
    }
    const hidden = { ...scenario, hidden: "beta" };
    const second = await mount(rows, hidden);
    for (const drag of reachable(oracle, random(33))) {
      expect(second.drag(drag), drag.join(",")).toEqual(inside(oracle, drag, hidden));
    }
  });
});
