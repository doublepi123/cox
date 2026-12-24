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

export interface OmoDagDownstreamLink {
  readonly sourceNode: OmoDagGraphNode;
  readonly dependentRun: OmoDagRun;
  readonly dependentNode: OmoDagGraphNode;
}

export interface OmoDagDependentImpact {
  readonly dependentNodes: number;
  readonly dependentRuns: number;
}

export interface OmoDagRunDependencies {
  readonly upstreamLinks: ReadonlyArray<OmoDagUpstreamLink>;
  readonly downstreamLinks: ReadonlyArray<OmoDagDownstreamLink>;
  readonly dependentImpact: OmoDagDependentImpact;
}

interface OmoDagScopeIndex {
  readonly runsByRunId: Map<string, OmoDagRun[]>;
}

interface OmoDagDependencyIndex {
  readonly runs: ReadonlyArray<OmoDagRun>;
  readonly scopes: Map<string, OmoDagScopeIndex>;
  readonly nodesByRun: Map<OmoDagRun, Map<string, OmoDagGraphNode[]>>;
  readonly graphTargetsByRun: Map<OmoDagRun, Map<string, string[]>>;
  readonly upstreamLinksByRun: Map<OmoDagRun, OmoDagUpstreamLink[]>;
  readonly downstreamLinksByRun: Map<OmoDagRun, OmoDagDownstreamLink[]>;
  readonly downstreamLinksByRunNode: Map<OmoDagRun, Map<string, OmoDagDownstreamLink[]>>;
  readonly dependentImpactByRun: WeakMap<OmoDagRun, OmoDagDependentImpact>;
}

const EMPTY_UPSTREAM_LINKS: ReadonlyArray<OmoDagUpstreamLink> = [];
const EMPTY_DOWNSTREAM_LINKS: ReadonlyArray<OmoDagDownstreamLink> = [];
const dependencyIndexes = new WeakMap<ReadonlyArray<OmoDagRun>, OmoDagDependencyIndex>();

function sameOmoDagScope(left: OmoDagRun, right: OmoDagRun): boolean {
  return (
    left.parentThreadId === right.parentThreadId &&
    left.providerInstanceId === right.providerInstanceId &&
    left.driver === right.driver &&
    left.parentSessionId === right.parentSessionId
  );
}

function omoDagScopeKey(run: OmoDagRun): string {
  return JSON.stringify([
    run.parentThreadId,
    run.providerInstanceId,
    run.driver,
    run.parentSessionId,
  ]);
}

function appendToArrayMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing === undefined) map.set(key, [value]);
  else existing.push(value);
}

function buildWithinPoolGraphTargets(
  run: OmoDagRun,
  nodeIds: ReadonlySet<string>,
): Map<string, string[]> {
  const targets = new Map<string, string[]>();
  for (const edge of run.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) continue;
    appendToArrayMap(targets, edge.from, edge.to);
  }
  return targets;
}

function uniqueUpstreamSource(
  index: OmoDagDependencyIndex,
  scope: OmoDagScopeIndex | undefined,
  dependentRun: OmoDagRun,
  upstream: { readonly runId: string; readonly nodeId: string },
): { readonly sourceRun: OmoDagRun; readonly sourceNode: OmoDagGraphNode } | undefined {
  if (scope === undefined) return undefined;
  const candidates = scope.runsByRunId.get(upstream.runId);
  if (candidates === undefined) return undefined;
  let match: { readonly sourceRun: OmoDagRun; readonly sourceNode: OmoDagGraphNode } | undefined;
  for (const candidate of candidates) {
    if (candidate.id === dependentRun.id) continue;
    const sourceNodes = index.nodesByRun.get(candidate)?.get(upstream.nodeId);
    if (sourceNodes === undefined) continue;
    for (const sourceNode of sourceNodes) {
      if (match !== undefined) return undefined;
      match = { sourceRun: candidate, sourceNode };
    }
  }
  return match;
}

function buildOmoDagDependencyIndex(runs: ReadonlyArray<OmoDagRun>): OmoDagDependencyIndex {
  const scopes = new Map<string, OmoDagScopeIndex>();
  const nodesByRun = new Map<OmoDagRun, Map<string, OmoDagGraphNode[]>>();
  const graphTargetsByRun = new Map<OmoDagRun, Map<string, string[]>>();
  for (const run of runs) {
    const nodeIds = new Set<string>();
    const nodesById = new Map<string, OmoDagGraphNode[]>();
    for (const node of run.nodes) {
      nodeIds.add(node.id);
      appendToArrayMap(nodesById, node.id, node);
    }
    nodesByRun.set(run, nodesById);
    graphTargetsByRun.set(run, buildWithinPoolGraphTargets(run, nodeIds));
    const scopeKey = omoDagScopeKey(run);
    let scope = scopes.get(scopeKey);
    if (scope === undefined) {
      scope = { runsByRunId: new Map() };
      scopes.set(scopeKey, scope);
    }
    appendToArrayMap(scope.runsByRunId, run.runId, run);
  }
  const index: OmoDagDependencyIndex = {
    runs,
    scopes,
    nodesByRun,
    graphTargetsByRun,
    upstreamLinksByRun: new Map(),
    downstreamLinksByRun: new Map(),
    downstreamLinksByRunNode: new Map(),
    dependentImpactByRun: new WeakMap(),
  };
  for (const dependentRun of runs) {
    const scope = index.scopes.get(omoDagScopeKey(dependentRun));
    for (const dependentNode of dependentRun.nodes) {
      const upstream = dependentNode.upstreamTask;
      if (upstream === undefined) continue;
      const match = uniqueUpstreamSource(index, scope, dependentRun, upstream);
      if (match === undefined) continue;
      appendToArrayMap(index.upstreamLinksByRun, dependentRun, {
        dependentNode,
        sourceRun: match.sourceRun,
        sourceNode: match.sourceNode,
      });
      const downstreamLink: OmoDagDownstreamLink = {
        sourceNode: match.sourceNode,
        dependentRun,
        dependentNode,
      };
      appendToArrayMap(index.downstreamLinksByRun, match.sourceRun, downstreamLink);
      let byNode = index.downstreamLinksByRunNode.get(match.sourceRun);
      if (byNode === undefined) {
        byNode = new Map();
        index.downstreamLinksByRunNode.set(match.sourceRun, byNode);
      }
      appendToArrayMap(byNode, match.sourceNode.id, downstreamLink);
    }
  }
  return index;
}

function omoDagDependencyIndex(runs: ReadonlyArray<OmoDagRun>): OmoDagDependencyIndex {
  let index = dependencyIndexes.get(runs);
  if (index === undefined) {
    index = buildOmoDagDependencyIndex(runs);
    dependencyIndexes.set(runs, index);
  }
  return index;
}

function resolveUpstreamLinksFromIndex(
  index: OmoDagDependencyIndex,
  run: OmoDagRun,
): ReadonlyArray<OmoDagUpstreamLink> {
  const cached = index.upstreamLinksByRun.get(run);
  if (cached !== undefined) return cached;
  if (index.nodesByRun.has(run)) return EMPTY_UPSTREAM_LINKS;
  const scope = index.scopes.get(omoDagScopeKey(run));
  if (scope === undefined) return EMPTY_UPSTREAM_LINKS;
  const links: OmoDagUpstreamLink[] = [];
  for (const dependentNode of run.nodes) {
    const upstream = dependentNode.upstreamTask;
    if (upstream === undefined) continue;
    const match = uniqueUpstreamSource(index, scope, run, upstream);
    if (match === undefined) continue;
    links.push({ dependentNode, sourceRun: match.sourceRun, sourceNode: match.sourceNode });
  }
  return links;
}

function resolveDownstreamLinksFromIndex(
  index: OmoDagDependencyIndex,
  run: OmoDagRun,
): ReadonlyArray<OmoDagDownstreamLink> {
  const cached = index.downstreamLinksByRun.get(run);
  if (cached !== undefined) return cached;
  if (index.nodesByRun.has(run)) return EMPTY_DOWNSTREAM_LINKS;
  const links: OmoDagDownstreamLink[] = [];
  for (const dependentRun of index.runs) {
    if (dependentRun.id === run.id || !sameOmoDagScope(run, dependentRun)) continue;
    const scope = index.scopes.get(omoDagScopeKey(dependentRun));
    for (const dependentNode of dependentRun.nodes) {
      const upstream = dependentNode.upstreamTask;
      if (upstream === undefined || upstream.runId !== run.runId) continue;
      const sourceNode = run.nodes.find((node) => node.id === upstream.nodeId);
      if (sourceNode === undefined) continue;
      if (uniqueUpstreamSource(index, scope, dependentRun, upstream) === undefined) continue;
      links.push({ sourceNode, dependentRun, dependentNode });
    }
  }
  return links;
}

function dependentImpactFromIndex(
  index: OmoDagDependencyIndex,
  run: OmoDagRun,
): OmoDagDependentImpact {
  const cached = index.dependentImpactByRun.get(run);
  if (cached !== undefined) return cached;
  const sourceRunId = run.id;
  const visitedNodeKeys = new Set<string>();
  const dependentNodeKeys = new Set<string>();
  const dependentRunIds = new Set<string>();
  const queue: Array<{ readonly run: OmoDagRun; readonly nodeId: string }> = [];
  const fallbackGraphTargets = new Map<OmoDagRun, Map<string, string[]>>();
  const fallbackNodeLinks = new Map<OmoDagRun, Map<string, OmoDagDownstreamLink[]>>();
  const visit = (nodeRun: OmoDagRun, nodeId: string): void => {
    const key = `${nodeRun.id}\0${nodeId}`;
    if (visitedNodeKeys.has(key)) return;
    visitedNodeKeys.add(key);
    if (nodeRun.id !== sourceRunId) {
      dependentNodeKeys.add(key);
      dependentRunIds.add(nodeRun.id);
    }
    queue.push({ run: nodeRun, nodeId });
  };
  for (const node of run.nodes) visit(run, node.id);
  const linksForNode = (
    nodeRun: OmoDagRun,
    nodeId: string,
  ): ReadonlyArray<OmoDagDownstreamLink> => {
    if (index.nodesByRun.has(nodeRun)) {
      return index.downstreamLinksByRunNode.get(nodeRun)?.get(nodeId) ?? EMPTY_DOWNSTREAM_LINKS;
    }
    let byNode = fallbackNodeLinks.get(nodeRun);
    if (byNode === undefined) {
      byNode = new Map();
      for (const link of resolveDownstreamLinksFromIndex(index, nodeRun)) {
        appendToArrayMap(byNode, link.sourceNode.id, link);
      }
      fallbackNodeLinks.set(nodeRun, byNode);
    }
    return byNode.get(nodeId) ?? EMPTY_DOWNSTREAM_LINKS;
  };
  for (let position = 0; position < queue.length; position += 1) {
    const current = queue[position]!;
    let graphTargets = index.graphTargetsByRun.get(current.run);
    if (graphTargets === undefined) {
      graphTargets = fallbackGraphTargets.get(current.run);
      if (graphTargets === undefined) {
        const nodeIds = new Set<string>();
        for (const node of current.run.nodes) nodeIds.add(node.id);
        graphTargets = buildWithinPoolGraphTargets(current.run, nodeIds);
        fallbackGraphTargets.set(current.run, graphTargets);
      }
    }
    const targetNodeIds = graphTargets.get(current.nodeId);
    if (targetNodeIds !== undefined) {
      for (const targetNodeId of targetNodeIds) visit(current.run, targetNodeId);
    }
    for (const link of linksForNode(current.run, current.nodeId)) {
      if (link.dependentRun.id === sourceRunId) continue;
      visit(link.dependentRun, link.dependentNode.id);
    }
  }
  const impact = { dependentNodes: dependentNodeKeys.size, dependentRuns: dependentRunIds.size };
  index.dependentImpactByRun.set(run, impact);
  return impact;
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
  return resolveUpstreamLinksFromIndex(omoDagDependencyIndex(runs), run);
}

export function resolveOmoDagDownstreamLinks(
  run: OmoDagRun,
  runs: ReadonlyArray<OmoDagRun>,
): ReadonlyArray<OmoDagDownstreamLink> {
  return resolveDownstreamLinksFromIndex(omoDagDependencyIndex(runs), run);
}

export function omoDagDependentImpact(
  run: OmoDagRun,
  runs: ReadonlyArray<OmoDagRun>,
): OmoDagDependentImpact {
  return dependentImpactFromIndex(omoDagDependencyIndex(runs), run);
}

export function resolveOmoDagRunDependencies(
  run: OmoDagRun,
  runs: ReadonlyArray<OmoDagRun>,
): OmoDagRunDependencies {
  const index = omoDagDependencyIndex(runs);
  return {
    upstreamLinks: resolveUpstreamLinksFromIndex(index, run),
    downstreamLinks: resolveDownstreamLinksFromIndex(index, run),
    dependentImpact: dependentImpactFromIndex(index, run),
  };
}
