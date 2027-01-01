import {
  type KnowledgeChange,
  type KnowledgeSnapshot,
  type ModelSelection,
  type TaskParticipant,
  type TaskRole,
  type TaskTeamInput,
  type KnowledgeTodoTask,
  KnowledgeError,
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadShell,
  type Project,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { isAbsolutePath } from "@t3tools/shared/path";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type { KnowledgeScope } from "./ProjectKnowledge.ts";
import * as ProjectService from "./ProjectService.ts";

export function knowledgeScopeForProject(
  projectId: ProjectId,
  project: Option.Option<Project>,
  stateDir: string,
  attachmentsDir?: string,
): Effect.Effect<KnowledgeScope, KnowledgeError> {
  if (
    Option.isNone(project) ||
    project.value.id !== projectId ||
    project.value.deletedAt !== null ||
    !isAbsolutePath(project.value.workspaceRoot)
  ) {
    return Effect.fail(new KnowledgeError({ message: "Project is unavailable." }));
  }
  return Effect.succeed({
    stateDir,
    projectId,
    workspaceRoot: project.value.workspaceRoot,
    ...(attachmentsDir ? { attachmentsDir } : {}),
  });
}

export const resolveKnowledgeScope = Effect.fn("KnowledgeAccess.resolveKnowledgeScope")(function* (
  projectId: ProjectId,
) {
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(
    Effect.tapError((cause) => Effect.logError("Could not read the project.", cause)),
    Effect.mapError(() => new KnowledgeError({ message: "Could not read the project." })),
  );
  const { stateDir, attachmentsDir } = yield* ServerConfig.ServerConfig;
  return yield* knowledgeScopeForProject(projectId, project, stateDir, attachmentsDir);
});

type KnowledgeThread = Pick<OrchestrationV2ThreadShell, "projectId" | "deletedAt">;

export function sameSelection(a: ModelSelection, b: ModelSelection) {
  return (
    a.instanceId === b.instanceId &&
    a.model === b.model &&
    (a.options?.length ?? 0) === (b.options?.length ?? 0) &&
    (a.options ?? []).every(
      ({ id, value }, index) => b.options?.[index]?.id === id && b.options[index]?.value === value,
    )
  );
}

function authorizedModels(role: TaskRole, member: TaskParticipant, managed: boolean) {
  if (!managed)
    return !member.fallbacks?.length && (!role.model || sameSelection(role.model, member.model));
  const allowed = [role.model ?? member.model, ...(role.fallbacks ?? [])];
  const selected = [member.model, ...(member.fallbacks ?? [])];
  return (
    new Set(selected.map((m) => JSON.stringify([m.instanceId, m.model]))).size ===
      selected.length && selected.every((m) => allowed.some((a) => sameSelection(a, m)))
  );
}

function validRecipe(data: KnowledgeSnapshot, team: TaskTeamInput) {
  if (
    team.experience !== undefined ||
    team.delivery !== undefined ||
    team.teamScope !== undefined ||
    team.consultation !== undefined
  )
    return false;
  if (team.team) {
    const profile = [...(data.teams ?? []), ...(data.globalTeams ?? [])].find(
      (t) => t.id === team.team?.id,
    );
    return (
      !!profile &&
      team.recipe === undefined &&
      profile.name === team.team.name &&
      profile.description === team.team.description &&
      profile.strategy === team.team.strategy &&
      profile.isDefault === team.team.isDefault &&
      profile.nativeParallel === team.team.nativeParallel &&
      profile.maxActiveTasks === team.team.maxActiveTasks &&
      profile.workerLimit === team.team.workerLimit &&
      profile.leadId === team.team.leadId &&
      profile.leadId === (team.lead?.id ?? null) &&
      !team.lead?.assignment &&
      profile.maxSteps === team.maxSteps &&
      profile.maxSteps === team.team.maxSteps &&
      profile.parallelism === team.parallelism &&
      profile.parallelism === team.team.parallelism &&
      profile.maxCostUsd === team.maxCostUsd &&
      profile.maxCostUsd === team.team.maxCostUsd &&
      team.mode === (profile.strategy === "sequence" ? "sequence" : "parallel") &&
      team.participants.length === profile.members.length &&
      team.team.members.length === profile.members.length &&
      profile.members.every((member, i) => {
        const saved = team.team?.members[i];
        const worker = team.participants[i];
        return (
          member.roleId === saved?.roleId &&
          member.required === saved.required &&
          member.assignment === saved.assignment &&
          worker?.id === member.roleId &&
          worker.assignment === sanitizeLinkedPrompt(member.assignment).text
        );
      })
    );
  }
  if (!team.recipe)
    return (
      team.maxCostUsd === undefined && team.maxSteps === undefined && team.parallelism === undefined
    );
  if (
    team.lead?.worktree ||
    team.participants.some((member) => member.worktree || !member.specialty)
  )
    return false;
  if (team.lead ? team.lead.specialty !== "orchestrator" : team.recipe !== "quick") return false;
  const roles = team.participants.map((p) => p.specialty);
  if (team.recipe === "council") {
    return (
      team.mode === "parallel" &&
      team.lead?.runtimeMode === "approval-required" &&
      team.participants.every(
        (p) => p.runtimeMode === "approval-required" && !p.fallbacks?.length,
      ) &&
      team.participants.length >= 2 &&
      new Set(team.participants.map((p) => p.model.model.split("/").at(-1)?.trim().toLowerCase()))
        .size === team.participants.length
    );
  }
  if (
    team.mode !== "sequence" ||
    new Set(roles).size !== roles.length ||
    roles.includes("orchestrator")
  )
    return false;
  const required = roles.filter(
    (role) => role !== "explorer" && role !== "oracle" && role !== "librarian",
  );
  switch (team.recipe) {
    case "quick":
      return required.join() === "engineer";
    case "ui":
      return required.join() === "designer,qa" || required.join() === "designer,reviewer,qa";
    case "standard":
    case "complex":
      return required.join() === "engineer,reviewer,qa";
  }
}

export function taskTeamReady(
  data: KnowledgeSnapshot,
  team: TaskTeamInput,
  revision: string,
  chat = false,
  runningId?: string,
) {
  const task = data.entries.find((e) => e.id === team.taskId && e.kind === "todo");
  if (!validRecipe(data, team) || data.revision !== revision) return false;
  if (
    team.followThrough &&
    (chat ||
      team.mode !== "sequence" ||
      team.team ||
      team.recipe ||
      team.lead ||
      team.participants.length !== 1 ||
      (team.followThrough.boundToOwner && task?.task?.ownerId !== team.participants[0]?.id) ||
      task?.task?.budget)
  )
    return false;
  if (chat) {
    if (
      task ||
      team.attachmentIds ||
      (!team.team && (team.recipe || team.lead || team.participants.length !== 1))
    )
      return false;
  } else if (
    !task ||
    task.done ||
    task.task?.archivedAt ||
    task.task?.submittedAt ||
    (team.team &&
      task.task?.ownerTeamId &&
      task.task.ownerTeamId !== team.team.id &&
      !task.task.collaboratorTeamIds?.includes(team.team.id)) ||
    ((task.task?.runs?.length ?? 0) >= 200 &&
      !task.task?.runs?.some((run) => run.id === runningId)) ||
    task.title !== team.title ||
    (task.task?.attachments?.length ?? 0) !== (team.attachmentIds?.length ?? 0) ||
    team.attachmentIds?.some((id, index) => task.task?.attachments?.[index]?.id !== id) ||
    task.dependsOn.some((id) => !data.entries.some((e) => e.id === id && e.done))
  )
    return false;
  const members = team.lead ? [team.lead, ...team.participants] : team.participants;
  return (
    new Set(members.map((r) => r.id)).size === members.length &&
    members.every((member) => {
      const role = (data.taskRoles ?? [])
        .concat(data.globalTaskRoles ?? [])
        .find((r) => r.id === member.id);
      return (
        role &&
        (!team.followThrough || role.budget === null) &&
        role.name === member.name &&
        sanitizeLinkedPrompt(role.instructions).text === member.role &&
        role.runtimeMode === member.runtimeMode &&
        role.worktree === member.worktree &&
        role.concurrency === member.concurrency &&
        (role.skills === "all" || member.skills === "all"
          ? role.skills === member.skills
          : role.skills.length === member.skills.length &&
            role.skills.every((s, i) => s === member.skills[i])) &&
        (!(team.recipe || team.team) || role.specialty === member.specialty) &&
        (!team.team || !role.model || sameSelection(role.model, member.model)) &&
        authorizedModels(role, member, Boolean(team.recipe || team.team))
      );
    })
  );
}

export const validateTaskSettlement = Effect.fn("KnowledgeAccess.validateTaskSettlement")(
  function* <R>(
    executions: NonNullable<KnowledgeTodoTask["executions"]>,
    readRuns: (
      threadId: ThreadId,
    ) => Effect.Effect<
      readonly { userMessageId: string; status: OrchestrationV2RunStatus }[],
      KnowledgeError,
      R
    >,
  ) {
    const byThread = new Map<ThreadId, Set<string>>();
    for (const { threadId, messageId } of executions) {
      const ids = byThread.get(threadId) ?? new Set<string>();
      ids.add(messageId);
      byThread.set(threadId, ids);
    }
    for (const [threadId, messages] of byThread) {
      const runs = yield* readRuns(threadId);
      if (
        runs.some(
          (run) =>
            messages.has(run.userMessageId) &&
            ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES.some((status) => status === run.status),
        )
      ) {
        return yield* new KnowledgeError({ message: "Wait for active work before accepting." });
      }
    }
  },
);

const taskRuns = (projectId: ProjectId) => (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const shell = yield* threads.getThreadShell(threadId);
    if (!shell || shell.deletedAt !== null || shell.projectId !== projectId) return [];
    const records = yield* threads.getThreadRecords(threadId, ["runs"]);
    return records.runs;
  }).pipe(
    Effect.tapError((cause) => Effect.logError("Could not check active task runs.", cause)),
    Effect.mapError(() => new KnowledgeError({ message: "Could not read the thread." })),
  );

export function makeValidateKnowledgeChange<R>(
  readThread: (threadId: ThreadId) => Effect.Effect<KnowledgeThread | null, KnowledgeError, R>,
) {
  const validateThread = Effect.fn("KnowledgeAccess.validateThread")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const thread = yield* readThread(threadId);
    if (thread === null || thread.deletedAt !== null || thread.projectId !== projectId) {
      return yield* new KnowledgeError({ message: "Thread is unavailable in this project." });
    }
  });

  return Effect.fn("KnowledgeAccess.validateKnowledgeChange")(function* (
    projectId: ProjectId,
    change: KnowledgeChange,
  ) {
    if (change.type === "pin") {
      yield* validateThread(projectId, change.threadId);
    } else if (change.type === "task") {
      if (change.action === "assign") yield* validateThread(projectId, change.threadId);
      if (change.action === "saveResult" && change.source)
        yield* validateThread(projectId, change.source.threadId);
      if (change.action === "references") {
        for (const link of change.links) {
          if (link.kind !== "workflowRun" && !link.threadId) {
            return yield* new KnowledgeError({ message: "Missing thread reference." });
          }
          if (link.threadId) yield* validateThread(projectId, link.threadId);
        }
      }
    } else if (change.type === "create" || change.type === "update") {
      const { source, threadId } = change.fields;
      if (threadId != null) yield* validateThread(projectId, threadId);
      if (source != null && source.threadId !== threadId) {
        yield* validateThread(projectId, source.threadId);
      }
    }
  });
}

export const validateKnowledgeChange = makeValidateKnowledgeChange((threadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    return yield* threads.getThreadShell(threadId).pipe(
      Effect.tapError((cause) => Effect.logError("Could not read the thread.", cause)),
      Effect.mapError(() => new KnowledgeError({ message: "Could not read the thread." })),
    );
  }),
);

export const checkTaskSettlement = (projectId: ProjectId, task: KnowledgeTodoTask) =>
  validateTaskSettlement(task.executions ?? [], taskRuns(projectId));

export const checkRoleCapacity = Effect.fn("KnowledgeAccess.checkRoleCapacity")(function* (
  projectId: ProjectId,
  snapshot: KnowledgeSnapshot,
  roleId: string,
) {
  const role = (snapshot.taskRoles ?? [])
    .concat(snapshot.globalTaskRoles ?? [])
    .find((r) => r.id === roleId);
  if (!role) return yield* new KnowledgeError({ message: "Unknown task role." });
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  let count = 0;
  const byThread = new Map<ThreadId, Set<string>>();
  for (const entry of snapshot.entries) {
    count +=
      entry.task?.reservations?.filter(
        (r) => r.roleId === roleId && Date.parse(r.at) > now - 120000,
      ).length ?? 0;
    for (const turn of entry.task?.executions ?? []) {
      if (turn.request?.roleId !== roleId) continue;
      const ids = byThread.get(turn.threadId) ?? new Set<string>();
      ids.add(turn.messageId);
      byThread.set(turn.threadId, ids);
    }
  }
  for (const [threadId, ids] of byThread) {
    const runs = yield* taskRuns(projectId)(threadId);
    count += runs.filter(
      (r) =>
        ids.has(r.userMessageId) &&
        ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES.some((status) => status === r.status),
    ).length;
    if (count >= role.concurrency)
      return yield* new KnowledgeError({ message: "Task role is busy." });
  }
});
