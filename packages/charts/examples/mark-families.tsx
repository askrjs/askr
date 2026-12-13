import { constant, createPlot, partition } from "@askrjs/charts";

const traffic = (
  [
    [28, 41, 31],
    [32, 46, 36],
    [35, 51, 44],
    [38, 53, 49],
    [38, 56, 45],
    [40, 57, 52],
    [42, 61, 58],
    [44, 65, 77],
    [47, 66, 69],
    [49, 68, 58],
    [46, 65, 55],
    [41, 60, 48],
    [38, 56, 47],
    [32, 50, 42],
    [27, 43, 35],
    [22, 37, 29],
  ] as const
).map(([low, high, orders], index) => ({
  minute: index * 5,
  low,
  high,
  orders,
}));
const Traffic = createPlot<(typeof traffic)[number]>();

const channels = [
  { channel: "Web", share: 51 },
  { channel: "iOS", share: 28 },
  { channel: "Android", share: 17 },
  { channel: "Partner", share: 4 },
];
const Channels = createPlot<(typeof channels)[number]>();

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const demand = [
  [16, 12, 13, 14, 17, 28, 19],
  [24, 22, 23, 24, 33, 56, 42],
  [33, 30, 38, 33, 48, 76, 63],
  [28, 24, 26, 32, 42, 71, 55],
  [40, 42, 46, 51, 63, 83, 68],
  [56, 62, 58, 69, 77, 96, 74],
  [51, 53, 49, 56, 64, 82, 55],
  [27, 29, 34, 30, 46, 61, 36],
].flatMap((counts, index) =>
  counts.map((orders, day) => ({
    day: days[day]!,
    time: `${String(8 + index * 2).padStart(2, "0")}:00`,
    orders,
  })),
);
const Demand = createPlot<(typeof demand)[number]>();

const duration = 250;
const frames = [
  { name: "Checkout", parent: null, service: "Gateway", start: 0, ms: duration },
  { name: "Auth", parent: "Checkout", service: "Identity", start: 0, ms: 50 },
  { name: "Cart", parent: "Checkout", service: "API", start: 50, ms: 150 },
  { name: "Save", parent: "Checkout", service: "Storage", start: 200, ms: 50 },
  { name: "Items", parent: "Cart", service: "Storage", start: 50, ms: 75 },
  { name: "Prices", parent: "Cart", service: "Storage", start: 125, ms: 75 },
];
const Trace = createPlot<(typeof frames)[number]>();

const release = [
  { stage: "Build", start: 0, end: 6 },
  { stage: "Test", start: 6, end: 18 },
  { stage: "Deploy", start: 18, end: 26 },
  { stage: "Verify", start: 26, end: 30 },
].map((row, lane) => ({ ...row, lane }));
const Timeline = createPlot<(typeof release)[number]>();

const migration = [{ name: "Orders", percent: 64 }];
const storage = [{ name: "Used", percent: 72 }];
const Meter = createPlot<(typeof storage)[number]>();
const blue = constant("var(--ak-chart-series-1)");
const surface = constant("var(--ak-chart-surface)");

export function MarkFamilies() {
  return (
    <>
      <Traffic.Root
        data={traffic}
        rowKey="minute"
        label="Orders every five minutes after launch"
        title="Launch orders beat the forecast"
        headingLevel={3}
        description="Orders per five minutes. The shaded band shows the forecast range."
        summary="At 35 minutes, 77 orders came in against a forecast of 44–65."
        height={274}
      >
        <Traffic.Scale channel="y" domain={[0, 90]} />
        <Traffic.Area
          x="minute"
          y="high"
          y2="low"
          fill={blue}
          stroke={constant("none")}
          opacity={0.17}
        />
        <Traffic.Line x="minute" y="orders" stroke={blue} strokeWidth={2.5} />
        <Traffic.Point x="minute" y="orders" fill={blue} stroke={surface} r={3.5} />
        <Traffic.Axis axis="x" tickFormat={(minute) => `${minute}m`} />
        <Traffic.Axis axis="y" grid />
        <Traffic.Tooltip
          mode="x"
          channels={["minute", "orders", "low", "high"]}
          format={({ minute, orders, low, high }) =>
            `${minute}m · ${orders} orders (forecast ${low}–${high})`
          }
        />
        <Traffic.Crosshair axes="x" />
      </Traffic.Root>

      <Channels.Root
        data={channels}
        rowKey="channel"
        label="Order share by channel"
        title="Where orders came from"
        headingLevel={3}
        description="Share of completed orders across four channels."
        summary="Web accounted for 51% of orders, mobile apps for 45% and partners for 4%."
        height={256}
      >
        <Channels.Arc
          value="share"
          category="channel"
          innerRadius={67}
          padAngle={0.025}
          cornerRadius={3}
        />
        <Channels.Legend interactive />
        <Channels.Tooltip
          channels={["channel", "share"]}
          format={({ channel, share }) => `${channel} · ${share}%`}
        />
      </Channels.Root>

      <Demand.Root
        data={demand}
        rowKey={({ day, time }) => `${day}-${time}`}
        label="Orders by weekday and hour"
        title="Saturday evenings lead demand"
        headingLevel={3}
        description="Orders in two-hour windows, starting at the hour shown."
        summary="Saturday from 18:00 to 20:00 was busiest with 96 orders."
        height={256}
      >
        <Demand.Scale channel="y" type="band" reverse />
        <Demand.Scale channel="color" type="continuous-color" domain={[0, 100]} />
        <Demand.Cell x="day" y="time" value="orders" inset={1} />
        <Demand.Axis axis="x" tickFormat={(day) => String(day).slice(0, 2)} />
        <Demand.Axis axis="y" />
        <Demand.Legend label="Orders" />
        <Demand.Tooltip
          mode="mark"
          channels={["day", "time", "orders"]}
          format={({ day, time, orders }) => `${day} ${time} · ${orders} orders`}
        />
      </Demand.Root>

      <Trace.Root
        data={frames}
        rowKey="name"
        label="Checkout request flame graph"
        title="Inside a 250 ms checkout"
        headingLevel={3}
        description="Each row expands the work in the span below it."
        summary="Loading the cart took 150 ms. Items and prices each took 75 ms."
        height={224}
      >
        <Trace.Scale channel="x" domain={[0, 1]} />
        <Trace.Scale channel="y" domain={[0, 1]} />
        <Trace.Scale
          channel="color"
          type="ordinal-color"
          range={["#324460", "#7951ab", "#036c9e", "#0d7667"]}
        />
        <Trace.Rect
          transform={partition({ id: "name", parentId: "parent", value: "ms", padding: 0.008 })}
          fill="service"
          title="name"
          radius={3}
        />
        <Trace.Text
          x={({ start, ms }) => (start + ms / 2) / duration}
          y={({ parent }) => (parent === null ? 1 / 6 : parent === "Checkout" ? 1 / 2 : 5 / 6)}
          text="name"
          align="center"
          baseline="middle"
          fill={constant("#fff")}
        />
        <Trace.Axis axis="x" tickFormat={(x) => `${Math.round(Number(x) * duration)} ms`} />
        <Trace.Legend />
        <Trace.Tooltip
          mode="mark"
          channels={["name", "ms"]}
          format={({ name, ms }) => `${name} · ${ms} ms`}
        />
      </Trace.Root>

      <Timeline.Root
        data={release}
        rowKey="stage"
        label="Release timeline"
        title="Release took 30 minutes"
        headingLevel={3}
        description="Elapsed minutes from the start of the build."
        summary="Tests ran for 12 minutes, 40% of the release."
        height={224}
      >
        <Timeline.Scale channel="x" domain={[-1, 31]} />
        <Timeline.Scale channel="y" type="band" reverse />
        <Timeline.Rule x="start" x2="end" y="lane" stroke={blue} strokeWidth={5} />
        <Timeline.Point x="start" y="lane" fill={blue} stroke={surface} r={5} />
        <Timeline.Point x="end" y="lane" fill={surface} stroke={blue} r={4} />
        <Timeline.Axis axis="x" grid tickFormat={(minute) => `${minute}m`} />
        <Timeline.Axis axis="y" tickFormat={(lane) => release[Number(lane)]!.stage} />
        <Timeline.Tooltip
          mode="mark"
          channels={["stage", "start", "end"]}
          format={({ stage, start, end }) => `${stage} · ${Number(end) - Number(start)} min`}
        />
      </Timeline.Root>

      <Meter.Root
        data={migration}
        rowKey="name"
        label="Order migration progress"
        title="64% of orders migrated"
        headingLevel={3}
        description="320,000 of 500,000 orders moved to the new store."
        summary="180,000 orders remain."
        height={178}
        meter={{ role: "meter", min: 0, max: 100, value: 64, valueText: "64%" }}
      >
        <Meter.Scale channel="x" domain={[0, 100]} />
        <Meter.Scale channel="y" type="band" paddingInner={0.7} />
        <Meter.Bar
          x="name"
          y={constant(100)}
          orientation="horizontal"
          fill={constant("var(--ak-chart-grid)")}
          radius={6}
        />
        <Meter.Bar
          x="name"
          y="percent"
          min={0}
          max={100}
          orientation="horizontal"
          fill={blue}
          radius={6}
        />
        <Meter.Text
          x="percent"
          y="name"
          text={({ percent }) => `${percent}%  `}
          align="right"
          baseline="middle"
          fill={constant("#fff")}
        />
        <Meter.Axis axis="x" tickCount={5} tickFormat={(percent) => `${percent}%`} />
        <Meter.Tooltip channels={["percent"]} format={({ percent }) => `${percent}% migrated`} />
      </Meter.Root>

      <Meter.Root
        data={storage}
        rowKey="name"
        label="Storage used"
        title="72% of storage used"
        headingLevel={3}
        description="720 GB used out of 1,000 GB."
        summary="280 GB available for the next migration."
        height={178}
        meter={{ role: "meter", min: 0, max: 100, value: 72, valueText: "72%" }}
      >
        <Meter.Arc
          value={constant(100)}
          min={0}
          max={100}
          startAngle={-Math.PI * 1.25}
          endAngle={Math.PI * 0.25}
          innerRadius={51}
          cornerRadius={6}
          fill={constant("var(--ak-chart-grid)")}
        />
        <Meter.Arc
          value="percent"
          min={0}
          max={100}
          startAngle={-Math.PI * 1.25}
          endAngle={Math.PI * 0.25}
          innerRadius={51}
          cornerRadius={6}
          fill={blue}
        />
        <Meter.Tooltip channels={["percent"]} format={({ percent }) => `${percent}% used`} />
      </Meter.Root>
    </>
  );
}
