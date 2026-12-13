import { constant, createPlot } from "@askrjs/charts";

const channels = ["Web", "iOS", "Android"];
const weekdays = ["Thu", "Fri", "Sat", "Sun"];
const sales = [
  [45, 26, 18],
  [56, 37, 24],
  [76, 45, 32],
  [61, 32, 27],
].flatMap((counts, day) =>
  counts.map((orders, index) => ({
    channel: channels[index]!,
    day: weekdays[day]!,
    orders,
    // Leave one empty band between groups.
    slot: day * (channels.length + 1) + index,
  })),
);
const Sales = createPlot<(typeof sales)[number]>();
const slots = Array.from({ length: weekdays.length * (channels.length + 1) - 1 }, (_, i) => i);

const retries = [66, 59, 62, 51, 54, 49, 34, 18, 15, 19, 11, 9, 10, 6].map((count, index) => ({
  day: `Jul ${index + 1}`,
  count,
}));
const Retries = createPlot<(typeof retries)[number]>();

const baskets = [
  { segment: "First order", spend: 14, profit: -7, orders: 24 },
  { segment: "First order", spend: 35, profit: -4, orders: 90 },
  { segment: "First order", spend: 78, profit: 3, orders: 128 },
  { segment: "First order", spend: 160, profit: 8, orders: 47 },
  { segment: "First order", spend: 360, profit: 23, orders: 12 },
  { segment: "Repeat", spend: 20, profit: -2, orders: 37 },
  { segment: "Repeat", spend: 42, profit: 2, orders: 73 },
  { segment: "Repeat", spend: 88, profit: 7, orders: 114 },
  { segment: "Repeat", spend: 214, profit: 15, orders: 89 },
  { segment: "Repeat", spend: 490, profit: 42, orders: 35 },
  { segment: "Repeat", spend: 820, profit: 67, orders: 14 },
];
const Basket = createPlot<(typeof baskets)[number]>();

const delivery = [
  { method: "Standard", share: 65 },
  { method: "Express", share: 25 },
  { method: "Pickup", share: 10 },
];
const Delivery = createPlot<(typeof delivery)[number]>();

export function CatalogRecipes() {
  return (
    <>
      <Sales.Root
        data={sales}
        rowKey="slot"
        label="Grouped order counts by channel and day"
        title="Order volume by channel"
        headingLevel={3}
        description="Daily orders from the website and mobile apps."
        summary="Web led every day, peaking at 76 orders on Saturday."
        height={232}
      >
        <Sales.Scale channel="x" type="band" domain={slots} paddingOuter={0.35} />
        <Sales.Scale channel="y" nice />
        <Sales.Bar x="slot" y="orders" fill="channel" title="day" inset={0.5} />
        <Sales.Axis
          axis="x"
          tickFormat={(slot) =>
            sales.find((row) => row.slot === slot && row.channel === "iOS")?.day ?? ""
          }
        />
        <Sales.Axis axis="y" grid />
        <Sales.Legend interactive />
        <Sales.Tooltip mode="mark" channels={["channel", "orders"]} />
      </Sales.Root>

      <Sales.Root
        data={sales}
        rowKey="slot"
        label="Stacked orders by day"
        title="Total daily orders"
        headingLevel={3}
        description="The same channels stacked to show the daily total."
        summary="Mobile apps contributed 77 of Saturday’s 153 orders."
        height={232}
      >
        <Sales.Scale channel="x" type="band" paddingInner={0.34} paddingOuter={0.17} />
        <Sales.Scale channel="y" nice />
        <Sales.Bar x="day" y="orders" fill="channel" stack="channel" radius={0} />
        <Sales.Legend />
        <Sales.Tooltip mode="x" channels={["channel", "orders"]} />
      </Sales.Root>

      <Retries.Root
        data={retries}
        rowKey="day"
        label="Payment retries per day"
        title="Payment retries fell 91%"
        headingLevel={3}
        description="Daily retries in early July, on a square-root scale."
        summary="From 66 retries on July 1 to 6 on July 14."
        height={184}
      >
        <Retries.Scale channel="x" type="point" />
        <Retries.Scale channel="y" type="power" exponent={0.5} domain={[0, 80]} />
        <Retries.Area x="day" y="count" opacity={0.16} />
        <Retries.Line x="day" y="count" stroke={constant("var(--ak-chart-series-1)")} />
        <Retries.Axis axis="y" grid />
        <Retries.Tooltip
          channels={["day", "count"]}
          format={({ day, count }) => `${day} · ${count} retries`}
        />
      </Retries.Root>

      <Delivery.Root
        data={delivery}
        rowKey="method"
        label="Delivery method share"
        title="Delivery preferences"
        headingLevel={3}
        description="Share of orders by fulfillment method."
        summary="65% standard, 25% express and 10% pickup."
        height={184}
      >
        <Delivery.Arc value="share" category="method" innerRadius={0} padAngle={0.02} />
        <Delivery.Legend />
        <Delivery.Tooltip
          channels={["method", "share"]}
          format={({ method, share }) => `${method} · ${share}%`}
        />
      </Delivery.Root>

      <Basket.Root
        data={baskets}
        rowKey="spend"
        label="Order value and profit by customer segment"
        title="When do orders turn a profit?"
        headingLevel={3}
        description="Bubble area shows orders. Spend uses a log scale and profit a symmetric log scale."
        summary="At similar spend, repeat orders earned more than first orders."
        height={272}
      >
        <Basket.Scale channel="x" type="log" domain={[10, 1000]} />
        <Basket.Scale channel="y" type="symlog" constant={8} domain={[-10, 100]} />
        <Basket.Point
          x="spend"
          y="profit"
          title="segment"
          shape="circle"
          r={({ orders }) => Math.sqrt(orders)}
          fill="segment"
          opacity={0.85}
          stroke={constant("var(--ak-chart-surface)")}
        />
        <Basket.Axis axis="x" label="Spend ($)" />
        <Basket.Axis axis="y" label="Profit ($)" tickCount={10} grid />
        <Basket.Legend interactive />
        <Basket.Tooltip mode="mark" channels={["spend", "profit", "orders"]} />
      </Basket.Root>
    </>
  );
}
