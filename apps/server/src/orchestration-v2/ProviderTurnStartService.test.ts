import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import {
  serializeAssistantCitation,
  expandAssistantCitationsForProvider,
} from "@t3tools/shared/assistantCitations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "vite-plus/test";
import { it as effectIt } from "@effect/vitest";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  GitCommandError,
  MessageId,
  NodeId,
  ModelServiceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  ProjectId,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  WORKSPACE_MISSING_ERROR_CODE,
  missingWorkspaceMessage,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2TurnItem,
  type OrchestrationV2ThreadProjection,
  type RuntimeMode,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import {
  layerThreadWorktreeRestore,
  ThreadWorktreeRestore,
} from "../workspace/restoreMissingWorktree.ts";
import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { layerNoTaskFolders, layerRealGit } from "./ProviderTurnStartService.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import { ProviderWorkspaceMissingError } from "../provider/Errors.ts";
import * as ServerSettings from "../serverSettings.ts";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import { withInlineContext } from "./ContextHandoffDelivery.ts";
import * as EventSink from "./EventSink.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";

const isDomainEvent = Schema.is(OrchestrationV2DomainEvent);
const isWorkspaceMissing = Schema.is(ProviderWorkspaceMissingError);

const managedWorktreesDir = "/tmp/provider-turn-start-worktrees";
// fs.realpath applies `..` and `.` before following symlinks.
const normalize = (target: string) => {
  const parts: Array<string> = [];
  for (const part of target.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
};
const layerWorktreeLocation = (
  worktreesDir = managedWorktreesDir,
  settings?: Parameters<typeof ServerSettings.layerTest>[0],
) =>
  Layer.mergeAll(
    Path.layer,
    NodeCrypto.layer,
    Layer.mock(ServerConfig.ServerConfig)({
      worktreesDir,
      stateDir: "/tmp/provider-turn-start-state",
    } as ServerConfig.ServerConfig["Service"]),
    ServerSettings.layerTest(settings),
  );

function startWithMissingWorktree(
  worktreePath: string,
  realPaths: Record<string, string> = {
    [managedWorktreesDir]: managedWorktreesDir,
    [`${managedWorktreesDir}/project`]: `${managedWorktreesDir}/project`,
  },
  createWorktreeFailure?: GitCommandError,
  message?: { readonly text: string; readonly idleCompaction?: "beforeCacheExpires" },
) {
  const threadId = ThreadId.make("thread_provider_turn_start_projection_failure");
  const runId = RunId.make("run_provider_turn_start_projection_failure");
  const attemptId = RunAttemptId.make("attempt_provider_turn_start_projection_failure");
  const rootNodeId = NodeId.make("node_provider_turn_start_projection_failure");
  const providerThreadId = ProviderThreadId.make(
    "provider_thread_provider_turn_start_projection_failure",
  );
  const providerSessionId = ProviderSessionId.make(
    "provider_session_provider_turn_start_projection_failure",
  );
  const messageId = MessageId.make("message_provider_turn_start_projection_failure");
  const checkpointScopeId = CheckpointScopeId.make(
    "checkpoint_scope_provider_turn_start_projection_failure",
  );
  const projection = {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project_provider_turn_start_projection_failure"),
      branch: "feature/restore",
      worktreePath,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    },
    runs: [
      {
        id: runId,
        status: "starting",
        rootNodeId,
        activeAttemptId: attemptId,
        providerThreadId,
        userMessageId: messageId,
        ordinal: 2,
      },
    ],
    nodes: [{ id: rootNodeId, checkpointScopeId }],
    attempts: [{ id: attemptId }],
    providerThreads: [{ id: providerThreadId, providerSessionId }],
    messages:
      message === undefined
        ? [{ id: messageId, text: "Continue", attachments: [] }]
        : [
            {
              id: MessageId.make("message_provider_turn_start_earlier"),
              role: "user",
              text: "Continue",
              attachments: [],
            },
            { id: messageId, role: "user", attachments: [], ...message },
          ],
    providerTurns: [],
    checkpointScopes: [{ id: checkpointScopeId }],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  let projectionReadCount = 0;
  const writeIfRunCurrent = vi.fn(() =>
    Effect.succeed({ committed: true, storedEvents: [] } as never),
  );
  const startRootRun = vi.fn(() => Effect.void);
  const pruneWorktrees = vi.fn(() => Effect.void);
  let worktreeExists = false;
  const createWorktree = vi.fn(() =>
    createWorktreeFailure === undefined
      ? Effect.sync(() => {
          worktreeExists = true;
          return {} as never;
        })
      : Effect.fail(createWorktreeFailure),
  );
  const listLocalBranchNames = vi.fn(() => Effect.succeed(["feature/restore"]));
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        BackgroundCompactionService.layer,
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: () => Effect.succeed({ status: "no-script" }),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending: () => Effect.void,
          pendingSetup: () => Effect.undefined,
          setupDone: () => Effect.void,
          runSetupOnce: (_worktreePath, setup) => setup,
        }),
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({}),
        Layer.mock(EventSink.EventSinkV2)({ writeIfRunCurrent }),
        IdAllocator.layer,
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({}),
        FileSystem.layerNoop({
          exists: () => Effect.succeed(worktreeExists),
          realPath: (target: string) => {
            const resolved = realPaths[normalize(target)];
            return resolved === undefined
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "realPath",
                    pathOrDescriptor: target,
                  }),
                )
              : Effect.succeed(resolved);
          },
        }),
        layerWorktreeLocation(),
        layerNoTaskFolders,
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending: () => Effect.void,
          pendingSetup: () => Effect.undefined,
          setupDone: () => Effect.void,
          runSetupOnce: (_worktreePath, setup) => setup,
        }),
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: () => Effect.succeed({ status: "no-script" }),
        }),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          repositoryRoot: () => Effect.succeed(null),
          pruneWorktrees,
          createWorktree,
          listLocalBranchNames,
          removeKeepingHead: (_input, removal) => removal,
          findSavedWorktreeHead: () => Effect.succeed(null),
          forgetWorktreeHead: () => Effect.void,
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getForkSourceRunIds: () => Effect.succeed(projection.runs.map((run) => run.id)),
          getThreadRecords: () => {
            projectionReadCount += 1;
            return Effect.succeed(projection);
          },
          getTurnStartContext: () => {
            projectionReadCount += 1;
            return Effect.succeed({
              ...projection,
              routableSubagents: (projection.subagents ?? [])
                .filter(
                  (subagent) =>
                    subagent.origin === "provider_native" && subagent.status === "completed",
                )
                .map(({ childThreadId, providerThreadId }) => ({
                  childThreadId,
                  providerThreadId,
                })),
              hasConversation: projection.messages.some(
                (m) =>
                  m.role === "user" &&
                  (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
              ),
            });
          },
          getInheritedBackgroundTurnItems: () => {
            projectionReadCount += 1;
            return Effect.fail(
              new ProjectionStore.ProjectionStoreReadError({
                threadId,
                cause: "simulated inherited-background projection failure",
              }),
            );
          },
          getThread: () => Effect.succeed(projection.thread),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({ startRootRun }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({}),
      ),
    ),
  );

  const start = Effect.gen(function* () {
    return yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2)
      .start({ threadId, runId, willRetry: true })
      .pipe(Effect.flip);
  }).pipe(Effect.provide(layer), Effect.runPromise);
  const startOnce = Effect.gen(function* () {
    return yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
  }).pipe(Effect.provide(layer), Effect.runPromiseExit);
  return {
    start,
    startOnce,
    pruneWorktrees,
    createWorktree,
    writeIfRunCurrent,
    startRootRun,
    projectionReads: () => projectionReadCount,
  };
}

it.each([
  {
    label: "<managed>/<repo>/<branch>",
    worktreePath: `${managedWorktreesDir}/project/feature-restore`,
    recreated: true,
  },
  {
    label: "the real path of a symlinked managed folder",
    worktreePath: "/real-worktrees/project/feature-restore",
    realPaths: { [managedWorktreesDir]: "/real-worktrees", "/real-worktrees": "/real-worktrees" },
    recreated: true,
  },
  {
    label: "a path outside the managed folder",
    worktreePath: "/tmp/provider-turn-start-project/.git/hooks",
    recreated: false,
  },
  {
    label: "a symlink inside the managed folder that leads out",
    worktreePath: `${managedWorktreesDir}/project/hooks`,
    realPaths: {
      [managedWorktreesDir]: managedWorktreesDir,
      [`${managedWorktreesDir}/project`]: "/tmp/provider-turn-start-project/.git",
    },
    recreated: false,
  },
  {
    label: "a folder nested below a worktree",
    worktreePath: `${managedWorktreesDir}/project/feature-restore/link/hooks`,
    recreated: false,
  },
  {
    label: "'..' out of the managed folder",
    worktreePath: `${managedWorktreesDir}/project/../../outside`,
    recreated: false,
  },
  {
    // Left raw on purpose: git follows `link` before applying `..`.
    label: "'..' after a symlink inside the managed folder",
    worktreePath: `${managedWorktreesDir}/project/x/link/../../hooks`,
    realPaths: {
      [managedWorktreesDir]: managedWorktreesDir,
      [`${managedWorktreesDir}/project`]: `${managedWorktreesDir}/project`,
      [`${managedWorktreesDir}/project/x`]: `${managedWorktreesDir}/project/x`,
      [`${managedWorktreesDir}/project/x/link`]: "/tmp/provider-turn-start-project/.git/refs/heads",
    },
    recreated: false,
  },
  { label: "a relative path", worktreePath: "project/feature-restore", recreated: false },
])("recreates a missing worktree only at the managed location: $label", async (input) => {
  const harness = startWithMissingWorktree(input.worktreePath, input.realPaths);
  await harness.start;
  expect(harness.createWorktree).toHaveBeenCalledTimes(input.recreated ? 1 : 0);
});

it("offers a recovery when the thread's branch is checked out in the project folder", async () => {
  const harness = startWithMissingWorktree(
    `${managedWorktreesDir}/project/feature-restore`,
    undefined,
    new GitCommandError({
      operation: "GitVcsDriver.createWorktree",
      command: "git",
      cwd: "/tmp/provider-turn-start-project",
      reason: "branch_checked_out_in_worktree",
      detail: "git worktree add failed",
    }),
  );
  await harness.startOnce;
  const settled = harness.writeIfRunCurrent.mock.calls
    .flatMap((call) => (call as unknown as [{ events: OrchestrationV2DomainEvent[] }])[0].events)
    .flatMap((event) =>
      event.type === "turn-item.updated" && event.payload.type === "error"
        ? [event.payload.failure]
        : [],
    );
  // Without a code the client shows no recovery action, so every later send fails the same way.
  expect(settled).toEqual([expect.objectContaining({ code: expect.any(String) })]);
});

it("fails a /compact without recreating the thread's removed worktree", async () => {
  const harness = startWithMissingWorktree(
    `${managedWorktreesDir}/project/feature-restore`,
    undefined,
    undefined,
    { text: "/compact" },
  );
  await harness.start.catch(() => undefined);
  await harness.startOnce;
  const errors = harness.writeIfRunCurrent.mock.calls
    .flatMap((call) => (call as unknown as [{ events: OrchestrationV2DomainEvent[] }])[0].events)
    .flatMap((event) =>
      event.type === "turn-item.updated" && event.payload.type === "error"
        ? [event.payload.title]
        : [],
    );
  expect([...new Set(errors)]).toEqual(["Cannot compact without the thread's worktree"]);
  expect(harness.createWorktree).not.toHaveBeenCalled();
  expect(harness.startRootRun).not.toHaveBeenCalled();
});

it("recreates a removed worktree for an idle /compact", async () => {
  const harness = startWithMissingWorktree(
    `${managedWorktreesDir}/project/feature-restore`,
    undefined,
    undefined,
    { text: "/compact", idleCompaction: "beforeCacheExpires" },
  );
  await harness.start;
  expect(harness.createWorktree).toHaveBeenCalledTimes(1);
});

const restoreLeaseExists = vi.fn(() => Effect.succeed(false));
const restoreLeaseCreateWorktree = vi.fn(() => Effect.succeed({} as never));
const restoreLeaseFiles = new Set<string>();
// Each build is a server start over the same disk.
const layerRestoreLeaseTest = () =>
  layerThreadWorktreeRestore.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerNoTaskFolders,
        Layer.succeed(FileSystem.FileSystem, {
          exists: (target: string) =>
            restoreLeaseFiles.has(target) ? Effect.succeed(true) : restoreLeaseExists(),
          realPath: (target: string) => Effect.succeed(normalize(target)),
          makeDirectory: () => Effect.void,
          writeFileString: (target: string) => Effect.sync(() => restoreLeaseFiles.add(target)),
          remove: (target: string) =>
            restoreLeaseFiles.delete(target)
              ? Effect.void
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "remove",
                    pathOrDescriptor: target,
                  }),
                ),
        } as never),
        layerWorktreeLocation(),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          repositoryRoot: () => Effect.succeed(null),
          pruneWorktrees: () => Effect.void,
          createWorktree: restoreLeaseCreateWorktree,
          listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
          removeKeepingHead: (_input, removal) => removal,
          findSavedWorktreeHead: () => Effect.succeed(null),
          forgetWorktreeHead: () => Effect.void,
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
        }),
      ),
    ),
  );

effectIt.effect("restores a missing worktree before a send only under the workspace lease", () =>
  Effect.gen(function* () {
    const worktreePath = `${managedWorktreesDir}/project/feature-restore`;
    const projectId = ProjectId.make("project_send_restore_lease");
    const { restore } = yield* ThreadWorktreeRestore;
    yield* withWorkspaceLease(
      worktreePath,
      Effect.gen(function* () {
        const restoring = yield* restore({
          id: ThreadId.make("thread_send_restore_lease"),
          projectId,
          worktreePath,
          branch: "feature/restore",
        }).pipe(Effect.forkChild({ startImmediately: true }));
        expect(restoreLeaseExists).not.toHaveBeenCalled();
        return restoring;
      }),
    ).pipe(Effect.flatMap(Fiber.join));
    expect(restoreLeaseCreateWorktree).toHaveBeenCalledTimes(1);
    // Turn start finds the checkout present and runs setup from this hand-over, after a restart
    // too, until setup succeeds.
    const { pendingSetup, setupDone } = yield* ThreadWorktreeRestore.pipe(
      Effect.provide(layerRestoreLeaseTest()),
    );
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    yield* setupDone(worktreePath);
    expect(yield* pendingSetup({ projectId, worktreePath })).toBeUndefined();
  }).pipe(Effect.provide(layerRestoreLeaseTest())),
);

effectIt.effect("a cancelled restore still hands its recreated worktree to setup", () =>
  Effect.gen(function* () {
    const worktreePath = `${managedWorktreesDir}/project/feature-restore`;
    const projectId = ProjectId.make("project_cancelled_restore");
    const created = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    restoreLeaseCreateWorktree.mockImplementationOnce(() =>
      Deferred.succeed(created, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as({} as never),
      ),
    );
    const { restoreLeased, pendingSetup } = yield* ThreadWorktreeRestore;
    const restoring = yield* restoreLeased({
      id: ThreadId.make("thread_cancelled_restore"),
      projectId,
      worktreePath,
      branch: "feature/restore",
    }).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(created);
    const interrupting = yield* Fiber.interrupt(restoring).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(interrupting);
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
  }).pipe(Effect.provide(layerRestoreLeaseTest())),
);

effectIt.effect("runs a shared checkout's restored setup once at a time", () =>
  Effect.gen(function* () {
    const worktreePath = `${managedWorktreesDir}/project/feature-restore`;
    const projectId = ProjectId.make("project_shared_setup");
    const { restoreLeased, pendingSetup, runSetupOnce, setupDone } = yield* ThreadWorktreeRestore;
    yield* restoreLeased({
      id: ThreadId.make("thread_shared_setup"),
      projectId,
      worktreePath,
      branch: "feature/restore",
    });
    const running = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const first = yield* runSetupOnce(
      worktreePath,
      Deferred.succeed(running, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as("first"),
      ),
      { recreated: false },
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(running);
    // Another thread sharing the checkout starts its turn without running setup again.
    expect(yield* pendingSetup({ projectId, worktreePath })).toBeUndefined();
    expect(
      yield* runSetupOnce(worktreePath, Effect.succeed("second"), { recreated: false }),
    ).toBeUndefined();
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(first)).toBe("first");
    // Setup never cleared the marker, so the next turn runs it again.
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    // Two turns read the marker before either runs setup: the later one finds it cleared.
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    expect(
      yield* runSetupOnce(worktreePath, setupDone(worktreePath).pipe(Effect.as("third")), {
        recreated: false,
      }),
    ).toBe("third");
    expect(
      yield* runSetupOnce(worktreePath, Effect.succeed("fourth"), { recreated: false }),
    ).toBeUndefined();
  }).pipe(Effect.provide(layerRestoreLeaseTest())),
);

effectIt.effect("restores into a leftover worktree folder that cannot itself be removed", () => {
  const worktreePath = `${managedWorktreesDir}/project/feature-restore`;
  // Windows refuses to remove a folder that is still some process's cwd.
  const remove = vi.fn((target: string) =>
    target === worktreePath
      ? Effect.fail(
          PlatformError.systemError({
            _tag: "Busy",
            module: "FileSystem",
            method: "remove",
            pathOrDescriptor: target,
          }),
        )
      : Effect.void,
  );
  const createWorktree = vi.fn(() => Effect.succeed({} as never));
  return Effect.gen(function* () {
    const { restore } = yield* ThreadWorktreeRestore;
    yield* restore({
      id: ThreadId.make("thread_leftover_restore"),
      projectId: ProjectId.make("project_leftover_restore"),
      worktreePath,
      branch: "feature/restore",
    });
    expect(remove).toHaveBeenCalledWith(`${worktreePath}/node_modules`, { recursive: true });
    expect(createWorktree).toHaveBeenCalledTimes(1);
  }).pipe(
    Effect.provide(
      layerThreadWorktreeRestore.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerNoTaskFolders,
            Layer.succeed(FileSystem.FileSystem, {
              exists: (target: string) => Effect.succeed(!target.endsWith("/.git")),
              readDirectory: () => Effect.succeed(["node_modules"]),
              stat: () => Effect.succeed({ type: "Directory" }),
              realPath: (target: string) => Effect.succeed(normalize(target)),
              remove,
              makeDirectory: () => Effect.void,
              writeFileString: () => Effect.void,
            } as never),
            layerWorktreeLocation(),
            Layer.mock(GitWorkflow.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(null),
              pruneWorktrees: () => Effect.void,
              createWorktree,
              listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
              removeKeepingHead: (_input, removal) => removal,
              findSavedWorktreeHead: () => Effect.succeed(null),
              forgetWorktreeHead: () => Effect.void,
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
            }),
          ),
        ),
      ),
    ),
  );
});

effectIt.effect("hands a checkout left by a failed recreate to the next restore for setup", () => {
  const worktreePath = `${managedWorktreesDir}/project/feature-restore`;
  let checkedOut = false;
  const pendingSetupMarkers = new Set<string>();
  const createWorktree = vi.fn(() => {
    checkedOut = true;
    return Effect.fail(
      new GitCommandError({
        operation: "GitVcsDriver.createWorktree",
        command: "git worktree add",
        cwd: "/tmp/provider-turn-start-project",
        detail: "git worktree add failed: the post-checkout hook failed",
      }),
    );
  });
  return Effect.gen(function* () {
    const { restore, pendingSetup, setupDone } = yield* ThreadWorktreeRestore;
    const projectId = ProjectId.make("project_failed_hook_restore");
    const retry = {
      id: ThreadId.make("thread_failed_hook_restore"),
      projectId,
      worktreePath,
      branch: "feature/restore",
    };
    const failed = yield* restore(retry).pipe(Effect.flip);
    expect(failed._tag).toBe("WorktreeRecreateError");
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    // The kept checkout is reused, never removed or created again.
    yield* restore(retry);
    expect(createWorktree).toHaveBeenCalledTimes(1);
    expect(yield* pendingSetup({ projectId, worktreePath })).toMatchObject({ worktreePath });
    yield* setupDone(worktreePath);
    yield* restore(retry);
    expect(yield* pendingSetup({ projectId, worktreePath })).toBeUndefined();
  }).pipe(
    Effect.provide(
      layerThreadWorktreeRestore.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerNoTaskFolders,
            Layer.succeed(FileSystem.FileSystem, {
              exists: (target: string) =>
                Effect.sync(() =>
                  target.startsWith(worktreePath) ? checkedOut : pendingSetupMarkers.has(target),
                ),
              realPath: (target: string) => Effect.succeed(normalize(target)),
              readFileString: (target: string) =>
                Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readFileString",
                    pathOrDescriptor: target,
                  }),
                ),
              makeDirectory: () => Effect.void,
              writeFileString: (target: string) =>
                Effect.sync(() => pendingSetupMarkers.add(target)),
              remove: (target: string) => Effect.sync(() => pendingSetupMarkers.delete(target)),
            } as never),
            layerWorktreeLocation(),
            Layer.mock(GitWorkflow.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(null),
              pruneWorktrees: () => Effect.void,
              createWorktree,
              listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
              removeKeepingHead: (_input, removal) => removal,
              findSavedWorktreeHead: () => Effect.succeed(null),
              forgetWorktreeHead: () => Effect.void,
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeedSome({ workspaceRoot: "/tmp/provider-turn-start-project" } as never),
            }),
          ),
        ),
      ),
    ),
  );
});

it.each([
  { label: "directly in the scratch root", folder: "/tmp/t3-home/scratch/notes", recreated: true },
  { label: "below another folder", folder: "/tmp/t3-home/scratch/notes/deep", recreated: false },
  {
    label: "in another project",
    folder: "/tmp/elsewhere/notes",
    workspaceRoot: "/tmp/elsewhere",
    recreated: false,
  },
])("recreates a pruned No project folder only $label", async (input) => {
  const makeDirectory = vi.fn(() => Effect.void);
  await Effect.gen(function* () {
    const { restore } = yield* ThreadWorktreeRestore;
    yield* restore({
      id: ThreadId.make("thread_scratch_restore"),
      projectId: ProjectId.make("project_scratch_restore"),
      worktreePath: input.folder,
      branch: null,
    });
  }).pipe(
    Effect.provide(
      layerThreadWorktreeRestore.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerNoTaskFolders,
            Layer.succeed(FileSystem.FileSystem, {
              exists: () => Effect.succeed(false),
              realPath: (target: string) => Effect.succeed(target),
              makeDirectory,
            } as never),
            Path.layer,
            NodeCrypto.layer,
            Layer.mock(ServerConfig.ServerConfig)({
              baseDir: "/tmp/t3-home",
              worktreesDir: managedWorktreesDir,
            } as ServerConfig.ServerConfig["Service"]),
            ServerSettings.layerTest(),
            Layer.mock(GitWorkflow.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(null),
              removeKeepingHead: (_input, removal) => removal,
              findSavedWorktreeHead: () => Effect.succeed(null),
              forgetWorktreeHead: () => Effect.void,
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeedSome({
                  workspaceRoot: input.workspaceRoot ?? "/tmp/t3-home/scratch",
                } as never),
            }),
          ),
        ),
      ),
    ),
    Effect.runPromise,
  );
  expect(makeDirectory).toHaveBeenCalledTimes(input.recreated ? 1 : 0);
});

function makeLocalCommandHarness(input: {
  readonly text: string;
  readonly nativeGoals?: boolean;
  readonly worktreePath?: string;
  readonly worktreesDir?: string;
  readonly workspaceRoot?: string;
  readonly gitWorkflow?: GitWorkflow.GitWorkflowService["Service"];
  readonly fileSystem?: FileSystem.FileSystem;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly recreatedBeforeDispatch?: boolean;
  readonly previousNativeSession?: boolean;
  readonly previousMessages?: ReadonlyArray<string>;
  readonly logoutFailure?: string;
  readonly openFailure?: unknown;
  readonly ensureThreadFailure?: unknown;
  readonly historyReadFailureAfterFallback?: unknown;
  readonly resumeFailure?: ProviderAdapter.ProviderAdapterV2Error;
  readonly interruptOpen?: boolean;
  readonly interruptRunBeforeOpenFailure?: boolean;
  readonly writeFailure?: unknown;
  readonly failReadsAfterRunning?: boolean;
  readonly recoveryReadFailure?: string;
  readonly knownModelContextWindow?: number;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly previousTurn?: {
    readonly runStatus: "failed" | "completed" | "interrupted";
    readonly turnStatus: "running" | "completed" | "interrupted";
    readonly differentThread?: boolean;
    readonly liveSession?: boolean;
    readonly interruptFailure?: boolean;
    readonly interruptCurrentRun?: boolean;
    /** Puts the running turn on an attempt a steering restart superseded. */
    readonly supersededTurn?: boolean;
  };
  /**
   * Run 1 completed and run 2 was rolled back; rollback replaced the native session with a fresh
   * one holding none of the kept turns, and the provider cannot roll its conversation back.
   */
  readonly recoveryAfterRollback?: boolean;
  /**
   * A side chat whose context targets this run, an earlier run that failed or was cancelled before
   * the provider, or an earlier run that delivered it. `nativeForkFrom` plans a native fork of the
   * parent. `switchedProvider` puts the earlier run and its context on another provider thread.
   */
  readonly sideChat?: {
    readonly contextRun: "current" | "failed" | "cancelled" | "delivered";
    readonly parentRuntimeMode?: RuntimeMode;
    readonly storedRuntimeMode?: RuntimeMode;
    readonly nativeForkFrom?: "idle" | "busy";
    readonly switchedProvider?: boolean;
  };
}) {
  const now = DateTime.makeUnsafe("2026-09-04T12:00:00Z");
  const threadId = ThreadId.make("thread-native-account-command");
  const runId = RunId.make("run-native-account-command");
  const rootNodeId = NodeId.make("root-native-account-command");
  const attemptId = RunAttemptId.make("attempt-native-account-command");
  const providerThreadId = ProviderThreadId.make("new-provider-thread");
  const providerSessionId = ProviderSessionId.make("new-provider-session");
  const oldProviderThreadId = ProviderThreadId.make("existing-native-provider-thread");
  const oldInstanceId = ProviderInstanceId.make("antigravity-personal");
  const newInstanceId = ProviderInstanceId.make("codex-personal");
  const checkpointScopeId = CheckpointScopeId.make("scope-native-account-command");
  const messageId = MessageId.make("message-native-account-command");
  const run: OrchestrationV2ThreadProjection["runs"][number] = {
    id: runId,
    threadId,
    ordinal: 2,
    providerInstanceId: newInstanceId,
    modelSelection: { instanceId: newInstanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] = {
    id: providerThreadId,
    driver: ProviderDriverKind.make(input.nativeGoals === undefined ? "codex" : "opencode"),
    providerInstanceId: newInstanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: 2,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const message: OrchestrationV2ThreadProjection["messages"][number] = {
    id: messageId,
    threadId,
    runId,
    nodeId: rootNodeId,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
  };
  let projection: OrchestrationV2ThreadProjection = {
    thread: {
      id: threadId,
      activeProviderThreadId: providerThreadId,
      projectId: ProjectId.make("project-native-account-command"),
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: input.worktreePath === undefined ? null : "feature/restore",
      worktreePath: input.worktreePath ?? null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    } as OrchestrationV2ThreadProjection["thread"],
    runs: [
      ...(input.previousNativeSession
        ? [
            {
              ...run,
              id: RunId.make("previous-native-run"),
              ordinal: 1,
              status: "completed" as const,
              providerInstanceId: oldInstanceId,
              providerThreadId: oldProviderThreadId,
            },
          ]
        : []),
      run,
    ],
    attempts: [
      {
        id: attemptId,
        runId,
        rootNodeId,
        attemptOrdinal: 1,
        providerInstanceId: newInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    ],
    nodes: [
      {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId,
        startedAt: null,
        completedAt: null,
      },
    ],
    providerThreads: [
      ...(input.previousNativeSession
        ? [
            {
              ...providerThread,
              id: oldProviderThreadId,
              providerInstanceId: oldInstanceId,
              driver: ProviderDriverKind.make("antigravity"),
              lastRunOrdinal: 1,
              nativeThreadRef: {
                driver: ProviderDriverKind.make("antigravity"),
                nativeId: "existing-session",
                strength: "strong" as const,
              },
            },
          ]
        : []),
      providerThread,
    ],
    messages: [
      ...(input.previousMessages ?? []).map((text, index) => ({
        ...message,
        id: MessageId.make(`previous-message-${index}`),
        text,
      })),
      message,
    ],
    checkpointScopes: [
      {
        id: checkpointScopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd: "/tmp/native-account-command",
        createdAt: now,
      },
    ],
    providerSessions: [],
    providerTurns: [],
    contextHandoffs: [],
    contextTransfers: [],
    turnItems: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    subagents: [],
    plans: [],
    checkpoints: [],
    updatedAt: now,
  };
  const parentThreadId = ThreadId.make("side-chat-parent");
  const parentRunId = RunId.make("side-chat-parent-run");
  const parentProviderThread = {
    ...providerThread,
    id: ProviderThreadId.make("side-chat-parent-provider-thread"),
    appThreadId: parentThreadId,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-parent-native",
      strength: "strong" as const,
    },
  };
  const parentRecords = {
    ...projection,
    thread: {
      ...projection.thread,
      id: parentThreadId,
      runtimeMode: input.sideChat?.parentRuntimeMode ?? "full-access",
    },
    runs: [
      {
        ...run,
        id: parentRunId,
        threadId: parentThreadId,
        ordinal: 1,
        providerThreadId: parentProviderThread.id,
        activeAttemptId: null,
        status: "completed" as const,
        completedAt: now,
      },
      ...(input.sideChat?.nativeForkFrom === "busy"
        ? [
            {
              ...run,
              id: RunId.make("side-chat-parent-busy-run"),
              threadId: parentThreadId,
              ordinal: 2,
              providerThreadId: parentProviderThread.id,
              status: "running" as const,
            },
          ]
        : []),
    ],
    providerThreads: [parentProviderThread],
    attempts: [],
    providerTurns: [],
    turnItems: [],
  };
  if (input.sideChat !== undefined) {
    const earlierRunId = RunId.make("side-chat-earlier-run");
    projection = {
      ...projection,
      thread: {
        ...projection.thread,
        runtimeMode: input.sideChat.storedRuntimeMode ?? "approval-required",
        lineage: {
          parentThreadId,
          relationshipToParent: "fork",
          rootThreadId: parentThreadId,
          sideChat: true,
        },
      },
      runs:
        input.sideChat.contextRun === "current"
          ? projection.runs
          : [
              {
                ...run,
                id: earlierRunId,
                ordinal: 1,
                userMessageId: MessageId.make("side-chat-earlier-message"),
                activeAttemptId: RunAttemptId.make("side-chat-earlier-attempt"),
                ...(input.sideChat.switchedProvider
                  ? { providerThreadId: oldProviderThreadId }
                  : {}),
                status:
                  input.sideChat.contextRun === "delivered"
                    ? "completed"
                    : input.sideChat.contextRun,
                completedAt: now,
              },
              run,
            ],
      contextTransfers:
        input.sideChat.nativeForkFrom === undefined
          ? []
          : [
              {
                id: ContextTransferId.make("side-chat-fork"),
                type: "fork",
                sourceThreadId: parentThreadId,
                targetThreadId: threadId,
                sourcePoint: { threadId: parentThreadId, runId: parentRunId },
                basePoint: null,
                sourceProviderInstanceId: newInstanceId,
                targetProviderInstanceId: newInstanceId,
                targetRunId: runId,
                status: "pending",
                resolution: null,
                createdBy: "user",
                error: null,
                createdAt: now,
                updatedAt: now,
                consumedAt: null,
              },
            ],
      contextHandoffs: [
        {
          id: ContextHandoffId.make("side-chat-context"),
          transferId: ContextTransferId.make("side-chat-fork"),
          threadId,
          targetRunId: input.sideChat.contextRun === "current" ? runId : earlierRunId,
          fromProviderThreadIds: [],
          toProviderThreadId: input.sideChat.switchedProvider
            ? oldProviderThreadId
            : providerThreadId,
          coveredRunOrdinals: { from: 1, to: 1 },
          strategy: "manual_context",
          status: "ready",
          summaryMessageId: null,
          summaryText: "SIDE_CHAT_CONTEXT",
          createdByProviderInstanceId: null,
          createdAt: now,
          updatedAt: now,
          ...(input.sideChat.contextRun === "delivered"
            ? {
                delivery: {
                  nativeThreadId: "side-chat-native",
                  status: "inline" as const,
                  itemIds: [],
                },
              }
            : {}),
        },
      ],
    };
  }
  if ("historyReadFailureAfterFallback" in input || "resumeFailure" in input) {
    const nativeThreadRef = {
      driver: providerThread.driver,
      nativeId: "native-resume-thread",
      strength: "strong" as const,
    };
    projection = {
      ...projection,
      providerThreads: projection.providerThreads.map((candidate) =>
        candidate.id === providerThreadId ? { ...candidate, nativeThreadRef } : candidate,
      ),
    };
  }
  const previousTurnId = ProviderTurnId.make("previous-provider-turn");
  if (input.previousTurn !== undefined) {
    const previousRunId = RunId.make("previous-failed-run");
    const previousAttemptId = RunAttemptId.make("previous-failed-attempt");
    const steeredAttemptId = RunAttemptId.make("previous-steered-attempt");
    const previousProviderThreadId = input.previousTurn.differentThread
      ? oldProviderThreadId
      : providerThreadId;
    projection = {
      ...projection,
      attempts: [
        {
          id: previousAttemptId,
          runId: previousRunId,
          attemptOrdinal: 1,
          rootNodeId: NodeId.make("previous-root"),
          providerInstanceId: newInstanceId,
          providerThreadId: previousProviderThreadId,
          providerTurnId: null,
          reason: "initial",
          status: input.previousTurn.supersededTurn === true ? "superseded" : "interrupted",
          startedAt: now,
          completedAt: now,
        },
        ...(input.previousTurn.supersededTurn === true
          ? [
              {
                id: steeredAttemptId,
                runId: previousRunId,
                attemptOrdinal: 2,
                rootNodeId: NodeId.make("previous-steered-root"),
                providerInstanceId: newInstanceId,
                providerThreadId: previousProviderThreadId,
                providerTurnId: null,
                reason: "steering_restart" as const,
                status: "interrupted" as const,
                startedAt: null,
                completedAt: now,
              },
            ]
          : []),
        ...projection.attempts,
      ],
      runs: [
        {
          ...run,
          id: previousRunId,
          ordinal: 1,
          status: input.previousTurn.runStatus,
          rootNodeId:
            input.previousTurn.supersededTurn === true
              ? NodeId.make("previous-steered-root")
              : NodeId.make("previous-root"),
          activeAttemptId:
            input.previousTurn.supersededTurn === true ? steeredAttemptId : previousAttemptId,
          providerThreadId: previousProviderThreadId,
          completedAt: now,
        },
        run,
      ],
      providerThreads: [
        {
          ...providerThread,
          nativeThreadRef: {
            driver: providerThread.driver,
            nativeId: "existing-native-conversation",
            strength: "strong",
          },
        },
      ],
      providerTurns: [
        // The steered attempt reached the provider once; only the earlier attempt's
        // turn is still running when the run was interrupted.
        ...(input.previousTurn.supersededTurn === true
          ? [
              {
                id: ProviderTurnId.make("previous-steered-turn"),
                providerThreadId: previousProviderThreadId,
                nodeId: NodeId.make("previous-steered-root"),
                runAttemptId: steeredAttemptId,
                ordinal: 0,
                nativeTurnRef: null,
                status: "interrupted" as const,
                startedAt: now,
                completedAt: now,
              },
            ]
          : []),
        {
          id: previousTurnId,
          providerThreadId: previousProviderThreadId,
          nodeId: NodeId.make("previous-root"),
          runAttemptId: previousAttemptId,
          ordinal: 1,
          nativeTurnRef: null,
          status: input.previousTurn.turnStatus,
          startedAt: now,
          completedAt: input.previousTurn.turnStatus === "running" ? null : now,
        },
      ],
    };
  }
  let recoveryHistoryItems: Array<OrchestrationV2TurnItem> = [];
  if (input.recoveryAfterRollback === true) {
    const priorSpecs = [
      { ordinal: 1, status: "completed" as const },
      { ordinal: 2, status: "rolled_back" as const },
    ];
    const priors = priorSpecs.map((spec) => {
      const priorRunId = RunId.make(`recovery-run-${spec.ordinal}`);
      const priorAttemptId = RunAttemptId.make(`recovery-attempt-${spec.ordinal}`);
      const priorRootNodeId = NodeId.make(`recovery-root-${spec.ordinal}`);
      const priorMessageId = MessageId.make(`recovery-message-${spec.ordinal}`);
      const priorText =
        spec.status === "completed"
          ? `Kept request ${spec.ordinal}`
          : `Rolled back request ${spec.ordinal}`;
      return {
        run: {
          ...run,
          id: priorRunId,
          ordinal: spec.ordinal,
          userMessageId: priorMessageId,
          rootNodeId: priorRootNodeId,
          activeAttemptId: priorAttemptId,
          status: spec.status,
          startedAt: now,
          completedAt: now,
        },
        attempt: {
          ...projection.attempts[0]!,
          id: priorAttemptId,
          runId: priorRunId,
          rootNodeId: priorRootNodeId,
          attemptOrdinal: 1,
          providerTurnId: null,
          status: "completed" as const,
          nativeThreadId: "pre-rollback-native-session",
          startedAt: now,
          completedAt: now,
        },
        turn: {
          id: ProviderTurnId.make(`recovery-turn-${spec.ordinal}`),
          providerThreadId,
          nodeId: priorRootNodeId,
          runAttemptId: priorAttemptId,
          nativeTurnRef: {
            driver: providerThread.driver,
            nativeId: `pre-rollback-turn-${spec.ordinal}`,
            strength: "strong" as const,
          },
          ordinal: spec.ordinal,
          status: "completed" as const,
          startedAt: now,
          completedAt: now,
        },
        message: {
          ...message,
          id: priorMessageId,
          runId: priorRunId,
          nodeId: priorRootNodeId,
          text: priorText,
        },
        item: {
          id: TurnItemId.make(`recovery-item-${spec.ordinal}`),
          threadId,
          runId: priorRunId,
          nodeId: priorRootNodeId,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: spec.ordinal * 1_000_000 + 1,
          status: "completed" as const,
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          createdBy: "user" as const,
          creationSource: "server" as const,
          type: "user_message" as const,
          messageId: priorMessageId,
          inputIntent: "turn_start" as const,
          text: priorText,
          attachments: [],
        } satisfies OrchestrationV2TurnItem,
      };
    });
    recoveryHistoryItems = priors.map((prior) => prior.item);
    projection = {
      ...projection,
      runs: [...priors.map((prior) => prior.run), { ...run, ordinal: 3 }],
      messages: [...priors.map((prior) => prior.message), ...projection.messages],
      attempts: [...priors.map((prior) => prior.attempt), ...projection.attempts],
      providerThreads: [
        {
          ...providerThread,
          status: "idle" as const,
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          nativeThreadRef: {
            driver: providerThread.driver,
            nativeId: "replacement-native-session",
            strength: "strong" as const,
          },
          nativeMetadata: { itemIdentityVersion: 2 },
        },
      ],
      providerTurns: priors.map((prior) => prior.turn),
      turnItems: recoveryHistoryItems,
    };
  }
  let providerBusy =
    (input.previousTurn?.runStatus === "failed" ||
      input.previousTurn?.runStatus === "interrupted") &&
    input.previousTurn.turnStatus === "running" &&
    !input.previousTurn.differentThread &&
    input.previousTurn.liveSession !== false;
  const interruptTurn = vi.fn((request: ProviderAdapter.ProviderAdapterV2InterruptInput) =>
    Effect.gen(function* () {
      expect(request.providerTurnId).toBe(previousTurnId);
      expect(request.providerThread.id).toBe(providerThreadId);
      if (input.previousTurn?.interruptFailure) {
        return yield* new ProviderAdapter.ProviderAdapterInterruptError({
          driver: providerThread.driver,
          providerThreadId,
          providerTurnId: request.providerTurnId,
          cause: "provider interrupt failed",
        });
      }
      providerBusy = false;
      if (input.previousTurn?.interruptCurrentRun) interruptRun();
    }),
  );
  const events: Array<OrchestrationV2DomainEvent> = [];
  const interruptRun = () => {
    projection = {
      ...projection,
      runs: projection.runs.map((candidate) =>
        candidate.id === runId
          ? { ...candidate, status: "interrupted", completedAt: now }
          : candidate,
      ),
    };
  };
  const ensureThread = vi.fn(() =>
    Effect.sync(() => {
      if (input.interruptRunBeforeOpenFailure === true) interruptRun();
    }).pipe(
      Effect.andThen(
        Effect.fail(
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: providerThread.driver,
            providerSessionId,
            cause: input.ensureThreadFailure,
          }),
        ),
      ),
    ),
  );
  const fallbackEnsureThread = vi.fn(() => Effect.succeed(providerThread));
  const resumeFallbackSession = {
    driver: providerThread.driver,
    resumeThread: () =>
      Effect.fail(
        input.resumeFailure ??
          new ProviderAdapter.ProviderAdapterEventStreamError({
            driver: providerThread.driver,
            providerSessionId,
            cause: "native thread is gone",
          }),
      ),
    ensureThread: fallbackEnsureThread,
  };
  const providerSession = {
    id: providerSessionId,
    driver: providerThread.driver,
    providerInstanceId: newInstanceId,
    status: "ready",
    cwd: "/tmp/native-account-command",
    model: null,
    capabilities: {
      ...CodexProviderCapabilitiesV2,
      turns: {
        ...CodexProviderCapabilitiesV2.turns,
        ...(input.nativeGoals === undefined ? {} : { supportsNativeGoals: input.nativeGoals }),
      },
    },
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  const startTurn = vi.fn((_turn: ProviderAdapter.ProviderAdapterV2TurnInput) => Effect.void);
  const sideChatThread = {
    ...providerThread,
    nativeThreadRef: {
      driver: providerThread.driver,
      nativeId: "side-chat-native",
      strength: "strong" as const,
    },
  };
  const forkThread = vi.fn(() => Effect.succeed(sideChatThread));
  const sideChatSession = {
    driver: providerThread.driver,
    providerSession,
    ensureThread: () => Effect.succeed(sideChatThread),
    resumeThread: () => Effect.succeed(sideChatThread),
    forkThread,
    startTurn,
  };
  const open = vi.fn(() =>
    input.sideChat !== undefined
      ? Effect.succeed(sideChatSession as never)
      : input.interruptOpen === true
        ? Effect.interrupt
        : "historyReadFailureAfterFallback" in input || "resumeFailure" in input
          ? Effect.succeed(resumeFallbackSession as never)
          : "ensureThreadFailure" in input
            ? Effect.succeed({ driver: providerThread.driver, ensureThread } as never)
            : "openFailure" in input
              ? Effect.sync(() => {
                  if (input.interruptRunBeforeOpenFailure === true) interruptRun();
                }).pipe(
                  Effect.andThen(
                    Effect.fail(
                      isWorkspaceMissing(input.openFailure)
                        ? input.openFailure
                        : new ProviderSessionManager.ProviderSessionOpenError({
                            instanceId: newInstanceId,
                            providerSessionId,
                            cause: input.openFailure,
                          }),
                    ),
                  ),
                )
              : input.failReadsAfterRunning === true || input.previousTurn !== undefined
                ? Effect.succeed({
                    driver: providerThread.driver,
                    providerSession,
                    ensureThread: () => Effect.succeed(providerThread),
                    resumeThread: () => Effect.succeed(projection.providerThreads[0]),
                    ...(input.knownModelContextWindow === undefined
                      ? {}
                      : {
                          getModelContextWindow: () => input.knownModelContextWindow,
                        }),
                  } as never)
                : Effect.die("A local command must not open a native session."),
  );
  const startRootRun = vi.fn<
    (input: RunExecutionService.RunExecutionServiceV2StartRootRunInput) => Effect.Effect<void>
  >((runInput) =>
    input.sideChat !== undefined
      ? runInput.session.startTurn(runInput as never).pipe(Effect.orDie)
      : input.failReadsAfterRunning === true || input.previousTurn !== undefined
        ? Effect.suspend(() =>
            providerBusy ? Effect.die("The previous provider turn is still running.") : Effect.void,
          )
        : Effect.die("A local command must not start a native turn."),
  );
  const failReadIfRunning = Effect.suspend(() =>
    input.failReadsAfterRunning === true &&
    projection.runs.find((candidate) => candidate.id === runId)?.status === "running"
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({ threadId, cause: "database unavailable" }),
        )
      : Effect.void,
  );
  const tryHandlePromptCommand = vi.fn(() =>
    input.logoutFailure === undefined
      ? Effect.succeed(true)
      : Effect.fail(
          new ProviderSetupError({
            instanceId: oldInstanceId,
            operation: "logout",
            detail: input.logoutFailure,
          }),
        ),
  );
  const writeIfRunCurrent = vi.fn(({ events: incoming, activeAttemptId, expectedStatus }) =>
    "writeFailure" in input
      ? Effect.fail(
          new EventSink.EventSinkWriteError({
            eventCount: incoming.length,
            cause: input.writeFailure,
          }),
        )
      : Effect.sync(() => {
          const current = projection.runs.find((candidate) => candidate.id === runId);
          const committed =
            current !== undefined &&
            current.activeAttemptId === activeAttemptId &&
            current.status === expectedStatus;
          if (committed) {
            for (const event of incoming) {
              expect(isDomainEvent(event)).toBe(true);
              events.push(event);
              projection = ProjectionStore.applyToProjection(projection, event);
            }
          }
          return { committed, storedEvents: [] };
        }),
  );
  const resolveRuntimePolicy = vi.fn(
    ({ thread }: Parameters<RuntimePolicy.RuntimePolicyV2Shape["resolve"]>[0]) =>
      Effect.succeed({
        cwd: thread.worktreePath ?? "/tmp/native-account-command",
        runtimeMode: thread.runtimeMode,
      } as never),
  );
  const updateWorktreeSubmodules = vi.fn<
    GitWorkflow.GitWorkflowService["Service"]["updateWorktreeSubmodules"]
  >(() => Effect.void);
  const createWorktree = vi.fn<GitWorkflow.GitWorkflowService["Service"]["createWorktree"]>(() =>
    Effect.succeed({} as never),
  );
  const getThreadRecords = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getThreadRecords"]>((id) =>
    Effect.succeed(id === parentThreadId ? parentRecords : projection),
  );
  const getHandoffItems = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getHandoffItems"]>((id) =>
    Effect.succeed((id === parentThreadId ? parentRecords : projection).turnItems),
  );
  const getTurnStartContext = vi.fn(() =>
    Effect.succeed({
      ...projection,
      routableSubagents: (projection.subagents ?? [])
        .filter(
          (subagent) => subagent.origin === "provider_native" && subagent.status === "completed",
        )
        .map(({ childThreadId, providerThreadId }) => ({
          childThreadId,
          providerThreadId,
        })),
      hasConversation: projection.messages.some(
        (m) =>
          m.role === "user" &&
          (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
      ),
    }),
  );
  const getInheritedBackgroundTurnItems = vi.fn<
    ProjectionStore.ProjectionStoreV2Shape["getInheritedBackgroundTurnItems"]
  >((params) =>
    input.recoveryReadFailure !== undefined
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({
            threadId,
            cause: input.recoveryReadFailure,
          }),
        )
      : Effect.as(
          failReadIfRunning,
          RunExecutionService.selectInheritedBackgroundTurnItems({
            threadId: params.threadId,
            currentProviderThreadId: params.currentProviderThreadId,
            currentRunOrdinal: params.currentRunOrdinal,
            runs: projection.runs,
            turnItems: projection.turnItems,
          }),
        ),
  );
  const getThread = vi.fn<ProjectionStore.ProjectionStoreV2Shape["getThread"]>(() =>
    Effect.as(failReadIfRunning, projection.thread),
  );
  const getRuntimeRecoveryProjection = vi.fn<
    ProjectionStore.ProjectionStoreV2Shape["getRuntimeRecoveryProjection"]
  >(() =>
    input.recoveryReadFailure !== undefined
      ? Effect.fail(
          new ProjectionStore.ProjectionStoreReadError({
            threadId,
            cause: input.recoveryReadFailure,
          }),
        )
      : Effect.as(failReadIfRunning, {
          ...projection,
          hasConversation: projection.messages.some(
            (m) =>
              m.role === "user" &&
              (m.text.trim().toLowerCase() !== "/compact" || m.attachments.length > 0),
          ),
        }),
  );

  const recreatedBeforeDispatch = { pending: input.recreatedBeforeDispatch === true };
  const markSetupPending = vi.fn(() => Effect.void);
  const setupDone = vi.fn<ThreadWorktreeRestore["Service"]["setupDone"]>(() => Effect.void);
  let allocatedPositionCount = 0;
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        BackgroundCompactionService.layer,
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({
          prepareProviderHandoff: (handoff) =>
            input.sideChat?.nativeForkFrom === undefined
              ? Effect.die("history read must fail first")
              : Effect.succeed({
                  ...handoff,
                  id: ContextHandoffId.make("side-chat-fork-context"),
                  createdByProviderInstanceId: handoff.toProviderInstanceId,
                  status: "ready",
                  summaryMessageId: null,
                  summaryText: "PARENT_HISTORY",
                  updatedAt: handoff.createdAt,
                }),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          writeIfRunCurrent,
          write: ({ events: incoming }) =>
            Effect.sync(() => {
              for (const event of incoming) {
                events.push(event);
                projection = ProjectionStore.applyToProjection(projection, event);
              }
              return [];
            }),
        }),
        IdAllocator.layer,
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({}),
        layerWorktreeLocation(input.worktreesDir, input.settings),
        layerNoTaskFolders,
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: input.runSetup ?? (() => Effect.succeed({ status: "no-script" })),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending,
          setupDone,
          runSetupOnce: (_worktreePath, setup) => setup,
          pendingSetup: () =>
            Effect.sync(() => {
              if (!recreatedBeforeDispatch.pending || !input.worktreePath) return undefined;
              recreatedBeforeDispatch.pending = false;
              return {
                project: {
                  id: projection.thread.projectId,
                  workspaceRoot: input.workspaceRoot ?? "/repo",
                } as never,
                worktreePath: input.worktreePath,
              };
            }),
        }),
        input.fileSystem === undefined
          ? FileSystem.layerNoop({ exists: () => Effect.succeed(true) })
          : Layer.succeed(FileSystem.FileSystem, input.fileSystem),
        input.gitWorkflow === undefined
          ? Layer.mock(GitWorkflow.GitWorkflowService)({
              repositoryRoot: () => Effect.succeed(null),
              pruneWorktrees: () => Effect.void,
              listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
              createWorktree,
              updateWorktreeSubmodules,
              removeKeepingHead: (_input, removal) => removal,
              findSavedWorktreeHead: () => Effect.succeed(null),
              forgetWorktreeHead: () => Effect.void,
            })
          : Layer.succeed(GitWorkflow.GitWorkflowService, input.gitWorkflow),
        Layer.mock(ProjectService.ProjectService)({
          getById: () =>
            Effect.succeedSome({
              workspaceRoot: input.workspaceRoot ?? "/tmp/native-account-project",
            } as never),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getForkSourceRunIds: () => Effect.succeed(parentRecords.runs.map((run) => run.id)),
          getThreadRecords,
          getHandoffItems,
          getBoundedHandoffItems: getHandoffItems,
          getProviderSwitchHistory: () => Effect.succeed([]),
          getTurnItem: () => Effect.succeed(null),
          getTurnStartContext,
          getInheritedBackgroundTurnItems,
          getThread,
          getRuntimeRecoveryProjection,
          getNodeErrorItems: () => Effect.succeed([]),
          getTurnStartHistory: () =>
            input.sideChat !== undefined || input.previousTurn !== undefined
              ? Effect.succeed([])
              : Effect.fail(
                  new ProjectionStore.ProjectionStoreReadError({
                    threadId,
                    cause: input.historyReadFailureAfterFallback,
                  }),
                ),
          sumTurnStartHistory: () =>
            input.sideChat !== undefined || input.previousTurn !== undefined
              ? Effect.succeed(0)
              : Effect.fail(
                  new ProjectionStore.ProjectionStoreReadError({
                    threadId,
                    cause: input.historyReadFailureAfterFallback,
                  }),
                ),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open,
          get: () =>
            Effect.succeed(
              input.previousTurn?.liveSession === false
                ? Option.none()
                : Option.some({
                    driver: providerThread.driver,
                    providerSessionId,
                    interruptTurn,
                  } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime),
            ),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({ tryHandlePromptCommand }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({ startRootRun }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: resolveRuntimePolicy,
        }),
      ),
    ),
  );
  return {
    getThreadRecords,
    getTurnStartContext,
    getInheritedBackgroundTurnItems,
    getThread,
    getRuntimeRecoveryProjection,

    setProjection: (next: OrchestrationV2ThreadProjection) => {
      projection = next;
    },
    resolveRuntimePolicy,
    createWorktree,
    updateWorktreeSubmodules,
    markSetupPending,
    setupDone,
    open,
    writeIfRunCurrent,
    startRootRun,
    startTurn,
    forkThread,
    fallbackEnsureThread,
    interruptTurn,
    tryHandlePromptCommand,
    events,
    oldInstanceId,
    newInstanceId,
    attemptId,
    projection: () => projection,
    start: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
    }).pipe(Effect.provide(layer)),
    startWithRetry: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({
        threadId,
        runId,
        willRetry: true,
      });
    }).pipe(Effect.provide(layer)),
  };
}

effectIt.effect(
  "recovers the local or newest pushed thread tip, else the current branch, remote default, or detached HEAD",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-recreate-repo-" });
      const workspaceRoot = path.join(root, "project");
      const originRoot = path.join(root, "origin.git");
      const publishRoot = path.join(root, "publish.git");
      const worktreesDir = path.join(root, "worktrees");
      const worktreePath = path.join(worktreesDir, "project", "restore");
      yield* fileSystem.makeDirectory(workspaceRoot);
      const git = (cwd: string, args: ReadonlyArray<string>) =>
        driver
          .execute({ operation: "test.worktreeRecovery", cwd, args })
          .pipe(Effect.map((result) => result.stdout.trim()));
      const branchConfig = (key: string) =>
        git(workspaceRoot, ["config", "--get", `branch.feature/restore.${key}`]).pipe(
          Effect.orElseSucceed(() => ""),
        );
      yield* git(root, ["init", "--bare", "-b", "main", originRoot]);
      yield* git(workspaceRoot, ["init", "-b", "main"]);
      yield* git(workspaceRoot, ["config", "user.name", "Test"]);
      yield* git(workspaceRoot, ["config", "user.email", "test@example.com"]);
      yield* git(workspaceRoot, ["commit", "--allow-empty", "-m", "base"]);
      const baseTip = yield* git(workspaceRoot, ["rev-parse", "HEAD"]);
      yield* git(workspaceRoot, ["remote", "add", "origin", originRoot]);
      yield* git(workspaceRoot, ["push", "origin", "main"]);
      yield* git(workspaceRoot, ["remote", "set-head", "origin", "main"]);
      yield* git(workspaceRoot, ["worktree", "add", "-b", "feature/restore", worktreePath]);
      yield* fileSystem.writeFileString(path.join(worktreePath, "thread.txt"), "thread work");
      yield* git(worktreePath, ["add", "."]);
      yield* git(worktreePath, ["commit", "-m", "thread tip"]);
      const threadTip = yield* git(worktreePath, ["rev-parse", "HEAD"]);
      const newerTip = yield* git(workspaceRoot, [
        "commit-tree",
        `${threadTip}^{tree}`,
        "-p",
        threadTip,
        "-m",
        "newer thread tip",
      ]);
      yield* git(workspaceRoot, ["switch", "-c", "project-current"]);
      yield* fileSystem.writeFileString(
        path.join(workspaceRoot, "project.txt"),
        "new project code",
      );
      yield* git(workspaceRoot, ["add", "."]);
      yield* git(workspaceRoot, ["commit", "-m", "project tip"]);
      const projectTip = yield* git(workspaceRoot, ["rev-parse", "HEAD"]);
      expect(projectTip).not.toBe(threadTip);
      // Tags must neither hide the thread branch nor select a different recovery tip.
      yield* git(workspaceRoot, ["tag", "feature/restore", projectTip]);
      yield* git(workspaceRoot, ["tag", "project-current", threadTip]);
      yield* git(workspaceRoot, ["tag", "origin/feature/restore", threadTip]);

      const expectedTips = {
        retained: { tip: threadTip, file: "thread.txt", upstream: null, base: "" },
        deleted: { tip: projectTip, file: "project.txt", upstream: null, base: "project-current" },
        "pushed-push-remote": {
          tip: threadTip,
          file: "thread.txt",
          upstream: "refs/remotes/publish/feature/restore",
          base: "",
        },
        // Deleting the branch also deletes its pushRemote override.
        "pushed-branch-push-remote": {
          tip: threadTip,
          file: "thread.txt",
          upstream: "refs/remotes/publish/feature/restore",
          base: "",
        },
        "pushed-newer-primary": {
          tip: newerTip,
          file: "thread.txt",
          upstream: "refs/remotes/origin/feature/restore",
          base: "",
        },
        pushed: {
          tip: threadTip,
          file: "thread.txt",
          upstream: "refs/remotes/origin/feature/restore",
          base: "",
        },
        "pushed-detached": {
          tip: threadTip,
          file: "thread.txt",
          upstream: "refs/remotes/origin/feature/restore",
          base: "",
        },
        detached: { tip: baseTip, file: null, upstream: null, base: "main" },
        "detached-no-remote": { tip: projectTip, file: "project.txt", upstream: null, base: "" },
      } as const;
      // Reuse the workflow across turns so recovery cannot select a cached project branch.
      for (const scenario of Object.keys(expectedTips) as Array<keyof typeof expectedTips>) {
        const expected = expectedTips[scenario];
        if (scenario === "pushed-push-remote") {
          yield* git(root, ["init", "--bare", "-b", "main", publishRoot]);
          yield* git(workspaceRoot, ["remote", "add", "publish", publishRoot]);
          yield* git(workspaceRoot, ["config", "remote.pushDefault", "publish"]);
          yield* git(workspaceRoot, ["push", "publish", `${threadTip}:refs/heads/feature/restore`]);
          yield* git(workspaceRoot, ["push", "origin", `${baseTip}:refs/heads/feature/restore`]);
          yield* git(workspaceRoot, ["fetch", "--all"]);
        }
        if (scenario === "pushed-branch-push-remote") {
          yield* git(workspaceRoot, ["config", "--unset", "remote.pushDefault"]);
          yield* git(workspaceRoot, ["config", "branch.feature/restore.pushRemote", "publish"]);
        }
        if (scenario === "pushed-newer-primary") {
          yield* git(workspaceRoot, ["config", "remote.pushDefault", "publish"]);
          yield* git(workspaceRoot, ["push", "origin", `${newerTip}:refs/heads/feature/restore`]);
          yield* git(workspaceRoot, ["fetch", "origin"]);
        }
        if (scenario === "pushed") {
          yield* git(workspaceRoot, ["config", "--unset", "remote.pushDefault"]);
          yield* git(workspaceRoot, ["remote", "remove", "publish"]);
          yield* git(workspaceRoot, ["push", "origin", `+${threadTip}:refs/heads/feature/restore`]);
          yield* git(workspaceRoot, ["fetch", "origin"]);
        }
        if (scenario === "pushed-detached") {
          yield* git(workspaceRoot, ["switch", "--detach"]);
          expect(yield* git(workspaceRoot, ["branch", "--show-current"])).toBe("");
        }
        if (scenario === "detached") {
          yield* git(workspaceRoot, ["push", "origin", "--delete", "feature/restore"]);
        }
        if (scenario === "detached-no-remote") {
          yield* git(workspaceRoot, ["remote", "remove", "origin"]);
        }
        yield* fileSystem.remove(worktreePath, { recursive: true });
        if (scenario !== "retained") {
          yield* git(workspaceRoot, ["worktree", "prune"]);
          yield* git(workspaceRoot, ["branch", "-D", "feature/restore"]);
        }
        const harness = makeLocalCommandHarness({
          text: "Continue",
          workspaceRoot,
          worktreePath,
          worktreesDir,
          fileSystem,
          gitWorkflow,
          failReadsAfterRunning: true,
        });
        const open = harness.open.getMockImplementation()!;
        harness.open.mockImplementation(() =>
          Effect.gen(function* () {
            expect(yield* git(worktreePath, ["branch", "--show-current"])).toBe("feature/restore");
            expect(yield* git(worktreePath, ["rev-parse", "HEAD"])).toBe(expected.tip);
            for (const file of ["thread.txt", "project.txt"]) {
              expect(yield* fileSystem.exists(path.join(worktreePath, file))).toBe(
                file === expected.file,
              );
            }
            expect(yield* branchConfig("merge")).toBe(
              expected.upstream === null ? "" : "refs/heads/feature/restore",
            );
            if (expected.upstream !== null) {
              expect(
                yield* git(worktreePath, ["rev-parse", "--symbolic-full-name", "@{upstream}"]),
              ).toBe(expected.upstream);
            }
            expect(yield* branchConfig("t3-merge-base")).toBe(expected.base);
            return yield* open();
          }).pipe(Effect.orDie),
        );

        yield* harness.start;

        expect(harness.open).toHaveBeenCalledOnce();
        expect(harness.startRootRun).toHaveBeenCalledWith(
          expect.objectContaining({
            runtimePolicy: expect.objectContaining({ cwd: worktreePath }),
          }),
        );
        expect(harness.projection().runs.at(-1)?.status).toBe("running");
      }
    }).pipe(Effect.scoped, Effect.provide(layerRealGit)),
);

effectIt.effect("leaves a managed worktree folder without .git that holds user files", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const worktreesDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-leftover-" });
    const worktreePath = path.join(worktreesDir, "project", "restore");
    yield* fileSystem.makeDirectory(path.join(worktreePath, "node_modules"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(worktreePath, "notes.md"), "keep me");
    const harness = makeLocalCommandHarness({
      text: "Continue",
      worktreePath,
      worktreesDir,
      fileSystem,
      failReadsAfterRunning: true,
    });
    yield* harness.start;
    expect(harness.createWorktree).not.toHaveBeenCalled();
    expect(yield* fileSystem.readFileString(path.join(worktreePath, "notes.md"))).toBe("keep me");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

effectIt.effect.each<{ async: boolean; exitCode: number | null; clearFails?: boolean }>([
  { async: false, exitCode: 0 },
  { async: false, exitCode: 1 },
  { async: false, exitCode: null },
  { async: true, exitCode: 0 },
  { async: false, exitCode: 0, clearFails: true },
])("restored setup respects async=$async, exitCode=$exitCode, clearFails=$clearFails", (input) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const worktreesDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-restore-setup-" });
    const worktreePath = path.join(worktreesDir, "project", "restore");
    const setupStarted = yield* Deferred.make<void>();
    const setupDone = yield* Deferred.make<ProjectSetupScriptRunner.ProjectSetupScriptCompletion>();
    const completionObserved = yield* Deferred.make<void>();
    const harness = makeLocalCommandHarness({
      text: "Continue",
      worktreesDir,
      worktreePath,
      fileSystem,
      failReadsAfterRunning: true,
      runSetup: () =>
        withWorkspaceLease(worktreePath, Deferred.succeed(setupStarted, undefined)).pipe(
          Effect.as({
            status: "started",
            scriptId: "setup",
            scriptName: "Setup",
            scriptCommand: "setup",
            terminalId: "setup-test",
            cwd: worktreePath,
            async: input.async,
            completion: Deferred.await(setupDone).pipe(
              Effect.tap(() => Deferred.succeed(completionObserved, undefined)),
            ),
          }),
        ),
    });
    harness.createWorktree.mockImplementation(() =>
      fileSystem
        .makeDirectory(path.join(worktreePath, ".git"), { recursive: true })
        .pipe(Effect.as({} as never), Effect.orDie),
    );
    // A marker left behind would rerun setup on the retried start instead of opening the provider.
    if (input.clearFails === true)
      harness.setupDone.mockImplementation(() =>
        Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "remove",
          }),
        ),
      );

    const startup = yield* harness.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(setupStarted);
    if (input.async) yield* Fiber.join(startup);
    else expect(harness.open).not.toHaveBeenCalled();
    if (input.exitCode === null) {
      yield* Fiber.interrupt(startup);
    } else {
      yield* Deferred.succeed(setupDone, { exitCode: input.exitCode, durationMs: 0 });
      yield* Deferred.await(completionObserved);
      yield* Fiber.join(startup);
    }

    // Setup stays pending unless it succeeds, so a failed or stopped one runs on the next send.
    expect(harness.markSetupPending).toHaveBeenCalledWith(worktreePath);
    const scriptFailed = !input.async && input.exitCode !== 0;
    const failed = scriptFailed || input.clearFails === true;
    expect(harness.setupDone).toHaveBeenCalledTimes(scriptFailed ? 0 : 1);
    expect(harness.open).toHaveBeenCalledTimes(failed ? 0 : 1);
    if (input.exitCode === null) return;
    expect(harness.projection().runs.at(-1)?.status).toBe(failed ? "failed" : "running");
    if (scriptFailed) {
      expect(harness.projection().turnItems).toMatchObject([
        {
          type: "error",
          title: "Couldn't set up restored workspace",
          failure: {
            message: `Setup script exited with ${input.exitCode} in '${worktreePath}'.`,
          },
        },
      ]);
    } else if (failed) {
      expect(harness.projection().turnItems).toMatchObject([
        { type: "error", title: "Couldn't set up restored workspace" },
      ]);
    }
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

effectIt.effect("runs setup for a worktree a send recreated before dispatch", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const worktreesDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-sent-setup-" });
    const worktreePath = path.join(worktreesDir, "project", "restore");
    yield* fileSystem.makeDirectory(path.join(worktreePath, ".git"), { recursive: true });
    const runSetup = vi.fn(() => Effect.succeed({ status: "no-script" as const }));
    const harness = makeLocalCommandHarness({
      text: "Continue",
      worktreesDir,
      worktreePath,
      fileSystem,
      failReadsAfterRunning: true,
      recreatedBeforeDispatch: true,
      runSetup,
    });
    yield* harness.start;
    expect(harness.createWorktree).not.toHaveBeenCalled();
    expect(runSetup).toHaveBeenCalledWith(expect.objectContaining({ worktreePath }));
    expect(harness.open).toHaveBeenCalledTimes(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

effectIt.effect(
  "preserves recreation interrupts and retries, then fails the final attempt before provider start",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const worktreesDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-recreate-failure-",
      });
      const worktreePath = path.join(worktreesDir, "project", "restore");
      const harness = makeLocalCommandHarness({
        text: "Continue",
        worktreesDir,
        worktreePath,
        fileSystem,
        failReadsAfterRunning: true,
      });
      harness.createWorktree.mockImplementationOnce(() => Effect.interrupt);
      harness.createWorktree.mockImplementation(() =>
        Effect.fail(
          new GitCommandError({
            operation: "worktree-add",
            command: "git worktree add",
            cwd: "/tmp/native-account-project",
            detail: "fatal: private git diagnostic",
          }),
        ),
      );

      const interrupted = yield* Effect.exit(harness.start);
      expect(interrupted._tag).toBe("Failure");
      if (interrupted._tag === "Failure")
        expect(Cause.hasInterruptsOnly(interrupted.cause)).toBe(true);
      expect(harness.events).toEqual([]);
      expect(harness.projection().runs.at(-1)?.status).toBe("starting");

      const retry = yield* Effect.result(harness.startWithRetry);
      expect(retry).toMatchObject({ _tag: "Failure", failure: { _tag: "ProviderTurnStartError" } });
      expect(harness.events).toEqual([]);
      expect(harness.projection().runs.at(-1)?.status).toBe("starting");

      yield* harness.start;
      expect(harness.createWorktree).toHaveBeenCalledTimes(3);
      expect(harness.writeIfRunCurrent).toHaveBeenCalledOnce();
      expect(harness.open).not.toHaveBeenCalled();
      expect(harness.startRootRun).not.toHaveBeenCalled();
      const projection = harness.projection();
      expect(projection.runs.at(-1)).toMatchObject({ status: "failed", startedAt: null });
      expect(projection.attempts[0]).toMatchObject({ status: "failed", startedAt: null });
      expect(projection.nodes[0]).toMatchObject({ status: "failed", startedAt: null });
      expect(projection.turnItems).toMatchObject([
        {
          type: "error",
          failure: {
            code: WORKSPACE_MISSING_ERROR_CODE,
            message: missingWorkspaceMessage(worktreePath),
          },
        },
      ]);
      expect(JSON.stringify(harness.events)).not.toContain("private git diagnostic");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

effectIt.live.each(["recursive", "none"] as const)(
  "reuses a checkout left by a failed hook and applies submodule policy %s before setup",
  (submodules) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { worktreesDir } = yield* ServerConfig.ServerConfig;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-recover-submodules-" });
      const workspaceRoot = path.join(root, "project");
      const dependency = path.join(root, "dependency");
      const worktreePath = path.join(worktreesDir, "project", "restore");
      const contents = path.join(worktreePath, "dep", "contents.txt");
      const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
      const git = (cwd: string, ...args: string[]) =>
        driver.execute({ operation: "test.failedHookSubmoduleRecovery", cwd, args });

      yield* fileSystem.makeDirectory(dependency);
      yield* git(dependency, "init", "-b", "main");
      yield* fileSystem.writeFileString(path.join(dependency, "contents.txt"), "dependency");
      yield* git(dependency, "add", "contents.txt");
      yield* git(dependency, ...author, "commit", "-m", "Add dependency contents");

      yield* fileSystem.makeDirectory(workspaceRoot);
      yield* git(workspaceRoot, "init", "-b", "main");
      const hooks = path.join(workspaceRoot, ".git", "test-hooks");
      yield* fileSystem.makeDirectory(hooks);
      yield* git(workspaceRoot, "config", "core.hooksPath", hooks);
      yield* git(workspaceRoot, "submodule", "add", dependency, "dep");
      yield* fileSystem.writeFileString(
        path.join(workspaceRoot, "t3.json"),
        JSON.stringify({ worktreeSubmodules: submodules }),
      );
      yield* git(workspaceRoot, "add", "t3.json");
      yield* git(workspaceRoot, ...author, "commit", "-m", "Track dependency");
      const branch = "feature/restore";
      yield* git(workspaceRoot, "branch", branch);
      const hook = path.join(hooks, "post-checkout");
      yield* fileSystem.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fileSystem.chmod(hook, 0o755);

      const projectId = ProjectId.make("project_failed_hook_submodules");
      const thread = {
        id: ThreadId.make("thread_failed_hook_submodules"),
        projectId,
        branch,
        worktreePath,
      };
      yield* Effect.gen(function* () {
        const { restore, pendingSetup } = yield* ThreadWorktreeRestore;
        const failed = yield* restore(thread).pipe(Effect.flip);
        expect(failed).toMatchObject({
          _tag: "WorktreeRecreateError",
          cause: { _tag: "GitCommandError", exitCode: 1 },
        });
        expect((yield* git(worktreePath, "branch", "--show-current")).stdout.trim()).toBe(branch);
        expect(yield* fileSystem.exists(contents)).toBe(false);

        yield* restore(thread);
        expect(yield* pendingSetup(thread)).toMatchObject({ worktreePath });
        expect(yield* fileSystem.exists(contents)).toBe(submodules === "recursive");
      }).pipe(
        Effect.provide(
          layerThreadWorktreeRestore.pipe(
            Layer.provide(
              Layer.merge(
                layerNoTaskFolders,
                Layer.mock(ProjectService.ProjectService)({
                  getById: () => Effect.succeedSome({ id: projectId, workspaceRoot } as never),
                }),
              ),
            ),
          ),
        ),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(layerRealGit, ServerSettings.layerTest())),
      (effect) =>
        Effect.flatMap(HostProcess.Environment, (env) =>
          effect.pipe(
            Effect.provideService(HostProcess.Environment, { ...env, GIT_ALLOW_PROTOCOL: "file" }),
          ),
        ),
    ),
);

effectIt.effect.each([
  ["after", true],
  ["before", false],
] as const)(
  "finishes the submodules of a recreation a turn stopped %s its claim left unfinished",
  ([, claimed]) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const worktreesDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-recreate-stop-",
      });
      const worktreePath = path.join(worktreesDir, "project", "restore");
      const adminDir = path.join(worktreesDir, "admin");
      const runSetup = vi.fn(() => Effect.succeed({ status: "no-script" as const }));
      const harness = makeLocalCommandHarness({
        text: "Continue",
        worktreesDir,
        worktreePath,
        fileSystem,
        failReadsAfterRunning: true,
        runSetup,
      });
      // Stopped once the checkout exists: in its post-checkout hook, or while Git still
      // initializes its submodules.
      harness.createWorktree.mockImplementationOnce((_input, options) =>
        Effect.gen(function* () {
          yield* fileSystem.makeDirectory(adminDir, { recursive: true });
          yield* fileSystem.makeDirectory(worktreePath, { recursive: true });
          yield* fileSystem.writeFileString(
            path.join(worktreePath, ".git"),
            `gitdir: ${adminDir}\n`,
          );
          if (claimed) yield* options?.progress?.onWorktreeClaimed?.(worktreePath) ?? Effect.void;
          return yield* Effect.interrupt;
        }).pipe(Effect.orDie),
      );
      harness.updateWorktreeSubmodules.mockImplementationOnce(() =>
        Effect.fail(
          new GitCommandError({
            operation: "submodule-update",
            command: "git submodule update",
            cwd: worktreePath,
            detail: "fatal: could not lock config file",
          }),
        ),
      );

      const stopped = yield* Effect.exit(harness.start);
      expect(stopped._tag === "Failure" && Cause.hasInterruptsOnly(stopped.cause)).toBe(true);
      expect(yield* fileSystem.readDirectory(adminDir)).toHaveLength(1);

      const failed = yield* Effect.result(harness.startWithRetry);
      expect(failed._tag).toBe("Failure");
      expect(yield* fileSystem.readDirectory(adminDir)).toHaveLength(1);
      expect(runSetup).not.toHaveBeenCalled();

      yield* harness.start;
      expect(harness.updateWorktreeSubmodules).toHaveBeenCalledTimes(2);
      expect(harness.updateWorktreeSubmodules).toHaveBeenLastCalledWith({
        cwd: "/tmp/native-account-project",
        worktreePath,
      });
      expect(harness.createWorktree).toHaveBeenCalledOnce();
      expect(yield* fileSystem.readDirectory(adminDir)).toEqual([]);
      expect(runSetup).toHaveBeenCalledWith(expect.objectContaining({ worktreePath }));
      expect(harness.open).toHaveBeenCalledTimes(1);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

effectIt.effect("recovers an abandoned failed turn before continuing its native conversation", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running" },
    });

    yield* harness.start;

    expect(harness.interruptTurn).toHaveBeenCalledOnce();
    expect(harness.projection().runs.at(-1)?.status).toBe("running");
    expect(harness.projection().providerTurns[0]).toMatchObject({
      status: "interrupted",
      completedAt: expect.anything(),
    });
    expect(harness.startRootRun).toHaveBeenCalledOnce();
    expect(harness.startRootRun.mock.calls[0]?.[0].providerThread.nativeThreadRef?.nativeId).toBe(
      "existing-native-conversation",
    );
  }),
);

effectIt.effect(
  "recovers a running turn its interrupted run left behind on a superseded attempt",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "Continue",
        previousTurn: { runStatus: "interrupted", turnStatus: "running", supersededTurn: true },
      });

      yield* harness.start;

      expect(harness.interruptTurn).toHaveBeenCalledOnce();
      // The steered attempt's turn was already interrupted in the fixture; the
      // repair this asserts is the running turn left on the superseded attempt.
      const abandoned = harness
        .projection()
        .providerTurns.find((turn) => turn.id === ProviderTurnId.make("previous-provider-turn"));
      expect(abandoned).toMatchObject({
        status: "interrupted",
        completedAt: expect.anything(),
      });
      expect(harness.projection().runs.at(-1)?.status).toBe("running");
      expect(harness.startRootRun).toHaveBeenCalledOnce();
    }),
);

it("finds abandoned turns in a long history reading each record a bounded number of times", () => {
  let reads = 0;
  const counted = <T extends object>(record: T): T =>
    new Proxy(record, {
      get: (target, key, receiver) => {
        reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
  const providerThreadId = ProviderThreadId.make("provider-thread-long-history");
  const endings = ["failed", "interrupted", "cancelled"] as const;
  const runs = [];
  const attempts = [];
  const providerTurns = [];
  for (let index = 0; index < 2_000; index += 1) {
    // Every tenth run ended without completing, after a steering restart.
    const status = index % 10 === 0 ? endings[(index / 10) % endings.length]! : "completed";
    const attemptIds = status === "completed" ? [`a${index}`] : [`a${index}-steered`, `a${index}`];
    runs.push({
      id: `r${index}`,
      ordinal: index + 1,
      status,
      providerThreadId,
      activeAttemptId: attemptIds.at(-1),
    });
    for (const attemptId of attemptIds) {
      attempts.push({ id: attemptId, runId: `r${index}` });
      const running = attemptId === "a10-steered" || attemptId === "a20" || attemptId === "a21";
      providerTurns.push({
        id: `t-${attemptId}`,
        providerThreadId,
        runAttemptId: attemptId,
        status: running ? "running" : "completed",
      });
    }
  }
  const projection = {
    runs: runs.map(counted),
    attempts: attempts.map(counted),
    providerTurns: providerTurns.map(counted),
  } as unknown as Parameters<typeof ProviderTurnStart.abandonedProviderTurns>[0];

  const abandoned = ProviderTurnStart.abandonedProviderTurns(
    projection,
    { ordinal: 2_001 },
    providerThreadId,
  );

  expect(abandoned.map(({ turn, run }) => [turn.id, run.id])).toEqual([
    ["t-a10-steered", "r10"],
    ["t-a20", "r20"],
  ]);
  const records = runs.length + attempts.length + providerTurns.length;
  expect(reads).toBeLessThanOrEqual(4 * records);
});

const ran = { status: "completed", checkpoint: "ready" };
const removed = { status: "cancelled", checkpoint: null };
// A queued message whose prompt now belongs to the run at `ordinal`.
const steeredInto = (ordinal: number) => ({ ...removed, steeredInto: `run-${ordinal}` });
effectIt.effect.each([
  { label: "a queued message steered into it", runs: [ran, steeredInto(1)], source: 1 },
  { label: "several steered into it", runs: [ran, steeredInto(1), steeredInto(1)], source: 1 },
  { label: "a removed queued message", runs: [ran, removed], source: undefined },
  { label: "a queued message that ran", runs: [ran, ran], source: undefined },
  {
    label: "a message steered into the starting run",
    runs: [ran, steeredInto(3)],
    source: undefined,
  },
  {
    label: "a turn whose checkpoint was not captured",
    runs: [{ ...ran, checkpoint: "error" }, steeredInto(1)],
    source: undefined,
  },
  {
    label: "a failed run",
    runs: [{ ...ran, status: "failed" }, steeredInto(1)],
    source: undefined,
  },
  { label: "a missing row", runs: [ran, null, steeredInto(1)], source: undefined },
])("starts a turn from the last turn's checkpoint after $label", (input) =>
  Effect.gen(function* () {
    const ordinal = input.runs.length + 1;
    const runs = [
      ...input.runs.flatMap((run, index) =>
        run === null
          ? []
          : [
              {
                ...run,
                id: `run-${index + 1}`,
                userMessageId: `message-${index + 1}`,
                ordinal: index + 1,
                checkpointId: run.checkpoint === null ? null : `checkpoint-${index + 1}`,
              },
            ],
      ),
      {
        id: `run-${ordinal}`,
        userMessageId: "message-starting",
        ordinal,
        status: "starting",
        checkpoint: null,
        checkpointId: null,
      },
    ];

    const source = yield* ProviderTurnStart.findBaselineSourceOrdinal(
      runs as unknown as Parameters<typeof ProviderTurnStart.findBaselineSourceOrdinal>[0],
      { ordinal },
      (messageId) => {
        const queued = runs.find((run) => run.userMessageId === messageId);
        return Effect.succeed(
          queued !== undefined && "steeredInto" in queued
            ? ({
                type: "user_message",
                inputIntent: "promoted_queued_to_steer",
                runId: queued.steeredInto,
              } as OrchestrationV2TurnItem)
            : null,
        );
      },
      (checkpointId) => {
        const owner = runs.find((run) => run.checkpointId === checkpointId);
        return Effect.succeed({
          checkpoints:
            owner === undefined
              ? []
              : [
                  {
                    id: checkpointId,
                    runId: owner.id,
                    appRunOrdinal: owner.ordinal,
                    status: owner.checkpoint,
                  } as OrchestrationV2Checkpoint,
                ],
        });
      },
    );
    expect(source).toBe(input.source);
  }),
);

effectIt.effect("recovers an abandoned failed turn before continuing its native conversation", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running" },
    });

    yield* harness.start;

    expect(harness.interruptTurn).toHaveBeenCalledOnce();
    expect(harness.projection().runs.at(-1)?.status).toBe("running");
    expect(harness.projection().providerTurns[0]).toMatchObject({
      status: "interrupted",
      completedAt: expect.anything(),
    });
    expect(harness.startRootRun).toHaveBeenCalledOnce();
    expect(harness.startRootRun.mock.calls[0]?.[0].providerThread.nativeThreadRef?.nativeId).toBe(
      "existing-native-conversation",
    );
  }),
);

effectIt.effect(
  "recovers a running turn its interrupted run left behind on a superseded attempt",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "Continue",
        previousTurn: { runStatus: "interrupted", turnStatus: "running", supersededTurn: true },
      });

      yield* harness.start;

      expect(harness.interruptTurn).toHaveBeenCalledOnce();
      // The steered attempt's turn was already interrupted in the fixture; the
      // repair this asserts is the running turn left on the superseded attempt.
      const abandoned = harness
        .projection()
        .providerTurns.find((turn) => turn.id === ProviderTurnId.make("previous-provider-turn"));
      expect(abandoned).toMatchObject({
        status: "interrupted",
        completedAt: expect.anything(),
      });
      expect(harness.projection().runs.at(-1)?.status).toBe("running");
      expect(harness.startRootRun).toHaveBeenCalledOnce();
    }),
);

effectIt.effect.each([
  { contextRun: "current", parentRuntimeMode: "full-access", context: "SIDE_CHAT_CONTEXT" },
  { contextRun: "failed", parentRuntimeMode: "full-access", context: "SIDE_CHAT_CONTEXT" },
  { contextRun: "cancelled", parentRuntimeMode: "auto-accept-edits", context: "SIDE_CHAT_CONTEXT" },
  {
    contextRun: "failed",
    switchedProvider: true,
    parentRuntimeMode: "full-access",
    context: "SIDE_CHAT_CONTEXT",
  },
  { contextRun: "delivered", parentRuntimeMode: "full-access", context: "" },
  {
    contextRun: "delivered",
    parentRuntimeMode: "approval-required",
    storedRuntimeMode: "full-access",
    context: "",
  },
] as const)(
  "uses the parent's permissions and sends side chat context only when needed: %j",
  ({ context, ...sideChat }) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "What is the main thread doing?",
        sideChat,
      });

      yield* harness.start;

      expect(harness.open).toHaveBeenCalledWith(
        expect.objectContaining({
          runtimePolicy: expect.objectContaining({ runtimeMode: sideChat.parentRuntimeMode }),
        }),
      );
      expect(harness.startTurn.mock.calls.map(([turn]) => turn.message.text)).toEqual([
        withInlineContext(context, "What is the main thread doing?"),
      ]);
      expect(harness.projection().contextHandoffs).toMatchObject([
        {
          id: "side-chat-context",
          toProviderThreadId: "new-provider-thread",
          delivery: { nativeThreadId: "side-chat-native", status: "inline" },
        },
      ]);
    }),
);

effectIt.effect("routes the current thread model to provider-created continuation turns", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Background task completed.",
      sideChat: { contextRun: "current" },
    });
    const currentSelection = { instanceId: harness.newInstanceId, model: "gpt-5.5" };
    const projection = harness.projection();
    harness.setProjection({
      ...projection,
      thread: { ...projection.thread, modelSelection: currentSelection },
      messages: projection.messages.map((message) => ({
        ...message,
        createdBy: "agent",
        creationSource: "provider",
      })),
    });

    yield* harness.start;

    expect(harness.startRootRun).toHaveBeenCalledWith(
      expect.objectContaining({ modelSelection: currentSelection }),
    );
  }),
);

effectIt.effect.each([
  { nativeForkFrom: "idle", forks: true, transferStatus: "consumed", handoffIds: [] },
  {
    nativeForkFrom: "busy",
    forks: false,
    transferStatus: "resolved_portable",
    handoffIds: ["side-chat-fork-context"],
  },
] as const)(
  "runs a planned native side chat fork when the parent is $nativeForkFrom",
  ({ nativeForkFrom, forks, transferStatus, handoffIds }) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "What is the main thread doing?",
        sideChat: { contextRun: "current", nativeForkFrom },
      });

      yield* harness.start;

      expect(harness.forkThread).toHaveBeenCalledTimes(forks ? 1 : 0);
      expect(harness.projection().contextTransfers).toMatchObject([
        { id: "side-chat-fork", status: transferStatus },
      ]);
      expect(harness.startTurn.mock.calls[0]?.[0].message.text.includes("PARENT_HISTORY")).toBe(
        !forks,
      );
      expect(harness.projection().providerThreads[0]?.handoffIds).toEqual(handoffIds);
    }),
);

effectIt.effect.each([false, true])(
  "OpenCode goal prompts go verbatim whether or not goals are native: %s",
  (nativeGoals) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "/goal all tests pass",
        nativeGoals,
        sideChat: { contextRun: "failed", switchedProvider: true },
      });
      harness.tryHandlePromptCommand.mockReturnValue(Effect.succeed(false));
      yield* harness.start;
      expect(harness.startTurn.mock.calls[0]?.[0].message.text).toBe("/goal all tests pass");
    }),
);

effectIt.effect.each([
  { runStatus: "failed", turnStatus: "completed" },
  { runStatus: "completed", turnStatus: "completed" },
  { runStatus: "failed", turnStatus: "running", differentThread: true },
  { runStatus: "failed", turnStatus: "running", liveSession: false },
  { runStatus: "failed", turnStatus: "interrupted", interruptFailure: true },
] as const)("continues without interrupting when recovery does not apply: %j", (previousTurn) =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "Continue", previousTurn });

    yield* harness.start;

    expect(harness.interruptTurn).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("running");
  }),
);

effectIt.effect("leaves delegated children to their own runs when the parent starts a turn", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "completed", turnStatus: "completed" },
    });
    const projection = harness.projection();
    const completedChild = (origin: "provider_native" | "app_owned") => ({
      id: NodeId.make(`node:${origin}`),
      threadId: projection.thread.id,
      runId: projection.runs[0]!.id,
      parentNodeId: NodeId.make(`node:${origin}:parent`),
      origin,
      createdBy: "agent" as const,
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerThreadId: ProviderThreadId.make(`provider-thread:${origin}`),
      childThreadId: ThreadId.make(`thread:${origin}`),
      nativeTaskRef: null,
      prompt: "work",
      title: null,
      model: null,
      status: "completed" as const,
      result: "done",
      startedAt: null,
      completedAt: null,
      updatedAt: projection.updatedAt,
    });
    harness.setProjection({
      ...projection,
      subagents: [completedChild("provider_native"), completedChild("app_owned")],
    });

    yield* harness.start;

    // A delegated child thread has its own run on the shared session; a parent run that also
    // owns it ingests every one of the child's later items a second time.
    expect(harness.startRootRun.mock.calls[0]?.[0]).toMatchObject({
      relatedThreadIds: [ThreadId.make("thread:provider_native")],
      relatedProviderThreadIds: [ProviderThreadId.make("provider-thread:provider_native")],
    });
  }),
);

effectIt.effect("does not start another turn when abandoned-turn cleanup fails", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running", interruptFailure: true },
    });

    yield* harness.start;

    expect(harness.interruptTurn).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
  }),
);

effectIt.effect("retries abandoned-turn cleanup without failing the continuation early", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running", interruptFailure: true },
    });

    const error = yield* harness.startWithRetry.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.open).not.toHaveBeenCalled();
  }),
);

effectIt.effect("does not start the continuation if recording recovery fails", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running" },
      writeFailure: new Error("database unavailable"),
    });

    const error = yield* harness.start.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.projection().providerTurns[0]?.status).toBe("running");
    expect(harness.open).not.toHaveBeenCalled();
  }),
);

effectIt.effect("does not resume a continuation stopped while recovery was in flight", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "failed", turnStatus: "running", interruptCurrentRun: true },
    });

    yield* harness.start;

    expect(harness.projection().runs.at(-1)?.status).toBe("interrupted");
    expect(harness.open).not.toHaveBeenCalled();
  }),
);

effectIt.effect.each(["cleanup-first", "startup-first"])(
  "coordinates provider startup with %s",
  (order) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-start-" });
      const worktreePath = path.join(workspaceRoot, "project", "worktree");
      yield* fileSystem.makeDirectory(path.join(worktreePath, ".git"), { recursive: true });
      const release = yield* Deferred.make<void>();
      const openEntered = yield* Deferred.make<void>();
      const harness = makeLocalCommandHarness({
        text: "Continue",
        worktreePath,
        worktreesDir: workspaceRoot,
        fileSystem,
        failReadsAfterRunning: true,
      });
      harness.createWorktree.mockImplementation(() =>
        fileSystem
          .makeDirectory(path.join(worktreePath, ".git"), { recursive: true })
          .pipe(Effect.as({} as never), Effect.orDie),
      );
      const open = harness.open.getMockImplementation()!;
      harness.open.mockImplementation(() =>
        Effect.gen(function* () {
          expect(yield* fileSystem.exists(worktreePath).pipe(Effect.orDie)).toBe(true);
          yield* Deferred.succeed(openEntered, undefined);
          if (order === "startup-first") yield* Deferred.await(release);
          return yield* open();
        }),
      );
      let cleanupEntered = false;
      const cleanupEffect = withWorkspaceLease(
        worktreePath,
        Effect.gen(function* () {
          cleanupEntered = true;
          if (order === "cleanup-first") yield* Deferred.await(release);
          else {
            expect(harness.projection().providerSessions).toHaveLength(1);
            expect(harness.projection().runs.at(-1)?.status).toBe("running");
          }
          yield* fileSystem.remove(worktreePath, { recursive: true, force: true });
        }),
      );
      const cleanup =
        order === "cleanup-first"
          ? yield* cleanupEffect.pipe(Effect.forkChild({ startImmediately: true }))
          : undefined;
      const startup = yield* harness.start.pipe(Effect.forkChild({ startImmediately: true }));
      if (order === "cleanup-first") expect(harness.open).not.toHaveBeenCalled();
      if (order === "startup-first") yield* Deferred.await(openEntered);
      const laterCleanup =
        order === "startup-first"
          ? yield* cleanupEffect.pipe(Effect.forkChild({ startImmediately: true }))
          : undefined;
      if (order === "startup-first") expect(cleanupEntered).toBe(false);
      yield* Deferred.succeed(release, undefined);
      if (cleanup !== undefined) yield* Fiber.join(cleanup);
      yield* Fiber.join(startup);
      if (laterCleanup !== undefined) yield* Fiber.join(laterCleanup);
      if (order === "cleanup-first") {
        expect(harness.createWorktree).toHaveBeenCalledWith(
          { cwd: "/tmp/native-account-project", refName: "feature/restore", path: worktreePath },
          expect.anything(),
        );
      }
      expect(harness.resolveRuntimePolicy).toHaveBeenCalledWith(
        expect.objectContaining({
          thread: expect.objectContaining({ worktreePath }),
        }),
      );
      expect(harness.open).toHaveBeenCalledWith(
        expect.objectContaining({
          runtimePolicy: expect.objectContaining({ cwd: worktreePath }),
        }),
      );
      expect(harness.startRootRun).toHaveBeenCalledWith(
        expect.objectContaining({
          appThread: expect.objectContaining({ worktreePath }),
          runtimePolicy: expect.objectContaining({ cwd: worktreePath }),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

effectIt.effect("reads current startup state after waiting for the workspace lease", () =>
  Effect.gen(function* () {
    const worktreePath = "/tmp/provider-start-fresh-state";
    const release = yield* Deferred.make<void>();
    const readEntered = yield* Deferred.make<void>();
    const harness = makeLocalCommandHarness({
      text: "Continue",
      worktreePath,
      failReadsAfterRunning: true,
    });
    harness.getThreadRecords.mockImplementationOnce(() =>
      Deferred.succeed(readEntered, undefined).pipe(Effect.as(harness.projection())),
    );
    const holder = yield* withWorkspaceLease(worktreePath, Deferred.await(release)).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    const startup = yield* harness.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(readEntered);
    expect(harness.getTurnStartContext).not.toHaveBeenCalled();
    const projection = harness.projection();
    harness.setProjection({
      ...projection,
      runs: projection.runs.map((run) => ({ ...run, status: "running" })),
    });
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(holder);
    yield* Fiber.join(startup);
    expect(harness.open).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
  }),
);

// regression: #15784 superseded provider startups kept running
effectIt.effect.each([
  { boundary: "policy resolution", loss: "replaced" },
  { boundary: "session opening", loss: "interrupted" },
])("does not continue startup when $loss during $boundary", ({ boundary, loss }) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const gate = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)));
    const harness = makeLocalCommandHarness({
      text: "Continue",
      workspaceRoot: "/tmp/native-account-command",
    });
    const projection = harness.projection();
    const providerThread = projection.providerThreads[0]!;
    const ensureThread = vi.fn(() => Effect.succeed(providerThread));
    const resumeThread = vi.fn(() => Effect.succeed(providerThread));
    const forkThread = vi.fn(() => Effect.succeed(providerThread));
    harness.open.mockReturnValue(
      (boundary === "session opening" ? gate : Effect.void).pipe(
        Effect.as({
          driver: providerThread.driver,
          ensureThread,
          resumeThread,
          forkThread,
        } as never),
      ),
    );
    if (boundary === "policy resolution") {
      harness.resolveRuntimePolicy.mockReturnValue(
        gate.pipe(Effect.as({ cwd: "/tmp/native-account-command" } as never)),
      );
    }

    const startup = yield* harness.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(entered);
    const current = harness.projection();
    const replacementId = RunAttemptId.make("replacement-attempt");
    const updated = {
      ...current,
      runs: current.runs.map((candidate) =>
        loss === "replaced"
          ? { ...candidate, activeAttemptId: replacementId }
          : { ...candidate, status: "interrupted" as const, completedAt: current.updatedAt },
      ),
      attempts:
        loss === "replaced"
          ? [...current.attempts, { ...current.attempts[0]!, id: replacementId, attemptOrdinal: 2 }]
          : current.attempts,
    };
    harness.setProjection(updated);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(startup);

    expect(harness.open).toHaveBeenCalledTimes(boundary === "session opening" ? 1 : 0);
    expect(ensureThread).not.toHaveBeenCalled();
    expect(resumeThread).not.toHaveBeenCalled();
    expect(forkThread).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
    expect(harness.projection()).toEqual(updated);
  }),
);

effectIt.effect("starts another provider in the same checkout while a turn is pending", () =>
  Effect.gen(function* () {
    const worktreePath = "/tmp/provider-start-shared-checkout";
    const turnEntered = yield* Deferred.make<void>();
    const releaseTurn = yield* Deferred.make<void>();
    const first = makeLocalCommandHarness({
      text: "Continue",
      worktreePath,
      failReadsAfterRunning: true,
    });
    const second = makeLocalCommandHarness({
      text: "Continue",
      worktreePath,
      failReadsAfterRunning: true,
    });
    first.startRootRun.mockImplementation(() =>
      Deferred.succeed(turnEntered, undefined).pipe(Effect.andThen(Deferred.await(releaseTurn))),
    );
    const pending = yield* first.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(turnEntered);
    yield* second.start;
    expect(second.startRootRun).toHaveBeenCalledOnce();
    expect(second.projection().runs.at(-1)?.status).toBe("running");
    yield* Deferred.succeed(releaseTurn, undefined);
    yield* Fiber.join(pending);
  }),
);

effectIt.effect("terminalizes a starting run when its provider session cannot open", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("DESCRIPTION is not valid ACP JSON"),
    });

    yield* harness.start;

    expect(harness.open).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.writeIfRunCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        activeAttemptId: harness.attemptId,
        expectedStatus: "starting",
      }),
    );
    const projection = harness.projection();
    expect(projection.runs.at(-1)).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.attempts[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.nodes[0]).toMatchObject({ status: "failed", startedAt: null });
    expect(projection.turnItems).toMatchObject([
      {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "DESCRIPTION is not valid ACP JSON",
        },
      },
    ]);
  }),
);

effectIt.effect.each([false, true])(
  "settles an unreadable recovery state when retry is disabled (willRetry=%s)",
  (willRetry) =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "Continue",
        recoveryReadFailure: "stored turn item no longer decodes",
      });
      const result = yield* Effect.result(willRetry ? harness.startWithRetry : harness.start);
      expect(result._tag).toBe(willRetry ? "Failure" : "Success");
      expect(harness.open).not.toHaveBeenCalled();
      expect(harness.startRootRun).not.toHaveBeenCalled();
      const projection = harness.projection();
      expect(projection.runs.at(-1)).toMatchObject({
        status: willRetry ? "starting" : "failed",
        startedAt: null,
      });
      if (willRetry) {
        expect(harness.events).toEqual([]);
      } else {
        expect(projection.attempts[0]).toMatchObject({ status: "failed", startedAt: null });
        expect(projection.nodes[0]).toMatchObject({ status: "failed", startedAt: null });
        expect(projection.turnItems).toMatchObject([
          { type: "error", title: "Couldn't read thread state", status: "failed" },
        ]);
      }
    }),
);

effectIt.effect("leaves the run starting when a session-open failure will be retried", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("provider session rejected"),
    });

    const error = yield* harness.startWithRetry.pipe(Effect.flip);

    expect(error._tag).toBe("ProviderTurnStartError");
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
  }),
);

effectIt.effect("settles a missing workspace with a recovery code without retrying startup", () =>
  Effect.gen(function* () {
    const error = new ProviderWorkspaceMissingError({
      threadId: "thread-native-account-command",
      cwd: "/tmp/missing-workspace",
    });
    const harness = makeLocalCommandHarness({ text: "Continue", openFailure: error });

    yield* harness.startWithRetry;

    expect(harness.open).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().turnItems).toMatchObject([
      { type: "error", failure: { code: "cox_workspace_missing", message: error.message } },
    ]);
  }),
);

effectIt.effect("fails rather than retries a provider thread request with an unknown outcome", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      ensureThreadFailure: { _tag: "CodexAppServerUnresponsiveError", method: "thread/start" },
    });

    yield* harness.startWithRetry;

    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
  }),
);

effectIt.effect("fails rather than starts a fresh thread when a resume outcome is unknown", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousNativeSession: true,
      resumeFailure: new ProviderAdapter.ProviderAdapterEventStreamError({
        driver: ProviderDriverKind.make("codex"),
        providerSessionId: ProviderSessionId.make("resume-provider-session"),
        cause: { _tag: "CodexAppServerUnresponsiveError", method: "thread/resume" },
      }),
    });

    const exit = yield* Effect.exit(harness.startWithRetry);

    expect(exit._tag).toBe("Success");
    expect(harness.fallbackEnsureThread).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
  }),
);

effectIt.effect("fails the run without a retry when the provider needs sign-in", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new ProviderAdapter.ProviderAdapterOpenSessionError({
        driver: ProviderDriverKind.make("antigravity"),
        providerSessionId: ProviderSessionId.make("new-provider-session"),
        requiresSignIn: true,
      }),
    });

    yield* harness.startWithRetry;

    expect(harness.open).toHaveBeenCalledOnce();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().turnItems).toMatchObject([
      {
        type: "error",
        status: "failed",
        failure: {
          class: "provider_error",
          message: "Failed to open antigravity provider session new-provider-session.",
        },
      },
    ]);
  }),
);

effectIt.effect("does not terminalize a provider-session open interruption", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "Continue", interruptOpen: true });

    const exit = yield* Effect.exit(harness.start);

    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") {
      expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    }
    expect(harness.writeIfRunCurrent).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("starting");
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect("does not overwrite a run interrupted while its provider session opens", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      openFailure: new Error("provider session rejected"),
      interruptRunBeforeOpenFailure: true,
    });

    yield* harness.start;

    expect(harness.writeIfRunCurrent).toHaveBeenCalledOnce();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    const projection = harness.projection();
    expect(projection.runs.at(-1)?.status).toBe("interrupted");
    expect(projection.attempts[0]?.status).toBe("pending");
    expect(projection.nodes[0]?.status).toBe("pending");
    expect(projection.turnItems).toEqual([]);
    expect(harness.events).toEqual([]);
  }),
);

effectIt.effect("does not mistake a failed state read for a superseded run", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({ text: "Continue", failReadsAfterRunning: true });

    yield* harness.start;

    expect(harness.projection().runs.at(-1)?.status).toBe("running");
    const controls = harness.startRootRun.mock.calls[0]?.[0];
    expect(controls).toBeDefined();
    if (controls === undefined) return;
    const startCheck = yield* Effect.flip(controls.shouldStartProviderTurn!());
    const finalizeCheck = yield* Effect.flip(controls.shouldFinalizeRun!());
    expect(startCheck._tag).toBe("ProjectionStoreReadError");
    expect(finalizeCheck._tag).toBe("ProjectionStoreReadError");
  }),
);

effectIt.effect(
  "signs out the existing native provider before opening the newly selected provider",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({ text: "/logout", previousNativeSession: true });

      yield* harness.start;
      yield* harness.start;

      expect(harness.tryHandlePromptCommand).toHaveBeenCalledExactlyOnceWith({
        instanceId: harness.oldInstanceId,
        text: "/logout",
        hasAttachments: false,
      });
      expect(harness.open).not.toHaveBeenCalled();
      expect(harness.startRootRun).not.toHaveBeenCalled();
      const projection = harness.projection();
      expect(projection.runs.at(-1)?.status).toBe("completed");
      expect(projection.attempts[0]?.status).toBe("completed");
      expect(projection.nodes[0]?.status).toBe("completed");
      expect(projection.turnItems).toMatchObject([
        {
          type: "command_execution",
          title: "Provider signed out",
          output: "Provider signed out",
          status: "completed",
        },
      ]);
      expect(projection.providerTurns).toEqual([]);
      expect(projection.checkpoints).toEqual([]);
    }),
);

for (const previousMessages of [[], ["/compact", " /COMPACT "]]) {
  effectIt.effect(
    `rejects compaction without conversation context after ${previousMessages.length} prior compactions`,
    () =>
      Effect.gen(function* () {
        const harness = makeLocalCommandHarness({ text: "/compact", previousMessages });

        yield* harness.start;

        expect(harness.open).not.toHaveBeenCalled();
        expect(harness.tryHandlePromptCommand).not.toHaveBeenCalled();
        expect(harness.startRootRun).not.toHaveBeenCalled();
        expect(harness.projection().runs.at(-1)?.status).toBe("failed");
        expect(harness.projection().turnItems).toMatchObject([
          {
            type: "error",
            failure: {
              class: "validation_error",
              message: "Start a conversation before compacting this thread.",
            },
          },
        ]);
      }),
  );
}

const normalizationServiceId = ModelServiceId.make("service-norm");
const normalizationModelId = "gpt-6.2-sol";
const normalizationLegacyModel = "cox-ms-d911cafd95636279836651ed3a891a4e6f86a3d94079dd56";
const normalizationInstanceId = ProviderInstanceId.make("codex-personal");
const normalizationCanonicalModel = modelServiceReadableId(
  normalizationServiceId,
  normalizationModelId,
);
const normalizationSettings = (): Parameters<typeof ServerSettings.layerTest>[0] => ({
  modelServices: {
    [normalizationServiceId]: {
      name: "Normalization",
      revision: 0,
      baseUrl: "https://normalization.test",
      headers: {},
      protocols: ["openai-chat"],
      models: [{ id: normalizationModelId, capabilities: null }],
      enabled: true,
    },
  },
  providerInstances: {
    [normalizationInstanceId]: {
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      modelService: {
        modelIds: [],
        sources: [{ serviceId: normalizationServiceId, modelIds: [] }],
        defaultModelRef: { serviceId: normalizationServiceId, modelId: normalizationModelId },
      },
    },
  },
});
const normalizationSelections = {
  legacy: { instanceId: normalizationInstanceId, model: normalizationLegacyModel },
  canonical: { instanceId: normalizationInstanceId, model: normalizationCanonicalModel },
} satisfies Record<string, { instanceId: ProviderInstanceId; model: string }>;

effectIt.effect("delivers the canonical selection for a run started with an old hash id", () =>
  Effect.gen(function* () {
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "completed", turnStatus: "completed" },
      settings: normalizationSettings(),
    });
    const projection = harness.projection();
    harness.setProjection({
      ...projection,
      thread: { ...projection.thread, modelSelection: normalizationSelections.legacy },
      runs: projection.runs.map((run, index) =>
        index === projection.runs.length - 1
          ? { ...run, modelSelection: normalizationSelections.legacy }
          : run,
      ),
    });

    yield* harness.start;

    expect(harness.startRootRun).toHaveBeenCalledWith(
      expect.objectContaining({ modelSelection: normalizationSelections.canonical }),
    );
    expect(harness.open).toHaveBeenCalledWith(
      expect.objectContaining({ modelSelection: normalizationSelections.canonical }),
    );
  }),
);

effectIt.effect(
  "treats old and new hash ids as the same selection when deciding context reuse",
  () =>
    Effect.gen(function* () {
      const harness = makeLocalCommandHarness({
        text: "Continue",
        previousTurn: { runStatus: "completed", turnStatus: "completed" },
        knownModelContextWindow: 5_000,
        settings: normalizationSettings(),
      });
      const projection = harness.projection();
      const previousRun = projection.runs[0]!;
      harness.setProjection({
        ...projection,
        thread: { ...projection.thread, modelSelection: normalizationSelections.canonical },
        runs: projection.runs.map((run, index) =>
          index === 0
            ? {
                ...run,
                modelSelection: normalizationSelections.legacy,
                startedAt: previousRun.completedAt ?? previousRun.requestedAt,
              }
            : { ...run, modelSelection: normalizationSelections.canonical },
        ),
        providerThreads: projection.providerThreads.map((thread) => ({
          ...thread,
          contextUsage: { usedTokens: 100, maxTokens: 1_000 },
        })),
      });

      yield* harness.start;

      expect(harness.projection().providerThreads[0]?.contextUsage).toMatchObject({
        usedTokens: 100,
        maxTokens: 1_000,
      });
    }),
);

const unavailableModelServiceSettings = (): Parameters<typeof ServerSettings.layerTest>[0] => ({
  modelServices: {
    [normalizationServiceId]: {
      name: "Normalization",
      revision: 0,
      baseUrl: "https://normalization.test",
      headers: {},
      protocols: ["openai-chat"],
      models: [{ id: normalizationModelId, capabilities: null }],
      enabled: true,
    },
  },
  providerInstances: {
    [normalizationInstanceId]: {
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      modelService: {
        modelIds: [],
        sources: [{ serviceId: normalizationServiceId, modelIds: [] }],
      },
    },
  },
});

effectIt.effect.each([
  `cox-ms-${"d".repeat(48)}`,
  modelServiceReadableId(ModelServiceId.make("removed-service"), "paid-model"),
])("fails turn start when a generated model-service selection no longer resolves: %s", (model) =>
  Effect.gen(function* () {
    const selection = { instanceId: normalizationInstanceId, model };
    const harness = makeLocalCommandHarness({
      text: "Continue",
      previousTurn: { runStatus: "completed", turnStatus: "completed" },
      settings: unavailableModelServiceSettings(),
    });
    const projection = harness.projection();
    harness.setProjection({
      ...projection,
      thread: { ...projection.thread, modelSelection: selection },
      runs: projection.runs.map((run, index) =>
        index === projection.runs.length - 1 ? { ...run, modelSelection: selection } : run,
      ),
    });

    yield* harness.start;

    expect(harness.open).not.toHaveBeenCalled();
    expect(harness.startRootRun).not.toHaveBeenCalled();
    expect(harness.projection().runs.at(-1)?.status).toBe("failed");
    expect(harness.projection().turnItems).toContainEqual(
      expect.objectContaining({
        type: "error",
        failure: expect.objectContaining({
          class: "validation_error",
          message: expect.stringContaining("model service"),
        }),
      }),
    );
  }),
);
