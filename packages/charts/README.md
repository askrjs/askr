# @askrjs/charts

[![CI](https://github.com/askrjs/askr/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/askrjs/askr/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/%40askrjs%2Fcharts.svg)](https://www.npmjs.com/package/@askrjs/charts)

Typed Canvas 2D plots for Askr applications, with the same immutable scene available for SVG and data export.

Explore the [interactive catalog](./examples/catalog.tsx) locally with `npm run dev:visual` from the charts package after building the workspace. The examples follow a simulated checkout launch through orders, demand, latency, and live monitoring.

## Install

```bash
npm install @askrjs/charts
```

Import the styles once at the application boundary:

```css
@import "@askrjs/charts/styles";
```

## Quick start

Create a typed plot namespace once at module scope, then compose marks inside its root:

```tsx
import { createPlot } from "@askrjs/charts";

type RevenueRow = {
  id: string;
  day: Date;
  revenue: number;
  target: number;
};

const RevenuePlot = createPlot<RevenueRow>();

const revenue: readonly RevenueRow[] = [
  { id: "mon", day: new Date("2026-07-13T00:00:00Z"), revenue: 42, target: 48 },
  { id: "tue", day: new Date("2026-07-14T00:00:00Z"), revenue: 58, target: 50 },
  { id: "wed", day: new Date("2026-07-15T00:00:00Z"), revenue: 51, target: 52 },
];

export function RevenueTrend() {
  return (
    <RevenuePlot.Root
      data={revenue}
      rowKey="id"
      label="Daily revenue"
      title="Revenue"
      description="Bars show daily revenue. The line shows the target."
    >
      <RevenuePlot.Scale channel="x" type="utc" />
      <RevenuePlot.Bar x="day" y="revenue" />
      <RevenuePlot.Line x="day" y="target" />
      <RevenuePlot.Point x="day" y="target" />
    </RevenuePlot.Root>
  );
}
```

`Row` drives field-name inference. A numeric mark channel cannot name a string field, and a factory's primitives cannot be mixed into another factory's root. Fields, accessors, and expressions can be combined without giving up row typing.

## Public surface

`createPlot<Row>()` returns a stable namespace containing:

- structure: `Root`, `Scale`, `Axis`, `Grid`
- marks: `Bar`, `Line`, `Area`, `Point`, `Arc`, `Cell`, `Rect`, `Rule`, `Text`
- interaction: `Legend`, `Tooltip`, `Crosshair`, `Select`, `Zoom`, `Brush`

The root owns responsive sizing, semantic labels, title and description, empty and summary states, controlled or uncontrolled view and selection, follow-latest behavior, activation, and export access through `onApiChange`.

Useful defaults are inferred from channels and mark context:

- numbers use linear scales
- `Date` values use local-time scales
- categorical positions use band or point scales
- categorical colors use ordinal scales; numeric colors use continuous scales
- Cartesian marks receive default axes and tooltip behavior. Inferred numeric y axes on line, point, area and vertical bar plots include a grid.
- A line and points sharing the same measure use one default series color. Continuous color legends show the scale as a gradient.

Add explicit scale, axis, grid, legend, or tooltip children when the composition needs different behavior. Named scales support mixed plots and dual axes.

`Tooltip` supports nearest-mark inspection and shared nearest-x inspection with `mode="mark" | "x"`; `auto` chooses shared x for compatible Cartesian marks. Add `Select` for click/tap and Enter/Space selection. Its `single` default replaces the selection, while `toggle` adds or removes source keys. Selection updates before the additive `onActivate(row, key, target)` callback.

Mounted plots always respond to their container. `width` is the SSR and initial-layout fallback, not a fixed browser width; use a sized container for a fixed mounted chart.

## Data rules

- Signed finite numbers stay signed; negative values are not clamped to zero.
- `null`, `undefined`, invalid dates, and non-finite numbers are missing values, not zero.
- Log scales omit zero and negative values.
- `diagnostics` opts into omitted-value warnings, and `summary` receives `omittedRowCount` for accessible reporting.
- Stable row keys drive selection retention, transitions, and live updates.
- Use `constant("...")` for a literal string channel. Bare strings identify row fields.

Use `<Plot.Bar x="day" y="orders" group="channel" />` to compare series side by side.
The group supplies the default color and legend. Each day reserves the same position
for every channel, even when a measurement is missing. Use an ordinal color domain
to set the order, and `sum("orders")` for repeated observations per day and channel.
Grouping and stacking are mutually exclusive.

Use `<Plot.Text x="day" y="orders" text="label" placement="auto" />` to annotate
a peak or endpoint. Put the most important labels first. The layout tries nearby
positions after plotting the data and fixed labels. A label that cannot fit stays
out of the drawing and hit index. Its underlying observation is still available
on the other layers. The default `placement="fixed"` respects `align` and `baseline`.

## Migration from the old catalog

There are no compatibility wrappers in 0.1.

| Removed 0.0 surface                         | 0.1 composition                                                   | Worked example                                    |
| ------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `ChartShell`                                | `Plot.Root`; keep product card or page chrome in the app          | [catalog](./examples/catalog.tsx)                 |
| `ChartPanel`                                | App-owned card/section plus `Plot.Root` title and description     | [catalog](./examples/catalog.tsx)                 |
| `ChartEmptyState`                           | `Root empty="..."`; keep loading and error ownership in the route | [catalog](./examples/catalog.tsx)                 |
| `ChartLegend`                               | `Plot.Legend`                                                     | [mark families](./examples/mark-families.tsx)     |
| `AreaChart`                                 | `Plot.Area`                                                       | [mark families](./examples/mark-families.tsx)     |
| `BarChart`                                  | `Plot.Bar`                                                        | [mark families](./examples/mark-families.tsx)     |
| `LineChart`                                 | `Plot.Line`, optionally with `Plot.Point`                         | [mark families](./examples/mark-families.tsx)     |
| `DonutChart`                                | `Plot.Arc` with `innerRadius`                                     | [mark families](./examples/mark-families.tsx)     |
| `PieChart`                                  | `Plot.Arc` with `innerRadius={0}`                                 | [catalog recipes](./examples/catalog-recipes.tsx) |
| `StackedBarChart`                           | `Plot.Bar stack="series"`; use `normalize` for percent stacks     | [catalog recipes](./examples/catalog-recipes.tsx) |
| `Sparkline`                                 | Compact `Plot.Root` with `Plot.Line` or `Plot.Area`               | [catalog recipes](./examples/catalog-recipes.tsx) |
| `Heatmap`                                   | `Plot.Cell`                                                       | [mark families](./examples/mark-families.tsx)     |
| `Timeline`                                  | `Plot.Rule`, `Plot.Point`, and `Plot.Text`                        | [mark families](./examples/mark-families.tsx)     |
| `FlameGraph`                                | `Plot.Rect` with `partition(...)`                                 | [mark families](./examples/mark-families.tsx)     |
| `ProgressMeter`                             | Bounded `Plot.Bar` plus `Root meter={{ role: "meter", ... }}`     | [mark families](./examples/mark-families.tsx)     |
| `RadialGauge`                               | Bounded `Plot.Arc` plus `Root meter={{ role: "meter", ... }}`     | [mark families](./examples/mark-families.tsx)     |
| `@askrjs/charts/core`                       | Helpers exported directly from `@askrjs/charts`                   |
| `@askrjs/charts/default` or root CSS import | `@askrjs/charts/styles`                                           |
| Per-chart CSS, templates, and `new:chart`   | One structural stylesheet and primitive composition               |

## More

- [Charting contract](./CHARTING.md)
- [Architecture and defaults](./docs/overview.md)
- [Usage recipes](./docs/usage.md)
- [0.5.0 API review](./docs/0.5.0-public-api.md)
- [0.5.0 migration](./docs/migration-0.5.0.md)
- [0.5.0 hardening evidence](./docs/hardening-0.5.0.md)
- [Mixed histogram and trend](./examples/mixed-histogram-trend.tsx)
- [All mark families](./examples/mark-families.tsx)
- [Live data, interactions, and export](./examples/live-interactions-export.tsx)

`@askrjs/themes` is optional. The stylesheet defines self-contained `--ak-chart-*` tokens and uses compatible Askr theme tokens when they are present. Its dark values apply under `data-theme="dark"` and, without a `data-theme` of `light` or `dark`, where the chart or an ancestor has a dark `color-scheme` (CSS `light-dark()`).
