import type { JSXElement } from "@askrjs/askr/jsx-runtime";
import { LiveInteractionsExport } from "./live-interactions-export";
import { MarkFamilies } from "./mark-families";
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

export const visualCatalog: readonly VisualCatalogCase[] = Object.freeze([
  catalogCase({
    id: "mark-families",
    title: "Launch performance",
    recipes: Object.freeze([
      "line",
      "area",
      "horizontal-bars",
      "donut",
      "gauge",
      "heatmap",
      "flame-graph",
      "timeline",
      "progress",
    ]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Crosshair",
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
    ]),
    scales: Object.freeze(["band", "linear", "ordinal-color", "continuous-color"]),
    render: MarkFamilies,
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
      "Legend",
      "Tooltip",
    ]),
    scales: Object.freeze(["band", "point", "linear", "power", "log", "symlog", "ordinal-color"]),
    render: CatalogRecipes,
  }),
  catalogCase({
    id: "histogram-trend",
    title: "Request volume and latency",
    recipes: Object.freeze(["histogram-trend", "mixed-dual-axis"]),
    primitives: Object.freeze([
      "Root",
      "Scale",
      "Axis",
      "Grid",
      "Bar",
      "Line",
      "Crosshair",
      "Legend",
      "Tooltip",
    ]),
    scales: Object.freeze(["utc", "linear", "ordinal-color"]),
    render: MixedHistogramTrend,
  }),
  catalogCase({
    id: "live-interactions",
    title: "Live monitoring",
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
        <p className="ak-visual-lab-kicker">@askrjs/charts</p>
        <h1>Checkout operations</h1>
        <p>Explore a simulated store launch, from the first orders to the traffic peak.</p>
      </header>
      {visualCatalog.map((entry) => (
        <section
          key={entry.id}
          data-visual-case={entry.id}
          data-testid={`visual-${entry.id}`}
          className="ak-visual-case"
        >
          <h2>{entry.title}</h2>
          <entry.render />
        </section>
      ))}
    </main>
  );
}
