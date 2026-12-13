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
) {
  const xScale = scales[String(mark.props.xScale ?? "x")];
  const yScale = scales[String(mark.props.yScale ?? "y")];
  if (!xScale || !yScale) return emptyCompiled<Row>();
  const marks: SceneMark<Row>[] = [];
  const hits: HitRegion<Row>[] = [];
  for (const datum of mark.data) {
    const x = mapped(xScale, datum.x, true);
    const y = mapped(yScale, datum.y, true);
    if (x == null || y == null || !pointInPlot(x, y, plotArea)) continue;
    const align = toTextAlign(mark.props.align);
    const baseline = toTextBaseline(mark.props.baseline);
    const font = typeof mark.props.font === "string" ? mark.props.font : null;
    const widthOf = (label: string) => measure(label, font);
    const text = fitLabel(String(datum.textValue ?? ""), plotArea.width - 2, widthOf);
    if (!text) continue;
    const bounds = textHitBounds(x, widthOf(text), align, y, baseline);
    // Keep the annotation and its hit region inside the same clipping window.
    const left = Math.max(
      plotArea.x + 1,
      Math.min(bounds.x, plotArea.x + plotArea.width - bounds.width - 1),
    );
    const top = Math.max(
      plotArea.y,
      Math.min(bounds.y, plotArea.y + plotArea.height - bounds.height),
    );
    const sceneMark = Object.freeze({
      ...markBase(mark, datum, "text", marks.length, scales),
      kind: "text" as const,
      x: x + left - bounds.x,
      y: y + top - bounds.y,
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
          ...bounds,
          x: left,
          y: top,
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
  y = 0,
  baseline: CanvasTextBaseline = "alphabetic",
): { x: number; y: number; width: number; height: number } {
  const left =
    align === "center" ? x - width / 2 : align === "right" || align === "end" ? x - width : x;
  const top =
    baseline === "top" || baseline === "hanging"
      ? y
      : baseline === "middle"
        ? y - 8
        : baseline === "bottom"
          ? y - 16
          : y - 13;
  return { x: left, y: top, width, height: 16 };
}
