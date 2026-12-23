import type { ResolvedScale } from "../../scales";
import type { HitRegion, SceneMark } from "../../scene-model";
import {
  boundMeterValue,
  channelSeries,
  emptyCompiled,
  finiteOr,
  intersectsPlot,
  mapped,
  markBase,
  omittedFromLogStack,
  rectHit,
  scaleBaseline,
  type PreparedMark,
} from "../shared";

export const BAR_EDGE_INSET = 30;

export function compileBars<Row>(
  mark: PreparedMark<Row>,
  scales: Readonly<Record<string, ResolvedScale>>,
  plotArea: { x: number; y: number; width: number; height: number },
  startOrder: number,
) {
  const horizontal = mark.props.orientation === "horizontal";
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  const category = horizontal ? yScale : xScale;
  const value = horizontal ? xScale : yScale;
  const slots = new Map<string, number>();
  if (mark.props.group != null) {
    const groups = new Set<string>();
    for (const { series } of mark.data) {
      if (series != null) groups.add(series);
    }
    // Other layers can add unrelated values to a shared color scale. Only an
    // explicit domain reserves positions for groups absent from this layer.
    const color = scales[String(mark.props.colorScale ?? "color")];
    if (
      color?.type === "ordinal-color" &&
      (mark.props.fill === mark.props.group || mark.props.stroke === mark.props.group)
    ) {
      for (const value of color.domain) {
        const series = channelSeries(value);
        if (series != null && (color.explicitOrdinalDomain || groups.has(series)))
          slots.set(series, slots.size);
      }
    }
    for (const series of groups) {
      if (!slots.has(series)) slots.set(series, slots.size);
    }
  }
  const count = Math.max(1, slots.size);
  const inset = Math.max(0, finiteOr(mark.props.inset, horizontal && count === 1 ? 0 : 1));
  const thickness =
    category.type === "band"
      ? category.bandwidth!
      : mark.data[0]?.bin0 != null
        ? 0
        : barThickness(mark, category, horizontal ? plotArea.height : plotArea.width);
  for (const datum of mark.data) {
    const start = mapped(category, datum.bin0 ?? datum.x, true);
    const end = datum.bin1 == null ? null : mapped(category, datum.bin1, true);
    if (omittedFromLogStack(value, datum)) continue;
    const to = boundMeterValue(datum.stack1 ?? datum.y, mark.props);
    const from = scaleBaseline(value, boundMeterValue(datum.stack0 ?? 0, mark.props), to);
    const value0 = mapped(value, from);
    const value1 = mapped(value, to);
    if (start == null || (datum.bin1 != null && end == null) || value0 == null || value1 == null)
      continue;
    const midpoint = end == null ? start : (start + end) / 2;
    const span = (end == null ? thickness : Math.abs(end - start)) / count;
    const slot = datum.series == null ? 0 : (slots.get(datum.series) ?? 0);
    const center = midpoint + (slot - (count - 1) / 2) * span;
    const size = Math.min(span, Math.max(1, span - 2 * inset));
    const x = horizontal ? Math.min(value0, value1) : center - size / 2;
    const y = horizontal ? center - size / 2 : Math.min(value0, value1);
    const width = horizontal ? Math.abs(value1 - value0) : size;
    const height = horizontal ? size : Math.abs(value1 - value0);
    if (!intersectsPlot(x, y, width, height, plotArea)) continue;
    const base = markBase(mark, datum, "bar", marks.length, scales);
    const sceneMark = Object.freeze({
      ...base,
      kind: "bar" as const,
      x,
      y,
      width,
      height,
      radius: Math.max(0, finiteOr(mark.props.radius, 2)),
    });
    marks.push(sceneMark);
    hits.push(rectHit(sceneMark, datum, mark.ordinal, startOrder + hits.length));
  }
  return { marks, hits };
}

function barThickness<Row>(mark: PreparedMark<Row>, scale: ResolvedScale, span: number): number {
  const positions: number[] = [];
  for (const datum of mark.data) {
    const position = mapped(scale, datum.x);
    if (position != null) positions.push(position);
  }
  positions.sort((a, b) => a - b);
  let minimum = Infinity;
  for (let index = 1; index < positions.length; index++) {
    const distance = positions[index]! - positions[index - 1]!;
    if (distance > 0) minimum = Math.min(minimum, distance);
  }
  return Math.min(2 * BAR_EDGE_INSET, span * 0.4, minimum * 0.7);
}
