import { constant, createPlot } from "@askrjs/charts";

import { launchOrders, sales } from "./launch-data";

const channelTotals = sales.flatMap(({ day, Web, iOS, Android }) => [
  { day, channel: "Web", orders: Web },
  { day, channel: "Mobile", orders: iOS + Android },
]);
const platforms = sales.flatMap(({ day, iOS, Android }) => [
  { day, channel: "iOS", orders: iOS },
  { day, channel: "Android", orders: Android },
]);
const Sales = createPlot<(typeof channelTotals)[number]>();
const orderScale = [0, 900];

const retries = [66, 59, 62, 51, 54, 49, 34, 18, 15, 19, 11, 9, 10, 6].map((count, index) => ({
  day: `Jul ${index + 6}`,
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
  { method: "Standard", orders: 949 },
  { method: "Express", orders: 428 },
  { method: "Pickup", orders: 153 },
].map(({ method, orders }) => ({
  method,
  orders,
  share: `${method} ${Math.round((orders * 100) / launchOrders)}%`,
}));
const Delivery = createPlot<(typeof delivery)[number]>();

export function CatalogRecipes() {
  return (
    <>
      <Sales.Root
        data={channelTotals}
        rowKey={({ day, channel }) => `${day}-${channel}`}
        label="Grouped order counts by channel and day"
        title="Mobile passed web on Saturday"
        headingLevel={3}
        description="Website and app orders per day."
        summary="Web led by 70 orders on Friday. Mobile led by ten on Saturday."
        height={240}
      >
        <Sales.Scale channel="x" type="band" paddingInner={0.22} paddingOuter={0.11} />
        <Sales.Scale channel="y" domain={orderScale} />
        <Sales.Scale
          channel="color"
          type="ordinal-color"
          range={["var(--ak-chart-series-1)", "var(--ak-chart-series-4)"]}
        />
        <Sales.Bar x="day" y="orders" group="channel" />
        <Sales.Text
          data={channelTotals.filter((row) => row.day === "Fri" || row.day === "Sat")}
          x="day"
          y="orders"
          fill="channel"
          text="orders"
          placement="auto"
          font="600 11px system-ui"
        />
        <Sales.Axis axis="x" />
        <Sales.Axis axis="y" grid />
        <Sales.Legend interactive />
        <Sales.Tooltip mode="x" channels={["channel", "orders"]} />
      </Sales.Root>

      <Sales.Root
        data={platforms}
        rowKey={({ day, channel }) => `${day}-${channel}`}
        label="Stacked mobile orders by platform and day"
        title="Inside the mobile total"
        headingLevel={3}
        description="App orders per day on the same scale."
        summary="iOS added 120 orders from Friday to Saturday. Android added 100."
        height={240}
      >
        <Sales.Scale channel="x" type="band" paddingInner={0.22} paddingOuter={0.11} />
        <Sales.Scale channel="y" domain={orderScale} />
        <Sales.Scale
          channel="color"
          type="ordinal-color"
          range={["var(--ak-chart-series-2)", "var(--ak-chart-series-3)"]}
        />
        <Sales.Bar
          x="day"
          y="orders"
          fill="channel"
          stack="channel"
          stroke={constant("var(--ak-chart-surface)")}
          radius={0}
        />
        <Sales.Axis axis="x" />
        <Sales.Axis axis="y" grid />
        <Sales.Legend />
        <Sales.Tooltip mode="x" channels={["channel", "orders"]} />
      </Sales.Root>

      <Retries.Root
        data={retries}
        rowKey="day"
        label="Payment retries per day"
        title="Payment retries fell 91%"
        headingLevel={3}
        description="Daily retries on a square-root scale, July 6–19."
        summary="Retries fell from 66 on July 6 to six on July 19."
        height={248}
      >
        <Retries.Scale channel="x" type="point" padding={0.25} />
        <Retries.Scale channel="y" type="power" exponent={0.5} domain={[0, 100]} />
        <Retries.Line x="day" y="count" stroke={constant("var(--ak-chart-series-1)")} />
        <Retries.Text
          data={[retries[0]!, retries[retries.length - 1]!]}
          x="day"
          y="count"
          text="count"
          placement="auto"
          fill={constant("var(--ak-chart-text)")}
        />
        <Retries.Axis
          axis="x"
          tickFormat={(day) =>
            ["Jul 6", "Jul 13", "Jul 19"].includes(String(day)) ? String(day) : ""
          }
        />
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
        title="Nine in ten chose delivery"
        headingLevel={3}
        description="Saturday orders by fulfillment method."
        summary="Customers chose express shipping for 428 orders and pickup for 153."
        height={210}
      >
        <Delivery.Arc value="orders" category="share" innerRadius={0} padAngle={0.02} />
        <Delivery.Legend />
        <Delivery.Tooltip
          channels={["share", "orders"]}
          format={({ share, orders }) => `${share} · ${orders} orders`}
        />
      </Delivery.Root>

      <Basket.Root
        data={baskets}
        rowKey="spend"
        label="Order value and profit by customer segment"
        title="Repeat orders earned more at similar spending levels"
        headingLevel={3}
        description="Bubble area shows the number of orders in each July sample. Both axes use nonlinear scales."
        summary="Repeat orders averaging $42 earned $2 each. First orders averaging $35 lost $4 each."
        height={314}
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
        <Basket.Text
          data={baskets.filter(({ spend }) => spend === 820 || spend === 14)}
          x="spend"
          y="profit"
          placement="auto"
          text={({ profit }) => (profit < 0 ? `−$${-profit}` : `+$${profit}`)}
          fill="segment"
          font="600 12px system-ui"
        />
        <Basket.Axis axis="x" label="Average spend ($, log)" />
        <Basket.Axis axis="y" label="Avg. profit ($, symlog)" tickCount={10} grid />
        <Basket.Legend interactive />
        <Basket.Tooltip mode="mark" channels={["spend", "profit", "orders"]} />
      </Basket.Root>
    </>
  );
}
