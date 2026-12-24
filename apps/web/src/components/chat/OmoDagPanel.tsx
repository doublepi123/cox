import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveOmoDagRuns,
  omoDagNodeCategory,
  type OmoDagFilter,
  type OmoDagGraphNode,
  type OmoDagNodeState,
  type OmoDagRun,
} from "@t3tools/client-runtime/state/omoDag";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
  EnvironmentId,
  OrchestrationV2Run,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleStopIcon,
  CircleXIcon,
  ClockIcon,
  CornerDownRightIcon,
  CornerUpLeftIcon,
  LoaderCircleIcon,
  Maximize2Icon,
  MinusIcon,
  PauseIcon,
  PlusIcon,
  RotateCcwIcon,
  ScanIcon,
  SkipForwardIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { isContextMenuOpen } from "../../contextMenuFallback";
import { useTranslation } from "../../i18n";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useIsCompactPhoneViewport } from "../../mobile/mobileShellBridge";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogBackdrop, DialogClose } from "../ui/dialog";
import { AgentTaskPrompt } from "./AgentTaskPrompt";
import { OmoDagCompactGraph } from "./OmoDagCompactGraph";
import { OmoDagTaskActions } from "./OmoDagTaskActions";
import { OmoSubagentConsole } from "./OmoSubagentConsole";
import { projectionSupportsNativeSubagentConsole } from "./nativeProviderFeatures.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  layoutOmoDag,
  OMO_DAG_NODE_HEIGHT,
  OMO_DAG_NODE_WIDTH,
  omoDagLayoutSignature,
  type OmoDagLayout,
  type OmoDagLayoutNode,
} from "./OmoDagPanel.layout";
import {
  CompletedCount,
  GraphPresentationToggle,
  OmoDagSessionOverview,
  RunStatusPill,
  type GraphPresentation,
} from "./OmoDagPanel.overview";
import {
  filterOmoDagRuns,
  latestOmoDagTurnId,
  omoDagRunTitle,
  resolveOmoDagDownstreamLinks,
  resolveOmoDagUpstreamLinks,
  scopeOmoDagRuns,
  type OmoDagScope,
} from "./OmoDagPanel.overview.logic";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const MIN_SCALE = 0.35;
const MAX_SCALE = 2;
const PANEL_FIT_SCALE = 1;
const EXPANDED_FIT_SCALE = 1.6;
const COMPACT_GRAPH_MAX_WIDTH = 560;
const GRAPH_VISIBLE_NODE_FRACTION = 0.8;
const TOOLBAR_BUTTON_CLASS =
  "inline-flex size-11 cursor-pointer sm:size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

type GraphSelection = { readonly runId: string; readonly nodeId: string } | null;
type OmoDagTurnOption = {
  readonly id: string;
  readonly ordinal: number | undefined;
};
type GraphViewPresentation =
  | {
      readonly kind: "panel";
      readonly onExpand: () => void;
      readonly expandButtonId: string;
    }
  | { readonly kind: "expanded" };

const NODE_STATUS = {
  pending: { label: "Pending", icon: ClockIcon, tone: "text-muted-foreground" },
  blocked: { label: "Blocked", icon: CircleDashedIcon, tone: "text-warning" },
  scheduled: { label: "Scheduled", icon: ClockIcon, tone: "text-info" },
  running: { label: "Running", icon: LoaderCircleIcon, tone: "text-info" },
  paused: { label: "Paused", icon: PauseIcon, tone: "text-warning" },
  completed: { label: "Completed", icon: CheckCircleIcon, tone: "text-success" },
  failed: { label: "Failed", icon: CircleXIcon, tone: "text-destructive" },
  cancelled: { label: "Cancelled", icon: CircleStopIcon, tone: "text-muted-foreground" },
  skipped: { label: "Skipped", icon: SkipForwardIcon, tone: "text-muted-foreground" },
} as const satisfies Record<
  OmoDagNodeState,
  { label: string; icon: typeof ClockIcon; tone: string }
>;

const NODE_CARD_STATUS = {
  pending: "border-border/80 bg-card",
  blocked: "border-warning/45 bg-warning/5",
  scheduled: "border-info/35 bg-info/5",
  running: "border-info/60 bg-info/5",
  paused: "border-warning/60 bg-warning/5",
  completed: "border-success/45 bg-success/5",
  failed: "border-destructive/55 bg-destructive/5",
  cancelled: "border-border/80 bg-muted/25",
  skipped: "border-border/70 bg-muted/20",
} as const satisfies Record<OmoDagNodeState, string>;

function omoDagTurnOptions(
  runs: ReadonlyArray<OmoDagRun>,
  turnRuns: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>,
  currentTurnId: string | undefined,
  selectedTurnId: string | null,
): ReadonlyArray<OmoDagTurnOption> {
  const ordinals = new Map<string, number>();
  for (const run of turnRuns) ordinals.set(run.id, run.ordinal);
  const ids = new Set<string>();
  for (const run of runs) {
    if (typeof run.turnId === "string" && run.turnId.length > 0) ids.add(run.turnId);
  }
  if (currentTurnId !== undefined) ids.add(currentTurnId);
  if (selectedTurnId !== null) ids.add(selectedTurnId);
  return [...ids]
    .toSorted((left, right) => {
      const leftOrdinal = ordinals.get(left);
      const rightOrdinal = ordinals.get(right);
      if (leftOrdinal !== undefined && rightOrdinal !== undefined) {
        return rightOrdinal - leftOrdinal;
      }
      if (leftOrdinal !== undefined) return -1;
      if (rightOrdinal !== undefined) return 1;
      return left.localeCompare(right);
    })
    .map((id) => ({ id, ordinal: ordinals.get(id) }));
}

function selectedGraphNode(run: OmoDagRun, selection: GraphSelection): OmoDagGraphNode | undefined {
  const selected =
    selection === null || selection.runId !== run.id
      ? undefined
      : run.nodes.find((node) => node.id === selection.nodeId);
  return selected ?? run.nodes.find((node) => node.state === "running") ?? run.nodes[0];
}

function nodeDependencyLabels(run: OmoDagRun, nodeId: string): ReadonlyArray<string> {
  const labels = new Map(run.nodes.map((node) => [node.id, node.label]));
  return run.edges
    .filter((edge) => edge.to === nodeId)
    .map((edge) => labels.get(edge.from) ?? edge.from);
}

function GraphNodeCard({
  layoutNode,
  run,
  environmentId,
  selected,
  dimmed,
  compact = false,
  onSelect,
}: {
  readonly layoutNode: OmoDagLayoutNode;
  readonly run: OmoDagRun;
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly compact?: boolean;
  readonly onSelect: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const { node } = layoutNode;
  const status = NODE_STATUS[node.state];
  const StatusIcon = status.icon;
  const label = node.label.trim().length === 0 ? t("Untitled graph node") : node.label;
  const content = compact ? (
    <>
      <StatusIcon
        aria-hidden
        className={cn("size-3.5 shrink-0", status.tone, node.state === "running" && "animate-spin")}
      />
      <span
        className="line-clamp-2 min-w-0 flex-1 text-left text-xs leading-4 font-medium break-words text-foreground [overflow-wrap:anywhere]"
        title={label}
      >
        {label}
      </span>
    </>
  ) : (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn("flex min-w-0 items-center gap-1 text-2xs font-medium", status.tone)}>
          <StatusIcon
            aria-hidden
            className={cn("size-3 shrink-0", node.state === "running" && "animate-spin")}
          />
          {t(status.label)}
        </span>
        <span className="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">
          {t("Attempt {count}", { count: node.attempt })}
        </span>
      </span>
      <span
        className="mt-1.5 line-clamp-2 min-w-0 text-left text-xs font-medium break-words text-foreground"
        title={label}
      >
        {label}
      </span>
      {node.model !== undefined || node.childThreadId ? (
        <span className="mt-auto flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
          {node.model !== undefined ? (
            <span className="min-w-0 flex-1 truncate text-left" title={node.model}>
              {node.model}
            </span>
          ) : null}
          {node.childThreadId ? (
            <ArrowUpRightIcon
              aria-hidden
              className={cn("size-3 shrink-0", node.model === undefined && "ml-auto")}
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
  const className = cn(
    compact
      ? "relative flex h-full w-full cursor-pointer items-center gap-1.5 overflow-hidden rounded-md border px-2 py-1 text-left shadow-xs outline-none transition-[border-color,box-shadow] hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
      : "absolute flex cursor-pointer flex-col rounded-lg border px-2.5 py-2 shadow-xs outline-none transition-[border-color,box-shadow] hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
    NODE_CARD_STATUS[node.state],
    selected && "border-ring ring-2 ring-ring/45",
    dimmed && "opacity-35 saturate-50 hover:opacity-75 focus-visible:opacity-100",
  );
  const style = compact
    ? undefined
    : {
        left: layoutNode.x,
        top: layoutNode.y,
        width: OMO_DAG_NODE_WIDTH,
        height: OMO_DAG_NODE_HEIGHT,
      };
  const shared = {
    className,
    style,
    draggable: false,
    "data-omo-dag-node": node.id,
    "data-state": node.state,
    "data-selected": selected ? "true" : "false",
    "data-critical-path": run.criticalPath?.includes(node.id) ? "true" : undefined,
    onClick: () => onSelect(node.id),
  } as const;
  return node.childThreadId ? (
    <Link
      {...shared}
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(environmentId, node.childThreadId))}
      aria-label={t("Open graph node {label}", { label })}
      aria-current={selected ? "true" : undefined}
    >
      {content}
    </Link>
  ) : (
    <button
      {...shared}
      type="button"
      aria-label={t("Select graph node {label}", { label })}
      aria-pressed={selected}
    >
      {content}
    </button>
  );
}

function clampGraphTransform(
  next: { readonly x: number; readonly y: number; readonly scale: number },
  layout: OmoDagLayout,
  width: number,
  height: number,
) {
  if (
    layout.nodes.length === 0 ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(next.x) ||
    !Number.isFinite(next.y) ||
    !Number.isFinite(next.scale) ||
    next.scale <= 0
  ) {
    return next;
  }
  const scaledWidth = OMO_DAG_NODE_WIDTH * next.scale;
  const scaledHeight = OMO_DAG_NODE_HEIGHT * next.scale;
  const requiredWidth = Math.min(scaledWidth, width) * GRAPH_VISIBLE_NODE_FRACTION;
  const requiredHeight = Math.min(scaledHeight, height) * GRAPH_VISIBLE_NODE_FRACTION;
  for (const { x, y } of layout.nodes) {
    const left = next.x + x * next.scale;
    const top = next.y + y * next.scale;
    if (
      Math.min(left + scaledWidth, width) - Math.max(left, 0) >= requiredWidth &&
      Math.min(top + scaledHeight, height) - Math.max(top, 0) >= requiredHeight
    ) {
      return next;
    }
  }
  let bestX = next.x;
  let bestY = next.y;
  let bestDistance = Infinity;
  for (const { x, y } of layout.nodes) {
    const lowerX = requiredWidth - x * next.scale - scaledWidth;
    const upperX = width - requiredWidth - x * next.scale;
    const lowerY = requiredHeight - y * next.scale - scaledHeight;
    const upperY = height - requiredHeight - y * next.scale;
    const clampedX =
      lowerX <= upperX ? Math.min(upperX, Math.max(lowerX, next.x)) : (lowerX + upperX) / 2;
    const clampedY =
      lowerY <= upperY ? Math.min(upperY, Math.max(lowerY, next.y)) : (lowerY + upperY) / 2;
    const dx = clampedX - next.x;
    const dy = clampedY - next.y;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestX = clampedX;
      bestY = clampedY;
    }
  }
  return bestX === next.x && bestY === next.y ? next : { ...next, x: bestX, y: bestY };
}

function readPinchGesture(
  pointers: ReadonlyMap<number, { readonly x: number; readonly y: number }>,
) {
  const [first, second] = [...pointers.values()];
  if (!first || !second) return null;
  const distance = Math.hypot(second.x - first.x, second.y - first.y);
  const x = (first.x + second.x) / 2;
  const y = (first.y + second.y) / 2;
  if (!Number.isFinite(distance) || distance <= 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return { distance, x, y };
}

function GraphView({
  run,
  environmentId,
  selectedNodeId,
  filter = "all",
  onSelect,
  presentation,
}: {
  readonly run: OmoDagRun;
  readonly environmentId: EnvironmentId;
  readonly selectedNodeId: string | undefined;
  readonly filter?: OmoDagFilter;
  readonly onSelect: (nodeId: string) => void;
  readonly presentation: GraphViewPresentation;
}) {
  const { t } = useTranslation();
  const expanded = presentation.kind === "expanded";
  const maxFitScale = expanded ? EXPANDED_FIT_SCALE : PANEL_FIT_SCALE;
  const viewportRef = useRef<HTMLDivElement>(null);
  const layout = layoutOmoDag(run);
  const layoutRef = useRef(layout);
  const pointersRef = useRef<Map<number, { readonly x: number; readonly y: number }>>(new Map());
  const pinchRef = useRef<{
    readonly distance: number;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [transform, setTransform] = useState({ x: 8, y: 8, scale: 1 });
  const instructionsId = useId();
  const markerId = useId().replaceAll(":", "");
  const matchingNodeIds = new Set(
    run.nodes
      .filter((node) => filter === "all" || omoDagNodeCategory(node.state) === filter)
      .map((node) => node.id),
  );

  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);

  const constrainTransform = useCallback((next: { x: number; y: number; scale: number }) => {
    const viewport = viewportRef.current;
    if (!viewport) return next;
    return clampGraphTransform(
      next,
      layoutRef.current,
      viewport.clientWidth,
      viewport.clientHeight,
    );
  }, []);

  const fitView = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const current = layoutRef.current;
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width <= 0 || height <= 0) return;
    const scale = Math.min(
      maxFitScale,
      Math.max(MIN_SCALE, Math.min((width - 16) / current.width, (height - 16) / current.height)),
    );
    const scaledWidth = current.width * scale;
    const scaledHeight = current.height * scale;
    setTransform(
      constrainTransform({
        scale,
        x: scaledWidth < width ? (width - scaledWidth) / 2 : 8,
        y: scaledHeight < height ? (height - scaledHeight) / 2 : 8,
      }),
    );
  }, [constrainTransform, maxFitScale]);

  const resetView = useCallback(() => {
    const viewport = viewportRef.current;
    const current = layoutRef.current;
    const width = viewport?.clientWidth ?? current.width;
    setTransform(
      constrainTransform({
        scale: 1,
        x: current.width < width ? (width - current.width) / 2 : 8,
        y: 8,
      }),
    );
  }, [constrainTransform]);

  const zoom = useCallback(
    (factor: number, focus?: { x: number; y: number }) => {
      const viewport = viewportRef.current;
      if (!viewport || !Number.isFinite(factor) || factor <= 0) return;
      const rect = viewport.getBoundingClientRect();
      const point = focus ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
      const localX = point.x - rect.left;
      const localY = point.y - rect.top;
      setTransform((current) => {
        if (!Number.isFinite(current.scale) || current.scale <= 0) return current;
        const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
        const ratio = scale / current.scale;
        const next = {
          scale,
          x: localX - (localX - current.x) * ratio,
          y: localY - (localY - current.y) * ratio,
        };
        return Number.isFinite(next.x) && Number.isFinite(next.y)
          ? constrainTransform(next)
          : current;
      });
    },
    [constrainTransform],
  );

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    fitView();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fitView);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [fitView]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        zoom(event.deltaY > 0 ? 0.9 : 1.1, { x: event.clientX, y: event.clientY });
        return;
      }
      const unit = event.deltaMode === 1 ? 16 : 1;
      setTransform((current) =>
        constrainTransform({
          ...current,
          x: current.x - event.deltaX * unit,
          y: current.y - event.deltaY * unit,
        }),
      );
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [constrainTransform, zoom]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest("a, button"))
    ) {
      return;
    }
    const pointers = pointersRef.current;
    if (pointers.size >= 2) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pinchRef.current = pointers.size === 2 ? readPinchGesture(pointers) : null;
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointers = pointersRef.current;
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, point);
    if (pointers.size === 1) {
      const deltaX = point.x - previous.x;
      const deltaY = point.y - previous.y;
      if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
      setTransform((current) =>
        constrainTransform({ ...current, x: current.x + deltaX, y: current.y + deltaY }),
      );
      return;
    }
    const pinch = readPinchGesture(pointers);
    if (!pinch) {
      pinchRef.current = null;
      return;
    }
    const previousPinch = pinchRef.current;
    pinchRef.current = pinch;
    if (!previousPinch) return;
    zoom(pinch.distance / previousPinch.distance, { x: pinch.x, y: pinch.y });
  };

  const stopPointerGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.delete(event.pointerId)) return;
    pinchRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    const pointers = pointersRef.current;
    return () => {
      const viewport = viewportRef.current;
      if (viewport) {
        for (const pointerId of pointers.keys()) {
          if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
        }
      }
      pointers.clear();
      pinchRef.current = null;
    };
  }, []);

  return (
    <div
      className={cn(
        "min-w-0",
        expanded ? "flex min-h-0 flex-1 flex-col px-3 pb-3 sm:px-4 sm:pb-4" : "px-2.5 pb-2",
      )}
    >
      <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-1">
        <button
          type="button"
          className={TOOLBAR_BUTTON_CLASS}
          aria-label={t("Fit graph")}
          title={t("Fit graph")}
          onClick={fitView}
        >
          <ScanIcon aria-hidden className="size-3.5" />
        </button>
        <button
          type="button"
          className={TOOLBAR_BUTTON_CLASS}
          aria-label={t("Zoom graph out")}
          title={t("Zoom graph out")}
          onClick={() => zoom(1 / 1.2)}
        >
          <MinusIcon aria-hidden className="size-3.5" />
        </button>
        <span
          className="min-w-10 text-center text-2xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {Math.round(transform.scale * 100)}%
        </span>
        <button
          type="button"
          className={TOOLBAR_BUTTON_CLASS}
          aria-label={t("Zoom graph in")}
          title={t("Zoom graph in")}
          onClick={() => zoom(1.2)}
        >
          <PlusIcon aria-hidden className="size-3.5" />
        </button>
        <button
          type="button"
          className={TOOLBAR_BUTTON_CLASS}
          aria-label={t("Reset graph view")}
          title={t("Reset graph view")}
          onClick={resetView}
        >
          <RotateCcwIcon aria-hidden className="size-3.5" />
        </button>
        {presentation.kind === "panel" ? (
          <button
            id={presentation.expandButtonId}
            type="button"
            className={cn(TOOLBAR_BUTTON_CLASS, "ml-auto")}
            aria-label={t("Expand graph")}
            title={t("Expand graph")}
            onClick={presentation.onExpand}
          >
            <Maximize2Icon aria-hidden className="size-3.5" />
          </button>
        ) : null}
      </div>
      <p id={instructionsId} className="sr-only">
        {t("Use arrow keys to pan. Use plus or minus to zoom. Press F to fit and 0 to reset.")}
      </p>
      <div
        ref={viewportRef}
        role="region"
        tabIndex={0}
        aria-label={t("Interactive dependency graph")}
        aria-describedby={instructionsId}
        data-omo-dag-viewport
        data-scale={transform.scale}
        data-pan-x={transform.x}
        data-pan-y={transform.y}
        className={cn(
          "relative min-w-0 cursor-grab touch-none overflow-clip rounded-lg border border-border/70 bg-muted/15 outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
          expanded ? "min-h-0 flex-1" : "h-72 sm:h-80",
        )}
        onPointerDown={onPointerDown}
        onDoubleClick={
          presentation.kind === "panel"
            ? (event) => {
                if (event.target instanceof Element && event.target.closest("a, button")) return;
                presentation.onExpand();
              }
            : undefined
        }
        onPointerMove={onPointerMove}
        onPointerUp={stopPointerGesture}
        onPointerCancel={stopPointerGesture}
        onLostPointerCapture={stopPointerGesture}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            setTransform((current) =>
              constrainTransform({
                ...current,
                x: current.x + (event.key === "ArrowLeft" ? 32 : -32),
              }),
            );
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setTransform((current) =>
              constrainTransform({
                ...current,
                y: current.y + (event.key === "ArrowUp" ? 32 : -32),
              }),
            );
          } else if (event.key === "+" || event.key === "=") {
            event.preventDefault();
            zoom(1.2);
          } else if (event.key === "-") {
            event.preventDefault();
            zoom(1 / 1.2);
          } else if (event.key.toLowerCase() === "f") {
            event.preventDefault();
            fitView();
          } else if (event.key === "0") {
            event.preventDefault();
            resetView();
          }
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})`,
          }}
        >
          <svg
            aria-hidden
            className="absolute inset-0 overflow-visible"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
          >
            <defs>
              <marker
                id={`${markerId}-edge`}
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M 0 0 L 8 4 L 0 8 z" className="fill-muted-foreground/55" />
              </marker>
              <marker
                id={`${markerId}-critical`}
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="4"
                orient="auto"
              >
                <path d="M 0 0 L 8 4 L 0 8 z" className="fill-primary/75" />
              </marker>
            </defs>
            {layout.edges.map((edge) => (
              <path
                key={`${edge.from}:${edge.to}`}
                d={edge.path}
                fill="none"
                className={cn(
                  edge.critical ? "stroke-primary/70" : "stroke-muted-foreground/40",
                  filter !== "all" &&
                    !(matchingNodeIds.has(edge.from) && matchingNodeIds.has(edge.to)) &&
                    "opacity-25",
                )}
                strokeWidth={edge.critical ? 2 : 1.5}
                vectorEffect="non-scaling-stroke"
                markerEnd={`url(#${markerId}-${edge.critical ? "critical" : "edge"})`}
                data-omo-dag-edge={`${edge.from}:${edge.to}`}
              />
            ))}
          </svg>
          {layout.waves.map((wave) => (
            <span
              key={wave.index}
              className="absolute text-2xs font-medium tracking-wide text-muted-foreground uppercase select-none"
              style={{ left: wave.x, top: wave.y }}
            >
              {t("Wave {index}", { index: wave.index + 1 })}
            </span>
          ))}
          {layout.nodes.map((layoutNode) => (
            <GraphNodeCard
              key={layoutNode.node.id}
              layoutNode={layoutNode}
              run={run}
              environmentId={environmentId}
              selected={selectedNodeId === layoutNode.node.id}
              dimmed={!matchingNodeIds.has(layoutNode.node.id)}
              onSelect={onSelect}
            />
          ))}
        </div>
        {run.nodes.length === 0 ? (
          <p className="flex h-full items-center justify-center text-xs text-muted-foreground">
            {t("No graph nodes")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function PanelGraphView({
  run,
  environmentId,
  selectedNodeId,
  filter,
  onSelect,
  compact,
  aligned,
  expandButtonId,
  onExpand,
}: {
  readonly run: OmoDagRun;
  readonly environmentId: EnvironmentId;
  readonly selectedNodeId: string | undefined;
  readonly filter: OmoDagFilter;
  readonly onSelect: (nodeId: string) => void;
  readonly compact: boolean;
  readonly aligned: boolean;
  readonly expandButtonId: string;
  readonly onExpand: () => void;
}) {
  const layout = layoutOmoDag(run);
  return (
    <div className={cn("min-w-0", compact && "mb-2", compact && aligned && "mx-2.5")}>
      {compact ? (
        <OmoDagCompactGraph
          layout={layout}
          selectedNodeId={selectedNodeId}
          filter={filter}
          renderNode={(layoutNode) => (
            <GraphNodeCard
              key={layoutNode.node.id}
              layoutNode={layoutNode}
              run={run}
              environmentId={environmentId}
              selected={selectedNodeId === layoutNode.node.id}
              dimmed={false}
              compact
              onSelect={onSelect}
            />
          )}
          expandButtonId={expandButtonId}
          onExpand={onExpand}
        />
      ) : (
        <GraphView
          key={`${run.id}:${omoDagLayoutSignature(run)}`}
          run={run}
          environmentId={environmentId}
          selectedNodeId={selectedNodeId}
          filter={filter}
          onSelect={onSelect}
          presentation={{ kind: "panel", expandButtonId, onExpand }}
        />
      )}
    </div>
  );
}

function GraphListRow({
  run,
  node,
  environmentId,
  selected,
  onSelect,
}: {
  readonly run: OmoDagRun;
  readonly node: OmoDagGraphNode;
  readonly environmentId: EnvironmentId;
  readonly selected: boolean;
  readonly onSelect: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const status = NODE_STATUS[node.state];
  const StatusIcon = status.icon;
  const label = node.label.trim().length === 0 ? t("Untitled graph node") : node.label;
  const dependencies = nodeDependencyLabels(run, node.id);
  const content = (
    <>
      <span className="flex min-w-0 items-start gap-2">
        <StatusIcon
          aria-hidden
          className={cn(
            "mt-0.5 size-3.5 shrink-0",
            status.tone,
            node.state === "running" && "animate-spin",
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="block font-medium break-words text-foreground [overflow-wrap:anywhere]">
            {label}
          </span>
          <span className="mt-0.5 block text-2xs break-words text-muted-foreground [overflow-wrap:anywhere]">
            {node.model === undefined ? t(status.label) : `${t(status.label)} · ${node.model}`}
          </span>
        </span>
        {node.childThreadId ? (
          <ArrowUpRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        ) : null}
      </span>
      {dependencies.length > 0 ? (
        <span className="mt-1 block pl-5 text-2xs break-words text-muted-foreground [overflow-wrap:anywhere]">
          {t("Depends on {dependencies}", { dependencies: dependencies.join(", ") })}
        </span>
      ) : null}
    </>
  );
  const className = cn(
    "block w-full cursor-pointer rounded-md px-2 py-2 text-left text-xs outline-none hover:bg-muted/65 focus-visible:ring-2 focus-visible:ring-ring",
    selected && "bg-muted/70 ring-1 ring-ring/45",
  );
  return node.childThreadId ? (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(environmentId, node.childThreadId))}
      className={className}
      aria-label={t("Open graph node {label}", { label })}
      aria-current={selected ? "true" : undefined}
      data-omo-dag-list-node={node.id}
      onClick={() => onSelect(node.id)}
    >
      {content}
    </Link>
  ) : (
    <button
      type="button"
      className={className}
      aria-label={t("Select graph node {label}", { label })}
      aria-pressed={selected}
      data-omo-dag-list-node={node.id}
      onClick={() => onSelect(node.id)}
    >
      {content}
    </button>
  );
}

function GraphListView({
  run,
  environmentId,
  selectedNodeId,
  filter = "all",
  onSelect,
  variant,
}: {
  readonly run: OmoDagRun;
  readonly environmentId: EnvironmentId;
  readonly selectedNodeId: string | undefined;
  readonly filter?: OmoDagFilter;
  readonly onSelect: (nodeId: string) => void;
  readonly variant: "panel" | "expanded";
}) {
  const { t } = useTranslation();
  const layout = layoutOmoDag(run);
  const waves = layout.waves
    .map((wave) => ({
      ...wave,
      nodes: wave.nodes.filter(
        ({ node }) => filter === "all" || omoDagNodeCategory(node.state) === filter,
      ),
    }))
    .filter((wave) => wave.nodes.length > 0);
  return (
    <div
      className={cn(
        "min-w-0 overflow-y-auto overscroll-contain",
        variant === "expanded" ? "min-h-0 flex-1 px-3 pb-3 sm:px-4" : "max-h-80 px-2.5 pb-2",
      )}
      data-omo-dag-list
    >
      {waves.map((wave) => (
        <div key={wave.index} className="mb-2 last:mb-0">
          <h4 className="px-2 py-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {t("Wave {index}", { index: wave.index + 1 })}
          </h4>
          <ul className="min-w-0 space-y-0.5">
            {wave.nodes.map(({ node }) => (
              <li key={node.id} className="min-w-0">
                <GraphListRow
                  run={run}
                  node={node}
                  environmentId={environmentId}
                  selected={selectedNodeId === node.id}
                  onSelect={onSelect}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      {run.nodes.length === 0 ? (
        <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t("No graph nodes")}</p>
      ) : null}
    </div>
  );
}

function GraphNodeDetails({
  run,
  node,
  environmentId,
  variant,
  allRuns,
  onOpenNode,
}: {
  readonly run: OmoDagRun;
  readonly node: OmoDagGraphNode;
  readonly environmentId: EnvironmentId;
  readonly variant: "panel" | "expanded";
  readonly allRuns: ReadonlyArray<OmoDagRun>;
  readonly onOpenNode: (runId: string, nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const thread = useQuietThreadProjection(scopeThreadRef(environmentId, run.parentThreadId));
  const supportsConsole = projectionSupportsNativeSubagentConsole(
    thread?.projection,
    run.providerInstanceId,
  );
  const [openedConsoleKey, setOpenedConsoleKey] = useState<string>();
  const status = NODE_STATUS[node.state];
  const StatusIcon = status.icon;
  const criticalPath = run.criticalPath?.includes(node.id) ?? false;
  const consoleKey =
    node.subagentId === undefined
      ? undefined
      : JSON.stringify([
          environmentId,
          run.parentThreadId,
          run.id,
          node.id,
          node.attempt,
          node.subagentId,
        ]);
  const consoleOpen = consoleKey !== undefined && consoleKey === openedConsoleKey;
  const dependencies = nodeDependencyLabels(run, node.id);
  const upstreamLinks = resolveOmoDagUpstreamLinks(run, allRuns).filter(
    (link) => link.dependentNode.id === node.id,
  );
  const downstreamLinks = resolveOmoDagDownstreamLinks(run, allRuns).filter(
    (link) => link.sourceNode.id === node.id,
  );
  const fields = [
    { label: t("Attempt"), value: String(node.attempt) },
    ...(node.model === undefined ? [] : [{ label: t("Model"), value: node.model }]),
    ...(dependencies.length === 0
      ? []
      : [{ label: t("Dependencies"), value: dependencies.join(", ") }]),
    ...(node.progress === undefined ? [] : [{ label: t("Progress"), value: node.progress }]),
    ...(node.lastError === undefined
      ? []
      : [{ label: `${t("Error")} (${node.lastError.code})`, value: node.lastError.message }]),
  ];
  return (
    <div
      className={cn(
        "min-w-0",
        variant === "expanded"
          ? "max-h-[45%] min-h-0 flex-none overflow-y-auto overscroll-contain border-t border-border/70 px-4 py-3 lg:max-h-none lg:w-[22rem] lg:border-t-0 lg:border-l"
          : "mx-2.5 mb-1 rounded-lg border border-border/65 bg-muted/15 px-2.5 py-2",
      )}
      aria-label={t("Graph node details")}
      data-omo-dag-details
    >
      <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5">
        <h4 className="min-w-0 flex-1 text-xs font-medium break-words text-foreground [overflow-wrap:anywhere]">
          {node.label.trim().length === 0 ? t("Untitled graph node") : node.label}
        </h4>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-1.5 py-0.5 text-3xs font-medium",
            status.tone,
          )}
        >
          <StatusIcon aria-hidden className="size-3" />
          {t(status.label)}
        </span>
        {criticalPath ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-3xs text-primary">
            {t("Critical path")}
          </span>
        ) : null}
      </div>
      <div className="mb-2 min-w-0">
        <dl className="min-w-0">
          <dt className="text-2xs text-muted-foreground">{t("Task")}</dt>
          <dd className="m-0 mt-0.5 min-w-0 text-xs text-foreground">
            <AgentTaskPrompt prompt={node.prompt} />
          </dd>
        </dl>
      </div>
      {fields.length === 0 ? null : (
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-2xs">
          {fields.map((field) => (
            <Fragment key={field.label}>
              <dt className="whitespace-nowrap text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]">
                {field.value}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {upstreamLinks.length === 0 && downstreamLinks.length === 0 ? null : (
        <div className="mt-2 min-w-0 space-y-1.5" data-omo-dag-node-links>
          {upstreamLinks.length === 0 ? null : (
            <div className="min-w-0">
              <p className="text-2xs font-medium text-muted-foreground">{t("Upstream")}</p>
              <ul className="mt-0.5 min-w-0 space-y-0.5" aria-label={t("Upstream nodes")}>
                {upstreamLinks.map(({ sourceRun, sourceNode }) => {
                  const label =
                    sourceNode.label.trim().length === 0
                      ? t("Untitled graph node")
                      : sourceNode.label;
                  return (
                    <li key={`${sourceRun.id}:${sourceNode.id}`} className="min-w-0">
                      <button
                        type="button"
                        className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-card/60 px-1.5 py-1 text-left text-2xs text-muted-foreground outline-none hover:border-foreground/25 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                        aria-label={t("Open upstream node {label}", { label })}
                        data-omo-dag-node-upstream={`${run.id}:${node.id}:${sourceRun.id}:${sourceNode.id}`}
                        onClick={() => onOpenNode(sourceRun.id, sourceNode.id)}
                      >
                        <CornerUpLeftIcon aria-hidden className="size-3 shrink-0 text-primary" />
                        <span
                          className="min-w-0 flex-1 truncate font-medium text-foreground"
                          title={`${omoDagRunTitle(sourceRun)} · ${label}`}
                        >
                          {omoDagRunTitle(sourceRun)} · {label}
                        </span>
                        <RunStatusPill status={sourceRun.status} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {downstreamLinks.length === 0 ? null : (
            <div className="min-w-0">
              <p className="text-2xs font-medium text-muted-foreground">{t("Downstream")}</p>
              <ul className="mt-0.5 min-w-0 space-y-0.5" aria-label={t("Downstream nodes")}>
                {downstreamLinks.map(({ dependentRun, dependentNode }) => {
                  const label =
                    dependentNode.label.trim().length === 0
                      ? t("Untitled graph node")
                      : dependentNode.label;
                  return (
                    <li key={`${dependentRun.id}:${dependentNode.id}`} className="min-w-0">
                      <button
                        type="button"
                        className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border/60 bg-card/60 px-1.5 py-1 text-left text-2xs text-muted-foreground outline-none hover:border-foreground/25 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                        aria-label={t("Open downstream node {label}", { label })}
                        data-omo-dag-node-downstream={`${run.id}:${node.id}:${dependentRun.id}:${dependentNode.id}`}
                        onClick={() => onOpenNode(dependentRun.id, dependentNode.id)}
                      >
                        <CornerDownRightIcon aria-hidden className="size-3 shrink-0 text-info" />
                        <span
                          className="min-w-0 flex-1 truncate font-medium text-foreground"
                          title={`${omoDagRunTitle(dependentRun)} · ${label}`}
                        >
                          {omoDagRunTitle(dependentRun)} · {label}
                        </span>
                        <RunStatusPill status={dependentRun.status} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
      {supportsConsole && node.subagentId !== undefined && node.childThreadId === undefined ? (
        <div className="mt-2">
          <Button
            type="button"
            size="compact"
            variant="ghost"
            aria-expanded={consoleOpen}
            onClick={() => setOpenedConsoleKey(consoleOpen ? undefined : consoleKey)}
          >
            {t("Open workflow subagent")}
          </Button>
          {consoleOpen ? (
            <OmoSubagentConsole
              key={consoleKey}
              environmentId={environmentId}
              threadId={run.parentThreadId}
              subagentId={node.subagentId}
              inactive={
                ["cancelled", "completed", "failed", "skipped"].includes(node.state) ||
                (node.subagentStatus !== undefined &&
                  ["cancelled", "completed", "failed", "interrupted"].includes(node.subagentStatus))
              }
            />
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 min-w-0">
        <OmoDagTaskActions environmentId={environmentId} run={run} node={node} />
      </div>
    </div>
  );
}

function TruncatedGraphNotice() {
  const { t } = useTranslation();
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-2xs leading-4 text-warning-foreground">
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">
        {t("This graph is truncated. Some nodes may be omitted.")}
      </span>
    </p>
  );
}

function ExpandedGraphContent({
  run,
  environmentId,
  allRuns,
  selectedNode,
  onSelect,
  onOpenNode,
  onClose,
}: {
  readonly run: OmoDagRun;
  readonly environmentId: EnvironmentId;
  readonly allRuns: ReadonlyArray<OmoDagRun>;
  readonly selectedNode: OmoDagGraphNode | undefined;
  readonly onSelect: (nodeId: string) => void;
  readonly onOpenNode: (runId: string, nodeId: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<GraphPresentation>("graph");
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/70 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <DialogPrimitive.Title
            className="min-w-0 truncate text-sm font-semibold text-foreground"
            title={run.name}
          >
            {run.name}
          </DialogPrimitive.Title>
          <RunStatusPill status={run.status} />
          <CompletedCount run={run} />
        </div>
        <GraphPresentationToggle
          view={view}
          onChange={setView}
          className="order-last max-sm:w-full max-sm:justify-center sm:order-none"
        />
        <DialogClose aria-label={t("Close")} render={<Button size="icon" variant="ghost" />}>
          <XIcon />
        </DialogClose>
      </div>
      {run.truncated ? (
        <div className="border-b border-border/70 px-4 py-1.5">
          <TruncatedGraphNotice />
        </div>
      ) : null}
      <div
        className="flex min-h-0 flex-1 flex-col lg:flex-row"
        onClick={(event) => {
          if (
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey &&
            event.target instanceof Element &&
            event.target.closest("a[href]")
          ) {
            onClose();
          }
        }}
      >
        <div className="flex min-h-[55%] min-w-0 flex-1 flex-col pt-3 lg:min-h-0">
          {view === "graph" ? (
            <GraphView
              key={`${run.id}:${omoDagLayoutSignature(run)}`}
              run={run}
              environmentId={environmentId}
              selectedNodeId={selectedNode?.id}
              onSelect={onSelect}
              presentation={{ kind: "expanded" }}
            />
          ) : (
            <GraphListView
              run={run}
              environmentId={environmentId}
              selectedNodeId={selectedNode?.id}
              onSelect={onSelect}
              variant="expanded"
            />
          )}
        </div>
        {selectedNode ? (
          <GraphNodeDetails
            key={`${run.id}:${selectedNode.id}:${selectedNode.attempt}`}
            run={run}
            node={selectedNode}
            environmentId={environmentId}
            variant="expanded"
            allRuns={allRuns}
            onOpenNode={onOpenNode}
          />
        ) : null}
      </div>
    </>
  );
}

function OmoDagFailureQueue({
  failures,
  onOpen,
}: {
  readonly failures: ReadonlyArray<{ readonly run: OmoDagRun; readonly node: OmoDagGraphNode }>;
  readonly onOpen: (runId: string, nodeId: string) => void;
}) {
  const { t } = useTranslation();
  if (failures.length === 0) return null;
  return (
    <div className="px-2.5 pb-2" data-omo-dag-failure-queue>
      <div className="min-w-0 overflow-hidden rounded-lg border border-destructive/35 bg-destructive/5">
        <div className="flex min-w-0 items-center gap-1.5 px-2.5 pt-2 pb-1">
          <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
          <p className="min-w-0 flex-1 truncate text-2xs font-medium text-destructive">
            {t("Failed tasks")}
          </p>
          <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-0.5 text-3xs tabular-nums text-destructive">
            {failures.length}
          </span>
        </div>
        <ul className="min-w-0 space-y-0.5 px-1 pb-1" aria-label={t("Failed tasks")}>
          {failures.map(({ run, node }) => {
            const label = node.label.trim().length === 0 ? t("Untitled graph node") : node.label;
            const message = node.lastError?.message ?? t("Failed");
            return (
              <li key={`${run.id}:${node.id}`} className="min-w-0">
                <button
                  type="button"
                  className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left outline-none hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                  aria-label={t("Open failed task {label}", { label })}
                  data-omo-dag-failure={`${run.id}:${node.id}`}
                  onClick={() => onOpen(run.id, node.id)}
                >
                  <CircleXIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-xs font-medium text-foreground"
                      title={label}
                    >
                      {label}
                    </span>
                    <span
                      className="line-clamp-2 block text-2xs break-words text-muted-foreground [overflow-wrap:anywhere]"
                      title={message}
                    >
                      {message}
                    </span>
                    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-3xs text-muted-foreground">
                      <span className="min-w-0 truncate">{omoDagRunTitle(run)}</span>
                      <span className="shrink-0">
                        {t("Attempt {count}", { count: node.attempt })}
                      </span>
                      {node.lastError === undefined ? null : (
                        <span className="shrink-0 font-mono">{node.lastError.code}</span>
                      )}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function OmoDagRunsPanel({
  runs,
  environmentId,
  threadId,
  providers,
  currentTurnId,
  turnRuns,
}: {
  readonly runs: ReadonlyArray<OmoDagRun>;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly currentTurnId: string | undefined;
  readonly turnRuns: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>;
}) {
  const { t } = useTranslation();
  const compactPhone = useIsCompactPhoneViewport();
  const multiple = runs.length > 1;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selection, setSelection] = useState<GraphSelection>(null);
  const [view, setView] = useState<GraphPresentation>(compactPhone ? "list" : "graph");
  const [scope, setScope] = useState<OmoDagScope>("session");
  const [selectedHistoryTurnId, setSelectedHistoryTurnId] = useState<string | null>(null);
  const [filter, setFilter] = useState<OmoDagFilter>("all");
  const [expansion, setExpansion] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const expandButtonId = useId();
  const turnFilterId = useId();
  const [expandReturnFocusId, setExpandReturnFocusId] = useState(expandButtonId);
  const panelRef = useRef<HTMLElement>(null);
  const [compactPanel, setCompactPanel] = useState(false);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const measure = () => {
      setCompactPanel(panel.getBoundingClientRect().width < COMPACT_GRAPH_MAX_WIDTH);
    };
    measure();
    return observeResize(panel, measure);
  }, []);
  const scopedRuns =
    selectedHistoryTurnId === null
      ? scopeOmoDagRuns(runs, scope, currentTurnId)
      : runs.filter((candidate) => candidate.turnId === selectedHistoryTurnId);
  const visibleRuns = filterOmoDagRuns(scopedRuns, filter);
  const turnOptions = omoDagTurnOptions(runs, turnRuns, currentTurnId, selectedHistoryTurnId);
  const activeTurnFilterValue =
    selectedHistoryTurnId ?? (scope === "turn" ? (currentTurnId ?? "all") : "all");
  const selectedRun =
    selectedRunId === null ? undefined : runs.find((candidate) => candidate.id === selectedRunId);
  const focusedRun = multiple ? selectedRun : runs[0];
  const showOverview = multiple && focusedRun === undefined;
  const run = focusedRun ?? runs[0]!;
  const expandedRun =
    expandedRunId === null ? undefined : runs.find((candidate) => candidate.id === expandedRunId);
  if (expandedRunId !== null && expandedRun === undefined) {
    setExpandedRunId(null);
  }
  const failureRuns = showOverview ? scopedRuns : [run];
  const failures = failureRuns.flatMap((candidate) =>
    candidate.nodes
      .filter((node) => node.state === "failed")
      .map((node) => ({ run: candidate, node })),
  );
  const provider = providers.find((candidate) => candidate.instanceId === run.providerInstanceId);
  const providerEntry = deriveProviderInstanceEntries(providers).find(
    (candidate) => candidate.instanceId === run.providerInstanceId,
  );
  const providerLabel =
    providerEntry?.displayName ?? (run.driver === "omp" ? t("Oh My Pi") : "OMO");
  const closeExpanded = () => setExpandedRunId(null);
  const openExpanded = (runId: string, returnFocusId: string) => {
    setExpandReturnFocusId(returnFocusId);
    setExpandedRunId(runId);
  };
  const openRun = (runId: string, nodeId?: string) => {
    const targetRun = runs.find((candidate) => candidate.id === runId);
    const targetNode =
      targetRun === undefined || nodeId === undefined
        ? undefined
        : targetRun.nodes.find((candidate) => candidate.id === nodeId);
    if (targetRun !== undefined) {
      const hiddenByTurn =
        (selectedHistoryTurnId !== null && targetRun.turnId !== selectedHistoryTurnId) ||
        (scope === "turn" && targetRun.turnId !== currentTurnId);
      if (hiddenByTurn) {
        setSelectedHistoryTurnId(null);
        setScope("session");
      }
      const hiddenByFilter =
        filter !== "all" &&
        (targetNode !== undefined
          ? omoDagNodeCategory(targetNode.state) !== filter
          : filterOmoDagRuns([targetRun], filter).length === 0);
      if (hiddenByFilter) setFilter("all");
    }
    if (nodeId !== undefined) {
      setExpansion((current) =>
        current[runId] === true ? current : { ...current, [runId]: true },
      );
    }
    setSelectedRunId(runId);
    if (nodeId !== undefined) setSelection({ runId, nodeId });
  };
  const renderRunContent = (candidate: OmoDagRun, index: number, focused: boolean) => {
    const selected = focused
      ? selectedGraphNode(candidate, selection)
      : selection?.runId === candidate.id
        ? selectedGraphNode(candidate, selection)
        : undefined;
    const candidateSelectedNode =
      !focused &&
      view === "list" &&
      filter !== "all" &&
      selected &&
      omoDagNodeCategory(selected.state) !== filter
        ? undefined
        : selected;
    const candidateExpandButtonId = focused ? expandButtonId : `${expandButtonId}-${index}`;
    return (
      <>
        {view === "graph" ? (
          <PanelGraphView
            run={candidate}
            environmentId={environmentId}
            selectedNodeId={candidateSelectedNode?.id}
            filter={focused ? "all" : filter}
            onSelect={(nodeId) => setSelection({ runId: candidate.id, nodeId })}
            compact={compactPanel}
            aligned={focused}
            expandButtonId={candidateExpandButtonId}
            onExpand={() => {
              openExpanded(candidate.id, candidateExpandButtonId);
            }}
          />
        ) : (
          <GraphListView
            run={candidate}
            environmentId={environmentId}
            selectedNodeId={candidateSelectedNode?.id}
            filter={focused ? "all" : filter}
            onSelect={(nodeId) => setSelection({ runId: candidate.id, nodeId })}
            variant="panel"
          />
        )}
        {candidateSelectedNode ? (
          <GraphNodeDetails
            key={`${candidate.id}:${candidateSelectedNode.id}:${candidateSelectedNode.attempt}`}
            run={candidate}
            node={candidateSelectedNode}
            environmentId={environmentId}
            variant="panel"
            allRuns={runs}
            onOpenNode={openRun}
          />
        ) : null}
      </>
    );
  };
  return (
    <ThreadDetailsSection
      ref={panelRef}
      headingId={`thread-details-omo-dag-${threadId}`}
      title={t(showOverview ? "Session tasks" : "Dependency graph")}
      data-omo-dag-panel
      actions={showOverview ? undefined : <CompletedCount run={run} />}
    >
      {turnOptions.length > 1 ? (
        <div
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2.5 pb-2"
          data-omo-dag-turn-filter
        >
          <label
            htmlFor={turnFilterId}
            className="shrink-0 text-2xs font-medium text-muted-foreground"
          >
            {t("Turn history")}
          </label>
          <select
            id={turnFilterId}
            className="h-11 min-w-0 flex-1 cursor-pointer rounded-lg border border-border/70 bg-card px-2.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-7 sm:rounded-md sm:px-2"
            value={activeTurnFilterValue}
            onChange={(event) => {
              const next = event.target.value;
              setSelectedRunId(null);
              setExpandedRunId(null);
              setSelection(null);
              if (next === "all") {
                setSelectedHistoryTurnId(null);
                setScope("session");
                return;
              }
              if (next === currentTurnId) {
                setSelectedHistoryTurnId(null);
                setScope("turn");
                return;
              }
              setSelectedHistoryTurnId(next);
              setScope("session");
            }}
          >
            <option value="all">{t("All turns")}</option>
            {turnOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.ordinal === undefined
                  ? option.id
                  : t("Turn {ordinal}", { ordinal: option.ordinal })}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <OmoDagFailureQueue failures={failures} onOpen={openRun} />
      {showOverview ? (
        <OmoDagSessionOverview
          allRuns={runs}
          scopedRuns={scopedRuns}
          visibleRuns={visibleRuns}
          providers={providers}
          scope={scope}
          filter={filter}
          view={view}
          expansion={expansion}
          onScopeChange={(nextScope) => {
            setScope(nextScope);
            setSelectedHistoryTurnId(null);
            setSelectedRunId(null);
            setExpandedRunId(null);
          }}
          onFilterChange={setFilter}
          onViewChange={setView}
          onToggleRun={(runId, currentExpanded) =>
            setExpansion((current) => ({ ...current, [runId]: !currentExpanded }))
          }
          onOpenRun={openRun}
          renderRun={(candidate, index) => renderRunContent(candidate, index, false)}
        />
      ) : (
        <>
          <div className="min-w-0 px-2.5 pb-2">
            {multiple ? (
              <button
                type="button"
                className="mb-2 inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-md px-2 text-2xs font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7"
                onClick={() => setSelectedRunId(null)}
              >
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                {t("All tasks")}
              </button>
            ) : null}
            <div className="flex min-w-0 items-center gap-2">
              <ProviderInstanceIcon
                driverKind={provider?.driver ?? run.driver}
                displayName={providerLabel}
                accentColor={providerEntry?.accentColor}
                acpRegistryIconUrl={providerEntry?.acpRegistryIconUrl}
                showBadge={providerEntry?.accentColor !== undefined}
                badgeContent="none"
                className="size-5 shrink-0"
                iconClassName="size-5"
              />
              <select
                className={cn(
                  "min-w-0 flex-1 cursor-pointer rounded-md border border-border/70 bg-card px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  multiple ? "h-11 sm:h-7" : "h-7",
                )}
                aria-label={t("Dependency run")}
                value={run.id}
                onChange={(event) => {
                  if (multiple && event.target.value === "all") {
                    setSelectedRunId(null);
                    return;
                  }
                  setSelectedRunId(event.target.value);
                  setSelection(null);
                }}
              >
                {multiple ? <option value="all">{t("All tasks")}</option> : null}
                {runs.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {multiple ? omoDagRunTitle(candidate) : candidate.name}
                  </option>
                ))}
              </select>
              <RunStatusPill status={run.status} />
            </div>
            <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2">
              <span className="flex min-w-0 flex-1 items-center gap-1 text-2xs text-muted-foreground">
                <span className="min-w-0 truncate" title={providerLabel}>
                  {providerLabel}
                </span>
                <span aria-hidden className="text-muted-foreground/40">
                  ·
                </span>
                <span className="shrink-0 rounded bg-muted/60 px-1 py-px text-3xs tabular-nums">
                  {t("Generation {generation}", { generation: run.generation })}
                </span>
              </span>
              <GraphPresentationToggle
                view={view}
                onChange={(nextView) => {
                  setView(nextView);
                  if (compactPhone && nextView === "graph") {
                    openExpanded(run.id, expandButtonId);
                  }
                }}
              />
            </div>
            {run.truncated ? (
              <div className="mt-1.5">
                <TruncatedGraphNotice />
              </div>
            ) : null}
          </div>
          {renderRunContent(run, 0, true)}
        </>
      )}
      <Dialog
        open={expandedRun !== undefined}
        onOpenChange={(open, eventDetails) => {
          if (open) return;
          if (eventDetails.reason === "escape-key" && isContextMenuOpen()) {
            eventDetails.cancel();
            return;
          }
          closeExpanded();
        }}
      >
        <DialogPrimitive.Portal>
          <DialogBackdrop />
          <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-center justify-center">
            <DialogPrimitive.Popup
              finalFocus={() => document.getElementById(expandReturnFocusId)}
              data-slot="dialog-popup"
              data-omo-dag-expanded
              className="relative flex h-[90vh] w-[94vw] min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-2xl/40 outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 max-sm:size-full max-sm:rounded-none max-sm:border-0 max-sm:pt-safe max-sm:pr-safe max-sm:pb-safe max-sm:pl-safe"
            >
              {expandedRun ? (
                <ExpandedGraphContent
                  run={expandedRun}
                  environmentId={environmentId}
                  allRuns={runs}
                  selectedNode={selectedGraphNode(expandedRun, selection)}
                  onSelect={(nodeId) => setSelection({ runId: expandedRun.id, nodeId })}
                  onOpenNode={(runId, nodeId) => {
                    openRun(runId, nodeId);
                    setExpandedRunId(runId);
                  }}
                  onClose={closeExpanded}
                />
              ) : null}
            </DialogPrimitive.Popup>
          </DialogPrimitive.Viewport>
        </DialogPrimitive.Portal>
      </Dialog>
    </ThreadDetailsSection>
  );
}

export function OmoDagPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const thread = useQuietThreadProjection(scopeThreadRef(props.environmentId, props.threadId));
  const providers = useEnvironmentProviders().get(props.environmentId) ?? EMPTY_PROVIDERS;
  const turnRuns = thread?.projection.runs ?? [];
  const currentTurnId = latestOmoDagTurnId(turnRuns);
  const runs = deriveOmoDagRuns(thread?.projection.subagents ?? []).map((run) => {
    const provider = providers.find((candidate) => candidate.instanceId === run.providerInstanceId);
    if (!provider || provider.models.length === 0) return run;

    const modelNames = new Map(provider.models.map((model) => [model.slug, model.name]));
    return {
      ...run,
      nodes: run.nodes.map((node) => {
        const name = node.model === undefined ? undefined : modelNames.get(node.model);
        return name === undefined ? node : { ...node, model: name };
      }),
    };
  });
  if (runs.length === 0) return null;
  return (
    <OmoDagRunsPanel
      key={`${props.environmentId}:${props.threadId}`}
      runs={runs}
      environmentId={props.environmentId}
      threadId={props.threadId}
      providers={providers}
      currentTurnId={currentTurnId}
      turnRuns={turnRuns}
    />
  );
}
