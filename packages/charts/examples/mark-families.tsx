import { constant, createPlot, partition } from "@askrjs/charts";

import { aboveForecast, demand, launch, launchOrders, peak, traffic } from "./launch-data";

const Traffic = createPlot<(typeof traffic)[number]>();
const channels = (["Web", "iOS", "Android"] as const).map((channel) => ({
  channel,
  orders: launch[channel],
  share: `${channel} ${((launch[channel] * 100) / launchOrders).toFixed(1)}%`,
}));
const Channels = createPlot<(typeof channels)[number]>();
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

const ink = constant("var(--ak-chart-text)");
const emphasis = constant("var(--ak-chart-series-3)");
const clock = (minute: unknown) => `12:${String(minute).padStart(2, "0")}`;

export function MarkFamilies() {
  return (
    <>
      <LaunchDemand />
      <Infrastructure />
    </>
  );
}

export function LaunchDemand() {
  return (
    <>
      <Traffic.Root
        data={traffic}
        rowKey="minute"
        label="Orders every five minutes after launch"
        title="The first hour of orders"
        headingLevel={3}
        description="Each point starts a five-minute window in UTC. Orange dots mark orders above the shaded forecast range."
        summary={`From 12:35 to 12:45, customers placed ${aboveForecast} more orders than the upper forecast.`}
        height={302}
      >
        <Traffic.Scale channel="y" domain={[0, 100]} />
        <Traffic.Area
          x="minute"
          y="high"
          y2="low"
          fill={blue}
          stroke={constant("none")}
          opacity={0.23}
        />
        <Traffic.Line x="minute" y="orders" stroke={blue} strokeWidth={2.5} />
        <Traffic.Point
          data={traffic.filter((row) => row.orders > row.high)}
          x="minute"
          y="orders"
          fill={emphasis}
          stroke={surface}
          r={5}
        />
        <Traffic.Text
          data={[peak]}
          placement="auto"
          x="minute"
          y="orders"
          text={({ orders }) => `${orders} orders`}
          fill={ink}
          font="600 13px system-ui"
        />
        <Traffic.Axis axis="x" tickFormat={clock} />
        <Traffic.Axis axis="y" grid />
        <Traffic.Tooltip
          mode="x"
          channels={["minute", "orders", "low", "high"]}
          format={({ minute, orders, low, high }) =>
            `${clock(minute)} UTC · ${orders} orders (forecast ${low}–${high})`
          }
        />
        <Traffic.Crosshair axes="x" />
      </Traffic.Root>

      <Channels.Root
        data={channels}
        rowKey="channel"
        label="Order share by channel"
        title="Apps accounted for 50.3% of orders"
        headingLevel={3}
        description="Share of completed orders on Saturday."
        summary="iOS accounted for 450 orders and Android for 320."
        height={256}
      >
        <Channels.Arc
          value="orders"
          category="share"
          innerRadius={67}
          padAngle={0.025}
          cornerRadius={3}
        />
        <Channels.Legend interactive />
        <Channels.Tooltip
          channels={["share", "orders"]}
          format={({ share, orders }) => `${share} · ${orders} orders`}
        />
      </Channels.Root>

      <Demand.Root
        data={demand}
        rowKey={({ day, time }) => `${day}-${time}`}
        label="Orders by weekday and hour"
        title="An unusual midday rush"
        headingLevel={3}
        description="Orders every two hours, by start time in UTC."
        summary="On every other day, orders peaked at 18:00 UTC."
        height={256}
      >
        <Demand.Scale channel="y" type="band" reverse />
        <Demand.Scale
          channel="color"
          type="continuous-color"
          domain={[0, 800]}
          range={["#eef4fc", "#88bce7", "#488cc9", "#2762b0", "#183e87", "#162b56"]}
        />
        <Demand.Cell x="day" y="time" value="orders" inset={1} />
        <Demand.Text
          data={demand.filter(({ orders }) => orders > 400)}
          x="day"
          y="time"
          text="orders"
          align="center"
          baseline="middle"
          font="600 10px system-ui"
          fill={constant("#fff")}
        />
        <Demand.Axis axis="x" tickFormat={(day) => String(day).slice(0, 2)} />
        <Demand.Axis axis="y" />
        <Demand.Legend label="Orders" />
        <Demand.Tooltip
          mode="mark"
          channels={["day", "time", "orders"]}
          format={({ day, time, orders }) => `${day} ${time} · ${orders} orders`}
        />
      </Demand.Root>
    </>
  );
}

export function Infrastructure() {
  return (
    <>
      <Trace.Root
        data={frames}
        rowKey="name"
        label="Checkout request flame graph"
        title="Inside a 250 ms checkout"
        headingLevel={3}
        description="Read from the bottom up. Wider spans took longer."
        summary="The cart took 60% of the request time, split evenly between items and prices."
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
        title="A 30-minute release"
        headingLevel={3}
        description="Minutes from build to verification before launch."
        summary="Tests ran for 12 minutes, 40% of the release."
        height={264}
      >
        <Timeline.Scale channel="x" domain={[-1, 31]} />
        <Timeline.Scale channel="y" type="band" reverse />
        <Timeline.Rule x="start" x2="end" y="lane" stroke={blue} strokeWidth={5} />
        <Timeline.Point x="start" y="lane" fill={blue} stroke={surface} r={5} />
        <Timeline.Point x="end" y="lane" fill={surface} stroke={blue} r={4} />
        <Timeline.Text
          x={({ start, end }) => (start + end) / 2}
          y="lane"
          placement="auto"
          text={({ start, end }) => `${end - start}m`}
          fill={ink}
        />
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
        title="Historical orders migrated"
        headingLevel={3}
        description="320,000 of 500,000 orders now use the new store."
        summary="180,000 historical orders remain in the queue."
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
          text={({ percent }) => `${percent}%`}
          placement="auto"
          font="600 14px system-ui"
          fill={ink}
        />
        <Meter.Axis axis="x" tickCount={5} tickFormat={(percent) => `${percent}%`} />
        <Meter.Tooltip channels={["percent"]} format={({ percent }) => `${percent}% migrated`} />
      </Meter.Root>

      <Meter.Root
        data={storage}
        rowKey="name"
        label="Storage used"
        title="Storage in use"
        headingLevel={3}
        description="720 GB used out of 1,000 GB."
        summary="280 GB remain for the next batch of orders."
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
