// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2AppThread,
  type ProjectTrackedFolder,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "./TaskFolders.ts";
import {
  layerTaskFoldersWithGit,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestState,
} from "./TaskFolders.testkit.ts";

const providerInstanceId = "codex" as const;
const modelSelection = {
  instanceId: "codex" as const,
  model: "gpt-5.4",
};

const layerFor = (state: TaskFoldersTestState) =>
  layerTaskFoldersWithGit(state).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-task-folders-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "task-folders-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const repository = Effect.fnUntraced(function* (relative: string) {
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* run(folder, "init", "-b", "main");
    yield* run(folder, "config", "user.email", "task-folders@example.test");
    yield* run(folder, "config", "user.name", "Task folders");
    yield* fileSystem.writeFileString(path.join(folder, "README.md"), `${relative}\n`);
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", "initial");
    return folder;
  });
  return { fileSystem, path, tmp, run, repository };
});

const tracked = (...folders: ReadonlyArray<string>): ReadonlyArray<ProjectTrackedFolder> =>
  folders.map((folder) => ({ path: folder, name: folder.split(/[\\/]/).at(-1)! }));

const create = Effect.fnUntraced(function* (
  branch: string,
  repositories?: ReadonlyArray<{ readonly path: string }>,
) {
  const taskFolders = yield* TaskFolders.TaskFolders;
  const plan = yield* taskFolders.plan({ projectId, repositories });
  assert.isNotNull(plan);
  return yield* taskFolders.create({
    plan: plan!,
    branch,
    projectStart: { refName: "main", baseRefName: "main" },
    startFromOrigin: false,
    projectCommands: "permitted",
  });
});

const withState = <A, E>(
  test: (
    state: TaskFoldersTestState,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(Effect.provide(layerFor(state)), Effect.scoped);
};

const withSharedState = <A, E>(
  test: (
    state: TaskFoldersTestState,
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const projectionContext = yield* Layer.build(
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(SqlitePersistence.layerMemory),
      ),
    );
    const store = Context.get(projectionContext, ProjectionStore.ProjectionStoreV2);
    const state: TaskFoldersTestState = {
      workspaceRoot: "/unset",
      trackedFolders: [],
      thread: null,
    };
    const layer = layerTaskFoldersWithGit(state, { projectionStore: store }).pipe(
      Layer.provideMerge(
        GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
    return yield* test(state, store).pipe(Effect.provide(layer), Effect.scoped);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const makeThread = (
  id: ThreadId,
  now: DateTime.Utc,
  worktreePath: string,
  archivedAt: DateTime.Utc | null = null,
): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id,
  projectId,
  title: id,
  providerInstanceId: providerInstanceId as never,
  modelSelection: modelSelection as never,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  deletedAt: null,
});

const threadCreatedEvent = (key: string, thread: OrchestrationV2AppThread) => ({
  id: EventId.make(`event:${key}`),
  type: "thread.created" as const,
  threadId: thread.id,
  occurredAt: thread.createdAt,
  payload: thread,
});

it.live("keeps an archived thread's sibling checkout when its project folder is removed", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const shop = yield* repository("shop");
      const api = yield* repository("shop/api");
      const { fileSystem: _fs, path: _path } = { fileSystem, path };
      void _fs;
      void _path;
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api);
      const { taskFolder } = yield* create("feature", [{ path: api }]);
      const worktreePath = path.join(taskFolder.root, "app", "src");
      yield* fileSystem.makeDirectory(worktreePath, { recursive: true });
      const taskFolders = yield* TaskFolders.TaskFolders;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:task-folders"), now, worktreePath, now);
      yield* projections.apply(threadCreatedEvent("sibling", thread));
      const removal = yield* taskFolders
        .removeWorktree({
          cwd: shop,
          path: taskFolder.projectPath,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.exit);
      assert.isTrue(yield* fileSystem.exists(worktreePath));
      assert.include((yield* Effect.flip(removal)).message, "still used by a thread");
      assert.isTrue(yield* fileSystem.exists(taskFolder.projectPath));
      void run;
      void tmp;
    }),
  ),
);

it.live("refuses a forced retry after another thread takes the worktree", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const cwd = yield* repository("shop");
      state.workspaceRoot = cwd;
      const worktreePath = path.join(state.workspaceRoot, "..", "feature");
      yield* run(cwd, "worktree", "add", "-q", "-b", "feature", worktreePath);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const remove = (force: boolean) =>
        taskFolders.removeWorktree({
          cwd,
          path: worktreePath,
          force,
          projectCommands: "permitted",
        });
      const file = path.join(worktreePath, "README.md");
      yield* fileSystem.writeFileString(file, "uncommitted");
      yield* remove(false).pipe(Effect.flip);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:task-folders"), now, worktreePath);
      yield* projections.apply(threadCreatedEvent("joined", thread));
      yield* fileSystem.writeFileString(file, "new thread's work");
      const retry = yield* remove(true).pipe(Effect.exit);
      assert.equal(yield* fileSystem.readFileString(file), "new thread's work");
      assert.include((yield* Effect.flip(retry)).message, "still used by a thread");
    }),
  ),
);

it.live("keeps a nested checkout until the thread using its task folder is deleted", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository } = yield* fixture;
      const api = yield* repository("shop/api");
      state.workspaceRoot = path.join(tmp, "shop");
      state.trackedFolders = tracked(api);
      const { taskFolder } = yield* create("feature", [{ path: api }]);
      const nested = taskFolder.repositories[0]!.worktreePath;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:task-folders"), now, taskFolder.root, now);
      yield* projections.apply(threadCreatedEvent("parent", thread));
      const file = path.join(nested, "draft.txt");
      yield* fileSystem.writeFileString(file, "unsaved work");
      const taskFolders = yield* TaskFolders.TaskFolders;
      const removal = yield* taskFolders
        .removeWorktree({
          cwd: api,
          path: nested,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.exit);
      assert.isTrue(yield* fileSystem.exists(file));
      assert.include((yield* Effect.flip(removal)).message, "still used by a thread");

      yield* projections.apply({
        id: EventId.make("deleted"),
        type: "thread.deleted",
        threadId: thread.id,
        occurredAt: now,
        payload: { ...thread, deletedAt: now },
      });
      yield* taskFolders.removeWorktree({
        cwd: api,
        path: nested,
        force: true,
        projectCommands: "permitted",
      });
      assert.isFalse(yield* fileSystem.exists(nested));
      assert.isTrue(yield* fileSystem.exists(taskFolder.root));
    }),
  ),
);

it.live("keeps a second checkout when a thread binds it during another checkout's removal", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository } = yield* fixture;
      const shop = yield* repository("shop");
      const api = yield* repository("shop/services/api");
      const web = yield* repository("shop/web");
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api, web);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: api }, { path: web }]);
      const apiCheckout = taskFolder.repositories.find((entry) => entry.name === "api")!;
      const webCheckout = taskFolder.repositories.find((entry) => entry.name === "web")!;
      yield* fileSystem.writeFileString(path.join(apiCheckout.worktreePath, "api.txt"), "old\n");
      yield* fileSystem.writeFileString(path.join(webCheckout.worktreePath, "web.txt"), "old\n");
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      state.onRemoveWorktree = (removedPath) =>
        removedPath === apiCheckout.worktreePath
          ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : Effect.void;
      const removal = yield* taskFolders
        .removeWorktree({
          cwd: shop,
          path: taskFolder.root,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const thread = makeThread(ThreadId.make("thread:mid-binding"), now, webCheckout.worktreePath);
      yield* projections.apply(threadCreatedEvent("mid-binding", thread));
      const newFile = path.join(webCheckout.worktreePath, "new-thread.txt");
      yield* fileSystem.writeFileString(newFile, "new thread's work\n");
      yield* Deferred.succeed(release, undefined);
      const exit = yield* Fiber.await(removal);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        assert.include(String(exit.cause), "still used by a thread");
      }
      assert.isFalse(yield* fileSystem.exists(apiCheckout.worktreePath));
      assert.isTrue(yield* fileSystem.exists(newFile));
      assert.equal(yield* fileSystem.readFileString(newFile), "new thread's work\n");
      assert.isTrue(yield* fileSystem.exists(taskFolder.root));
    }),
  ),
);

it.live("keeps a standalone worktree when a thread binds it before removal starts", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const cwd = yield* repository("shop");
      state.workspaceRoot = cwd;
      const worktreePath = path.join(state.workspaceRoot, "..", "standalone");
      yield* run(cwd, "worktree", "add", "-q", "-b", "feature", worktreePath);
      const file = path.join(worktreePath, "README.md");
      yield* fileSystem.writeFileString(file, "new thread's work\n");
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      let bound = false;
      state.onWorktreePathsRead = Effect.gen(function* () {
        if (bound) return;
        bound = true;
        yield* projections.apply(
          threadCreatedEvent(
            "standalone",
            makeThread(ThreadId.make("thread:standalone"), now, worktreePath),
          ),
        );
      }).pipe(Effect.orDie);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const refusal = yield* taskFolders
        .removeWorktree({
          cwd,
          path: worktreePath,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.flip);
      assert.include(refusal.message, "still used by a thread");
      assert.isTrue(yield* fileSystem.exists(file));
      assert.equal(yield* fileSystem.readFileString(file), "new thread's work\n");
    }),
  ),
);

it.live("rejects a new binding while a standalone worktree removal is in progress", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const cwd = yield* repository("shop");
      state.workspaceRoot = cwd;
      const worktreePath = path.join(state.workspaceRoot, "..", "standalone-fail-closed");
      yield* run(cwd, "worktree", "add", "-q", "-b", "feature", worktreePath);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      state.onRemoveWorktree = (removedPath) =>
        removedPath === worktreePath
          ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release)))
          : Effect.void;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const removal = yield* taskFolders
        .removeWorktree({
          cwd,
          path: worktreePath,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const binding = yield* projections
        .apply(
          threadCreatedEvent(
            "standalone-race",
            makeThread(ThreadId.make("thread:standalone-race"), now, worktreePath),
          ),
        )
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(binding));
      if (Exit.isFailure(binding)) {
        assert.include(String(binding.cause), "WorktreeBindingDeletionInProgressError");
      }
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(removal);
      assert.isFalse(yield* fileSystem.exists(worktreePath));
    }),
  ),
);

it.live("keeps the task folder root when a thread binds it before recursive cleanup", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository } = yield* fixture;
      const ctx = yield* repository("x/ctx");
      const app = yield* repository("x/app");
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(app);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: app }]);
      assert.isTrue(taskFolder.projectIsWorktree);
      const rootFile = path.join(taskFolder.root, "root-only.txt");
      yield* fileSystem.writeFileString(rootFile, "keep me\n");
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      let reads = 0;
      state.onWorktreePathsRead = Effect.gen(function* () {
        reads++;
        if (reads === 6) {
          yield* projections.apply(
            threadCreatedEvent(
              "root-cleanup",
              makeThread(ThreadId.make("thread:root-cleanup"), now, taskFolder.root),
            ),
          );
        }
      }).pipe(Effect.orDie);
      const exit = yield* taskFolders
        .removeWorktree({
          cwd: ctx,
          path: taskFolder.root,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) assert.include(String(exit.cause), "still used by a thread");
      assert.isTrue(yield* fileSystem.exists(rootFile));
      assert.equal(yield* fileSystem.readFileString(rootFile), "keep me\n");
      assert.isTrue(yield* fileSystem.exists(taskFolder.root));
    }),
  ),
);

it.live("keeps a checkout when a thread binds the task root between two checkout removals", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository } = yield* fixture;
      const ctx = yield* repository("ctx");
      const api = yield* repository("api");
      const web = yield* repository("web");
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(api, web);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: api }, { path: web }]);
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      let injected = false;
      let remainingName: string | undefined;
      state.onStorePut = (folder) =>
        Effect.gen(function* () {
          if (injected || folder.repositories.length !== 1) return;
          injected = true;
          remainingName = folder.repositories[0]!.name;
          const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
          yield* projections.apply(
            threadCreatedEvent(
              "root-between-checkouts",
              makeThread(ThreadId.make("thread:root-between"), now, taskFolder.root),
            ),
          );
          yield* fileSystem.writeFileString(
            path.join(remaining.worktreePath, "root-thread.txt"),
            "keep me\n",
          );
        }).pipe(Effect.orDie);
      const exit = yield* taskFolders
        .removeWorktree({
          cwd: ctx,
          path: taskFolder.root,
          force: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) assert.include(String(exit.cause), "still used by a thread");
      assert.isDefined(remainingName);
      const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
      const removed = taskFolder.repositories.find((entry) => entry.name !== remainingName)!;
      assert.isFalse(yield* fileSystem.exists(removed.worktreePath));
      assert.isTrue(yield* fileSystem.exists(remaining.worktreePath));
      assert.equal(
        yield* fileSystem.readFileString(path.join(remaining.worktreePath, "root-thread.txt")),
        "keep me\n",
      );
      assert.isTrue(yield* fileSystem.exists(taskFolder.root));
    }),
  ),
);

it.live("lets an authorized cleanup remove a task folder and keeps its restore record", () =>
  withSharedState((state, store) =>
    Effect.gen(function* () {
      const { fileSystem, repository } = yield* fixture;
      const ctx = yield* repository("ctx");
      const api = yield* repository("api");
      const web = yield* repository("web");
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(api, web);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: api }, { path: web }]);
      const now = yield* DateTime.now;
      const ownerId = ThreadId.make("thread:authorized-owner");
      yield* store.apply(
        threadCreatedEvent("authorized-owner", makeThread(ownerId, now, taskFolder.root)),
      );
      const result = yield* taskFolders.remove({
        root: taskFolder.root,
        force: true,
        forget: false,
        projectCommands: "permitted",
        authorizedWorktreeBindings: [{ threadId: ownerId, worktreePath: taskFolder.root }],
      });
      assert.deepEqual(result.kept, []);
      assert.isNotEmpty(result.removed);
      assert.isFalse(yield* fileSystem.exists(taskFolder.root));
      const record = yield* taskFolders.find(taskFolder.root);
      assert.isNotNull(record);
      assert.lengthOf(record!.repositories, 2);
    }),
  ),
);

it.live("keeps a checkout when a new root binding appears during authorized cleanup", () =>
  withSharedState((state, store) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository } = yield* fixture;
      const ctx = yield* repository("ctx");
      const api = yield* repository("api");
      const web = yield* repository("web");
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(api, web);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: api }, { path: web }]);
      const now = yield* DateTime.now;
      const ownerId = ThreadId.make("thread:authorized-owner");
      yield* store.apply(
        threadCreatedEvent("authorized-owner", makeThread(ownerId, now, taskFolder.root)),
      );
      let injected = false;
      let remainingName: string | undefined;
      state.onStorePut = (folder) =>
        Effect.gen(function* () {
          if (injected || folder.repositories.length !== 1) return;
          injected = true;
          remainingName = folder.repositories[0]!.name;
          const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
          yield* store.apply(
            threadCreatedEvent(
              "new-root-binding",
              makeThread(ThreadId.make("thread:new-root"), now, taskFolder.root),
            ),
          );
          yield* fileSystem.writeFileString(
            path.join(remaining.worktreePath, "new-root.txt"),
            "keep me\n",
          );
        }).pipe(Effect.orDie);
      const result = yield* taskFolders.remove({
        root: taskFolder.root,
        force: true,
        forget: true,
        projectCommands: "permitted",
        authorizedWorktreeBindings: [{ threadId: ownerId, worktreePath: taskFolder.root }],
      });
      assert.isAbove(result.kept.length, 0);
      assert.include(result.kept[0]!.reason, "bindings changed");
      assert.isDefined(remainingName);
      const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
      assert.isTrue(yield* fileSystem.exists(remaining.worktreePath));
      assert.equal(
        yield* fileSystem.readFileString(path.join(remaining.worktreePath, "new-root.txt")),
        "keep me\n",
      );
    }),
  ),
);

it.live("keeps a checkout when an authorized owner's binding changes between removals", () =>
  withSharedState((state, store) =>
    Effect.gen(function* () {
      const { fileSystem, path, repository } = yield* fixture;
      const ctx = yield* repository("ctx");
      const api = yield* repository("api");
      const web = yield* repository("web");
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(api, web);
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { taskFolder } = yield* create("feature", [{ path: api }, { path: web }]);
      const now = yield* DateTime.now;
      const ownerId = ThreadId.make("thread:authorized-owner");
      yield* store.apply(
        threadCreatedEvent("authorized-owner", makeThread(ownerId, now, taskFolder.root)),
      );
      let injected = false;
      let remainingName: string | undefined;
      state.onStorePut = (folder) =>
        Effect.gen(function* () {
          if (injected || folder.repositories.length !== 1) return;
          injected = true;
          remainingName = folder.repositories[0]!.name;
          const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
          yield* store.apply({
            id: EventId.make("event:owner-moved"),
            type: "thread.metadata-updated",
            threadId: ownerId,
            occurredAt: now,
            payload: makeThread(ownerId, now, remaining.worktreePath),
          });
          yield* fileSystem.writeFileString(
            path.join(remaining.worktreePath, "moved-owner.txt"),
            "keep me\n",
          );
        }).pipe(Effect.orDie);
      const result = yield* taskFolders.remove({
        root: taskFolder.root,
        force: true,
        forget: true,
        projectCommands: "permitted",
        authorizedWorktreeBindings: [{ threadId: ownerId, worktreePath: taskFolder.root }],
      });
      assert.isAbove(result.kept.length, 0);
      assert.include(result.kept[0]!.reason, "bindings changed");
      assert.isDefined(remainingName);
      const remaining = taskFolder.repositories.find((entry) => entry.name === remainingName)!;
      assert.isTrue(yield* fileSystem.exists(remaining.worktreePath));
      assert.equal(
        yield* fileSystem.readFileString(path.join(remaining.worktreePath, "moved-owner.txt")),
        "keep me\n",
      );
    }),
  ),
);
