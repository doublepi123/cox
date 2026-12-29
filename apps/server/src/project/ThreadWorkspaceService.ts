import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadId,
  type ThreadWorkspaceDestination,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  OrchestratorDispatchError,
  threadHasUnfinishedWork,
  UNFINISHED_WORK_RECORD_FILTER,
} from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import * as ProjectService from "./ProjectService.ts";
import { isUnreachableFolder } from "../workspace/WorkspacePaths.ts";

export class ThreadWorkspaceError extends Schema.TaggedError<ThreadWorkspaceError>()(
  "ThreadWorkspaceError",
  { reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ThreadWorkspaceService extends Context.Service<
  ThreadWorkspaceService,
  {
    readonly moveWorkspace: (input: {
      readonly threadId: ThreadId;
      readonly target: ThreadWorkspaceDestination;
    }) => Effect.Effect<
      { readonly projectId: ProjectId; readonly cwd: string },
      ThreadWorkspaceError
    >;
  }
>()("cox/project/ThreadWorkspaceService") {}

const isProjectInvalid = Schema.is(ProjectService.ProjectInvalidError);
const isDispatchError = Schema.is(OrchestratorDispatchError);
const fail = (fallback: string) => (cause: unknown) =>
  new ThreadWorkspaceError({
    reason: isProjectInvalid(cause)
      ? cause.detail
      : isDispatchError(cause) && typeof cause.cause === "string"
        ? cause.cause
        : fallback,
    cause,
  });

export const layer = Layer.effect(
  ThreadWorkspaceService,
  Effect.gen(function* () {
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const projects = yield* ProjectService.ProjectService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const moves = yield* KeyedLock.make<ThreadId>();

    const ensureIdle = Effect.fn("ThreadWorkspaceService.ensureIdle")(function* (
      thread: OrchestrationV2ThreadShell,
    ) {
      if (thread.archivedAt !== null) {
        const capturing = yield* threads
          .hasUnsettledCheckpointCapture(thread.id)
          .pipe(Effect.mapError(fail(`Could not read the activity of “${thread.title}”.`)));
        if (capturing) {
          return yield* new ThreadWorkspaceError({
            reason: `“${thread.title}” is still saving a checkpoint. Try again after it finishes.`,
          });
        }
        return;
      }
      const records = yield* threads
        .getThreadRecords(thread.id, ["runs", "runtimeRequests"], UNFINISHED_WORK_RECORD_FILTER)
        .pipe(Effect.mapError(fail(`Could not read the activity of “${thread.title}”.`)));
      const blocker = yield* threads
        .getWorkspaceMoveBlocker(records)
        .pipe(Effect.mapError(fail(`Could not read the activity of “${thread.title}”.`)));
      if (blocker === "checkpoint-capture") {
        return yield* new ThreadWorkspaceError({
          reason: `“${thread.title}” is still saving a checkpoint. Try again after it finishes.`,
        });
      }
      if (
        blocker === "unfinished-work" ||
        threadHasUnfinishedWork(records) ||
        thread.pendingBackgroundTasks?.some(
          (task) => !task.taskId.startsWith("pull-request-watch:"),
        )
      ) {
        return yield* new ThreadWorkspaceError({
          reason: `Finish or stop the current work in “${thread.title}” before moving its workspace.`,
        });
      }
    });

    const rebind = Effect.fn("ThreadWorkspaceService.rebind")(function* (
      thread: OrchestrationV2ThreadShell,
      projectId: ProjectId,
      worktreePath: string | null,
    ) {
      yield* threads
        .dispatch({
          type: "thread.workspace.move",
          commandId: CommandId.make(`thread-workspace-move:${yield* random.uuidV4()}`),
          threadId: thread.id,
          projectId,
          worktreePath,
          expectedProjectId: thread.projectId,
          expectedWorktreePath: thread.worktreePath,
        })
        .pipe(Effect.mapError(fail("Could not change the thread's workspace.")));
    });

    const moveWorkspace: ThreadWorkspaceService["Service"]["moveWorkspace"] = Effect.fn(
      "ThreadWorkspaceService.moveWorkspace",
    )(
      function* ({ threadId, target }) {
        const thread = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(fail("Could not read the thread.")));
        if (
          thread === null ||
          thread.deletedAt !== null ||
          thread.archivedAt !== null ||
          thread.lineage.relationshipToParent === "subagent"
        ) {
          return yield* new ThreadWorkspaceError({
            reason: "This thread cannot change workspace.",
          });
        }
        if (thread.lineage.sideChat && (target.type === "project" || target.type === "scratch")) {
          return yield* new ThreadWorkspaceError({ reason: "Side chats cannot change projects." });
        }
        yield* ensureIdle(thread);
        const projectId =
          target.type === "scratch"
            ? (yield* folders.ensureScratchProject.pipe(
                Effect.mapError(fail("Could not open No project.")),
              )).projectId
            : target.type === "project"
              ? target.projectId
              : thread.projectId;
        const project = Option.getOrUndefined(
          yield* projects
            .getById(projectId)
            .pipe(Effect.mapError(fail("Could not read the project."))),
        );
        if (project === undefined || project.archivedAt != null) {
          return yield* new ThreadWorkspaceError({
            reason: "The destination project is unavailable.",
          });
        }
        if (target.type === "directory" || target.type === "project-directory") {
          const directory = expandHomePath(target.path, yield* HostProcess.HomeDirectory);
          if (!path.isAbsolute(directory)) {
            return yield* new ThreadWorkspaceError({
              reason: "Enter an absolute path on the thread's machine.",
            });
          }
          const cwd = yield* fileSystem
            .realPath(directory)
            .pipe(Effect.mapError(fail(`The destination directory is unavailable: ${directory}`)));
          if (target.type === "directory") {
            yield* rebind(thread, projectId, cwd);
            return { projectId, cwd };
          }
          if (thread.worktreePath !== null || (yield* folders.isScratchProject(projectId))) {
            return yield* new ThreadWorkspaceError({
              reason: "This thread does not use the project directory.",
            });
          }
          const snapshot = yield* threads
            .getShellSnapshot({ projectId })
            .pipe(Effect.mapError(fail("Could not read the project's threads.")));
          const rooted = [...snapshot.threads, ...snapshot.archivedThreads].filter(
            (candidate) =>
              candidate.worktreePath === null &&
              candidate.lineage.relationshipToParent !== "subagent",
          );
          yield* Effect.forEach(
            rooted.filter((candidate) => candidate.id !== threadId),
            ensureIdle,
            { discard: true },
          );
          const repaired = yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const updated = yield* projects
                .update({
                  commandId: CommandId.make(`repair-project-directory:${yield* random.uuidV4()}`),
                  projectId,
                  workspaceRoot: cwd,
                  expectedMissingWorkspaceRoot: project.workspaceRoot,
                })
                .pipe(Effect.mapError(fail("Could not change the project directory.")));
              yield* Effect.forEach(
                rooted.filter((candidate) => candidate.archivedAt === null),
                (candidate) =>
                  rebind(candidate, projectId, null).pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning("thread-workspace.repair-session-detach-failed", {
                        threadId: candidate.id,
                        cause,
                      }),
                    ),
                  ),
                { discard: true },
              );
              return updated;
            }),
          );
          return { projectId, cwd: repaired.workspaceRoot };
        }
        let worktreePath: string | null = null;
        if (yield* folders.isScratchProject(projectId)) {
          const existing = thread.projectId === projectId ? thread.worktreePath : null;
          const usable =
            existing !== null &&
            (yield* fileSystem.stat(existing).pipe(
              Effect.map((info) => info.type === "Directory"),
              Effect.catch((cause) =>
                isUnreachableFolder(cause)
                  ? Effect.succeed(false)
                  : Effect.fail(fail(`Could not check the thread's directory: ${existing}`)(cause)),
              ),
            ));
          worktreePath = usable
            ? existing
            : Option.getOrNull(
                yield* folders
                  .folderForThread({
                    threadId,
                    projectId,
                    text: thread.title,
                  })
                  .pipe(Effect.mapError(fail("Could not create a No project directory."))),
              );
          if (worktreePath === null) {
            return yield* new ThreadWorkspaceError({
              reason: "Could not create a No project directory.",
            });
          }
        }
        yield* rebind(thread, projectId, worktreePath);
        return { projectId, cwd: worktreePath ?? project.workspaceRoot };
      },
      (effect, input) => moves.withLock(input.threadId, effect),
    );
    return ThreadWorkspaceService.of({ moveWorkspace });
  }),
);
