import { useAtomValue } from "@effect/atom-react";
import { hasTeamHandoff } from "@t3tools/client-runtime/workflows";
import {
  AuthOrchestrationReadScope,
  TASK_TEAM_WORKFLOW,
  type KnowledgeSnapshot,
  type WorkflowInspection,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AtomRegistry } from "effect/reactivity";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useWorkflowStudio, type WorkflowStudio } from "../workflows/useWorkflowStudio";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { inspectTeam, type TeamHistory, type TeamHistoryEntry } from "./TeamInsights.logic";

type Section = Pick<KnowledgeSectionProps, "environmentId" | "projectId"> & {
  readonly data: Pick<KnowledgeSnapshot, "entries">;
};

function completedTeam({ run }: WorkflowRunDetail) {
  return (
    run.workflow === TASK_TEAM_WORKFLOW &&
    !hasTeamHandoff(run) &&
    (run.status === "completed" || run.status === "stopped" || run.status === "cancelled")
  );
}

function projectRuns(
  details: ReadonlyMap<string, WorkflowRunDetail>,
  entries: KnowledgeSnapshot["entries"],
  taskId: string,
) {
  const targets = new Map<string, string>();
  for (const [id, detail] of details) {
    if (detail.run.runId === id && completedTeam(detail)) targets.set(id, taskId);
  }
  const extra = entries
    .flatMap((entry) =>
      entry.kind === "todo" && entry.id !== taskId
        ? (entry.task?.runs?.map(({ id, at }) => ({ id, time: Date.parse(at), owner: entry.id })) ??
          [])
        : [],
    )
    .sort((a, b) => b.time - a.time);
  const limit = targets.size + 30;
  for (const { id, owner } of extra) {
    if (targets.size === limit) break;
    if (!details.has(id) && !targets.has(id)) targets.set(id, owner);
  }
  return JSON.stringify([...targets]);
}

const decodeTargets = Schema.decodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.String]))),
);

type Loaded = {
  readonly id: string;
  readonly owner: string;
  readonly detail: WorkflowRunDetail;
  readonly inspection: WorkflowInspection;
};
type Results = {
  readonly key: string;
  readonly rows: readonly (Loaded | null | undefined)[];
};

function loadHistory(
  environmentId: Section["environmentId"],
  targets: string,
  attempt: number,
  current: {
    readonly details: ReadonlyMap<string, WorkflowRunDetail>;
    readonly call: WorkflowStudio["call"];
  },
) {
  return Effect.forEach(
    decodeTargets(targets),
    ([id, owner]) =>
      Effect.gen(function* () {
        const local = current.details.get(id);
        const atom = serverEnvironment.workflowRun({ environmentId, input: { runId: id } });
        if (!local && attempt && appAtomRegistry.get(atom)._tag === "Failure")
          appAtomRegistry.refresh(atom);
        const detail =
          local ??
          (yield* AtomRegistry.getResult(appAtomRegistry, atom, { suspendOnWaiting: true }));
        if (detail.run.runId !== id) return undefined;
        if (!completedTeam(detail)) return null;
        const result = yield* Effect.tryPromise(() =>
          current.call({ action: "inspect", runId: id }),
        );
        if (result.runId !== id || !result.inspection) return undefined;
        return { id, owner, detail, inspection: result.inspection };
      }).pipe(
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => undefined),
      ),
    { concurrency: 4 },
  );
}

export function useTeamHistory(
  details: ReadonlyMap<string, WorkflowRunDetail>,
  { environmentId, projectId, data }: Section,
  taskId: string,
  enabled = true,
): TeamHistory {
  const { allowed, call } = useWorkflowStudio(environmentId);
  const prices = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const connected = useWorkflowEnvironmentIds().includes(environmentId);
  const [results, setResults] = useState<Results>();
  const [attempt, setAttempt] = useState(0);
  const targets = useMemo(
    () =>
      enabled && allowed && connected && canRead
        ? projectRuns(details, data.entries, taskId)
        : "[]",
    [enabled, allowed, connected, canRead, details, data.entries, taskId],
  );
  const key = JSON.stringify([environmentId, projectId, taskId, targets, attempt]);
  const requestContext = useEffectEvent(() => ({ details, call }));
  useEffect(() => {
    if (targets === "[]") return;
    const controller = new AbortController();
    const load = loadHistory(environmentId, targets, attempt, requestContext());
    void Effect.runPromiseExit(load, { signal: controller.signal }).then((exit) => {
      if (!controller.signal.aborted) {
        setResults({ key, rows: exit._tag === "Success" ? exit.value : [undefined] });
      }
    });
    return () => controller.abort();
  }, [targets, key, environmentId, attempt]);

  return useMemo(() => {
    const history = new Map<string, TeamHistoryEntry>();
    if (targets === "[]") return history;
    if (results?.key !== key) return Object.assign(history, { loading: true });
    for (const row of results.rows) {
      if (!row) continue;
      const observations = inspectTeam(row.detail, row.inspection, {
        projectId,
        taskId: row.owner,
        prices: prices ?? null,
      });
      if (observations) history.set(row.id, { ...row.detail, observations });
    }
    return results.rows.includes(undefined)
      ? Object.assign(history, { retry: () => setAttempt((value) => value + 1) })
      : history;
  }, [results, key, targets, projectId, prices]);
}
