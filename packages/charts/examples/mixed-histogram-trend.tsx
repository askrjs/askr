import { bin, constant, count, createPlot, movingAverage } from "@askrjs/charts";

const start = Date.parse("2026-07-18T12:29:00Z");
const minute = 60_000;
// Each minute contains a request count, an error count and its observed P95 in ms.
const minutes = [
  [14, 0, 145],
  [18, 0, 152],
  [16, 1, 148],
  [21, 1, 164],
  [25, 2, 180],
  [31, 5, 265],
  [36, 7, 327],
  [34, 4, 303],
  [26, 2, 268],
  [21, 1, 196],
  [17, 0, 145],
  [16, 0, 138],
] as const;
const requests = minutes.flatMap(([total, errors, p95], index) =>
  Array.from({ length: total }, (_, offset) => ({
    id: `${index}-${offset}`,
    timestamp: new Date(start + (index + offset / total) * minute),
    outcome: offset < total - errors ? "Success" : "Error",
    midpoint: new Date(start + (index + 0.5) * minute),
    p95,
  })),
);
const samples = requests.filter((row) => row.timestamp.getTime() % minute === 0);
const Latency = createPlot<(typeof requests)[number]>();

export function MixedHistogramTrend() {
  return (
    <Latency.Root
      data={requests}
      rowKey="id"
      label="Request counts and rolling latency"
      title="Seven requests failed at the peak"
      headingLevel={3}
      description="Bars count requests per minute. The line tracks the three-minute average of P95 latency."
      summary="At 12:35 UTC, 7 of 36 checkout requests failed. The rolling latency peak followed two minutes later."
      height={296}
    >
      <Latency.Scale channel="x" type="utc" />
      <Latency.Scale channel="y" type="linear" domain={[0, 40]} />
      <Latency.Scale name="latency" channel="y" type="linear" domain={[0, 400]} />
      <Latency.Scale
        channel="color"
        type="ordinal-color"
        domain={["Success", "Error"]}
        range={["var(--ak-chart-series-1)", "var(--ak-chart-series-3)"]}
      />
      <Latency.Bar
        x={bin("timestamp", {
          interval: minute,
          domain: [new Date(start), new Date(start + minutes.length * minute)],
        })}
        y={count()}
        fill="outcome"
        stack="outcome"
        stroke={constant("var(--ak-chart-surface)")}
        radius={0}
        opacity={0.75}
      />
      <Latency.Line
        data={samples}
        x="midpoint"
        y={movingAverage("p95", { window: 3, partial: false })}
        yScale="latency"
        stroke={constant("var(--ak-chart-text)")}
        strokeWidth={2.5}
        title={constant("Mean P95 (ms)")}
      />
      <Latency.Axis axis="x" label="Time (UTC)" />
      <Latency.Axis axis="y" label="Requests" tickCount={4} />
      <Latency.Axis scale="latency" orient="right" label="Mean P95 (ms)" tickCount={4} />
      <Latency.Grid axis="y" tickCount={4} />
      <Latency.Legend />
      <Latency.Tooltip
        mode="mark"
        channels={["x", "x0", "y"]}
        format={({ x, x0, y }) => {
          const time = x0 instanceof Date ? x0 : x;
          if (!(time instanceof Date)) return "";
          const stamp = time.toISOString().slice(11, 16) + " UTC";
          if (x0 == null) return `${stamp} · Mean P95 ${Number(y).toFixed(1)} ms`;
          const [total, errors] = minutes[(time.getTime() - start) / minute]!;
          return `${stamp} · ${total - errors} succeeded, ${errors} failed`;
        }}
      />
      <Latency.Crosshair axes="x" />
    </Latency.Root>
  );
}
