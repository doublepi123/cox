import type { OrchestrationV2Run, RunId } from "@t3tools/contracts";
import {
  omoDagCounts,
  omoDagNodeCategory,
  type OmoDagFilter,
  type OmoDagGraphNode,
  type OmoDagRun,
} from "@t3tools/client-runtime/state/omoDag";

export type OmoDagScope = "session" | "turn";

export interface OmoDagUpstreamLink {
  readonly dependentNode: OmoDagGraphNode;
  readonly sourceRun: OmoDagRun;
  readonly sourceNode: OmoDagGraphNode;
}

export function latestOmoDagTurnId(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>,
): RunId | undefined {
  return runs.reduce<Pick<OrchestrationV2Run, "id" | "ordinal"> | null>(
    (best, run) => (best === null || run.ordinal >= best.ordinal ? run : best),
    null,
  )?.id;
}

function isIdentifierOnlyRunName(name: string, runId: string): boolean {
  if (name.length === 0 || name !== runId) return false;
  if (!/^[a-z0-9]+(?:[-_.:/][a-z0-9]+)*$/u.test(name)) return false;
  return /[0-9]/u.test(name) || /[-_.:/]/u.test(name);
}

export function omoDagRunTitle(run: OmoDagRun): string {
  const displayTitle = run.displayTitle?.trim();
  const name = run.name.trim();
  const identifierOnly = isIdentifierOnlyRunName(name, run.runId);
  if (name.length > 0 && name === run.runId && !identifierOnly) return name;
  if (
    displayTitle !== undefined &&
    displayTitle.length > 0 &&
    (displayTitle !== run.name || run.name !== run.runId)
  ) {
    return displayTitle;
  }
  if (name.length > 0 && !identifierOnly) return name;
  const firstMeaningfulNode = run.nodes.find((node) => node.label.trim().length > 0);
  if (firstMeaningfulNode === undefined) return run.name;
  const label = firstMeaningfulNode.label.trim();
  const conciseLabel = label.length <= 72 ? label : `${label.slice(0, 71).trimEnd()}…`;
  return run.nodes.length > 1 ? `${conciseLabel} +${run.nodes.length - 1}` : conciseLabel;
}

export function scopeOmoDagRuns(
  runs: ReadonlyArray<OmoDagRun>,
  scope: OmoDagScope,
  currentTurnId: string | undefined,
): ReadonlyArray<OmoDagRun> {
  if (scope === "session") return runs;
  if (currentTurnId === undefined) return [];
  return runs.filter((run) => run.turnId === currentTurnId);
}

export function filterOmoDagRuns(
  runs: ReadonlyArray<OmoDagRun>,
  filter: OmoDagFilter,
): ReadonlyArray<OmoDagRun> {
  if (filter === "all") return runs;
  return runs.filter((run) => run.nodes.some((node) => omoDagNodeCategory(node.state) === filter));
}

export function defaultOmoDagRunExpanded(run: OmoDagRun): boolean {
  return (
    run.status === "pending" ||
    run.status === "running" ||
    run.status === "paused" ||
    run.status === "failed" ||
    run.nodes.some((node) => node.state === "failed")
  );
}

export function omoDagCompletedCount(runs: ReadonlyArray<OmoDagRun>): number {
  return omoDagCounts(runs).completed;
}

export function resolveOmoDagUpstreamLinks(
  run: OmoDagRun,
  runs: ReadonlyArray<OmoDagRun>,
): ReadonlyArray<OmoDagUpstreamLink> {
  const links: OmoDagUpstreamLink[] = [];
  for (const dependentNode of run.nodes) {
    const upstream = dependentNode.upstreamTask;
    if (upstream === undefined) continue;
    const matches = runs.flatMap((candidate) => {
      if (
        candidate.id === run.id ||
        candidate.parentThreadId !== run.parentThreadId ||
        candidate.providerInstanceId !== run.providerInstanceId ||
        candidate.driver !== run.driver ||
        candidate.parentSessionId !== run.parentSessionId ||
        candidate.runId !== upstream.runId
      ) {
        return [];
      }
      return candidate.nodes
        .filter((node) => node.id === upstream.nodeId)
        .map((sourceNode) => ({ sourceRun: candidate, sourceNode }));
    });
    if (matches.length !== 1) continue;
    const match = matches[0]!;
    links.push({ dependentNode, sourceRun: match.sourceRun, sourceNode: match.sourceNode });
  }
  return links;
}
