import { MARK_KINDS } from "../compiler/shared";
import type { PlotDescriptor } from "../descriptors";
import type { HitIndex, HitTransform } from "../hit-index";
import type { PlotApi, PlotKey, PlotView } from "../model";
import type { PlotTheme } from "../render";
import type { HitRegion, PlotScene } from "../scene-model";
import type { PlotRuntimeConfig } from "../controller";

export interface DragState {
  readonly mode: "pan" | "brush";
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly startView: PlotView;
  moved: boolean;
  currentX: number;
  currentY: number;
}

export type InspectionState<Row> = Pick<
  ControllerState<Row>,
  "inspection" | "scene" | "config" | "hitIndex" | "hiddenSeries"
>;

export type FocusTarget = Pick<HitRegion<unknown>, "key" | "mark" | "markOrdinal">;

export interface InspectionCache<Row> {
  readonly locale?: string;
  numbers?: Intl.NumberFormat;
  dates?: Map<string, Intl.DateTimeFormat>;
  readonly descriptors: readonly PlotDescriptor[];
  readonly hidden: ReadonlySet<string>;
  readonly layers: readonly PlotDescriptor[];
  columns?: { x: number; y: number; hit: HitRegion<Row> }[];
  grouped?: Map<string, Map<unknown, HitRegion<Row>[]>>;
  keyboard?: readonly HitRegion<Row>[];
}

// Projected frames have short-lived hit arrays. A replaced frame must not retain its rows.
export function inspectionCache<Row>(state: InspectionState<Row>, hits: readonly HitRegion<Row>[]) {
  const frames = (state.inspection ??= new WeakMap<
    readonly HitRegion<Row>[],
    InspectionCache<Row>
  >());
  const {
    descriptors,
    props: { locale },
  } = state.config;
  let cache = frames.get(hits);
  if (
    !cache ||
    cache.hidden !== state.hiddenSeries ||
    cache.descriptors !== descriptors ||
    cache.locale !== locale
  ) {
    cache = {
      descriptors,
      locale,
      hidden: state.hiddenSeries,
      layers: descriptors.filter(({ kind, props }) => MARK_KINDS.has(kind) && !props.hidden),
    };
    frames.set(hits, cache);
  }
  return cache;
}

export interface ControllerState<Row> {
  inspection?: WeakMap<readonly HitRegion<Row>[], InspectionCache<Row>>;
  host: HTMLElement;
  chromeCanvas: HTMLCanvasElement;
  marksCanvas: HTMLCanvasElement;
  overlayCanvas: HTMLCanvasElement;
  tooltip: HTMLElement | null;
  tooltipHideTimer: ReturnType<typeof setTimeout> | null;
  config: PlotRuntimeConfig<Row>;
  scene: PlotScene<Row>;
  hitIndex: HitIndex<Row>;
  /** How a zoom or pan preview has moved the hit regions from the scene's geometry. */
  hitTransform: HitTransform | null;
  theme: PlotTheme;
  themeKey: string;
  internalView: PlotView | undefined;
  internalSelection: Set<PlotKey>;
  hiddenSeries: Set<string>;
  focusIndex: number;
  focusToRestore: FocusTarget | null;
  hoverCohort: readonly HitRegion<Row>[];
  drag: DragState | null;
  pointers: Map<number, { x: number; y: number }>;
  pinchDistance: number | null;
  followPaused: boolean;
  frozenFollowRows: readonly Row[] | null;
  fullView: PlotView;
  transientView: PlotView | null;
  viewCommitTimer: ReturnType<typeof setTimeout> | null;
  suppressClick: boolean;
  destroyed: boolean;
  compileQueued: boolean;
  compileDeferredForGesture: boolean;
  frameHandle: number | null;
  inspectionFrameHandle: number | null;
  pendingInspectionPoint: { x: number; y: number } | null;
  pendingDataTransition: boolean;
  /** A re-render's config whose scene has not been used yet. */
  renderedConfig: PlotRuntimeConfig<Row> | null;
  /** What `fullView` was last compiled from. */
  fullViewSource: {
    config: PlotRuntimeConfig<Row>;
    width: number;
    height: number;
    paused: boolean;
  } | null;
  hasPaintedScene: boolean;
  transitionScene: PlotScene<Row> | null;
  transitionFrameHandle: number | null;
  canvasAnimation: Animation | null;
  currentApiChange: ((api: PlotApi<Row> | null) => void) | undefined;
  api: PlotApi<Row>;
  activeDiagnosticSignatures: Set<string>;
  cleanups: Array<() => void>;
}
