import type {
  PlotInteractionOrigin,
  PlotInteractionTarget,
  PlotKey,
  PlotRowKey,
  PlotSelection,
} from "../model";
import type { HitRegion } from "../scene-model";
import { paintBase, paintOverlay } from "../controller";
import { hideTooltip, updateTooltip } from "./tooltip";
import type { ControllerState } from "./state";

export function setSelection<Row>(state: ControllerState<Row>, keys: Set<PlotKey>): void {
  const selection: PlotSelection = Object.freeze({ keys: Object.freeze([...keys]) });
  state.config.props.onSelectionChange?.(selection);
  if (state.config.props.selection === undefined) state.internalSelection = keys;
  paintBase(state);
  paintOverlay(state);
}

export function selectionKeys<Row>(state: ControllerState<Row>): ReadonlySet<PlotKey> {
  return state.config.props.selection
    ? new Set(state.config.props.selection.keys)
    : state.internalSelection;
}

export function retainSelection<Row>(state: ControllerState<Row>): void {
  const existing = new Set(
    state.config.sourceRows.map((row, index) => readKeySafe(row, index, state.config.props.rowKey)),
  );
  const controlled = state.config.props.selection?.keys;
  if (controlled) state.internalSelection = new Set(controlled.filter((key) => existing.has(key)));
  else
    state.internalSelection = new Set(
      [...state.internalSelection].filter((key) => existing.has(key)),
    );
}

export function readKeySafe<Row>(row: Row, index: number, rowKey: PlotRowKey<Row>): PlotKey {
  const value =
    typeof rowKey === "function" ? rowKey(row, index) : (row as Record<string, unknown>)[rowKey];
  return typeof value === "string" || typeof value === "number" ? value : index;
}

export function clearInspection<Row>(state: ControllerState<Row>): void {
  state.pendingInspectionPoint = null;
  state.focusIndex = -1;
  state.hoverCohort = [];
  state.host.dataset.cursor = "default";
  hideTooltip(state);
}

export function inspectHits<Row>(
  state: ControllerState<Row>,
  cohort: readonly HitRegion<Row>[],
): void {
  state.pendingInspectionPoint = null;
  const primary = cohort[0];
  if (!primary) {
    clearInspection(state);
    return;
  }
  const previous = state.hoverCohort;
  state.hoverCohort = cohort;
  if (previous.length === cohort.length && previous.every((hit, index) => hit === cohort[index]))
    return;
  const center = hitCenter(primary);
  updateTooltip(state, center.x, center.y);
}

export function announceFocusedHit<Row>(
  state: ControllerState<Row>,
  hit: HitRegion<Row> | null,
): void {
  state.host.dataset.cursor = "default";
  if (!hit) return clearInspection(state);
  const center = hitCenter(hit);
  inspectHits(state, inspectionHits(state, center.x, center.y, hit));
}

export function inspectionHits<Row>(
  state: ControllerState<Row>,
  x: number,
  y: number,
  focused?: HitRegion<Row>,
): readonly HitRegion<Row>[] {
  const direct = focused ?? queryVisibleHit(state, x, y);
  const mode = state.scene.interactions.tooltipMode;
  if (mode === "mark" || (direct && !isSharedXMark(direct, mode))) return direct ? [direct] : [];
  const area = state.scene.plotArea;
  if (!focused && (x < area.x || x > area.x + area.width || y < area.y || y > area.y + area.height))
    return [];
  // Select one actual column. A midpoint tie must never combine two different timestamps.
  let primary = focused;
  let bestDx = Number.POSITIVE_INFINITY;
  let bestDy = Number.POSITIVE_INFINITY;
  const regions = state.hitIndex.regions;
  if (!focused) {
    for (const hit of regions) {
      if (!isSharedXMark(hit, mode) || (hit.series && state.hiddenSeries.has(hit.series))) continue;
      const center = hitCenter(hit);
      const dx = Math.abs(center.x - x);
      const dy = Math.abs(center.y - y);
      if (dx < bestDx || (dx === bestDx && dy < bestDy)) {
        primary = hit;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }
  if (!primary) return [];
  const column = hitCenter(primary).x;
  const cohort = [primary];
  for (const hit of regions) {
    if (
      hit === primary ||
      !isSharedXMark(hit, mode) ||
      (hit.series && state.hiddenSeries.has(hit.series))
    )
      continue;
    if (Math.abs(hitCenter(hit).x - column) < 1e-6 && sameX(primary, hit)) cohort.push(hit);
  }
  return cohort;
}

function sameX<Row>(a: HitRegion<Row>, b: HitRegion<Row>): boolean {
  const equal = (left: unknown, right: unknown) =>
    left instanceof Date && right instanceof Date
      ? left.getTime() === right.getTime()
      : left === right;
  return (
    equal(a.channels.x, b.channels.x) &&
    equal(a.channels.x0, b.channels.x0) &&
    equal(a.channels.x1, b.channels.x1)
  );
}

function isSharedXMark<Row>(hit: HitRegion<Row>, mode: "auto" | "x" | "mark"): boolean {
  if (mode === "x") return hit.mark !== "arc" && hit.mark !== "rect";
  return hit.mark === "line" || hit.mark === "area" || hit.mark === "bar" || hit.mark === "point";
}

export function queryVisibleHit<Row>(
  state: ControllerState<Row>,
  x: number,
  y: number,
): HitRegion<Row> | null {
  return (
    state.hitIndex
      .queryAll(x, y)
      .find((hit) => !hit.series || !state.hiddenSeries.has(hit.series)) ?? null
  );
}

export function filteredHits<Row>(state: ControllerState<Row>): readonly HitRegion<Row>[] {
  const unique = new Map<string, HitRegion<Row>>();
  for (const hit of state.scene.hits) {
    if (hit.series && state.hiddenSeries.has(hit.series)) continue;
    const identity = `${hit.markId ?? hit.id.replace(/-hit(?:-\d+)?$/, "")}:${String(hit.key)}`;
    if (!unique.has(identity)) unique.set(identity, hit);
  }
  return Object.freeze([...unique.values()]);
}

export function hitCenter<Row>(hit: HitRegion<Row>): { x: number; y: number } {
  const shape = hit.shape;
  if (shape.kind === "rect") return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  if (shape.kind === "circle") return { x: shape.x, y: shape.y };
  if (shape.kind === "line") return { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
  if (shape.kind === "polyline" || shape.kind === "polygon") {
    // lineHitShape and areaHitShape place the datum between its neighboring midpoints.
    const point = shape.points[1] ?? shape.points[0];
    return point ? { x: point.x, y: point.y } : { x: 0, y: 0 };
  }
  if (shape.kind === "text") return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  const angle = (shape.startAngle + shape.endAngle) / 2;
  const radius = (shape.innerRadius + shape.outerRadius) / 2;
  return { x: shape.cx + Math.cos(angle) * radius, y: shape.cy + Math.sin(angle) * radius };
}

export function sourceKeysForHit<Row>(
  state: ControllerState<Row>,
  hit: HitRegion<Row>,
): readonly PlotKey[] {
  if (hit.sourceKeys && hit.sourceKeys.length > 0) return hit.sourceKeys;
  return (
    state.scene.transformedRows.find((candidate) => candidate.key === hit.key)?.sourceKeys ?? [
      hit.key,
    ]
  );
}

export function toggleFocusedSelection<Row>(
  state: ControllerState<Row>,
  hit: HitRegion<Row>,
): void {
  const keys = new Set(selectionKeys(state));
  const sourceKeys = sourceKeysForHit(state, hit);
  const selected = sourceKeys.every((key) => keys.has(key));
  for (const key of sourceKeys) {
    if (selected) keys.delete(key);
    else keys.add(key);
  }
  setSelection(state, keys);
}

export function activateHit<Row>(
  state: ControllerState<Row>,
  hit: HitRegion<Row>,
  origin: PlotInteractionOrigin,
): void {
  const sourceKeys = sourceKeysForHit(state, hit);
  const select = state.scene.interactions.select;
  if (select) {
    const keys = select.mode === "toggle" ? new Set(selectionKeys(state)) : new Set<PlotKey>();
    const allSelected = sourceKeys.every((key) => keys.has(key));
    for (const key of sourceKeys) {
      if (select.mode === "toggle" && allSelected) keys.delete(key);
      else keys.add(key);
    }
    setSelection(state, keys);
  }
  const target: PlotInteractionTarget<Row> = Object.freeze({
    row: hit.row,
    key: hit.key,
    sourceKeys,
    markKind: hit.mark,
    markId: hit.markId ?? hit.id.replace(/-hit(?:-\d+)?$/, ""),
    series: hit.series,
    channels: hit.channels,
    origin,
  });
  state.config.props.onActivate?.(hit.row, hit.key, target);
}
