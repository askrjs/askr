import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { state } from "@askrjs/askr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createPlot, type PlotApi, type PlotKey } from "../src";
import { compilePlotScene } from "../src/compiler";
import { defaultPlotTheme } from "../src/render";

interface Row {
  id: number;
  group: string;
  x: number;
  y: number;
}

const Plot = createPlot<Row>();

/** Two series, three rows of each to a pixel column, so most rows are thinned away. */
const rows: Row[] = Array.from({ length: 4_000 }, (_, id) => ({
  id,
  group: id % 2 ? "odd" : "even",
  x: Math.floor(id / 2),
  y: (id % 2 ? 20 : 5) + (Math.floor(id / 2) % 7),
}));

type Mark = "Line" | "Area";

function compile(mark: Mark) {
  return compilePlotScene({
    rows,
    rowKey: "id",
    label: "Highlight",
    width: 640,
    height: 320,
    descriptors: [{ kind: mark, props: { x: "x", y: "y", fill: "group", stroke: "group" } }],
  });
}

/** A row of the odd series that neither drawn path keeps, and where it is plotted. */
function thinnedRow(mark: Mark) {
  const scene = compile(mark);
  const kept = new Set(scene.marks.flatMap((value) => value.sourceKeys ?? []));
  const found = rows.find((row) => row.id > 1_000 && row.group === "odd" && !kept.has(row.id))!;
  return {
    id: found.id,
    x: scene.scales.x!.map(found.x) as number,
    y: scene.scales.y!.map(found.y) as number,
  };
}

describe("highlight of thinned rows", () => {
  let container: HTMLDivElement;
  let highlights = 0;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    highlights = 0;
    // A canvas that only counts the outlines drawn around selected marks.
    const target: Record<string | symbol, unknown> = {
      stroke: () => {
        // The outline is opaque; an area's own edge can share its colour and width.
        const { strokeStyle, lineWidth, globalAlpha } = target;
        if (strokeStyle === defaultPlotTheme.selectionBorder && lineWidth === 2.5)
          if (globalAlpha === 1) highlights += 1;
      },
      clearRect: () => {
        highlights = 0;
      },
      measureText: undefined,
    };
    const context = new Proxy(target, {
      get: (object, name) => (name in object ? object[name] : () => undefined),
    });
    // Only the canvas with the marks draws them.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return (this.dataset.slot === "plot-canvas-marks" ? context : null) as never;
    });
    vi.stubGlobal("Path2D", class {});
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount(mark: Mark, selection?: readonly PlotKey[]) {
    let api!: PlotApi<Row>;
    let select!: (keys: readonly PlotKey[]) => void;
    let selected: readonly PlotKey[] = [];
    createIsland({
      root: container,
      component: () => {
        const controlled = state(selection);
        select = controlled.set;
        const keys = controlled();
        const Shape = mark === "Line" ? Plot.Line : Plot.Area;
        return (
          <Plot.Root
            data={rows}
            rowKey="id"
            label="Highlight"
            width={640}
            height={320}
            selection={keys ? { keys } : undefined}
            onSelectionChange={(value) => {
              selected = value.keys;
            }}
            onApiChange={(value) => {
              if (value) api = value;
            }}
          >
            <Shape x="x" y="y" fill="group" stroke="group" />
            <Plot.Brush modifier="none" />
          </Plot.Root>
        );
      },
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    await settle();
    const overlay = container.querySelector('[data-slot="plot-canvas-overlay"]')!;
    const pointer = (type: string, x: number, y: number) =>
      overlay.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), {
          pointerId: 1,
          pointerType: "mouse",
        }),
      );
    return {
      async select(keys: readonly PlotKey[]) {
        select(keys);
        await settle();
      },
      brush(x: number, y: number): PlotKey[] {
        pointer("pointerdown", x - 0.05, y - 4);
        pointer("pointermove", x + 0.05, y + 0.1);
        pointer("pointerup", x + 0.05, y + 0.1);
        return [...selected];
      },
      exported: (options?: Parameters<PlotApi<Row>["exportSvg"]>[0]) =>
        api.exportSvg(options).match(/data-selected="true"/g)?.length ?? 0,
    };
  }

  describe.each(["Line", "Area"] as const)("on a %s", (mark) => {
    it("should highlight only the series of a brushed row that was not drawn", async () => {
      const { id, x, y } = thinnedRow(mark);
      const plot = await mount(mark);
      expect([highlights, plot.exported()]).toEqual([0, 0]);

      // A sliver narrower than the space between two rows.
      const keys = plot.brush(x, y);

      expect(keys).toEqual([id]);
      // The plot redraws on a later frame.
      await vi.waitFor(() => expect([highlights, plot.exported()]).toEqual([1, 1]));
    });

    it("should follow a controlled selection of rows that were not drawn", async () => {
      const { id } = thinnedRow(mark);
      const plot = await mount(mark, []);
      expect([highlights, plot.exported()]).toEqual([0, 0]);

      await plot.select([id]);
      // The plot redraws on a later frame.
      await vi.waitFor(() => expect([highlights, plot.exported()]).toEqual([1, 1]));
      expect(plot.exported({ view: "full" })).toBe(1);

      await plot.select([]);
      // The plot redraws on a later frame.
      await vi.waitFor(() => expect([highlights, plot.exported()]).toEqual([0, 0]));
    });
  });
});
