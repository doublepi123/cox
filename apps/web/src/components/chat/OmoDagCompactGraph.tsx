import { omoDagNodeCategory, type OmoDagFilter } from "@t3tools/client-runtime/state/omoDag";
import { Maximize2Icon } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import type { OmoDagLayout, OmoDagLayoutNode } from "./OmoDagPanel.layout";

const ROW_HEIGHT = 40;
const ROW_GAP = 4;
const CONTENT_BOTTOM_PADDING = 6;
const ROW_RIGHT_PADDING = 6;
const WAVE_LABEL_HEIGHT = 16;
const FIRST_WAVE_LABEL_HEIGHT = 24;
const WAVE_GAP = 4;
const RAIL_WIDTH = 26;
const LANE_COUNT = 4;
const LANE_BASE = 3;
const LANE_STEP = 4;
const SCROLL_TOP_INSET = 24;

interface CompactWave {
  readonly index: number;
  readonly labelTop: number;
  readonly nodes: ReadonlyArray<{ readonly layoutNode: OmoDagLayoutNode; readonly top: number }>;
}

interface CompactEdge {
  readonly edge: OmoDagLayout["edges"][number];
  readonly lane: number;
}

export function OmoDagCompactGraph({
  layout,
  selectedNodeId,
  filter,
  renderNode,
  expandButtonId,
  onExpand,
}: {
  readonly layout: OmoDagLayout;
  readonly selectedNodeId: string | undefined;
  readonly filter: OmoDagFilter;
  readonly renderNode: (node: OmoDagLayoutNode) => ReactNode;
  readonly expandButtonId: string;
  readonly onExpand: () => void;
}) {
  const { t } = useTranslation();
  const markerBase = useId().replaceAll(":", "");
  const scrollRef = useRef<HTMLDivElement>(null);

  const waves: CompactWave[] = [];
  let cursor = 0;
  layout.waves.forEach((wave, wavePosition) => {
    if (wave.nodes.length === 0) return;
    const labelTop = cursor;
    const labelHeight = wavePosition === 0 ? FIRST_WAVE_LABEL_HEIGHT : WAVE_LABEL_HEIGHT;
    cursor += labelHeight;
    const nodes = wave.nodes.map((layoutNode, nodePosition) => {
      const top = cursor;
      cursor += ROW_HEIGHT;
      if (nodePosition < wave.nodes.length - 1) cursor += ROW_GAP;
      return { layoutNode, top };
    });
    waves.push({ index: wave.index, labelTop, nodes });
    if (wavePosition < layout.waves.length - 1) cursor += WAVE_GAP;
  });
  const contentHeight = cursor;

  const rowTops = new Map<string, number>();
  for (const wave of waves) {
    for (const row of wave.nodes) rowTops.set(row.layoutNode.node.id, row.top);
  }

  const matchingNodeIds = new Set(
    layout.nodes
      .filter(({ node }) => filter === "all" || omoDagNodeCategory(node.state) === filter)
      .map(({ node }) => node.id),
  );
  const hasEdges = layout.edges.length > 0;

  const outgoingCounts = new Map<string, number>();
  const incomingCounts = new Map<string, number>();
  const compactEdges: CompactEdge[] = layout.edges.map((edge) => {
    const outgoing = outgoingCounts.get(edge.from) ?? 0;
    const incoming = incomingCounts.get(edge.to) ?? 0;
    outgoingCounts.set(edge.from, outgoing + 1);
    incomingCounts.set(edge.to, incoming + 1);
    return { edge, lane: (outgoing + incoming) % LANE_COUNT };
  });

  const selectedRowTop = selectedNodeId === undefined ? undefined : rowTops.get(selectedNodeId);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || selectedNodeId === undefined || selectedRowTop === undefined) return;
    const row = container.querySelector<HTMLElement>(
      `[data-omo-dag-row="${CSS.escape(selectedNodeId)}"]`,
    );
    if (!row) return;
    const containerRect = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top < containerRect.top + SCROLL_TOP_INSET) {
      container.scrollTop -= containerRect.top + SCROLL_TOP_INSET - rowRect.top;
    } else if (rowRect.bottom > containerRect.bottom) {
      container.scrollTop += rowRect.bottom - containerRect.bottom;
    }
  }, [selectedNodeId, selectedRowTop]);

  return (
    <div
      ref={scrollRef}
      role="region"
      tabIndex={0}
      aria-label={t("Interactive dependency graph")}
      data-omo-dag-viewport
      data-omo-dag-compact
      className="relative max-h-80 min-w-0 overflow-x-hidden overflow-y-auto rounded-lg border border-border/70 bg-muted/15 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onDoubleClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("a, button, input, textarea, select")
        ) {
          return;
        }
        onExpand();
      }}
    >
      <div className="pointer-events-none sticky top-0 z-10 -mb-6 flex h-6 items-center justify-end pr-1">
        <button
          id={expandButtonId}
          type="button"
          aria-label={t("Expand graph")}
          title={t("Expand graph")}
          onClick={onExpand}
          className="pointer-events-auto inline-flex size-5 cursor-pointer items-center justify-center rounded-md border border-border/60 bg-background/90 text-muted-foreground shadow-xs outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
        >
          <Maximize2Icon aria-hidden className="size-3" />
        </button>
      </div>
      {layout.nodes.length === 0 ? (
        <p className="flex h-16 items-center justify-center text-xs text-muted-foreground">
          {t("No graph nodes")}
        </p>
      ) : (
        <div className="relative w-full" style={{ height: contentHeight + CONTENT_BOTTOM_PADDING }}>
          {hasEdges ? (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-0 overflow-visible"
              width={RAIL_WIDTH}
              height={Math.max(contentHeight + CONTENT_BOTTOM_PADDING, 1)}
              viewBox={`0 0 ${RAIL_WIDTH} ${Math.max(contentHeight + CONTENT_BOTTOM_PADDING, 1)}`}
            >
              <defs>
                <marker
                  id={`${markerBase}-edge`}
                  markerWidth="7"
                  markerHeight="7"
                  refX="7"
                  refY="4"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" className="fill-muted-foreground/55" />
                </marker>
                <marker
                  id={`${markerBase}-active`}
                  markerWidth="7"
                  markerHeight="7"
                  refX="7"
                  refY="4"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" className="fill-foreground/75" />
                </marker>
                <marker
                  id={`${markerBase}-critical`}
                  markerWidth="7"
                  markerHeight="7"
                  refX="7"
                  refY="4"
                  orient="auto"
                  markerUnits="userSpaceOnUse"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" className="fill-primary/80" />
                </marker>
              </defs>
              {compactEdges.map(({ edge, lane }) => {
                const sourceTop = rowTops.get(edge.from);
                const targetTop = rowTops.get(edge.to);
                if (sourceTop === undefined || targetTop === undefined) return null;
                const sourceY = sourceTop + ROW_HEIGHT / 2;
                const targetY = targetTop + ROW_HEIGHT / 2;
                const laneX = LANE_BASE + lane * LANE_STEP;
                const path = `M ${RAIL_WIDTH} ${sourceY} C ${laneX} ${sourceY}, ${laneX} ${targetY}, ${RAIL_WIDTH} ${targetY}`;
                const adjacentToSelected =
                  selectedNodeId !== undefined &&
                  (edge.from === selectedNodeId || edge.to === selectedNodeId);
                const tone = edge.critical ? "critical" : adjacentToSelected ? "active" : "edge";
                const dimmed =
                  filter !== "all" &&
                  (!matchingNodeIds.has(edge.from) || !matchingNodeIds.has(edge.to));
                return (
                  <g key={`${edge.from}:${edge.to}`} className={cn(dimmed && "opacity-20")}>
                    <path
                      d={path}
                      fill="none"
                      vectorEffect="non-scaling-stroke"
                      strokeWidth={edge.critical ? 2 : adjacentToSelected ? 1.75 : 1.25}
                      className={cn(
                        tone === "critical"
                          ? "stroke-primary/80"
                          : tone === "active"
                            ? "stroke-foreground/75"
                            : "stroke-muted-foreground/45",
                      )}
                      markerEnd={`url(#${markerBase}-${tone})`}
                      data-omo-dag-edge={`${edge.from}:${edge.to}`}
                    />
                  </g>
                );
              })}
            </svg>
          ) : null}
          {waves.map((wave) => (
            <div key={wave.index}>
              <span
                className="absolute text-2xs leading-4 font-medium tracking-wide text-muted-foreground/80 uppercase select-none"
                style={{
                  top:
                    wave.labelTop +
                    (wave.labelTop === 0 ? (FIRST_WAVE_LABEL_HEIGHT - WAVE_LABEL_HEIGHT) / 2 : 0),
                  left: hasEdges ? RAIL_WIDTH : 0,
                }}
              >
                {t("Wave {index}", { index: wave.index + 1 })}
              </span>
              {wave.nodes.map(({ layoutNode, top }) => {
                const node = layoutNode.node;
                const dimmed = !matchingNodeIds.has(node.id);
                const selected = selectedNodeId === node.id;
                return (
                  <div
                    key={node.id}
                    className={cn("absolute h-10 min-w-0", dimmed && "opacity-35 saturate-50")}
                    style={{
                      top,
                      left: hasEdges ? RAIL_WIDTH : 0,
                      right: ROW_RIGHT_PADDING,
                    }}
                    data-omo-dag-row={node.id}
                    data-selected={selected ? "true" : undefined}
                    data-dimmed={dimmed ? "true" : undefined}
                  >
                    {renderNode(layoutNode)}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
