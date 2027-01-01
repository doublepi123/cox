// The dispatcher behind the workflow studio RPC. It reads the catalog the engine publishes, sends
// starts through the engine's own admission, and hands project file work to the project files
// service. Actions that need catalog entries read it; history and project reads only check the
// cheap live service state, so a server with workflows off still refuses here without building
// every payload schema.
import {
  ThreadId,
  TASK_TEAM_WORKFLOW,
  WorkflowRequestError,
  type WorkflowStudioEntry,
  type WorkflowStudioInput,
  type WorkflowStudioResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProjectService from "../project/ProjectService.ts";
import { MANAGED_WORKFLOW_PREFIX } from "./ProjectWorkflowSnapshot.ts";
import { readProjectMappings } from "./WorkflowAdmission.ts";
import { matchesOrder, orderProblem } from "./TeamWorkflowOrder.ts";
import * as WorkflowProjects from "./WorkflowProjects.ts";
import type * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as WorkflowStudioStore from "./WorkflowStudioStore.ts";
import * as Workflows from "./Workflows.ts";

/** Why the old definition RPCs refuse to write `name`, when it is a managed project snapshot. */
export const managedWorkflowFileProblem = (
  name: string,
): { readonly message: string } | undefined =>
  name.startsWith(MANAGED_WORKFLOW_PREFIX)
    ? {
        message: `Files named ${MANAGED_WORKFLOW_PREFIX}* are managed snapshots of project workflows. Run the workflow in Projects instead.`,
      }
    : undefined;

const messageOf = (error: unknown): string => {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.length > 0
  ) {
    return error.message;
  }
  return String(error);
};

const requestError = (message: string) => new WorkflowRequestError({ message });

const toRequestError = (error: unknown) => requestError(messageOf(error));

/** Cheap state every live workflow service exposes; an off service refuses it with its message. */
const requireOn = (
  workflows: Workflows.Workflows["Service"],
): Effect.Effect<void, WorkflowRequestError> =>
  workflows.hooks.pipe(Effect.asVoid, Effect.mapError(toRequestError));

/** The engine's catalog, when its service has one. Off servers fail here with their message. */
const readCatalog = (
  workflows: Workflows.Workflows["Service"],
): Effect.Effect<Option.Option<ReadonlyArray<WorkflowStudioEntry>>, WorkflowRequestError> => {
  const catalog = workflows.catalog;
  return catalog === undefined
    ? Effect.succeedNone
    : catalog.pipe(Effect.asSome, Effect.mapError(toRequestError));
};

const requireEntry = (
  entries: ReadonlyArray<WorkflowStudioEntry>,
  input: { readonly workflow: string; readonly version: number; readonly fingerprint: string },
): Effect.Effect<WorkflowStudioEntry, WorkflowRequestError> => {
  const entry = entries.find(
    (candidate) => candidate.name === input.workflow && candidate.version === input.version,
  );
  if (entry === undefined) {
    return Effect.fail(
      requestError(
        `No workflow named ${input.workflow} at version ${input.version} is registered.`,
      ),
    );
  }
  if (entry.fingerprint !== input.fingerprint) {
    return Effect.fail(
      requestError(
        `Workflow ${input.workflow} at version ${input.version} has changed since it was inspected. Reload it and try again.`,
      ),
    );
  }
  return Effect.succeed(entry);
};

const requireOriginThread = (
  threadId: string,
): Effect.Effect<void, WorkflowRequestError, ProjectionStore.ProjectionStoreV2> =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const thread = yield* projections
      .findThread(ThreadId.make(threadId))
      .pipe(Effect.mapError((cause) => requestError(messageOf(cause))));
    if (thread === null) {
      return yield* requestError(`Thread ${threadId} was not found.`);
    }
    if (thread.deletedAt !== null) {
      return yield* requestError(`Thread ${threadId} was deleted.`);
    }
    if (thread.archivedAt != null) {
      return yield* requestError(`Thread ${threadId} was archived.`);
    }
  });

/**
 * Store a workflow's trigger switch, pinned to the content the person approved. Another
 * fingerprint starts the trigger over apart from the switch itself, so a later edit cannot
 * inherit an earlier approval's next or last fire.
 */
const setTriggerControl = Effect.fn("setTriggerControl")(function* (
  input: Extract<WorkflowStudioInput, { readonly action: "triggers" }>,
) {
  const existing = yield* WorkflowStudioStore.triggerControl(input.workflow);
  const same = existing?.fingerprint === input.fingerprint;
  yield* WorkflowStudioStore.saveTriggerControl({
    workflow: input.workflow,
    fingerprint: input.fingerprint,
    enabled: input.enabled,
    ...(same && input.enabled ? { nextAt: existing?.next_at ?? undefined } : {}),
    ...(same
      ? {
          lastAt: existing?.last_at ?? undefined,
          outcome: existing?.outcome ?? undefined,
          reason: existing?.reason ?? undefined,
          runId: existing?.run_id ?? undefined,
        }
      : {}),
  });
});

/** One workflow studio action, as the WS RPC hands it over. */
export const workflowStudio = Effect.fn("workflowStudio")(function* (
  input: WorkflowStudioInput,
): Effect.fn.Return<
  WorkflowStudioResult,
  WorkflowRequestError,
  | Workflows.Workflows
  | ProjectionStore.ProjectionStoreV2
  | ProjectService.ProjectService
  | WorkflowRuntime.WorkflowDefinitions
  | SqlClient.SqlClient
> {
  const workflows = yield* Workflows.Workflows;
  switch (input.action) {
    case "spaceTeam":
    case "chatTeam":
    case "taskTeam": {
      yield* requireOn(workflows);
      const catalog = yield* readCatalog(workflows);
      if (
        Option.isNone(catalog) ||
        catalog.value.some((entry) => entry.name === TASK_TEAM_WORKFLOW)
      )
        return yield* requestError("Task team workflow unavailable.");
      const threadId = input.action === "spaceTeam" ? undefined : input.threadId;
      if (
        input.team.followThrough &&
        (input.action !== "taskTeam" || input.intent || input.workflowStart)
      )
        return yield* requestError("Follow-through requires a task delivery to one role.");
      if (input.team.delivery !== undefined)
        return yield* requestError("Team delivery metadata is assigned by the server.");
      const order = input.action === "taskTeam" ? input.workflowStart : undefined;
      const delivery =
        input.action === "taskTeam" &&
        input.team.team &&
        !input.team.consultation &&
        input.intent !== "review";
      const files = delivery
        ? [...(yield* readProjectMappings().pipe(Effect.mapError(toRequestError))).values()].filter(
            (row) => row.project_id === input.team.projectId && row.file.length <= 512,
          )
        : [];
      const reviewFiles = files
        .filter(
          (row) =>
            !row.fingerprint ||
            !catalog.value.some(
              (entry) =>
                entry.projectId === input.team.projectId &&
                entry.file === row.file &&
                entry.fingerprint,
            ),
        )
        .map((row) => row.file)
        .slice(0, 32);
      if (order) {
        if (!delivery)
          return yield* requestError("Workflow starts require a delivery, not a consultation.");
        const problem = orderProblem(input.team, order);
        if (problem) return yield* requestError(problem);
        const selected = catalog.value.find(
          (entry) => entry.projectId === input.team.projectId && matchesOrder(entry, order),
        );
        if (!selected || !files.some((row) => row.file === selected.file && row.fingerprint))
          return yield* requestError(
            "Project workflow changed or is not trusted. Review it before dispatch.",
          );
      }
      const team = delivery
        ? {
            ...input.team,
            delivery: {
              ...(order ? { order } : {}),
              reviewFiles,
              workflows: catalog.value
                .filter(
                  (entry) =>
                    entry.projectId === input.team.projectId &&
                    (!order || matchesOrder(entry, order)) &&
                    entry.fingerprint &&
                    entry.version > 0 &&
                    !files.some((row) => row.file === entry.file && !row.fingerprint),
                )
                .toSorted((a, b) => b.version - a.version)
                .filter(
                  (entry, index, entries) =>
                    entries.findIndex((other) => other.name === entry.name) === index,
                )
                .slice(0, 32)
                .map(({ name, version, fingerprint, description }) => ({
                  name,
                  version,
                  fingerprint,
                  description: description.slice(0, 240),
                })),
            },
          }
        : input.team;
      const idempotencyKey =
        input.action === "spaceTeam"
          ? `team-space:${input.team.projectId}:${input.team.team?.id}:${input.key}`
          : input.action === "chatTeam"
            ? `chat:${input.threadId}:${input.key}`
            : `task:${input.team.projectId}:${input.team.taskId}:${input.key}`;
      return yield* workflows
        .start(TASK_TEAM_WORKFLOW, team, {
          idempotencyKey,
          version: 1,
          studio: {
            fingerprint: "cox-task-team-v1",
            ...(threadId ? { threadId, wake: false } : {}),
          },
        })
        .pipe(Effect.mapError(toRequestError));
    }
    case "catalog": {
      const entries = yield* readCatalog(workflows);
      return {
        entries: Option.match(entries, {
          onNone: () => [],
          onSome: (entries) => [...entries],
        }),
      };
    }
    case "inspect":
      yield* requireOn(workflows);
      return yield* WorkflowStudioStore.readInspection(input.runId);
    case "search":
      yield* requireOn(workflows);
      return yield* WorkflowStudioStore.searchStudioRuns(input.query);
    case "thread":
      yield* requireOn(workflows);
      return yield* WorkflowStudioStore.threadStudioRuns(input.threadId);
    case "pause":
      yield* workflows.pause(input.runId).pipe(Effect.mapError(toRequestError));
      return {};
    case "archive":
      yield* workflows
        .archive(input.runId, input.updatedAt, input.archived)
        .pipe(Effect.mapError(toRequestError));
      return {};
    case "recover":
      return yield* workflows.recover(input.runId).pipe(Effect.mapError(toRequestError));
    case "start": {
      if (input.workflow === TASK_TEAM_WORKFLOW)
        return yield* requestError("Start a task team from its task.");
      const entries = yield* readCatalog(workflows);
      if (Option.isSome(entries)) yield* requireEntry(entries.value, input);
      if (input.threadId !== undefined) yield* requireOriginThread(input.threadId);
      const started = yield* workflows
        .start(input.workflow, input.input, {
          idempotencyKey: input.key,
          version: input.version,
          studio: {
            fingerprint: input.fingerprint,
            ...(input.breakpoints === undefined ? {} : { breakpoints: input.breakpoints }),
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
            ...(input.wake === undefined ? {} : { wake: input.wake }),
          },
        })
        .pipe(Effect.mapError(toRequestError));
      return { runId: started.runId };
    }
    case "project":
    case "saveProject":
    case "trust":
      yield* requireOn(workflows);
      return yield* WorkflowProjects.projectAction(input);
    case "triggers": {
      const catalog = yield* readCatalog(workflows);
      if (Option.isNone(catalog)) {
        return yield* requestError("This server does not list its workflow catalog.");
      }
      const entries = catalog.value;
      const entry = yield* requireEntry(entries, input);
      const latest = entries
        .filter((candidate) => candidate.name === input.workflow)
        .reduce((newest, candidate) => Math.max(newest, candidate.version), input.version);
      if (entry.version !== latest) {
        return yield* requestError(
          `Automatic triggers for workflow ${input.workflow} can only be changed on its latest version (version ${latest}).`,
        );
      }
      yield* setTriggerControl(input);
      return {
        entries: entries.map((candidate) =>
          candidate.name === entry.name && candidate.version === entry.version
            ? { ...candidate, enabled: input.enabled }
            : candidate,
        ),
      };
    }
  }
});
