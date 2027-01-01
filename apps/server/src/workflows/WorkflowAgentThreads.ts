// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import {
  CommandId,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  TASK_TEAM_WORKFLOW,
  ThreadId,
} from "@t3tools/contracts";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { normalizeModelServiceSelection } from "@t3tools/shared/modelServices";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { teamBudgetAllowsNext } from "./WorkflowStepUsage.ts";
import { repeatedCommand } from "./RepeatedCommand.ts";
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";

import { ServerConfig } from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { launchThread } from "../orchestration-v2/ThreadMessageIntake.ts";
import {
  knowledgeScopeForProject,
  sameSelection,
  taskTeamReady,
} from "../project/KnowledgeAccess.ts";
import {
  prepareTaskAttachments,
  readAgentDirectory,
  readKnowledge,
} from "../project/ProjectKnowledge.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { isTaskFileSelection } from "./TaskTeamWorkflow.ts";
import {
  agentMessageId,
  isProjectPath,
  launchOnContinue,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import { linkedPullRequestReferences } from "./WorkflowForge.ts";
import { withoutRoutineSpans } from "@t3tools/shared/observability";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
const ISSUE_LINK_TIMEOUT = Duration.seconds(30);

const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isLaunchError = Schema.is(ThreadLaunch.ThreadLaunchError);

const refusalOf = (cause: unknown): string | undefined => {
  if (isRejected(cause) && typeof cause.cause === "string") return cause.cause;
  return isLaunchError(cause) ? refusalOf(cause.cause) : undefined;
};

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${refusalOf(cause) ?? (cause instanceof Error ? cause.message : String(cause))}`,
  });

const make = Effect.gen(function* () {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* Effect.serviceOption(ServerConfig);
  const storage = yield* Effect.all({
    config: Effect.succeed(config),
    fs: Effect.serviceOption(FileSystem.FileSystem),
    documents: Effect.serviceOption(DocumentText),
  }).pipe(Effect.map(Option.all));
  // What the agent opened or linked while it worked is part of what its step touched.
  const noteLinked = (threadId: ThreadId, sinceMillis: number | undefined) =>
    threads.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : Effect.forEach(linkedPullRequestReferences(shell, sinceMillis), noteReference, {
              discard: true,
            }),
      ),
      Effect.ignore,
    );
  const here = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const requireLocal = (environment: string | undefined) =>
    environment === undefined || environment === here
      ? Effect.void
      : Effect.fail(
          new WorkflowAgentError({
            reason: `Workflow agents can only run on this Cox server: ${environment}.`,
          }),
        );

  const projectDefaults = Effect.fn("WorkflowAgentThreads.projectDefaults")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project)) {
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} was not found.` });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings")),
    );
    return {
      project,
      defaults: resolveProjectSettings(current, projectId, project.value).settings,
    };
  });

  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  const agents = WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      const id = agentMessageId(input.key);
      yield* requireLocal(input.environment);
      const { taskFiles } = input;
      if (
        taskFiles !== undefined &&
        (!isTaskFileSelection(taskFiles) ||
          input.origin.workflow !== TASK_TEAM_WORKFLOW ||
          input.project !== taskFiles.projectId ||
          input.thread !== undefined)
      ) {
        return yield* new WorkflowAgentError({ reason: "Invalid task attachment scope." });
      }
      const commandId = CommandId.make(id);
      const messageId = MessageId.make(id);
      const outputSchema =
        input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema };
      const task = input.ownership;
      if (task) {
        if (
          !task.followThrough ||
          !input.managedTeam ||
          input.origin.workflow !== TASK_TEAM_WORKFLOW ||
          (input.thread === undefined && input.project !== task.projectId) ||
          Option.isNone(config)
        )
          return yield* new WorkflowAgentError({ reason: "Task owner scope is unavailable." });
        const { project } = yield* projectDefaults(task.projectId);
        const scope = yield* knowledgeScopeForProject(
          task.projectId,
          project,
          config.value.stateDir,
        ).pipe(Effect.mapError(failed("Cannot check task ownership")));
        const snapshot = yield* Effect.tryPromise({
          try: () => readKnowledge(scope),
          catch: failed("Cannot check task ownership"),
        });
        if (!taskTeamReady(snapshot, task, snapshot.revision, false, input.origin.runId))
          return yield* new WorkflowAgentError({
            reason:
              "The task or its owner's permissions changed. Review the task before continuing.",
          });
      }

      if (input.thread !== undefined) {
        if (input.launch !== undefined) return yield* launchOnContinue;
        const threadId = ThreadId.make(input.thread);
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the thread to continue")));
        if (shell === null || shell.deletedAt !== null) {
          return yield* new WorkflowAgentError({
            reason: `Thread ${input.thread} no longer exists, so it cannot be continued.`,
          });
        }
        if (
          input.managedTeam &&
          (shell.archivedAt !== null ||
            shell.workflowRun?.runId !== input.origin.runId ||
            shell.workflowRun.workflow !== input.origin.workflow ||
            shell.workflowRun.environmentId !== here ||
            (shell.workflowRun.workflow !== TASK_TEAM_WORKFLOW && !shell.workflowRun.managedTeam))
        ) {
          return yield* new WorkflowAgentError({
            reason: "Team continuation is outside this run.",
          });
        }
        if (task) {
          const [member] = task.participants;
          const { defaults } = yield* projectDefaults(task.projectId);
          if (
            !member ||
            shell.projectId !== task.projectId ||
            shell.runtimeMode !== member.runtimeMode ||
            shell.interactionMode !== "default" ||
            shell.createdBy !== "system" ||
            shell.creationSource !== "server" ||
            shell.latestRunStopRequested ||
            shell.status === "cancelled" ||
            shell.status === "interrupted" ||
            shell.status === "rolled_back" ||
            shell.pendingRuntimeRequest ||
            Boolean(shell.worktreePath) !== member.worktree ||
            !sameSelection(
              shell.modelSelection,
              normalizeModelServiceSelection(defaults, member.model),
            )
          )
            return yield* new WorkflowAgentError({
              reason: "Task thread stopped or changed. Check its current scope before continuing.",
            });
        }
        const guardFrom = task
          ? yield* threads
              .getThreadEventSequence(threadId)
              .pipe(Effect.mapError(failed("Cannot observe task progress")))
          : undefined;
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: input.prompt,
            attachments: [],
            mode: "queue",
            ...outputSchema,
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the thread")));
        return { threadId, turnId: sent.run.id, ...(guardFrom === undefined ? {} : { guardFrom }) };
      }

      if (input.project === undefined) {
        return yield* new WorkflowAgentError({
          reason: "An agent step needs a `project` to start in, or a `thread` to continue.",
        });
      }
      const projectId = taskFiles?.projectId ?? (yield* projectIdOf(input.project));
      const { project, defaults } = yield* projectDefaults(projectId);
      const configuredModelSelection: ModelSelection | undefined =
        input.model === undefined
          ? (resolveNewThreadModelSelection({
              defaultSelection: defaults.defaultModelSelection,
              fallbackSelection: defaults.fallbackModelSelection,
              providers: yield* providers.getProviders,
              settings: defaults,
              projectId,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            }).selection ?? undefined)
          : {
              instanceId: ProviderInstanceId.make(input.model.instanceId),
              model: input.model.model,
              ...(input.model.options === undefined ? {} : { options: input.model.options }),
            };
      if (configuredModelSelection === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Project ${input.project} has no default model. Give the agent step a \`model\`.`,
        });
      }
      const modelSelection = normalizeModelServiceSelection(defaults, configuredModelSelection);
      if (input.managedTeam) {
        const provider = (yield* providers.getProviders).find(
          (item) => item.instanceId === modelSelection.instanceId,
        );
        if (
          !provider ||
          !provider.enabled ||
          !provider.installed ||
          provider.status === "disabled" ||
          provider.status === "error" ||
          provider.availability === "unavailable" ||
          provider.auth.status === "unauthenticated"
        ) {
          return yield* new WorkflowAgentError({ reason: "Provider unavailable" });
        }
        const mode = input.launch?.runtimeMode ?? defaults.defaultRuntimeMode;
        if (provider.supportedRuntimeModes && !provider.supportedRuntimeModes.includes(mode)) {
          return yield* new WorkflowAgentError({
            reason: "Provider does not support the approved permission mode.",
          });
        }
      }
      const request = (
        attachments: ThreadLaunch.ThreadLaunchInitialMessage["attachments"],
      ): ThreadLaunch.ThreadLaunchInput => ({
        commandId,
        threadId: ThreadId.make(id),
        projectId,
        title: input.title,
        titleRenamed: true,
        modelSelection,
        runtimeMode: input.launch?.runtimeMode ?? defaults.defaultRuntimeMode,
        interactionMode: input.launch?.interactionMode ?? "default",
        workspaceStrategy: input.launch?.workspace ?? { type: "root" },
        initialMessage: { messageId, text: input.prompt, attachments, ...outputSchema },
        createdBy: "system",
        creationSource: "server",
        workflowRun: {
          environmentId: here,
          ...input.origin,
          ...(input.managedTeam ? { managedTeam: true as const } : {}),
        },
      });
      const launch = Effect.gen(function* () {
        if (!taskFiles) return yield* launches.launch(request([]));
        if (Option.isNone(storage)) {
          return yield* new WorkflowAgentError({ reason: "Task attachment storage unavailable." });
        }
        const { config, fs, documents } = storage.value;
        const scope = yield* knowledgeScopeForProject(
          projectId,
          project,
          config.stateDir,
          config.attachmentsDir,
        );
        const attachments = yield* Effect.tryPromise({
          try: () => prepareTaskAttachments(scope, taskFiles.taskId, taskFiles.ids),
          catch: failed("Could not prepare task attachments"),
        });
        return yield* launchThread(request(attachments)).pipe(
          Effect.provideService(ThreadLaunch.ThreadLaunchService, launches),
          Effect.provideService(ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(DocumentText, documents),
        );
      });
      const launched = yield* launch.pipe(Effect.mapError(failed("Could not start the thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${launched.threadId} started without a turn for its first message.`,
        });
      }
      return { threadId: launched.threadId, turnId: run.id, ...(task ? { guardFrom: 0 } : {}) };
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      yield* requireLocal(turn.environment);
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      }
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let quietSince = -1;
      const runId = RunId.make(turn.turnId);
      let guardFrom = turn.guardFrom;
      const wait = threads
        .waitForThread({
          projectId: shell.projectId,
          threadId,
          runId,
          timeoutMs: Duration.toMillis(WAIT_SLICE),
        })
        .pipe(Effect.mapError(failed("Could not wait for the turn")));
      while (true) {
        const stalled = repeatedCommand(runId);
        const waited = yield* guardFrom === undefined
          ? wait
          : Effect.raceFirst(
              wait,
              threads
                .streamStoredEventsFrom({
                  threadId,
                  afterSequence: guardFrom,
                  eventType: "turn-item.updated",
                })
                .pipe(
                  Stream.filter(
                    ({ event }) => event.type === "turn-item.updated" && stalled(event.payload),
                  ),
                  Stream.runHead,
                  Effect.flatMap((match) =>
                    Option.isSome(match) ? Effect.succeed(null) : Effect.never,
                  ),
                  Effect.mapError(failed("Could not observe task progress")),
                ),
            );
        if (!waited) {
          const reason =
            "Repeated the same successful command five times with identical output in one minute. Check the last result before resuming.";
          const interrupted = yield* threads
            .interruptThread({
              projectId: shell.projectId,
              threadId,
              runId,
              reason,
              commandId: CommandId.make(`workflow:stalled:${runId}`),
            })
            .pipe(Effect.mapError(failed("Could not stop the repeated command")));
          if (interrupted.type === "interrupt_requested")
            return { ending: "stopped" as const, detail: reason, reply: "" };
          guardFrom = undefined;
          continue;
        }
        let run = waited.run;
        if (waited.timedOut || run === null) continue;
        // The agent may have ended its turn to wait for something that will wake it.
        const quiet = options?.quiet;
        const owes = (candidate: NonNullable<typeof waited.run>) =>
          candidate.status === "completed" &&
          candidate.outputSchema !== undefined &&
          candidate.output === undefined;
        while (owes(run)) {
          if (quiet === undefined) break;
          const owed: ThreadManagement.ThreadManagementWaitResult = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: run.id,
              untilOutput: true,
              timeoutMs: Duration.toMillis(quiet),
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn's result")));
          if (owed.run === null) break;
          run = owed.run;
          if (!owed.timedOut) continue;
          // Quiet is counted from the thread's last turn, so one under way is waited out first.
          const latest = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              timeoutMs: Duration.toMillis(WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the thread")));
          if (latest.run === null || latest.run.id === run.id) break;
          if (!latest.timedOut && latest.run.ordinal <= quietSince) break;
          quietSince = latest.timedOut ? quietSince : latest.run.ordinal;
        }
        yield* noteLinked(threadId, turn.startedAt);
        if (run.status !== "completed") {
          // Interrupted or cancelled is someone stopping it; the rest is the turn dying.
          const ending = run.status === "failed" ? ("failed" as const) : ("stopped" as const);
          const records = yield* threads
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemRunId: run.id,
              turnItemTypes: ["error"],
            })
            .pipe(Effect.mapError(failed("Could not read the turn's failure")), Effect.result);
          if (Result.isFailure(records)) {
            // A stopped turn only needs the detail for display. A failed turn needs it to decide
            // whether to start another turn.
            if (ending === "stopped") return { ending, detail: run.status, reply: "" };
            return { ending: "unreadable" as const, detail: records.failure.reason, reply: "" };
          }
          const items = records.success.turnItems;
          const error = items.findLast((item) => item.type === "error")?.failure.message;
          const limited = latestRootProviderFailure(run, items)?.class === "usage_limit";
          return {
            ending,
            detail: error ? `${run.status}: ${error}` : run.status,
            reply: "",
            ...(limited ? { usageLimited: true } : {}),
          };
        }
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
            turnItemRunId: run.id,
            turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
            providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
          })
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply: subagentResultForRun(records, run).text,
          ...(run.output === undefined ? {} : { output: run.output.value }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target) {
      yield* requireLocal(target.environment);
      const thread = target.threadId;
      const threadId = ThreadId.make(thread);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${target.turnId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(target.turnId === undefined
            ? {}
            : { runId: target.turnId as RunId, followRestart: true }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
  // Thread launches and sends are user work, not engine bookkeeping, so they are never sampled.
  return WorkflowAgents.of({
    directory: Effect.fn("WorkflowAgents.directory")(function* (id) {
      if (Option.isNone(config) || isProjectPath(id)) {
        return yield* new WorkflowAgentError({ reason: "Project directory unavailable." });
      }
      const projectId = ProjectId.make(id);
      const { project } = yield* projectDefaults(projectId);
      const scope = yield* knowledgeScopeForProject(projectId, project, config.value.stateDir).pipe(
        Effect.mapError(failed("Could not resolve the workflow project")),
      );
      const directory = yield* Effect.tryPromise({
        try: () => readAgentDirectory(scope.stateDir, scope),
        catch: failed("Could not read the agent directory"),
      });
      return { workspaceRoot: scope.workspaceRoot, directory };
    }),
    checkTeamBudget: Effect.fn("WorkflowAgents.checkTeamBudget")(function* (runId, limit) {
      if (Option.isNone(sql)) return false;
      return yield* teamBudgetAllowsNext(runId, limit).pipe(
        Effect.provideService(SqlClient.SqlClient, sql.value),
      );
    }),
    start: Effect.fnUntraced(function* (input) {
      return yield* withoutRoutineSpans(agents.start(input));
    }),
    result: Effect.fnUntraced(function* (turn, options) {
      return yield* withoutRoutineSpans(agents.result(turn, options));
    }),
    interrupt: Effect.fnUntraced(function* (target) {
      return yield* withoutRoutineSpans(agents.interrupt(target));
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);
