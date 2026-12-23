import type {
  PlotInteractionOrigin,
  PlotInteractionTarget,
  PlotKey,
  PlotRowKey,
  PlotSelection,
} from "../model";
import type { HitRegion, PlotScene, SceneBrushRows } from "../scene-model";
import { pointInPlot } from "../compiler/shared";
import { paintBase, paintOverlay } from "../controller";
import { hideTooltip, updateTooltip } from "./tooltip";
import { inspectionCache, type ControllerState, type InspectionState } from "./state";

export function setSelection<Row>(state: ControllerState<Row>, keys: Set<PlotKey>): void {
  const selection: PlotSelection = Object.freeze({ keys: Object.freeze([...keys]) });
  state.config.props.onSelectionChange?.(selection);
  if (state.config.props.selection === undefined) state.internalSelection = keys;
  paintBase(state);
  paintOverlay(state);
}

/**
 * The source keys inside the brushed rectangle: of every mark's hit region, and
 * of every row of the layers that list their rows for the brush.
 */
export function brushedKeys<Row>(
  state: ControllerState<Row>,
  bounds: { x0: number; y0: number; x1: number; y1: number },
): Set<PlotKey> {
  const keys = new Set<PlotKey>();
  const add = (key: PlotKey) => {
    for (const sourceKey of recordSourceKeys(state.scene, key)) keys.add(sourceKey);
  };
  const visible = (series: string | null) => !series || !state.hiddenSeries.has(series);
  const layers = state.scene.brushRows ?? [];
  const merged = new Set(layers.map((layer) => layer.markOrdinal));
  const rect = {
    x0: Math.min(bounds.x0, bounds.x1),
    y0: Math.min(bounds.y0, bounds.y1),
    x1: Math.max(bounds.x0, bounds.x1),
    y1: Math.max(bounds.y0, bounds.y1),
  };
  const { scaleX, scaleY, translateX, translateY } = state.hitTransform ?? {
    scaleX: 1,
    scaleY: 1,
    translateX: 0,
    translateY: 0,
  };
  const zoom = Math.max(Math.abs(scaleX), Math.abs(scaleY));
  let next = 0;
  // Keys keep the order of the marks, whichever way a layer's rows are found.
  const addLayersBefore = (order: number) => {
    for (; next < layers.length && layers[next]!.order < order; next += 1) {
      const layer = layers[next]!;
      const radius = layer.radius * zoom;
      for (let index = 0; index < layer.keys.length; index += 1) {
        if (!visible(layer.series[layer.seriesIndex?.[index] ?? 0]!)) continue;
        // A row is a circle around its point or, on an area, around its column.
        const x = layer.x[index]! * scaleX + translateX;
        const y = layer.y[index]! * scaleY + translateY;
        const base = layer.base ? layer.base[index]! * scaleY + translateY : y;
        const dx = Math.max(rect.x0 - x, 0, x - rect.x1);
        const dy = Math.max(rect.y0 - Math.max(y, base), 0, Math.min(y, base) - rect.y1);
        if (dx * dx + dy * dy <= radius * radius) add(layer.keys[index]!);
      }
    }
  };
  for (const hit of state.hitIndex.queryRect(bounds.x0, bounds.y0, bounds.x1, bounds.y1)) {
    if (merged.has(hit.markOrdinal!) || !visible(hit.series)) continue;
    addLayersBefore(hit.order);
    add(hit.key);
  }
  addLayersBefore(Infinity);
  return keys;
}

export function selectionKeys<Row>(state: ControllerState<Row>): ReadonlySet<PlotKey> {
  return state.config.props.selection
    ? new Set(state.config.props.selection.keys)
    : state.internalSelection;
}

const thinnedSelections = new WeakMap<
  readonly SceneBrushRows[],
  { selection: object; marks: ReadonlySet<string> }
>();

/**
 * The thinned lines and areas of a scene that have a selected row. The rows are
 * only searched again when the scene or the selection changes, not on each frame.
 */
export function selectedThinnedMarks<Row>(
  state: ControllerState<Row>,
  scene: PlotScene<Row>,
): ReadonlySet<string> | undefined {
  const layers = scene.brushRows;
  if (!layers) return undefined;
  const selection = state.config.props.selection?.keys ?? state.internalSelection;
  const cached = thinnedSelections.get(layers);
  if (cached?.selection === selection) return cached.marks;
  const selected = selectionKeys(state);
  const marks = new Set<string>();
  if (selected.size > 0) {
    for (const layer of layers) {
      for (const { markId, start, end } of layer.thinned ?? []) {
        for (let index = start; index < end; index += 1) {
          const key = layer.keys[index]!;
          if (
            selected.has(key) ||
            recordSourceKeys(scene, key).some((source) => selected.has(source))
          ) {
            marks.add(markId);
            break;
          }
        }
      }
    }
  }
  thinnedSelections.set(layers, { selection, marks });
  return marks;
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
  state: InspectionState<Row>,
  x: number,
  y: number,
  focused?: HitRegion<Row>,
): readonly HitRegion<Row>[] {
  const direct = focused ?? queryVisibleHit(state, x, y);
  const mode = state.scene.interactions.tooltipMode;
  if (mode === "mark") return direct ? [direct] : [];
  const regions = state.hitIndex.regions;
  const cache = inspectionCache(state, regions);
  const layer = (hit: HitRegion<Row>) => cache.layers[hit.markOrdinal ?? 0]?.props;
  const xScale = (hit: HitRegion<Row>) => String(layer(hit)?.xScale ?? "x");
  const shared = (hit: HitRegion<Row>) =>
    isSharedXMark(hit, mode) &&
    layer(hit)?.orientation !== "horizontal" &&
    // Displaced labels can be inspected directly, but their centers are not data columns.
    !(hit.mark === "text" && layer(hit)?.placement === "auto");
  if (direct && !shared(direct)) return [direct];
  const area = state.scene.plotArea;
  if (!focused && (x < area.x || x > area.x + area.width || y < area.y || y > area.y + area.height))
    return [];

  // Index only visible anchors, once for each presented geometry and legend selection.
  if (!cache.columns) {
    const columns = [];
    // Grouped bars share a category or bin while occupying distinct pixel columns.
    for (const { kind, props } of cache.layers) {
      if (kind !== "Bar" || props.group == null || props.orientation === "horizontal") continue;
      (cache.grouped ??= new Map()).set(String(props.xScale ?? "x"), new Map());
    }
    for (const hit of regions) {
      if (!shared(hit) || (hit.series && state.hiddenSeries.has(hit.series))) continue;
      columns.push({ ...hitCenter(hit), hit });
      const groups = cache.grouped?.get(xScale(hit));
      if (groups) {
        const key = categoryKey(hit);
        const group = groups.get(key);
        if (group) group.push(hit);
        else groups.set(key, [hit]);
      }
    }
    cache.columns = columns.sort((a, b) => a.x - b.x);
  }
  const columns = cache.columns;
  const lowerBound = (target: number) => {
    let low = 0,
      high = columns.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (columns[middle]!.x < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  // Only the two columns bordering the pointer can be nearest. At the midpoint
  // prefer the closest y and keep the winning column's other series separate.
  let primary =
    focused ?? (direct?.mark === "bar" && layer(direct)?.group != null ? direct : undefined);
  if (!primary) {
    const next = lowerBound(x);
    const left = columns[next - 1]?.x ?? -Infinity;
    const right = columns[next]?.x ?? Infinity;
    const distance = Math.min(x - left, right - x);
    let bestY = Infinity;
    for (let i = lowerBound(x - distance - 1e-6); i < columns.length; i++) {
      const entry = columns[i]!;
      if (entry.x > x + distance + 1e-6) break;
      const dy = Math.abs(entry.y - y);
      if (dy < bestY || (dy === bestY && entry.hit === direct)) {
        primary = entry.hit;
        bestY = dy;
      }
    }
  }
  if (!primary) return [];
  const scale = xScale(primary);
  const group = cache.grouped?.get(scale)?.get(categoryKey(primary));
  if (group) return [primary, ...group.filter((hit) => hit !== primary && sameX(primary, hit))];
  const column = hitCenter(primary).x;
  const cohort = [primary];
  for (let i = lowerBound(column - 1e-6); i < columns.length; i++) {
    const entry = columns[i]!;
    if (entry.x > column + 1e-6) break;
    const hit = entry.hit;
    if (hit !== primary && xScale(hit) === scale && sameX(primary, hit)) cohort.push(hit);
  }
  return cohort;
}

function categoryKey<Row>(hit: HitRegion<Row>): unknown {
  const value = hit.channels.x ?? hit.channels.x0;
  return value instanceof Date ? value.getTime() : value;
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
  state: InspectionState<Row>,
  x: number,
  y: number,
): HitRegion<Row> | null {
  if (!pointInPlot(x, y, state.scene.plotArea)) return null;
  return (
    state.hitIndex
      .queryAll(x, y)
      .find((hit) => !hit.series || !state.hiddenSeries.has(hit.series)) ?? null
  );
}

export function filteredHits<Row>(state: InspectionState<Row>): readonly HitRegion<Row>[] {
  const regions = state.hitIndex.regions;
  const cache = inspectionCache(state, regions);
  if (!cache.keyboard) {
    const seen = new Map<number, Set<PlotKey>>();
    cache.keyboard = Object.freeze(
      regions.filter((hit) => {
        if (hit.series && state.hiddenSeries.has(hit.series)) return false;
        if (hit.mark !== "line" && hit.mark !== "area") return true;
        // A clipped run can repeat an endpoint. Inspect its key once in this layer.
        const ordinal = hit.markOrdinal ?? 0;
        let keys = seen.get(ordinal);
        if (!keys) {
          keys = new Set();
          seen.set(ordinal, keys);
        }
        if (keys.has(hit.key)) return false;
        keys.add(hit.key);
        return true;
      }),
    );
  }
  return cache.keyboard;
}

export function hitCenter<Row>(hit: HitRegion<Row>): { x: number; y: number } {
  const shape = hit.shape;
  if (shape.kind === "rect") return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  if (shape.kind === "circle") return { x: shape.x, y: shape.y };
  if (shape.kind === "line") return { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
  if (shape.kind === "polyline" || shape.kind === "polygon") {
    // Keep inspection on the observation, independent of curve subdivision.
    const point = shape.points[shape.anchorIndex ?? 1] ?? shape.points[0];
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
  return recordSourceKeys(state.scene, hit.key);
}

const sourceKeyIndexes = new WeakMap<object, ReadonlyMap<PlotKey, readonly PlotKey[]>>();

/** The source rows behind a transformed record. Indexed once per scene, as brushing asks often. */
export function recordSourceKeys<Row>(
  scene: ControllerState<Row>["scene"],
  key: PlotKey,
): readonly PlotKey[] {
  let index = sourceKeyIndexes.get(scene.transformedRows);
  if (!index) {
    const built = new Map<PlotKey, readonly PlotKey[]>();
    for (const record of scene.transformedRows) {
      if (!built.has(record.key)) built.set(record.key, record.sourceKeys);
    }
    index = built;
    sourceKeyIndexes.set(scene.transformedRows, index);
  }
  return index.get(key) ?? [key];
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
