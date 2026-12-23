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
  // A summary function runs once for every scene compilation.
  const compile = vi.fn(() => "summary");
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
    size = { width: 900, height: 400 };
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => size.width);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => size.height);
    const context = new Proxy(
      { measureText: (text: string) => ({ width: text.length * 6 }) } as Record<string, unknown>,
      {
        get: (target, key) => (key in target ? target[key as string] : () => undefined),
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
});
