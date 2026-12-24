import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import { state, type State } from "@askrjs/askr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createPlot, type PlotApi, type PlotView } from "../src";

interface Row {
  id: string;
  x: number;
  y: number;
}

const Plot = createPlot<Row>();
const initial: readonly Row[] = [
  { id: "a", x: 0, y: 4 },
  { id: "b", x: 5, y: 6 },
  { id: "c", x: 10, y: 2 },
];

describe("work done by a mounted plot", () => {
  let container: HTMLDivElement;
  let data: State<readonly Row[]>;
  let api: PlotApi<Row>;
  let size: { width: number; height: number };
  let ratio: number;
  // A summary function runs once for every scene compilation.
  const compile = vi.fn(() => "summary");
  const paint = vi.fn();
  const viewChange = vi.fn();
  const plotWidth = () => container.querySelector("canvas")!.style.width;

  function mount(props: { view?: PlotView } = {}) {
    createIsland({
      root: container,
      component: () => {
        data = state(initial);
        return (
          <Plot.Root
            data={data()}
            rowKey="id"
            label="Orders"
            summary={compile}
            view={props.view}
            onViewChange={viewChange}
            onApiChange={(value) => value && (api = value)}
          >
            <Plot.Line x="x" y="y" />
            <Plot.Zoom axes="x" />
          </Plot.Root>
        );
      },
    });
  }

  const frame = () => container.querySelector<HTMLElement>('[data-slot="plot-frame"]')!;
  const press = (key: string) =>
    frame().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  const settle = () => vi.advanceTimersByTimeAsync(500);

  beforeEach(() => {
    vi.useFakeTimers();
    compile.mockClear();
    paint.mockClear();
    size = { width: 900, height: 400 };
    ratio = 1;
    vi.stubGlobal("devicePixelRatio", ratio);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => size.width);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => size.height);
    const context = new Proxy(
      { measureText: (text: string) => ({ width: text.length * 6 }) } as Record<string, unknown>,
      {
        get: (target, key) => (key in target ? target[key as string] : () => paint(key)),
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.stubGlobal("Path2D", class {});
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    cleanupApp(container);
    container.remove();
    document.body.removeAttribute("style");
    document.body.removeAttribute("class");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function compilesFor(action: () => void) {
    await settle();
    compile.mockClear();
    action();
    await settle();
    return compile.mock.calls.length;
  }

  const appended = [...initial, { id: "d", x: 20, y: 9 }];

  it("compiles once for a data update", async () => {
    mount();

    expect(await compilesFor(() => data.set(appended))).toBe(1);
    expect(api.exportData({ format: "json" })).toContain('"id": "d"');
    expect(plotWidth()).toBe("900px");
  });

  it("compiles once when the data table opens", async () => {
    mount();

    expect(
      await compilesFor(() =>
        container.querySelector<HTMLButtonElement>('[data-slot="plot-data-toggle"]')!.click(),
      ),
    ).toBe(1);
  });

  it("compiles once for a zoom and twice for a data update while zoomed", async () => {
    mount();

    expect(await compilesFor(() => press("+"))).toBe(1);
    expect(await compilesFor(() => data.set(appended))).toBe(2);
    // The new extent is known, so panning reaches the appended row.
    for (let step = 0; step < 20; step += 1) {
      frame().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }),
      );
      await settle();
    }
    expect(viewChange.mock.lastCall![0].x[1]).toBe(20);
  });

  it("compiles twice for a data update with a controlled view", async () => {
    mount({ view: { x: [0, 5] } });

    expect(await compilesFor(() => data.set(appended))).toBe(2);
  });

  it("ignores a window resize that leaves the plot unchanged", async () => {
    mount();

    expect(await compilesFor(() => window.dispatchEvent(new Event("resize")))).toBe(0);
    size = { width: 700, height: 400 };
    expect(await compilesFor(() => window.dispatchEvent(new Event("resize")))).toBe(1);
    expect(plotWidth()).toBe("700px");
    vi.stubGlobal("devicePixelRatio", 2);
    expect(await compilesFor(() => window.dispatchEvent(new Event("resize")))).toBe(1);
  });

  it("recompiles on a window resize that changes the chart font", async () => {
    mount();
    await settle();

    document.body.style.setProperty("--ak-chart-font-size-small", "20px");
    await settle();
    expect(await compilesFor(() => window.dispatchEvent(new Event("resize")))).toBe(0);
  });

  it("does not repaint for ancestor writes that leave the theme unchanged", async () => {
    mount();
    await settle();
    paint.mockClear();

    document.body.style.setProperty("--unrelated", "1");
    document.body.className = "dragging";
    await settle();

    expect(paint).not.toHaveBeenCalled();
  });

  it.each([
    ["--ak-chart-series-1", "#ff0000"],
    ["color", "rgb(255, 0, 0)"],
  ])("repaints when an ancestor changes %s", async (property, value) => {
    mount();
    await settle();
    paint.mockClear();

    document.body.style.setProperty(property, value);
    await settle();

    expect(paint).toHaveBeenCalled();
  });

  describe("web fonts that load after mounting", () => {
    let fonts: EventTarget & { faces: { family: string; status: string }[] };
    const load = (event: "loading" | "loadingdone", ...families: string[]) => {
      fonts.faces.push(...families.map((family) => ({ family, status: "loaded" })));
      fonts.dispatchEvent(new Event(event));
    };

    beforeEach(() => {
      fonts = Object.assign(new EventTarget(), {
        faces: [] as { family: string; status: string }[],
        status: "loaded",
        ready: Promise.resolve(),
        forEach(visit: (face: { family: string; status: string }) => void) {
          this.faces.forEach(visit);
        },
      });
      Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    });
    afterEach(() => {
      Reflect.deleteProperty(document, "fonts");
    });

    // WebKit announces only that a load has started.
    it.each(["loading", "loadingdone"] as const)(
      "compiles and repaints for the chart's font only on %s",
      async (event) => {
        document.body.style.setProperty("--ak-chart-font-family", '"Brand Sans", serif');
        mount();

        expect(await compilesFor(() => load(event, "Other", "Sans"))).toBe(0);
        paint.mockClear();
        expect(await compilesFor(() => load(event, '"Brand Sans"'))).toBe(1);
        expect(paint).toHaveBeenCalled();
      },
    );

    it("stops listening when the plot unmounts", async () => {
      mount();
      await settle();
      cleanupApp(container);

      expect(await compilesFor(() => load("loadingdone", "system-ui"))).toBe(0);
    });
  });
});
