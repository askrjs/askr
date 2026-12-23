import { cleanupApp, createIsland } from "@askrjs/askr/boot";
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
}

const Plot = createPlot<Row>();
const WIDTH = 640;
const HEIGHT = 320;
const SERIES = ["alpha", "beta", "gamma"];

function random(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Clusters a fraction of a pixel wide, so that many rows share a pixel and brush edges cut them. */
function makeRows(count: number, next: () => number): Row[] {
  const near = () => Math.floor(next() * 25) * 4 + next() * 0.3;
  return Array.from({ length: count }, (_, id) => ({
    id,
    group: SERIES[Math.floor(next() * SERIES.length)]!,
    x: near(),
    y: id % 97 === 5 ? null : id % 89 === 7 ? -near() : near() + 1,
    other: near(),
  }));
}

interface Scenario {
  readonly axis?: "x" | "y" | "xy";
  readonly view?: PlotView;
  readonly log?: boolean;
  readonly hidden?: string;
  readonly fields?: readonly ("y" | "other")[];
}

/** Every row's own circle, from a plot whose translucent points are never merged. */
function rowCircles(rows: readonly Row[], scenario: Scenario) {
  const descriptors: PlotDescriptor[] = (scenario.fields ?? ["y"]).map((y) => ({
    kind: "Point",
    props: { x: "x", y, fill: "group", opacity: 0.99 },
  }));
  if (scenario.log) descriptors.push({ kind: "Scale", props: { name: "y", type: "log" } });
  const scene = compilePlotScene({
    rows,
    rowKey: "id",
    label: "Brush",
    width: WIDTH,
    height: HEIGHT,
    descriptors,
    view: scenario.view,
  });
  const circles = scene.hits.map((hit) => {
    if (hit.shape.kind !== "circle") throw new Error("Expected a circle");
    return { ...hit.shape, key: hit.key, series: hit.series };
  });
  return { area: scene.plotArea, circles };
}

type Drag = readonly [x0: number, y0: number, x1: number, y1: number];

/** The documented rule: a point's 5px (or larger) circle touches the brushed rectangle. */
function bruteForce(
  { area, circles }: ReturnType<typeof rowCircles>,
  [startX, startY, endX, endY]: Drag,
  { axis = "xy", hidden }: Scenario,
): PlotKey[] {
  const x0 = axis === "y" ? area.x : Math.min(startX, endX);
  const x1 = axis === "y" ? area.x + area.width : Math.max(startX, endX);
  const y0 = axis === "x" ? area.y : Math.min(startY, endY);
  const y1 = axis === "x" ? area.y + area.height : Math.max(startY, endY);
  const keys = new Set<PlotKey>();
  for (const { x, y, radius, key, series } of circles) {
    if (series === `string:${hidden}`) continue;
    const dx = Math.max(x0 - x, 0, x - x1);
    const dy = Math.max(y0 - y, 0, y - y1);
    if (dx * dx + dy * dy <= radius * radius) keys.add(key);
  }
  return [...keys];
}

function drags(oracle: ReturnType<typeof rowCircles>, next: () => number): Drag[] {
  const { area, circles } = oracle;
  const inside = (): [number, number] => [
    area.x + next() * area.width,
    area.y + next() * area.height,
  ];
  const result: Drag[] = [
    [area.x, area.y, area.x + area.width, area.y + area.height],
    ...Array.from({ length: 6 }, (): Drag => [...inside(), ...inside()]),
  ];
  // Edges that only just reach, or just miss, one of the rows sharing a pixel.
  for (let index = 0; index < 8; index += 1) {
    const circle = circles[Math.floor(next() * circles.length)]!;
    const edge = circle.x + circle.radius + (index % 2 ? 0.05 : 0);
    if (edge + 4 > area.x + area.width) continue;
    const top = Math.max(area.y, circle.y - 20);
    result.push([edge + 4, top, edge, circle.y + 20]);
  }
  return result;
}

describe("plot brush over shared pixels", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    vi.restoreAllMocks();
  });

  async function mount(
    rows: readonly Row[],
    scenario: Scenario & { opacity?: number; controlled?: boolean },
  ) {
    cleanupApp(container);
    let selected: readonly PlotKey[] = [];
    createIsland({
      root: container,
      component: () => (
        <Plot.Root
          data={rows}
          rowKey="id"
          label="Brush"
          width={WIDTH}
          height={HEIGHT}
          defaultView={scenario.view}
          selection={scenario.controlled ? { keys: [] } : undefined}
          onSelectionChange={(selection) => {
            selected = selection.keys;
          }}
        >
          {(scenario.fields ?? ["y"]).map((y) => (
            <Plot.Point x="x" y={y} fill="group" opacity={scenario.opacity} />
          ))}
          {scenario.log ? <Plot.Scale name="y" type="log" /> : null}
          <Plot.Legend interactive />
          <Plot.Zoom />
          <Plot.Brush modifier="none" axis={scenario.axis} />
        </Plot.Root>
      ),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (scenario.hidden) {
      const button = [...container.querySelectorAll("button")].find((candidate) =>
        candidate.textContent?.includes(scenario.hidden!),
      );
      button!.click();
      expect(button!.getAttribute("aria-pressed")).toBe("false");
    }
    const overlay = container.querySelector('[data-slot="plot-canvas-overlay"]')!;
    const pointer = (type: string, x: number, y: number) =>
      overlay.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    return {
      marks: () =>
        Number(container.querySelector("[data-mark-count]")!.getAttribute("data-mark-count")),
      wheel: (x: number, y: number) =>
        overlay.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, clientX: x, clientY: y, deltaY: -200 }),
        ),
      brush([x0, y0, x1, y1]: Drag): PlotKey[] {
        selected = [];
        pointer("pointerdown", x0, y0);
        pointer("pointermove", x1, y1);
        pointer("pointerup", x1, y1);
        return [...selected];
      },
    };
  }

  const scenarios: [string, Scenario][] = [
    ["a free brush", {}],
    ["an x brush", { axis: "x" }],
    ["a y brush", { axis: "y" }],
    ["a hidden series", { hidden: "beta" }],
    ["a narrowed view", { view: { x: [21, 63], y: [17, 55] } }],
    ["a log scale", { log: true }],
    ["two layers", { fields: ["y", "other"] }],
  ];

  // Points are only merged above 10,000 rows.
  describe.each([9_000, 10_000, 10_001, 14_000])("with %i rows", (count) => {
    it.each(scenarios)(
      "should select exactly the rows inside, given %s",
      async (_name, scenario) => {
        const next = random(count);
        // Exactly 10,001 rows must all be valid to reach the merging threshold.
        const rows = makeRows(count, next).map((row) =>
          count === 10_001 ? { ...row, y: Math.abs(row.y ?? 1) + 1 } : row,
        );
        const oracle = rowCircles(rows, scenario);
        const plot = await mount(rows, scenario);
        if (count > 10_000)
          expect(plot.marks()).toBeLessThan(rows.length * (scenario.fields?.length ?? 1) * 0.9);

        for (const drag of drags(oracle, next)) {
          const expected = bruteForce(oracle, drag, scenario);
          expect(plot.brush(drag), drag.join(",")).toEqual(expected);
        }
      },
      60_000,
    );
  });

  it("should report every row to a controlled selection", async () => {
    const rows = makeRows(14_000, random(3));
    const oracle = rowCircles(rows, {});
    const plot = await mount(rows, { controlled: true });
    const drag: Drag = [oracle.area.x, oracle.area.y, WIDTH, HEIGHT];

    expect(plot.brush(drag)).toEqual(bruteForce(oracle, drag, {}));
  });

  it("should follow the points while a wheel zoom has not yet redrawn them", async () => {
    const rows = makeRows(14_000, random(5));
    const { area } = rowCircles(rows, {});
    const gesture = async (opacity?: number) => {
      const next = random(11);
      const plot = await mount(rows, { opacity, hidden: "gamma" });
      plot.wheel(area.x + area.width * 0.4, area.y + area.height * 0.6);
      return Array.from({ length: 8 }, () =>
        plot.brush([
          area.x + next() * area.width,
          area.y + next() * area.height,
          area.x + next() * area.width,
          area.y + next() * area.height,
        ]),
      );
    };
    const separate = await gesture(0.99);

    expect(separate.some((keys) => keys.length > 0)).toBe(true);
    expect(await gesture()).toEqual(separate);
  }, 60_000);
});
