import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type Project,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type VcsListRefsResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as WorktreeHandlers from "./handlers.ts";
import { WorktreeToolkit } from "./tools.ts";

const threadId = ThreadId.make("thread:worktree-list");

const refsResult = (isRepo: boolean, name: string): VcsListRefsResult => ({
  isRepo,
  refs: isRepo
    ? [{ name, isRemote: false, current: true, isDefault: true, worktreePath: null }]
    : [],
  hasPrimaryRemote: isRepo,
  nextCursor: null,
  totalCount: isRepo ? 1 : 0,
});

const handlersWith = (input: {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly worktreePath: string;
  readonly calls: Array<string>;
  readonly worktreeIsRepo: boolean;
}) =>
  McpToolAccess.HandlersLayer.layer(WorktreeHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:worktree"),
          requestNamespace: "client:worktree",
          thread: {
            threadId,
            providerSessionId: "provider-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: {
            sessionId: "session-1",
            label: "cox CLI",
            access: "full-access",
          },
          capabilities: new Set(["orchestration" as const, "worktree" as const]),
          issuedAt: 0,
        }),
        Layer.succeed(ProjectService.ProjectService, {
          getById: () =>
            Effect.succeedSome({
              id: input.projectId,
              workspaceRoot: input.workspaceRoot,
            } as unknown as Project),
        } as unknown as ProjectService.ProjectService["Service"]),
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          getThreadShell: () =>
            Effect.succeed({
              ...liveThreadShell(threadId),
              projectId: input.projectId,
              worktreePath: input.worktreePath,
            }),
          getProjectThreadRecords: () =>
            Effect.succeed({
              thread: {
                ...liveThreadShell(threadId),
                projectId: input.projectId,
                worktreePath: input.worktreePath,
              },
            } as unknown as OrchestrationV2ThreadProjection),
        } as unknown as ThreadManagement.ThreadManagementService["Service"]),
        Layer.succeed(GitWorkflowService.GitWorkflowService, {
          listRefs: (request: { readonly cwd: string }) => {
            input.calls.push(request.cwd);
            return Effect.succeed(
              request.cwd === input.worktreePath
                ? refsResult(input.worktreeIsRepo, "feature")
                : refsResult(true, "main"),
            );
          },
        } as unknown as GitWorkflowService.GitWorkflowService["Service"]),
      ),
    ),
  );

const listWorktrees = (input: {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly worktreePath: string;
  readonly calls: Array<string>;
  readonly worktreeIsRepo: boolean;
}) =>
  Effect.gen(function* () {
    const toolkit = yield* WorktreeToolkit;
    return yield* toolkit.handle("cox_worktree_list", { threadId }).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  }).pipe(Effect.provide(handlersWith(input)));

it.effect("lists project branches when a removed worktree folder keeps leftovers", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const worktreePath = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-list-" });
    const calls: Array<string> = [];
    const projectId = ProjectId.make("project:worktree-list");
    const result = yield* listWorktrees({
      projectId,
      workspaceRoot: "/repo/project",
      worktreePath,
      calls,
      worktreeIsRepo: false,
    });

    expect(calls).toEqual([worktreePath, "/repo/project"]);
    expect(result).toMatchObject({
      isRepo: true,
      refs: [expect.objectContaining({ name: "main" })],
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps listing refs from an existing worktree repository", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const worktreePath = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-list-" });
    const calls: Array<string> = [];
    const projectId = ProjectId.make("project:worktree-list");
    const result = yield* listWorktrees({
      projectId,
      workspaceRoot: "/repo/project",
      worktreePath,
      calls,
      worktreeIsRepo: true,
    });

    expect(calls).toEqual([worktreePath]);
    expect(result).toMatchObject({
      isRepo: true,
      refs: [expect.objectContaining({ name: "feature" })],
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
