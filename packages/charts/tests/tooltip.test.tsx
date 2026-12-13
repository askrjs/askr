import { cleanupApp, createIsland } from "@askrjs/askr/boot";
import type { JSXElement } from "@askrjs/askr/jsx-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { constant, createPlot, sum } from "../src";

const rows = [
  { id: "a", timestamp: new Date("2026-07-17T12:00:00Z"), latencyMs: 120, outcome: "ok", value: 0 },
  {
    id: "b",
    timestamp: new Date("2026-07-17T12:00:00Z"),
    latencyMs: 180,
    outcome: "timeout",
    value: 7,
  },
];
const Plot = createPlot<(typeof rows)[number]>();

describe("tooltip inspection", () => {
  let container: HTMLElement;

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

  function inspect(component: () => JSXElement) {
    createIsland({ root: container, component });
    const graphic = container.querySelector<HTMLElement>('[data-slot="plot-graphic"]')!;
    graphic.focus();
    graphic.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    return container.querySelector<HTMLElement>('[role="tooltip"]')!;
  }

  it("should give formatters the requested row fields and resolved channel aliases only", () => {
    const format = vi.fn((record: Readonly<Record<string, unknown>>) =>
      [record.outcome, record.latencyMs, record.value, record.y].join(" / "),
    );
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Point x="timestamp" y="latencyMs" fill="outcome" />
        <Plot.Tooltip channels={["outcome", "latencyMs", "value", "y"]} format={format} />
      </Plot.Root>
    ));
    expect(format).toHaveBeenCalledWith({ outcome: "ok", latencyMs: 120, value: 0, y: 120 });
    expect(tooltip.textContent).toBe("ok / 120 / 0 / 120");
  });

  it("keeps keyboard focus when an older pointer frame arrives before activation", async () => {
    const activate = vi.fn();
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests" onActivate={activate}>
        <Plot.Point x="timestamp" y="latencyMs" />
        <Plot.Tooltip mode="mark" />
      </Plot.Root>
    ));
    const overlay = container.querySelector('[data-slot="plot-canvas-overlay"]')!;
    const graphic = container.querySelector('[data-slot="plot-graphic"]')!;
    overlay.dispatchEvent(new MouseEvent("pointermove"));
    graphic.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(tooltip.dataset.open).toBe("true");
    expect(tooltip.querySelector("dd")?.textContent).toBe("180");
    graphic.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(activate).toHaveBeenCalledWith(
      rows[1],
      "b",
      expect.objectContaining({ origin: "keyboard" }),
    );
  });

  it("distinguishes adjacent large integer readings", () => {
    const data = rows.map((row, index) => ({ ...row, value: Number.MAX_SAFE_INTEGER - index }));
    const tooltip = inspect(() => (
      <Plot.Root data={data} rowKey="id" label="Requests" locale="en-US">
        <Plot.Point x="timestamp" y="value" />
        <Plot.Tooltip mode="x" />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual(
      data.map((row) => row.value.toLocaleString("en-US")),
    );
  });

  it("should present each aligned series once across line and point layers", () => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Line x="timestamp" y="latencyMs" stroke="outcome" />
        <Plot.Point x="timestamp" y="latencyMs" fill="outcome" />
        <Plot.Tooltip mode="x" />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual([
      "120",
      "180",
    ]);
    expect(tooltip.textContent).toContain("ok");
    expect(tooltip.textContent).toContain("timeout");
    expect(tooltip.textContent).not.toContain("string:");
  });

  it("should identify one reading when a colored point overlays an ungrouped line", () => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows.slice(0, 1)} rowKey="id" label="Requests">
        <Plot.Line x="timestamp" y="latencyMs" />
        <Plot.Point x="timestamp" y="latencyMs" fill="outcome" />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual(["120"]);
    expect(tooltip.textContent).toContain("ok");
  });

  it.each([true, false])("labels grouped bars once with constant fill %s", (solid) => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Bar
          x="timestamp"
          y={sum("latencyMs")}
          group="outcome"
          fill={solid ? constant("#003456") : undefined}
        />
        <Plot.Tooltip mode="x" />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual([
      "120",
      "180",
    ]);
    const labels = tooltip.querySelectorAll("dt");
    expect(labels[0]?.textContent).toContain("ok");
    expect(labels[1]?.textContent).toContain("timeout");
  });

  it("should keep a heatmap inspection on the selected cell", () => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Cell x="timestamp" y="outcome" value="latencyMs" />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual([
      "ok",
      "120",
    ]);
  });

  it("should preserve the mark title while limiting details to user-selected fields", () => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Point x="timestamp" y="latencyMs" title="outcome" />
        <Plot.Tooltip mode="mark" channels={["outcome", "latencyMs"]} />
      </Plot.Root>
    ));
    expect(tooltip.querySelector("strong")?.textContent).toBe("ok");
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual(["120"]);
  });

  it("should present the grouped result without substituting a contributing row", () => {
    const tooltip = inspect(() => (
      <Plot.Root data={rows} rowKey="id" label="Requests">
        <Plot.Bar x="timestamp" y={sum("latencyMs")} />
        <Plot.Tooltip channels={["timestamp", "latencyMs", "y"]} />
      </Plot.Root>
    ));
    expect([...tooltip.querySelectorAll("dd")].map((entry) => entry.textContent)).toEqual(["300"]);
  });
});
