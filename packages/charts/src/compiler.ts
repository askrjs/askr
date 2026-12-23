import type { PlotDescriptor } from "./descriptors";
import type {
  AxisProps,
  MeterSemantics,
  PlotKey,
  PlotRowKey,
  PlotSummaryContext,
  PlotView,
} from "./model";
import { readRowKey } from "./rows";
import type {
  HitRegion,
  PlotScene,
  SceneAxis,
  SceneBrushRows,
  SceneDiagnostic,
  SceneExportRow,
  SceneMark,
  LegendSymbol,
} from "./scene-model";
import {
  resolveAxis,
  resolveAxisSpecs,
  resolveGrids,
  resolveInteractions,
  resolveLegends,
} from "./compiler/axes-legends";
import {
  collectInvalidLogSourceKeys,
  collectScaleUses,
  compileMark,
  prepareMark,
} from "./compiler/marks";
import { estimateText, type MeasureText } from "./compiler/ticks";
import { markInsets, resolveScales, scaleSpecs } from "./compiler/scales";
import { meterLabel } from "./compiler/marks/arcs";
import { createLabelLayout, type PlaceLabel } from "./compiler/label-layout";
import { MARK_KINDS } from "./compiler/shared";

export interface CompilePlotOptions<Row> {
  readonly rows: readonly Row[];
  readonly rowKey: PlotRowKey<Row>;
  readonly label: string;
  readonly descriptors: readonly PlotDescriptor[];
  readonly width: number;
  readonly height: number;
  readonly pixelRatio?: number;
  readonly view?: PlotView;
  readonly summary?: string | ((context: PlotSummaryContext<Row>) => string);
  readonly locale?: string;
  readonly meter?: MeterSemantics;
  readonly measureText?: MeasureText;
}

export function compilePlotScene<Row>(options: CompilePlotOptions<Row>): PlotScene<Row> {
  const width = Math.max(1, finiteOr(options.width, 640));
  const height = Math.max(1, finiteOr(options.height, 360));
  const pixelRatio = Math.max(1, finiteOr(options.pixelRatio, 1));
  const sourceRows = Object.freeze([...options.rows]);
  const sourceIndexByKey = validateKeys(sourceRows, options.rowKey);
  const markDescriptors = options.descriptors.filter(
    (descriptor) =>
      MARK_KINDS.has(descriptor.kind) &&
      !(descriptor.props as Readonly<Record<string, unknown>>).hidden,
  );
  const sourceIndexByRow = new Map<Row, number>();
  if (markDescriptors.some(requiresSourceRowLookup)) {
    for (let index = 0; index < sourceRows.length; index += 1) {
      if (!sourceIndexByRow.has(sourceRows[index]!))
        sourceIndexByRow.set(sourceRows[index]!, index);
    }
  }
  const cartesian = markDescriptors.some((descriptor) => descriptor.kind !== "Arc");
  const omittedKeys = new Set<PlotKey>();
  const invalidLogKeys = new Set<PlotKey>();
  const preparedMarks = markDescriptors.map((descriptor, ordinal) =>
    prepareMark(
      descriptor as PlotDescriptor<Record<string, unknown>>,
      ordinal,
      sourceRows,
      options.rowKey,
      sourceIndexByKey,
      sourceIndexByRow,
      omittedKeys,
    ),
  );
  // A point on a line and an area under it represent the same measure.
  // Color them consistently without changing mark identity or render order.
  for (const [index, mark] of preparedMarks.entries()) {
    if (!["Line", "Point", "Area"].includes(mark.kind)) continue;
    const sibling = preparedMarks.find(
      (other) =>
        ["Line", "Point", "Area"].includes(other.kind) &&
        ["data", "x", "y", "xScale", "yScale", "transform"].every(
          (key) => other.props[key] === mark.props[key],
        ),
    );
    if (sibling && sibling !== mark)
      preparedMarks[index] = { ...mark, colorIndex: sibling.ordinal };
  }
  const scaleUses = collectScaleUses(preparedMarks);
  const insets = markInsets(preparedMarks);
  const measure = options.measureText ?? estimateText;
  const axes: SceneAxis[] = [];
  const specs = resolveAxisSpecs(options.descriptors, scaleUses, cartesian);
  const margins = cartesian
    ? resolvePlotMargins(options.descriptors)
    : { top: 12, bottom: 12, left: 12, right: 12 };
  const area = {
    x: 0,
    y: margins.top,
    width,
    height: Math.max(1, height - margins.top - margins.bottom),
  };
  // Vertical scales depend only on height. Measure their labels before
  // allocating the horizontal ranges, so formatters only run once per tick.
  const explicit = scaleSpecs(options.descriptors);
  const scales = resolveScales(explicit, scaleUses, area, options.view, insets, "vertical");
  for (const spec of specs) {
    if (spec.horizontal) continue;
    const axis = resolveAxis(spec, scales, scaleUses, width, measure, options.locale);
    axes[spec.index] = axis;
    const side = axis.orientation === "left" ? "left" : "right";
    for (const tick of axis.ticks) {
      margins[side] = Math.max(
        margins[side],
        Math.ceil(measure(tick.label)) + (axis.label ? 32 : 12),
      );
    }
  }
  const plotArea = Object.freeze({
    ...area,
    x: margins.left,
    width: Math.max(1, width - margins.left - margins.right),
  });
  Object.assign(
    scales,
    resolveScales(explicit, scaleUses, plotArea, options.view, insets, "horizontal"),
  );
  for (const spec of specs) {
    if (spec.horizontal)
      axes[spec.index] = resolveAxis(spec, scales, scaleUses, width, measure, options.locale);
  }
  collectInvalidLogSourceKeys(preparedMarks, scales, invalidLogKeys);
  const grids = resolveGrids(options.descriptors, scales, scaleUses, axes, plotArea);
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  const visibleKeys = new Set<PlotKey>();
  const brushRows: SceneBrushRows[] = [];
  const brushable = options.descriptors.some((descriptor) => descriptor.kind === "Brush");
  const directExportMark =
    preparedMarks.length === 1 && preparedMarks[0]!.directSourceIdentity ? preparedMarks[0]! : null;
  const exportRowsByKey = directExportMark
    ? null
    : new Map<
        PlotKey,
        {
          row: Row;
          key: PlotKey;
          sourceIndex: number;
          sourceKeys: Set<PlotKey>;
          values: Record<string, unknown>;
        }
      >();
  let order = 0;
  const legendSymbols = new Map<string, Map<string, LegendSymbol>>();

  // Auto labels need the complete geometry, including any fixed annotations.
  // Keep original ordinals for channel identity, hit testing and interaction.
  const automatic = (mark: (typeof preparedMarks)[number]) =>
    mark.kind === "Text" && mark.props.placement === "auto";
  const layers = preparedMarks.some(automatic)
    ? [...preparedMarks.filter((mark) => !automatic(mark)), ...preparedMarks.filter(automatic)]
    : preparedMarks;
  let placeLabel: PlaceLabel | undefined;
  for (const prepared of layers) {
    if (automatic(prepared)) placeLabel ??= createLabelLayout(plotArea, hits, preparedMarks);
    const rendered = compileMark(prepared, scales, plotArea, order, measure, placeLabel, brushable);
    for (const rows of rendered.brushRows ?? []) brushRows.push(rows);
    if (prepared.kind === "Line" || prepared.kind === "Point") {
      const name = String(prepared.props.colorScale ?? "color");
      const symbols = legendSymbols.get(name) ?? new Map<string, LegendSymbol>();
      legendSymbols.set(name, symbols);
      for (const mark of rendered.marks) {
        if (!mark.series) continue;
        const symbol = symbols.get(mark.series) ?? {};
        if (mark.kind === "line" && !symbol.dash) symbol.dash = mark.dash;
        if (mark.kind === "point" && !symbol.shape) symbol.shape = mark.shape;
        symbols.set(mark.series, symbol);
      }
    }
    order += rendered.marks.length + rendered.hits.length;
    for (const mark of rendered.marks) marks.push(mark);
    for (const hit of rendered.hits) hits.push(hit);
    if (rendered.visibleKeys) {
      for (const key of rendered.visibleKeys) visibleKeys.add(key);
    } else {
      for (const hit of rendered.hits) visibleKeys.add(hit.key);
    }
  }

  // Descriptor order determines row order and channel precedence in the data
  // table and exports, even when an annotation must be drawn last.
  if (exportRowsByKey) {
    for (const prepared of preparedMarks) {
      for (const datum of prepared.data) {
        const existing = exportRowsByKey.get(datum.key);
        if (existing) {
          for (const [name, value] of Object.entries(datum.values)) {
            // A mark without this channel must not erase another mark's value.
            if (value !== undefined || !(name in existing.values)) existing.values[name] = value;
          }
          for (const key of datum.sourceKeys) existing.sourceKeys.add(key);
        } else {
          exportRowsByKey.set(datum.key, {
            row: datum.row,
            key: datum.key,
            sourceIndex: datum.sourceIndex,
            sourceKeys: new Set(datum.sourceKeys),
            values: { ...datum.values },
          });
        }
      }
    }
  }

  const exportRows: readonly SceneExportRow<Row>[] = Object.freeze(
    directExportMark
      ? directExportMark.data.map((datum) => {
          datum.visible = visibleKeys.has(datum.key);
          return Object.freeze(datum) as SceneExportRow<Row>;
        })
      : [...exportRowsByKey!.values()].map((record) =>
          Object.freeze({
            ...record,
            sourceKeys: Object.freeze([...record.sourceKeys]),
            visible: visibleKeys.has(record.key),
            values: Object.freeze(record.values),
          }),
        ),
  );
  const exportRowsAreSourceRows =
    directExportMark?.directSourceIdentity === true && exportRows.length === sourceRows.length;
  const sourceRowRecords = exportRowsAreSourceRows
    ? exportRows
    : buildSourceRowRecords(sourceRows, options.rowKey, exportRows);

  const legends = resolveLegends(
    options.descriptors,
    scales,
    scaleUses,
    legendSymbols,
    options.locale,
  );
  const interactions = resolveInteractions(options.descriptors, marks.length > 0);
  const scaleDiagnostics = Object.values(scales)
    .filter((scale) => scale.omittedValueCount > 0)
    .map<SceneDiagnostic>((scale) =>
      Object.freeze({
        code: scale.type === "log" ? "invalid-log" : "missing-channel",
        message: `${scale.omittedValueCount} value(s) were omitted from ${scale.name}.`,
        count: scale.omittedValueCount,
      }),
    );
  const diagnostics: SceneDiagnostic[] = [...scaleDiagnostics];
  if (omittedKeys.size > 0) {
    diagnostics.unshift(
      Object.freeze({
        code: "missing-channel",
        message: `${omittedKeys.size} row(s) had missing or non-finite required channels.`,
        count: omittedKeys.size,
      }),
    );
  }
  const omittedSourceKeys = new Set([...omittedKeys, ...invalidLogKeys]);
  const omittedRowCount = Math.min(sourceRows.length, omittedSourceKeys.size);
  const summaryContext: PlotSummaryContext<Row> = Object.freeze({
    rows: sourceRows,
    sourceRowCount: sourceRows.length,
    transformedRowCount: exportRows.length,
    omittedRowCount,
    visibleRowCount: visibleKeys.size,
  });
  const summary =
    typeof options.summary === "function"
      ? options.summary(summaryContext)
      : (options.summary ?? defaultSummary(options.label, summaryContext));

  const readout = options.meter
    ? meterLabel(options.meter, preparedMarks, plotArea, measure, options.locale)
    : undefined;
  return Object.freeze({
    ...(readout && { meterLabel: readout }),
    width,
    height,
    pixelRatio,
    plotArea,
    scales: Object.freeze(scales),
    axes: Object.freeze(axes),
    grids: Object.freeze(grids),
    marks: Object.freeze(marks),
    hits: Object.freeze(hits),
    ...(brushRows.length > 0 && { brushRows: Object.freeze(brushRows) }),
    legends: Object.freeze(legends),
    interactions,
    sourceRows,
    sourceRowRecords,
    transformedRows: exportRows,
    omittedRowCount,
    visibleRowCount: visibleKeys.size,
    diagnostics: Object.freeze(diagnostics),
    summary,
    empty: marks.length === 0 && !readout,
  });
}

function validateKeys<Row>(
  rows: readonly Row[],
  rowKey: PlotRowKey<Row>,
): ReadonlyMap<PlotKey, number> {
  const result = new Map<PlotKey, number>();
  for (let index = 0; index < rows.length; index += 1) {
    const key = readRowKey(rows[index]!, index, rowKey);
    if (result.has(key)) throw new Error(`Duplicate plot row key ${String(key)}.`);
    result.set(key, index);
  }
  return result;
}

function resolvePlotMargins(descriptors: readonly PlotDescriptor[]) {
  const axes = descriptors
    .filter((descriptor) => descriptor.kind === "Axis")
    .map((descriptor) => descriptor.props as AxisProps);
  const topAxis = axes.find((axis) => axis.orient === "top");
  const top = topAxis ? (topAxis.label ? 44 : 28) : 18;
  const right = axes.some((axis) => axis.orient === "right" && axis.label != null) ? 56 : 20;
  const bottom = axes.some((axis) => axis.label && (axis.orient === "bottom" || !axis.orient))
    ? 44
    : 30;
  return { top, right, bottom, left: 56 };
}

function requiresSourceRowLookup(descriptor: PlotDescriptor): boolean {
  const props = descriptor.props as Readonly<Record<string, unknown>>;
  // Filters, sorts and aggregates now carry the original observation index.
  return props.data != null || (descriptor.kind === "Rect" && props.transform != null);
}

function buildSourceRowRecords<Row>(
  sourceRows: readonly Row[],
  rowKey: PlotRowKey<Row>,
  exportRows: readonly SceneExportRow<Row>[],
) {
  const visibleSourceKeys = new Set<PlotKey>();
  for (const record of exportRows) {
    if (!record.visible) continue;
    for (const key of record.sourceKeys) visibleSourceKeys.add(key);
  }
  return Object.freeze(
    sourceRows.map((row, sourceIndex) => {
      const key = readRowKey(row, sourceIndex, rowKey);
      return Object.freeze({
        row,
        key,
        sourceIndex,
        visible: visibleSourceKeys.has(key),
      });
    }),
  );
}

function defaultSummary<Row>(label: string, context: PlotSummaryContext<Row>): string {
  const omitted =
    context.omittedRowCount > 0
      ? ` ${context.omittedRowCount} row${context.omittedRowCount === 1 ? " was" : "s were"} omitted because required values were missing or invalid.`
      : "";
  return `${label} contains ${context.visibleRowCount} visible data point${context.visibleRowCount === 1 ? "" : "s"} from ${context.sourceRowCount} source row${context.sourceRowCount === 1 ? "" : "s"}.${omitted}`;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
