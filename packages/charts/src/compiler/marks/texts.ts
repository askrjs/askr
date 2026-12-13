import type { PlaceLabel } from "../label-layout";
import { fitLabel, type MeasureText } from "../ticks";
import type { ResolvedScale } from "../../scales";
import type { HitRegion, SceneMark } from "../../scene-model";
import {
  emptyCompiled,
  hitTitle,
  mapped,
  markBase,
  pointInPlot,
  toTextAlign,
  toTextBaseline,
  type PreparedMark,
} from "../shared";

export function compileTexts<Row>(
  mark: PreparedMark<Row>,
  scales: Readonly<Record<string, ResolvedScale>>,
  plotArea: { x: number; y: number; width: number; height: number },
  startOrder: number,
  measure: MeasureText,
  placeLabel?: PlaceLabel,
) {
  const { placement } = mark.props;
  if (placement != null && placement !== "auto" && placement !== "fixed")
    throw new TypeError("Text placement must be fixed or auto.");
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  const align = placeLabel ? "center" : toTextAlign(mark.props.align);
  const baseline = placeLabel ? "middle" : toTextBaseline(mark.props.baseline);
  const font = typeof mark.props.font === "string" ? mark.props.font : null;
  const size = Number(font?.match(/([\d.]+)px/)?.[1]) || 12;
  const height = Math.ceil(size * 1.3);
  const widthOf = (label: string) => measure(label, font);
  for (const datum of mark.data) {
    const x = mapped(xScale, datum.x, true);
    const y = mapped(yScale, datum.y, true);
    if (x == null || y == null || !pointInPlot(x, y, plotArea)) continue;
    const label = String(datum.textValue ?? "");
    const text = placeLabel ? label : fitLabel(label, plotArea.width - 2, widthOf);
    if (!text) continue;
    const bounds = textHitBounds(x, widthOf(text), align, y, baseline, height);
    const box = placeLabel
      ? placeLabel(x, y, bounds.width, height)
      : {
          ...bounds,
          x: Math.max(
            plotArea.x + 1,
            Math.min(bounds.x, plotArea.x + plotArea.width - bounds.width - 1),
          ),
          y: Math.max(plotArea.y, Math.min(bounds.y, plotArea.y + plotArea.height - height)),
        };
    if (!box) continue;
    const sceneMark = Object.freeze({
      ...markBase(mark, datum, "text", marks.length, scales),
      kind: "text" as const,
      x: x + box.x - bounds.x,
      y: y + box.y - bounds.y,
      text,
      align,
      baseline,
      font,
    });
    marks.push(sceneMark);
    hits.push(
      Object.freeze({
        id: `${sceneMark.id}-hit`,
        shape: Object.freeze({
          kind: "text",
          ...box,
        }),
        row: datum.row,
        sourceIndex: datum.sourceIndex,
        key: datum.key,
        mark: "text",
        markOrdinal: mark.ordinal,
        title: hitTitle(datum),
        channels: datum.values,
        series: datum.series,
        order: startOrder + hits.length,
      }),
    );
  }
  return { marks, hits };
}

function textHitBounds(
  x: number,
  width: number,
  align: CanvasTextAlign,
  y: number,
  baseline: CanvasTextBaseline,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const left =
    align === "center" ? x - width / 2 : align === "right" || align === "end" ? x - width : x;
  const top =
    baseline === "top" || baseline === "hanging"
      ? y
      : baseline === "middle"
        ? y - height / 2
        : baseline === "bottom"
          ? y - height
          : y - height * 0.8;
  return { x: left, y: top, width, height };
}
