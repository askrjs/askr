import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createPlotController,
  type PlotController,
  type PlotRuntimeConfig,
} from "../src/controller";
import { hitCenter } from "../src/controller/selection";

const rows = [
  { id: "a", x: 2, y: 4, series: "Web" },
  { id: "b", x: 5, y: 6, series: "Store" },
];
type Row = (typeof rows)[number];

describe("inspection across controller updates", () => {
  let host: HTMLElement;
  let overlay: HTMLCanvasElement;
  let plot: PlotController<Row>;
  let motion: EventTarget & { matches: boolean };
  const activate = vi.fn();

  function config(data = rows): PlotRuntimeConfig<Row> {
    return {
      sourceRows: data,
      props: { data, rowKey: "id", label: "Orders", onActivate: activate, followLatest: 10 },
      descriptors: [
        { kind: "Scale", props: { channel: "x", domain: [0, 10] } },
        { kind: "Scale", props: { channel: "y", domain: [0, 10] } },
        { kind: "Point", props: { x: "x", y: "y", fill: "series" } },
        { kind: "Text", props: { x: "x", y: "y", text: "series", placement: "auto" } },
        { kind: "Tooltip", props: { mode: "mark" } },
        { kind: "Zoom", props: { axes: "x" } },
      ],
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    activate.mockClear();
    motion = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("reduced-motion") ? motion : new EventTarget(),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    host = document.createElement("div");
    host.innerHTML = `
      <canvas data-slot="plot-canvas-chrome"></canvas>
      <canvas data-slot="plot-canvas-marks"></canvas>
      <canvas data-slot="plot-canvas-overlay"></canvas>
      <div data-slot="plot-tooltip"></div>`;
    overlay = host.querySelector('[data-slot="plot-canvas-overlay"]')!;
    plot = createPlotController(host, config());
  });

  afterEach(() => {
    plot.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function key(key: string) {
    host.dispatchEvent(new KeyboardEvent("keydown", { key }));
  }

  it("restores inferred edge spacing at the full zoom extent", () => {
    plot.destroy();
    plot = createPlotController(host, {
      sourceRows: rows,
      props: { data: rows, rowKey: "id", label: "Orders" },
      descriptors: [
        { kind: "Bar", props: { x: "x", y: "y" } },
        { kind: "Zoom", props: { axes: "x" } },
      ],
    });
    const range = plot.scene.scales.x!.range;
    const domain = plot.scene.scales.x!.domain;
    for (const action of ["-", "+", "-"]) {
      key(action);
      vi.advanceTimersToNextFrame();
      if (action === "+") expect(plot.scene.scales.x!.domain).not.toEqual(domain);
      else expect(plot.scene.scales.x!.range).toEqual(range);
    }
  });

  it.each(["band", "linear"])("preserves %s bar placement during vertical zoom and pan", (type) => {
    const data = [...rows, { id: "c", x: 8, y: 5, series: "Web" }];
    plot.destroy();
    plot = createPlotController(host, {
      sourceRows: data,
      props: {
        data,
        rowKey: "id",
        label: "Orders",
        defaultView: { scales: { reference: [1, 9] } },
      },
      descriptors: [
        { kind: "Scale", props: { channel: "x", type } },
        { kind: "Scale", props: { channel: "x", name: "reference", domain: [0, 10] } },
        { kind: "Bar", props: { x: "x", y: "y", group: "series" } },
        { kind: "Zoom", props: { axes: "y" } },
      ],
    });
    const positions = () => plot.scene.hits.map((hit) => hitCenter(hit).x);
    const original = positions();
    expect(original).toHaveLength(3);
    for (const event of [{ key: "+" }, { key: "ArrowUp", shiftKey: true }]) {
      const previousDomain = plot.scene.scales.y!.domain;
      host.dispatchEvent(new KeyboardEvent("keydown", event));
      vi.advanceTimersToNextFrame();
      expect(plot.scene.scales.y!.domain).not.toEqual(previousDomain);
      expect(plot.scene.scales.reference!.domain).toEqual([1, 9]);
      expect(positions()).toEqual(original);
    }
  });

  it("preserves the focused annotation across zoom and live row reordering on remount", () => {
    key("ArrowLeft");
    key("+");
    vi.advanceTimersToNextFrame();
    key("Enter");
    expect(activate).toHaveBeenLastCalledWith(
      rows[1],
      "b",
      expect.objectContaining({ markKind: "text" }),
    );
    const snapshot = plot.runtimeSnapshot;
    plot.destroy();
    plot = createPlotController(host, {
      ...config([...rows].reverse()),
      runtimeSnapshot: snapshot,
      transitionFromScene: snapshot.scene,
    });
    key("Enter");
    expect(activate).toHaveBeenCalledTimes(2);
    expect(activate).toHaveBeenLastCalledWith(
      rows[1],
      "b",
      expect.objectContaining({ markKind: "text" }),
    );
  });

  it("keeps keyboard focus on the moving point without repeating the announcement", () => {
    motion.matches = false;
    motion.dispatchEvent(new Event("change"));
    const next = [{ ...rows[0]!, x: 8 }, rows[1]!];
    const format = vi.fn(() => "Web");
    const options = config(next);
    plot.update({
      ...options,
      descriptors: options.descriptors.map((descriptor) =>
        descriptor.kind === "Tooltip" ? { kind: "Tooltip", props: { format } } : descriptor,
      ),
    });
    vi.advanceTimersToNextFrame();
    key("ArrowRight");
    const tooltip = host.querySelector<HTMLElement>('[data-slot="plot-tooltip"]')!;
    const anchor = () => hitCenter(plot.runtimeSnapshot.scene.hits[0]!).x;
    const initial = anchor();
    expect(parseFloat(tooltip.style.left)).toBeCloseTo(initial + 12);
    vi.advanceTimersByTime(48);
    expect(anchor()).toBeGreaterThan(initial);
    expect(parseFloat(tooltip.style.left)).toBeCloseTo(anchor() + 12);
    vi.advanceTimersByTime(500);
    expect(parseFloat(tooltip.style.left)).toBeCloseTo(anchor() + 12);
    expect(format).toHaveBeenCalledTimes(1);
    key("Enter");
    expect(activate).toHaveBeenCalledWith(
      next[0],
      "a",
      expect.objectContaining({ origin: "keyboard" }),
    );
  });

  it.each(["legend", "reduced motion", "completion"])(
    "restores final hit positions after %s ends a live transition",
    (cause) => {
      motion.matches = false;
      motion.dispatchEvent(new Event("change"));
      const initial = hitCenter(plot.scene.hits[0]!);
      const next = [{ ...rows[0]!, x: 8 }, rows[1]!];
      plot.update(config(next));
      vi.advanceTimersToNextFrame();
      expect(host.dataset.animationMode).toBe("keyed");
      const final = hitCenter(plot.scene.hits[0]!);
      overlay.dispatchEvent(new MouseEvent("click", { clientX: initial.x, clientY: initial.y }));
      const tooltip = host.querySelector<HTMLElement>('[data-slot="plot-tooltip"]')!;
      expect(tooltip.dataset.open).toBe("true");
      activate.mockClear();
      if (cause === "legend") plot.toggleSeries(plot.scene.hits[1]!.series!);
      else if (cause === "completion") vi.advanceTimersByTime(500);
      else {
        motion.matches = true;
        motion.dispatchEvent(new Event("change"));
      }
      expect(host.dataset.animationMode).toBe("none");
      const settled = tooltip.style.left;
      if (cause === "legend") expect(tooltip.dataset.open).toBeUndefined();
      overlay.dispatchEvent(new MouseEvent("click", { clientX: initial.x, clientY: initial.y }));
      expect(activate).not.toHaveBeenCalled();
      overlay.dispatchEvent(new MouseEvent("click", { clientX: final.x, clientY: final.y }));
      if (cause !== "legend") expect(tooltip.style.left).toBe(settled);
      expect(activate).toHaveBeenCalledTimes(1);
      expect(activate).toHaveBeenCalledWith(
        next[0],
        "a",
        expect.objectContaining({ markKind: "point" }),
      );
    },
  );
});
