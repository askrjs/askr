import { state } from "@askrjs/askr";
import {
  appendPlotRows,
  createPlot,
  trimPlotRows,
  type PlotApi,
  type PlotSelection,
  type PlotView,
} from "@askrjs/charts";

type LiveRow = {
  id: string;
  timestamp: Date;
  latencyMs: number;
  service: "api" | "worker";
};

const LivePlot = createPlot<LiveRow>();

const start = Date.parse("2026-07-17T12:00:00Z");
const interval = 15_000;
const windowMs = 5 * 60_000;

// Advance a simulated clock, keeping both services aligned at every timestamp.
function sample(index: number): LiveRow[] {
  const timestamp = new Date(start + index * interval);
  const traffic = Math.sin(index / 2) * 16 + Math.sin(index / 5) * 24;
  return [
    {
      id: `api-${index}`,
      timestamp,
      latencyMs: Math.round(108 + traffic + ((index * 13) % 21)),
      service: "api",
    },
    {
      id: `worker-${index}`,
      timestamp,
      latencyMs: Math.round(162 + traffic + ((index * 7) % 29)),
      service: "worker",
    },
  ];
}

const initialRows = Array.from({ length: windowMs / interval + 1 }, (_, index) =>
  sample(index),
).flat();

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function LiveInteractionsExport() {
  const [rows, setRows] = state<readonly LiveRow[]>(initialRows);
  const [view, setView] = state<PlotView>({});
  const [selection, setSelection] = state<PlotSelection>({ keys: [] });
  const [api, setApi] = state<PlotApi<LiveRow> | null>(null);

  const appendSample = () => {
    const current = rows();
    const last = current[current.length - 1]!.timestamp;
    const index = (last.getTime() - start) / interval + 1;
    const next = trimPlotRows(appendPlotRows(current, sample(index)), {
      durationMs: windowMs,
      field: "timestamp",
    });
    const retained = new Set(next.map(({ id }) => id));
    setSelection({
      keys: selection().keys.filter((key) => typeof key === "string" && retained.has(key)),
    });
    setRows(next);
  };

  const exportPng = async () => {
    const blob = await api()?.exportPng({ view: "current", pixelRatio: 2 });
    if (blob) download(blob, "live-latency.png");
  };

  const exportSvg = () => {
    const svg = api()?.exportSvg({ view: "full" });
    if (svg) download(new Blob([svg], { type: "image/svg+xml" }), "live-latency.svg");
  };

  const exportSelected = () => {
    const csv = api()?.exportData({
      view: "current",
      rows: "transformed",
      scope: "selected",
      format: "csv",
    });
    if (csv) download(new Blob([csv], { type: "text/csv" }), "selected-latency.csv");
  };

  return (
    <section>
      <LivePlot.Root
        data={rows}
        rowKey="id"
        label="Live service latency"
        title="Live service latency"
        headingLevel={3}
        description="Simulated readings every 15 seconds over a five-minute window."
        summary="Select points to export them. Pan or zoom to pause the live view."
        view={view()}
        onViewChange={(next) => setView(next)}
        selection={selection()}
        onSelectionChange={(next) => setSelection(next)}
        followLatest={{ durationMs: windowMs, field: "timestamp" }}
        onApiChange={setApi}
      >
        <LivePlot.Scale channel="x" type="time" />
        <LivePlot.Scale channel="y" domain={[40, 240]} />
        <LivePlot.Axis axis="x" label="Local time" />
        <LivePlot.Axis axis="y" grid label="Latency (ms)" />
        <LivePlot.Line x="timestamp" y="latencyMs" stroke="service" />
        <LivePlot.Point x="timestamp" y="latencyMs" fill="service" stroke="service" r={2.5} />
        <LivePlot.Legend interactive />
        <LivePlot.Tooltip mode="x" channels={["timestamp", "latencyMs", "service"]} />
        <LivePlot.Crosshair axes="xy" />
        <LivePlot.Select mode="toggle" />
        <LivePlot.Zoom axes="xy" wheel pinch pan />
        <LivePlot.Brush axis="x" modifier="shift" />
      </LivePlot.Root>

      <div className="ak-plot-controls">
        <button className="ak-plot-control" type="button" onClick={appendSample}>
          Add sample
        </button>
        <button className="ak-plot-control" type="button" disabled={!api()} onClick={exportPng}>
          Export PNG
        </button>
        <button className="ak-plot-control" type="button" disabled={!api()} onClick={exportSvg}>
          Export SVG
        </button>
        <button
          className="ak-plot-control"
          type="button"
          disabled={!api() || selection().keys.length === 0}
          onClick={exportSelected}
        >
          Export selected CSV
        </button>
      </div>
    </section>
  );
}
