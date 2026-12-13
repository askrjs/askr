import type { JSXElement } from "@askrjs/askr/jsx-runtime";
import { LiveInteractionsExport } from "./live-interactions-export";
import { LaunchDemand, Infrastructure } from "./mark-families";
import { firstHour, launchOrders } from "./launch-data";
import { MixedHistogramTrend } from "./mixed-histogram-trend";
import { CatalogRecipes } from "./catalog-recipes";

export const visualPrimitiveCoverage = Object.freeze([
  "Root",
  "Scale",
  "Axis",
  "Grid",
  "Bar",
  "Line",
  "Area",
  "Point",
  "Arc",
  "Cell",
  "Rect",
  "Rule",
  "Text",
  "Legend",
  "Tooltip",
  "Crosshair",
  "Select",
  "Zoom",
  "Brush",
] as const);

export const visualScaleCoverage = Object.freeze([
  "band",
  "point",
  "linear",
  "power",
  "log",
  "symlog",
  "time",
  "utc",
  "ordinal-color",
  "continuous-color",
] as const);

export const visualRecipeCoverage = Object.freeze([
  "line",
  "area",
  "sparkline",
  "vertical-bars",
  "horizontal-bars",
  "grouped-bars",
  "stacked-bars",
  "histogram-trend",
  "scatter",
  "bubble",
  "pie",
  "donut",
  "gauge",
  "heatmap",
  "flame-graph",
  "timeline",
  "progress",
  "live-data",
  "mixed-dual-axis",
] as const);

export interface VisualCatalogCase {
  readonly id: string;
  readonly title: string;
  readonly recipes: readonly (typeof visualRecipeCoverage)[number][];
  readonly primitives: readonly (typeof visualPrimitiveCoverage)[number][];
  readonly scales: readonly (typeof visualScaleCoverage)[number][];
  readonly render: () => JSXElement;
}

function catalogCase(entry: VisualCatalogCase): VisualCatalogCase {
  return Object.freeze(entry);
}

function Operations() {
  return (
    <>
      <MixedHistogramTrend />
      <Infrastructure />
    </>
  );
}

export const visualCatalog: readonly VisualCatalogCase[] = Object.freeze([
  catalogCase({
    id: "mark-families",
    title: "Launch demand",
    recipes: Object.freeze(["line", "area", "donut", "heatmap"]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Crosshair",
      "Line",
      "Area",
      "Point",
      "Arc",
      "Cell",
      "Text",
      "Legend",
      "Tooltip",
    ]),
    scales: Object.freeze(["band", "linear", "ordinal-color", "continuous-color"]),
    render: LaunchDemand,
  }),
  catalogCase({
    id: "recipe-coverage",
    title: "Sales and fulfillment",
    recipes: Object.freeze([
      "sparkline",
      "vertical-bars",
      "grouped-bars",
      "stacked-bars",
      "scatter",
      "bubble",
      "pie",
    ]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Bar",
      "Line",
      "Area",
      "Point",
      "Arc",
      "Text",
      "Legend",
      "Tooltip",
    ]),
    scales: Object.freeze(["band", "point", "linear", "power", "log", "symlog", "ordinal-color"]),
    render: CatalogRecipes,
  }),
  catalogCase({
    id: "histogram-trend",
    title: "Checkout performance",
    recipes: Object.freeze([
      "histogram-trend",
      "mixed-dual-axis",
      "horizontal-bars",
      "gauge",
      "flame-graph",
      "timeline",
      "progress",
    ]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Grid",
      "Bar",
      "Line",
      "Crosshair",
      "Point",
      "Rule",
      "Arc",
      "Rect",
      "Text",
      "Legend",
      "Tooltip",
    ]),
    scales: Object.freeze(["utc", "band", "linear", "ordinal-color"]),
    render: Operations,
  }),
  catalogCase({
    id: "live-interactions",
    title: "Service replay",
    recipes: Object.freeze(["live-data"]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Line",
      "Point",
      "Legend",
      "Tooltip",
      "Crosshair",
      "Select",
      "Zoom",
      "Brush",
    ]),
    scales: Object.freeze(["time", "linear", "ordinal-color"]),
    render: LiveInteractionsExport,
  }),
]);

export function VisualCatalog() {
  return (
    <main className="ak-visual-lab" data-slot="visual-catalog" data-testid="visual-catalog">
      <header className="ak-visual-lab-header">
        <div className="ak-visual-masthead">
          <strong>Askr Charts</strong>
          <span>Simulated store · 13–19 July 2026</span>
        </div>
        <h1>Ten minutes above forecast</h1>
        <p>
          Customers placed {firstHour} of Saturday’s {launchOrders.toLocaleString("en-US")} orders
          in the first hour after the noon launch. Demand peaked at 12:35 UTC.
        </p>
      </header>
      {visualCatalog.map((entry, index) => (
        <section
          key={entry.id}
          data-visual-case={entry.id}
          data-testid={`visual-${entry.id}`}
          className="ak-visual-case"
        >
          <h2>
            <span aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
            {entry.title}
          </h2>
          <entry.render />
        </section>
      ))}
    </main>
  );
}
