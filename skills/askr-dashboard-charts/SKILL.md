---
name: askr-dashboard-charts
description: "Build or repair typed @askrjs/charts plots and linked dashboard metrics. Use for mark selection, missing data, zoom, brush, live windows, accessible summaries and exports."
license: Apache-2.0
---

# Askr dashboards and charts

Identify the decision first. For “are we keeping up?” use completions per
interval against a target in the same units and time window. For “which
record?” pair the plot with a table. Distinguish an empty response from
a failed or refreshing request before deriving marks.

## Bad

Map an unreported hour to `completed: row.completed ?? 0`. The chart
now suggests work stopped, and the average includes an invented zero.

## Good

Keep `null` for an unreported hour and `0` for an hour with no completions.
Keep the target for both. Label the missing hour “No report” in the
table and exclude it from the average of reported hours.

Import `@askrjs/charts/styles` once at the app boundary. Create the namespace
once outside render. Keep all marks in that namespace.

```tsx
import { createPlot } from "@askrjs/charts";

type Interval = { id: string; time: Date; completed: number | null; target: number };
const Plot = createPlot<Interval>();

export function Throughput({ rows }: { rows: readonly Interval[] }) {
  return (
    <Plot.Root data={rows} rowKey="id" label="Hourly completions"
      title="Throughput" description="Bars show completions. The line shows the hourly target.">
      <Plot.Bar x="time" y="completed" />
      <Plot.Line x="time" y="target" />
      <Plot.Point x="time" y="target" />
    </Plot.Root>
  );
}
```

Normalize timestamps in the adapter and sort chronologically. Dates infer
local time. Specify the reporting time zone when day boundaries matter.
Keep signed numbers and zero. Treat absent, invalid or non-finite values
as missing. Use the same units, rounding and filters in the summary,
tooltip, table and export. Include a textual finding or exact values
outside the canvas for the current data.

## When interaction changes the answer

- Let the root own the view unless it must persist in the URL or coordinate
  other panels. Use `Select` for keyboard and pointer selection. Persist
  stable source keys across reorder. Decide what happens after eviction.
- For live input, supply a reactive data getter and bound the window.
  Append novel rows, upsert corrections and trim old rows. Preserve a
  user's zoom while new data arrives. Offer `resumeLive()` through the
  plot API when using follow-latest.
- A mounted plot follows its container. Give the container usable width
  before debugging canvas scaling. Test narrow layout and both themes.
- Verify export scope explicitly. Select a row outside the visible window,
  change filters and compare exported IDs with the promised source,
  transformed, visible or selected set.
