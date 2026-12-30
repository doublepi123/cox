import {
  summarizeTurnUsage,
  type ThreadUsagePrices,
} from "@t3tools/client-runtime/state/thread-usage";
import {
  TASK_TEAM_WORKFLOW,
  TaskTeamInput,
  type ModelSelection,
  type TaskParticipant,
  type WorkflowInspection,
  type WorkflowRunDetail,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeTeam = Schema.decodeUnknownOption(TaskTeamInput);
const decodeResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      accepted: Schema.NullOr(Schema.Boolean),
      rework: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      projectId: Schema.String,
      taskId: Schema.String,
      recipe: Schema.String,
      evidence: Schema.String,
      lesson: Schema.String,
      teamId: Schema.optionalKey(Schema.String),
      sources: Schema.optionalKey(
        Schema.Array(Schema.Struct({ roleId: Schema.String, step: Schema.String })),
      ),
    }),
  ),
);

function teamResult(team: TaskTeamInput, { run }: WorkflowRunDetail) {
  if ((!team.recipe && !team.team) || run.status !== "completed" || typeof run.result !== "string")
    return null;
  const marker = "COX_TEAM_RESULT:";
  const last = run.result.trimEnd().split("\n").at(-1);
  if (!last?.startsWith(marker)) return null;
  const result = Option.getOrUndefined(decodeResult(last.slice(marker.length)));
  if (
    !result ||
    result.projectId !== team.projectId ||
    result.taskId !== team.taskId ||
    result.recipe !== (team.team ? "team" : team.recipe) ||
    result.teamId !== team.team?.id
  )
    return null;
  return result;
}

export function inspectTeam(
  detail: WorkflowRunDetail,
  inspection: WorkflowInspection,
  scope: Pick<TaskTeamInput, "projectId" | "taskId"> & {
    readonly prices: ThreadUsagePrices | null;
  },
) {
  const team = Option.getOrUndefined(decodeTeam(inspection.input));
  if (
    !team ||
    detail.run.workflow !== TASK_TEAM_WORKFLOW ||
    team.projectId !== scope.projectId ||
    team.taskId !== scope.taskId
  )
    return undefined;
  const report = teamResult(team, detail);
  const acceptance = report?.accepted ?? null;
  const byJob = new Map(report?.sources?.map((s) => [s.step.replace(/-alt-\d+$/u, ""), s.roleId]));
  const usage = Map.groupBy(inspection.agentUsage ?? [], (entry) => entry.step);
  const observations = detail.steps.flatMap((step) => {
    if (step.kind !== "agent") return [];
    const match = /^(redo-)?(plan|review|work-(\d+))(?:-alt-([1-3]))?$/u.exec(step.name);
    if (!match) return [];
    const job = step.name.replace(/-alt-\d+$/u, "");
    const member = !match[3]
      ? team.lead
      : team.team?.strategy === "adaptive"
        ? team.participants.find((role) => role.id === byJob.get(job))
        : team.participants[Number(match[3]) - 1];
    if (!member) return [];
    const candidates = [member.model, ...(member.fallbacks ?? [])].filter(
      (item, index, all) =>
        all.findIndex(
          (other) => other.instanceId === item.instanceId && other.model === item.model,
        ) === index,
    );
    const model = candidates[Number(match[4] ?? 0)];
    const duration = step.endedAt ? Date.parse(step.endedAt) - Date.parse(step.startedAt) : NaN;
    const charges = (usage.get(step.name) ?? []).flatMap((entry) =>
      entry.turns
        .filter((turn) => !turn.localCommand)
        .map((turn) => {
          const amount = summarizeTurnUsage([turn], entry.model, scope.prices);
          const models = turn.models?.length ? turn.models : [entry.model];
          return {
            reported: amount.reportedCostUsd,
            estimated: amount.reportedCostUsd === null ? amount.costUsd : null,
            matches: models.length === 1 && models[0] === model?.model,
            partial: step.attempts !== 1 || amount.partial || turn.hasSubagents,
          };
        }),
    );
    return [
      {
        runId: detail.run.runId,
        cancelled: detail.run.status === "cancelled",
        role: member.id,
        name: member.name,
        specialty: member.specialty,
        model: charges.every((charge) => charge.matches) ? model : undefined,
        job,
        success: step.status === "completed",
        redo: Boolean(match[1]),
        duration: duration >= 0 ? duration : null,
        acceptance,
        charges,
      },
    ];
  });
  return observations;
}

type Observations = NonNullable<ReturnType<typeof inspectTeam>>;
type Observation = Observations[number];
export type TeamHistoryEntry = WorkflowRunDetail & {
  readonly observations?: Observations;
};
export type TeamHistory = ReadonlyMap<string, TeamHistoryEntry> & {
  readonly loading?: boolean;
  readonly retry?: () => void;
};

function total(values: readonly (number | null)[]) {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

function summarize(steps: readonly Observation[]) {
  const runs = Map.groupBy(
    steps.filter((step) => !step.cancelled),
    (step) => step.runId,
  );
  const tasks = [...runs.values()];
  const charges = steps.flatMap((step) => step.charges);
  const successes = tasks.filter((task) =>
    [...Map.groupBy(task, (step) => step.job).values()].every((job) =>
      job.some((step) => step.success),
    ),
  );
  const verified = tasks.filter(
    (task) => task[0]?.acceptance != null && task.some((step) => step.success),
  );
  return {
    tasks: tasks.length,
    successes: successes.length,
    verified: verified.length,
    accepted: verified.filter((task) => task[0]?.acceptance).length,
    reworked: tasks.filter((task) => task.some((step) => step.redo)).length,
    duration: total(steps.map((step) => step.duration)),
    missingTime: steps.some((step) => step.duration === null),
    reported: total(charges.map((charge) => charge.reported)),
    estimated: total(charges.map((charge) => charge.estimated)),
    incomplete:
      steps.some((step) => !step.charges.length) ||
      charges.some((charge) => charge.partial || (charge.reported ?? charge.estimated) === null),
  };
}

export function teamRoleStats(details: TeamHistory) {
  const steps = [...details.values()].flatMap((detail) => detail.observations ?? []);
  return [...Map.groupBy(steps, (step) => step.role)].map(([role, rows]) => ({
    role,
    name: rows[0]?.name,
    ...summarize(rows),
  }));
}

function selectionKey(selection: ModelSelection) {
  return JSON.stringify([selection.instanceId, selection.model, selection.options ?? []]);
}

type Summary = ReturnType<typeof summarize>;

function outperforms(candidate: Summary, current: Summary) {
  if (candidate.tasks < 3 || current.tasks < 3) return false;
  const success = candidate.successes / candidate.tasks - current.successes / current.tasks;
  const rework = candidate.reworked / candidate.tasks - current.reworked / current.tasks;
  if (success < 0 || rework > 0 || candidate.successes < 3) return false;
  if (current.successes === 0 && candidate.successes === candidate.tasks) {
    return candidate.accepted === candidate.verified;
  }
  const checked = candidate.verified >= 3 && current.verified >= 3;
  if (!checked && (candidate.verified || current.verified)) return false;
  const acceptance = checked
    ? candidate.accepted / candidate.verified - current.accepted / current.verified
    : 0;
  if (acceptance < 0) return false;
  if (success >= 0.25 || acceptance >= 0.25 || (checked && rework <= -0.25)) return true;
  return (
    checked &&
    !current.incomplete &&
    !candidate.incomplete &&
    current.estimated === null &&
    candidate.estimated === null &&
    current.reported !== null &&
    current.reported > 0 &&
    candidate.reported !== null &&
    candidate.reported / candidate.tasks <= (current.reported / current.tasks) * 0.8
  );
}

export function rankTeamModels(member: TaskParticipant, details: TeamHistory): TaskParticipant {
  if (!member.fallbacks?.length || details.loading || details.retry) return member;
  const steps: Observation[] = [];
  for (const detail of details.values()) {
    if (!detail.observations) return member;
    for (const step of detail.observations) {
      if (
        !step.cancelled &&
        step.role === member.id &&
        step.specialty === member.specialty &&
        step.model
      )
        steps.push(
          step.specialty === "reviewer" || step.specialty === "qa"
            ? { ...step, acceptance: null, redo: false }
            : step,
        );
    }
  }
  const byModel = Map.groupBy(steps, (step) => step.model && selectionKey(step.model));
  const score = (selection: ModelSelection) =>
    summarize(byModel.get(selectionKey(selection)) ?? []);
  let best = member.model;
  for (const fallback of member.fallbacks) {
    if (outperforms(score(fallback), score(best))) best = fallback;
  }
  if (best === member.model) return member;
  return {
    ...member,
    model: best,
    fallbacks: [member.model, ...member.fallbacks.filter((model) => model !== best)],
  };
}
