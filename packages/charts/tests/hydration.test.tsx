import type { JSXElement } from "@askrjs/askr/jsx-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PlotApi, PlotFactory, RootProps } from "../src";

interface Row {
  id: string;
  parent: string | null;
  day: string;
  value: number;
  series: string;
}

const rows: readonly Row[] = [
  { id: "a", parent: null, day: "Mon", value: 4, series: "api" },
  { id: "b", parent: "a", day: "Tue", value: 7, series: "worker" },
  { id: "c", parent: "a", day: "Wed", value: 5, series: "api" },
];

// Loaded afresh for each test, so plot ids count from one as they do on a new page.
let boot: typeof import("@askrjs/askr/boot");
let router: typeof import("@askrjs/askr/router");
let ssr: typeof import("@askrjs/askr/ssr");
let charting: typeof import("../src");
let Plot: PlotFactory<Row>;

const charts: Record<string, { marks: () => JSXElement; root?: Partial<RootProps<Row>> }> = {
  bar: { marks: () => <Plot.Bar x="day" y="value" /> },
  line: { marks: () => <Plot.Line x="day" y="value" /> },
  area: { marks: () => <Plot.Area x="day" y="value" /> },
  point: { marks: () => <Plot.Point x="day" y="value" fill="series" /> },
  arc: { marks: () => <Plot.Arc value="value" fill="series" /> },
  cell: { marks: () => <Plot.Cell x="day" y="series" value="value" /> },
  rect: {
    marks: () => (
      <Plot.Rect
        transform={charting.partition({ id: "id", parentId: "parent", value: "value" })}
        fill="series"
      />
    ),
  },
  rule: { marks: () => <Plot.Rule y={charting.constant(5)} /> },
  text: { marks: () => <Plot.Text x="day" y="value" text="series" /> },
  controls: {
    root: { title: "Requests", description: "Daily", height: 240, followLatest: 3 },
    marks: () => (
      <>
        <Plot.Grid axis="y" />
        <Plot.Axis orient="bottom" label="Day" />
        <Plot.Line x="day" y="value" />
        <Plot.Point x="day" y="value" fill="series" />
        <Plot.Legend interactive />
        <Plot.Tooltip />
        <Plot.Crosshair />
        <Plot.Select />
        <Plot.Zoom axes="x" />
        <Plot.Brush axis="x" />
      </>
    ),
  },
  meter: {
    root: { meter: { role: "meter", min: 0, max: 10, value: 4 }, data: rows.slice(0, 1) },
    marks: () => <Plot.Arc value="value" fill="series" />,
  },
  empty: { root: { data: [] }, marks: () => <Plot.Line x="day" y="value" /> },
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("plot hydration", () => {
  let container: HTMLDivElement;

  beforeEach(async () => {
    vi.resetModules();
    boot = await import("@askrjs/askr/boot");
    router = await import("@askrjs/askr/router");
    ssr = await import("@askrjs/askr/ssr");
    charting = await import("../src");
    Plot = charting.createPlot<Row>();
    container = document.createElement("div");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    boot.cleanupApp(container);
    container.remove();
    vi.restoreAllMocks();
  });

  it.each(Object.keys(charts))(
    "should hydrate a server-rendered %s chart with verification on",
    async (name) => {
      const chart = charts[name]!;
      let api: PlotApi<Row> | null = null;
      const registry = router.createRouteRegistry(() =>
        router.route("/", () => (
          <main>
            <Plot.Root
              data={rows}
              rowKey="id"
              label={name}
              {...chart.root}
              onApiChange={(next) => {
                api = next;
              }}
            >
              {chart.marks()}
            </Plot.Root>
          </main>
        )),
      );
      container.innerHTML = ssr.renderToString({
        url: "/",
        registry,
        document: ({ appHtml }) => appHtml,
      });
      document.body.append(container);
      const frame = container.querySelector('[data-slot="plot-frame"]');

      await boot.hydrateSPA({ root: container, registry, hydrate: { verifyMarkup: true } });
      await flush();

      expect(container.querySelector('[data-slot="plot-frame"]')).toBe(frame);
      expect(frame!.hasAttribute("data-mark-count")).toBe(true);
      expect(api).not.toBeNull();
      boot.cleanupApp(container);
      expect(api).toBeNull();
    },
  );

  it("should hydrate a chart when hydration waits for an idle browser", async () => {
    const registry = router.createRouteRegistry(() =>
      router.route("/", () => (
        <main>
          <Plot.Root data={rows} rowKey="id" label="Idle">
            <Plot.Line x="day" y="value" />
          </Plot.Root>
        </main>
      )),
    );
    container.innerHTML = ssr.renderToString({
      url: "/",
      registry,
      document: ({ appHtml }) => appHtml,
    });
    document.body.append(container);

    await boot.hydrateSPA({
      root: container,
      registry,
      hydrate: { verifyMarkup: true, deferUntilIdle: true },
    });
    await flush();

    expect(container.querySelector('[data-mark-count="1"]')).not.toBeNull();
  });
});
