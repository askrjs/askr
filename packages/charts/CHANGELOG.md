# Changelog

## Unreleased

## 0.9.2 - 2026-12-31

- Align the package version with the coordinated Askr release.

## 0.9.1 - 2026-12-27

- Remove the chart's `aria-controls` reference while the data table is closed. Opening the table links the button to its own panel.

## 0.9.0 - 2026-12-24

- Follow the `color-scheme` that the page declares when there is no `data-theme`, as with Askr themes on a dark system, where series, grid and axis colors stayed light. A page that declares `color-scheme: dark`, or `light dark` on a dark system, now gets dark charts, also without themes; a page that declares none stays light.
- Take chart gaps and padding from the Askr spacing scale (`--ak-space-sm`, `--ak-space-md` and `--ak-space-lg`); the stylesheet read names that themes do not define. With themes the gap grows from 12px to 14px and the padding shrinks from 20px to 18px.
- Fix a `nice` linear domain that already ends on ticks widening by one step, such as `[0.3, 0.7]` becoming `[0.2, 0.7]`.
- Fix a log axis over a narrow domain, such as `[2.1, 2.2]`, having no ticks or one. It is then ticked linearly.
- Fix `createBins` adding an extra, almost empty bin that held the maximum, for example eleven bins for an interval of `0.1` over `[0, 1]`.
- Fix time axes around a daylight saving change. Ticks could fall outside the domain or be missing, and a `nice` domain could leave out data. Both occurrences of a repeated hour get ticks, and a skipped time is ticked when the clocks jump. Two-day ticks now restart on the first of each month.
- Fix a full-circle arc drawing nothing with `padAngle={0}`, such as a pie with one non-zero slice or a gauge at 100%. A full disc or ring is outlined without a line from its centre.
- Fix `sortRows` leaving rows unsorted when a column holds `NaN`. `NaN`, infinite numbers, invalid dates, `null` and `undefined` now sort last in both directions; a descending sort used to put `null` first.
- Compile a mounted chart once for each data update or opening of the data table, instead of two or three times. A zoomed chart now compiles twice for a data update rather than three times, and once when a zoom settles. A `summary` function or tick formatter is called correspondingly less often.
- Stop recompiling every chart on a window resize that changes neither its size, the pixel ratio nor its theme.
- Stop repainting every mark when an ancestor `style`, `class` or `data-theme` is written without changing how the chart looks, such as a CSS variable updated while scrolling or dragging.
- Redraw a mounted chart when a web font it uses finishes loading after it mounted, such as one first named by a theme switch.
- Fix points, areas, arcs and text with `fill={constant("none")}` being drawn black on the canvas. They are now left unfilled, as bars and in the SVG export.

## 0.8.0 - 2026-12-23

- Fix unreadable tooltips with Askr themes. Tooltip text now uses `--ak-color-popover-ink`, the colour that pairs with `--ak-color-popover`, and the tooltip border follows `--ak-color-border`. Themes without that token get black or white text to suit the tooltip background.
- Fix `exportSvg()` throwing with Askr themes. It now accepts any paint the canvas accepts, including CSS Color 4 functions, named colors and `currentColor`, and writes hex or `rgba()` colors converted to sRGB.
- Fix bars and areas drawing nothing on a log scale. They now rest on the domain minimum; without an explicit domain it is the power of the base below the smallest positive value. Stacked bars and areas omit non-positive values there too, and rows are no longer reported as omitted because of the implied zero baseline.
- Fix the data table and transformed data export blanking or replacing row fields named like a channel, such as `x`, `y` or `value`. Where a channel differs from the field of the same name, its column is now named `<channel> (plotted)` and the field keeps its name. Channels without a value no longer add empty columns.
- Change what a brush selects on lines and areas. A line row is selected when its plotted point is inside the brush, and an area row when the brush touches its filled column; a segment that only crosses the brush no longer selects the rows at its ends, and a brush on the fill of an area between two rows now selects nothing. Rows left out of a dense path when it is drawn are now selected too, and highlight their line or area.
- Fix brushing more than 10,000 points selecting only one of the rows that share a pixel. The brush now selects every row whose point it touches.
- Fix brush selection time growing with the square of the point count, which froze the page on large plots.
- Fix `hydrateSPA` rejecting server-rendered pages with a chart when markup verification is on. A plot now starts drawing after the commit that mounts it rather than during it.
- Preserve missing measurements as gaps in lines, areas and heatmaps. Keep reversed histogram bins and outer bars visible.
- Measure axis labels, adapt timestamp precision, align grids with ticks and show color ramps and series symbols in legends.
- Keep pointer, keyboard and crosshair inspection synchronized, support named tooltip fields and preserve axes and backgrounds in PNG exports.
- Rework the interactive catalog around 14 responsive checkout examples.
- Enforce the tier 3 and tier 4 benchmark limits again. Vitest 5 skipped the reporter that checks them, so a breach still passed.

## 0.7.0 - 2026-12-12

- Require Node.js 26 or later.

## 0.5.1 - 2026-11-28

### Fixes

- Keep zero-value partition rectangles within their normalized parent bounds, and divide equally only when all siblings have zero value.
- Enforce Zoom minimum and maximum ratios in transformed coordinates for logarithmic, power, and symlog scales.
- Restrict Date-window row trimming to Date-valued fields or Date accessors.

### Tests

- Add regression coverage for zero-value partition siblings, nonlinear zoom limits after recompilation, and invalid numeric fields in Date-window trim options.

## 0.5.0 - 2026-10-12

### Breaking changes

- Reduce the root type surface from 100 names to 69 by retiring 31 low-level channel/field, descriptor, and shared primitive-prop types. Keep all 19 runtime functions and all three export keys. Use concrete mark/helper/factory contracts as described in the [complete migration guide](./docs/migration-0.5.0.md) and [API decision matrix](./docs/0.5.0-public-api.md).

### Tests

- Qualify same-instance native PNG encoding across committed data/size changes and root cleanup, comparing all decoded pixels with captured references.
- Qualify true zero-size layout transitions, finite fallback exports, latest-row recovery, and exact restored dimensions across Chromium, Firefox, and WebKit. No runtime defect was found by these probes.
- Compile every retained name and direct absence assertions for all 31 retired types against the packed package with actual TypeScript 6 and 7, and verify all runtime names, styles, and private subpath rejection.

### Development dependencies

- Refresh compatible locked development tooling without changing manifest ranges: vite-plus 0.3.3 brings oxfmt 0.68.0 and tinypool 2.1.2; source-map-js resolves to 1.2.2. This removes the confirmed tinypool and source-map-js advisories without changing runtime dependencies.

### Fixes

- Install the exact Core release peer in the packed consumer smoke through ordinary npm resolution and verify its physical installation.
- Resolve benchmark reporter types through the installed Vite+ package.

### Compatibility

- Require `@askrjs/askr` 0.5.x and use the matching Core, UI, and Vite development candidates. Upgrade first-party packages together.
