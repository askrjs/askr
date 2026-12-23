import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createPlot, type PlotKey } from "../src";

interface Row {
  id: string;
  group: string;
  x: number;
  y: number;
}

const Plot = createPlot<Row>();

function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `row-${i}`,
    group: i % 2 ? "odd" : "even",
    x: i,
    y: i % 100,
  }));
}

describe("plot brush", () => {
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

  async function brushEverything(rows: readonly Row[], markKey?: "group") {
    let selected: readonly PlotKey[] = [];
    createIsland({
      root: container,
      component: () => (
        <Plot.Root
          data={rows}
          rowKey="id"
          label="Brush"
          width={640}
          height={320}
          onSelectionChange={(selection) => {
            selected = selection.keys;
          }}
        >
          <Plot.Point x="x" y="y" key={markKey} />
          <Plot.Brush modifier="none" />
        </Plot.Root>
      ),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const overlay = container.querySelector('[data-slot="plot-canvas-overlay"]')!;
    const pointer = (type: string, x: number, y: number) =>
      overlay.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    pointer("pointerdown", 57, 19);
    pointer("pointermove", 619, 289);
    const started = performance.now();
    pointer("pointerup", 619, 289);
    return { selected, duration: performance.now() - started };
  }

  it("should select every source row behind points that share a mark key", async () => {
    const rows = makeRows(6);
    const { selected } = await brushEverything(rows, "group");

    expect([...selected].sort()).toEqual(rows.map((row) => row.id));
  });

  it("should select forty thousand points without searching every row for each", async () => {
    const rows = makeRows(40_000);
    const { selected, duration } = await brushEverything(rows);

    expect(selected).toHaveLength(rows.length);
    // A search per point takes many seconds here; one pass takes a small fraction of one.
    expect(duration).toBeLessThan(5_000);
  }, 60_000);
});
