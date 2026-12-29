import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { CliError, Command } from "effect/cli";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import {
  answerPendingQuestion,
  latestRunError,
  listProjectThreads,
  organizeThread,
  presentThreadMessage,
  readLatestMessages,
  resolveProject,
  readOutputSchema,
  type ThreadTools,
  threadCommand,
  titleFromMessage,
  launchTitle,
  launchWorkspaceStrategy,
  waitForRun,
} from "./thread.ts";

it.effect("--local selects the project folder and rejects worktree options", () =>
  Effect.gen(function* () {
    assert.deepStrictEqual(
      yield* launchWorkspaceStrategy({
        local: true,
        worktree: Option.none(),
        branch: Option.none(),
      }),
      { type: "root" },
    );
    const conflict = yield* launchWorkspaceStrategy({
      local: true,
      worktree: Option.some("main"),
      branch: Option.none(),
    }).pipe(Effect.flip);
    assert.include(String(conflict), "--local can't be combined");
    assert.deepStrictEqual(
      yield* launchWorkspaceStrategy({
        local: false,
        worktree: Option.none(),
        branch: Option.none(),
      }),
      undefined,
    );
    assert.deepStrictEqual(
      yield* launchWorkspaceStrategy({
        local: false,
        worktree: Option.some("main"),
        branch: Option.some("feature"),
      }),
      { type: "worktree", baseRef: "main", branch: "feature" },
    );
  }),
);

it.effect("--output-schema reads a ~/ path from the home directory", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "cox-thread-schema-" });
    yield* fs.writeFileString(path.join(home, "schema.json"), '{"type":"object"}');

    const output = yield* readOutputSchema(Option.some("~/schema.json")).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );

    assert.deepStrictEqual(output, { outputSchema: { type: "object" } });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.each([
  ["CR", "\r"],
  ["Unicode line separator", "\u2028"],
  ["Unicode paragraph separator", "\u2029"],
])("uses only the first line of a message with %s line endings", (_name, newline) => {
  assert.strictEqual(titleFromMessage(`Review merge${newline}Check changelog`), "Review merge");
});

const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");

/** Answers each tool call with the next scripted response for that tool. */
const scriptedTools = (script: Record<string, Array<unknown>>) => {
  const calls: Array<{ readonly tool: string; readonly args: unknown }> = [];
  const call = ((tool: string, args: unknown) => {
    calls.push({ tool, args });
    const next = script[tool]?.shift();
    return next === undefined ? Effect.die(`unscripted ${tool} call`) : Effect.succeed(next);
  }) as ThreadTools["call"];
  return { tools: { call } satisfies ThreadTools, calls };
};

it.effect("thread send answers one question and refuses to reuse its answer for several", () =>
  Effect.gen(function* () {
    const thread = ThreadId.make("thread");
    const { tools, calls } = scriptedTools({
      cox_pending_request: [
        { requestIds: ["request"] },
        { questions: [{ id: "choice" }] },
        { sequence: 7 },
        { requestIds: ["more"] },
        { questions: [{ id: "a" }, { id: "b" }] },
      ],
    });
    assert.equal(yield* answerPendingQuestion(tools, thread, "blue", false), "request");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId: thread,
      requestId: "request",
      answers: { choice: "blue" },
    });
    const error = yield* Effect.flip(answerPendingQuestion(tools, thread, "red", false));
    assert.match(error.message, /waiting on 2 questions/);
    assert.deepEqual(calls.at(-1)?.args, { action: "read", threadId: thread, requestId: "more" });
  }),
);

it.effect("thread send with --fresh refuses to answer a waiting question", () =>
  Effect.gen(function* () {
    const thread = ThreadId.make("thread");
    const { tools, calls } = scriptedTools({
      cox_pending_request: [{ requestIds: ["request"] }],
    });
    const error = yield* Effect.flip(answerPendingQuestion(tools, thread, "blue", true));
    assert.match(error.message, /waiting on a question.*--fresh/);
    assert.deepEqual(calls.at(-1)?.args, { action: "list", threadId: thread });
  }),
);

it.effect("list includes delegated threads across pages and still leaves out subagents", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project-1");
    const root = { threadId: "root", relationshipToParent: null };
    const subagent = { threadId: "child", relationshipToParent: "subagent" };
    const delegated = {
      threadId: "delegated",
      relationshipToParent: null,
      delegatedFrom: { environmentId: "env-1", threadId: "remote", title: "Remote" },
    };
    const { tools, calls } = scriptedTools({
      cox_thread_list: [
        { threads: [root, subagent], nextCursor: 2 },
        { threads: [delegated], nextCursor: null },
      ],
    });
    const threads = yield* listProjectThreads(tools, projectId);
    assert.deepStrictEqual(
      threads.map((thread) => thread.threadId),
      ["root", "delegated"],
    );
    assert.deepStrictEqual(
      calls,
      [0, 2].map((cursor) => ({
        tool: "cox_thread_list",
        args: { projectId, cursor, includeSubagents: true, limit: 100 },
      })),
    );
  }),
);

it.effect("--wait follows the sent run to its continuation's terminal status", () =>
  Effect.gen(function* () {
    const continuation = RunId.make("run-2");
    const { tools, calls } = scriptedTools({
      cox_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId: continuation, status: "failed", timedOut: false },
      ],
      cox_thread_read: [{ thread: { pendingRequestCount: 0 } }],
    });

    const outcome = yield* waitForRun(tools, threadId, runId);

    assert.deepStrictEqual(outcome, { type: "ended", runId: continuation, status: "failed" });
    assert.deepStrictEqual(
      calls.filter((entry) => entry.tool === "cox_thread_wait").map((entry) => entry.args),
      [
        { threadId, runId, timeoutMs: 15_000 },
        { threadId, runId, timeoutMs: 15_000 },
      ],
    );
  }),
);

it.effect("--wait keeps typed output submitted after the requested turn completed", () =>
  Effect.gen(function* () {
    const { tools, calls } = scriptedTools({
      cox_thread_wait: [
        { threadId, runId, status: "completed", timedOut: true },
        { threadId, runId, status: "completed", timedOut: false, output: { head: "abc" } },
      ],
      cox_thread_read: [{ thread: { pendingRequestCount: 0 } }],
    });
    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId, true), {
      type: "ended",
      runId,
      status: "completed",
      output: { head: "abc" },
    });
    assert.deepStrictEqual(
      calls.filter(({ tool }) => tool === "cox_thread_wait").map(({ args }) => args),
      [
        { threadId, runId, timeoutMs: 15_000, untilOutput: true },
        { threadId, runId, timeoutMs: 15_000, untilOutput: true },
      ],
    );
  }),
);

it.effect("--wait stops when the thread waits for an answer instead of polling forever", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      cox_thread_wait: [
        { threadId, runId, status: "queued", timedOut: true },
        { threadId, runId, status: "queued", timedOut: true },
      ],
      cox_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), { type: "needs_input" });
  }),
);

it.effect("--wait reports its run's result when a later run is the one waiting", () =>
  Effect.gen(function* () {
    const { tools } = scriptedTools({
      cox_thread_wait: [
        { threadId, runId, status: "running", timedOut: true },
        { threadId, runId, status: "completed", timedOut: false },
      ],
      cox_thread_read: [{ thread: { pendingRequestCount: 1 } }],
    });

    assert.deepStrictEqual(yield* waitForRun(tools, threadId, runId), {
      type: "ended",
      runId,
      status: "completed",
    });
  }),
);

it.effect("selects the registered symlink alias and the deepest nested project", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-project-alias-" });
    const root = path.join(dir, "root");
    const alias = path.join(dir, "alias");
    const nested = path.join(root, "nested");
    const linkedModels = path.join(root, "src", "models");
    const outsideDir = path.join(dir, "outside");
    const cwd = path.join(dir, "cwd");
    yield* fs.makeDirectory(nested, { recursive: true });
    yield* fs.makeDirectory(linkedModels, { recursive: true });
    yield* fs.makeDirectory(outsideDir);
    yield* fs.makeDirectory(cwd);
    yield* fs.symlink(root, alias);
    yield* fs.symlink(linkedModels, path.join(cwd, "models"));
    yield* fs.symlink(outsideDir, path.join(cwd, "outside"));
    const projects = [
      { id: ProjectId.make("alias"), title: "Alias", workspaceRoot: alias },
      { id: ProjectId.make("root"), title: "Root", workspaceRoot: root },
      { id: ProjectId.make("nested"), title: "Nested", workspaceRoot: nested },
      {
        id: ProjectId.make("absent-project"),
        title: "Absent",
        workspaceRoot: path.join(alias, "absent"),
      },
      {
        id: ProjectId.make("physical-absent-project"),
        title: "Physical absent",
        workspaceRoot: path.join(root, "absent"),
      },
      {
        id: ProjectId.make("outside-absent-project"),
        title: "Outside absent",
        workspaceRoot: path.join(cwd, "outside", "absent"),
      },
    ];
    for (const [identifier, expected] of [
      [root, "root"],
      [alias, "alias"],
      [path.join(alias, "nested"), "nested"],
      [path.join(alias, "nested", "not-created", "plan.ts"), "nested"],
      [path.join(alias, "not-created", "plan.ts"), "alias"],
      [path.join(alias, "absent", "plan.ts"), "absent-project"],
      [path.join(alias, "absent"), "absent-project"],
      [path.join(root, "absent", "plan.ts"), "physical-absent-project"],
      // A link inside an unregistered folder selects the project that holds its target.
      [path.join(cwd, "models"), "root"],
      [path.join(cwd, "models", "new.ts"), "root"],
      [path.join(cwd, "outside", "absent", "new.ts"), "outside-absent-project"],
    ] as const) {
      const { tools } = scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] });
      const project = yield* resolveProject(tools, identifier);
      assert.equal(project.id, ProjectId.make(expected));
    }
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.WorkingDirectory, process.cwd()),
  ),
);

it.effect("refuses a project id that matches no project instead of a path under the cwd", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-project-unknown-id-" });
    const root = path.join(dir, "root");
    yield* fs.makeDirectory(root);
    const projects = [{ id: ProjectId.make("root"), title: "Root", workspaceRoot: root }];
    const error = yield* resolveProject(
      scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
      "00000000-0000-4000-8000-000000000000",
    ).pipe(Effect.provideService(HostProcess.WorkingDirectory, root), Effect.flip);
    assert.strictEqual(error._tag, "ThreadProjectNotFoundError");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("reports all equally deep projects for an unregistered worktree", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-worktree-project-" });
    const root = path.join(dir, "repo");
    const alias = path.join(dir, "alias");
    const worktree = path.join(dir, "worktree");
    yield* fs.makeDirectory(path.join(root, "pkg"), { recursive: true });
    const git = (...args: string[]) =>
      spawner.string(ChildProcess.make("git", args, { cwd: root }));
    yield* git("init");
    yield* git(
      "-c",
      "user.name=Cox Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "fixture",
    );
    yield* git("worktree", "add", "--detach", worktree);
    yield* fs.makeDirectory(path.join(worktree, "pkg"));
    yield* fs.symlink(root, alias);
    const projects = [
      { id: ProjectId.make("repo"), title: "Repository", workspaceRoot: root },
      { id: ProjectId.make("alias"), title: "Alias", workspaceRoot: alias },
      { id: ProjectId.make("pkg"), title: "Package", workspaceRoot: path.join(root, "pkg") },
    ];
    const from = (identifier: string) =>
      resolveProject(
        scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
        identifier,
      );
    assert.equal((yield* from(path.join(worktree, "pkg"))).id, ProjectId.make("pkg"));
    const error = yield* Effect.flip(from(worktree));
    assert.include(error.message, "Repository (repo)");
    assert.include(error.message, "Alias (alias)");
    const stale = path.join(dir, "stale");
    yield* git("worktree", "add", "--detach", stale);
    yield* fs.rename(stale, path.join(dir, "moved"));
    yield* fs.makeDirectory(stale);
    const registered = [
      projects[0]!,
      { id: ProjectId.make("stale"), title: "Stale", workspaceRoot: stale },
    ];
    const result = yield* resolveProject(
      scriptedTools({ cox_project_list: [{ projects: registered, nextCursor: null }] }).tools,
      worktree,
    );
    assert.equal(result.id, ProjectId.make("repo"));
    const worktreeAlias = path.join(dir, "worktree-alias");
    yield* fs.symlink(worktree, worktreeAlias);
    const missing = yield* resolveProject(
      scriptedTools({ cox_project_list: [{ projects: [projects[0]!], nextCursor: null }] }).tools,
      path.join(worktreeAlias, "pkg/not-created/yet.ts"),
    );
    assert.equal(missing.id, ProjectId.make("repo"));
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.WorkingDirectory, process.cwd()),
    Effect.provideService(HostProcess.Platform, process.platform),
  ),
);

it.effect("settle and unsettle call cox_thread_organize with the named thread and action", () =>
  Effect.gen(function* () {
    const { tools, calls } = scriptedTools({
      cox_thread_organize: [{ sequence: 3 }, { settlesWhenTurnEnds: true }],
    });
    const settled = yield* organizeThread(tools, threadId, "settle");
    const unsettled = yield* organizeThread(tools, ThreadId.make("thread-2"), "unsettle");
    assert.deepStrictEqual(settled, { sequence: 3 });
    assert.deepStrictEqual(unsettled, { settlesWhenTurnEnds: true });
    assert.deepStrictEqual(calls, [
      { tool: "cox_thread_organize", args: { threadId, action: "settle" } },
      {
        tool: "cox_thread_organize",
        args: { threadId: ThreadId.make("thread-2"), action: "unsettle" },
      },
    ]);
  }),
);

it.effect("show messages keep sender metadata and default a missing sender to null", () =>
  Effect.sync(() => {
    const base = {
      itemId: "item-1",
      position: 1,
      runId,
      text: "hello",
    };
    assert.deepStrictEqual(
      presentThreadMessage(
        {
          ...base,
          type: "user_message",
          createdBy: "user",
          creationSource: "mcp",
          senderThreadId: threadId,
        } as never,
        "hello",
      ),
      {
        role: "user",
        runId,
        createdBy: "user",
        creationSource: "mcp",
        senderThreadId: threadId,
        text: "hello",
      },
    );
    assert.deepStrictEqual(
      presentThreadMessage(
        {
          ...base,
          type: "user_message",
          createdBy: "system",
          creationSource: "server",
        } as never,
        "system note",
      ),
      {
        role: "system",
        runId,
        createdBy: "system",
        creationSource: "server",
        senderThreadId: null,
        text: "system note",
      },
    );
  }),
);

it.effect("resolves a project id with a trailing CR from a CRLF file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cox-thread-crlf-id-" });
    const homeId = ProjectId.make("00000000-0000-4000-8000-000000000001");
    const projects = [{ id: homeId, title: "Home", workspaceRoot: path.join(root, "home") }];
    const project = yield* resolveProject(
      scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
      `${homeId}\r`,
    );
    assert.equal(project.id, homeId);
    const missingId = ProjectId.make("00000000-0000-4000-8000-000000000002");
    const error = yield* Effect.flip(
      resolveProject(
        scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
        `${missingId}\r`,
      ),
    );
    assert.equal(error._tag, "ThreadProjectNotFoundError");
    assert.include(error.message, missingId);
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.WorkingDirectory, process.cwd()),
  ),
);

it.effect("resolves external tracked folders without overriding registered projects", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "cox-thread-tracked-path-" });
    const primary = path.join(root, "primary");
    const external = path.join(root, "shared");
    const cwd = path.join(external, "src");
    const unrelated = path.join(root, "shared-copy");
    yield* fs.makeDirectory(primary);
    yield* fs.makeDirectory(cwd, { recursive: true });
    yield* fs.makeDirectory(unrelated);
    const first = {
      id: ProjectId.make("primary-project"),
      title: "Primary project",
      workspaceRoot: primary,
      trackedFolders: [{ path: external, name: "Shared" }],
    };
    const other = {
      ...first,
      id: ProjectId.make("other-project"),
      title: "Other project",
      workspaceRoot: unrelated,
    };
    const registered = {
      id: ProjectId.make("shared-project"),
      title: "Shared project",
      workspaceRoot: external,
    };
    let projects: ReadonlyArray<typeof first | typeof registered> = [first];
    const resolve = (identifier = ".") =>
      resolveProject(
        scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
        identifier,
      ).pipe(Effect.provideService(HostProcess.WorkingDirectory, cwd));

    assert.equal((yield* resolve()).id, first.id);
    assert.equal((yield* resolve(path.join(external, "src", "not-created.ts"))).id, first.id);
    const notFound = yield* Effect.flip(resolve(unrelated));
    assert.include(notFound.message, "No Cox project matches");

    projects = [first, other];
    const ambiguous = yield* Effect.flip(resolve());
    assert.include(ambiguous.message, "Primary project (primary-project)");
    assert.include(ambiguous.message, "Other project (other-project)");
    assert.include(ambiguous.message, "Pass a project id instead.");

    projects = [first, { ...other, trackedFolders: [{ path: cwd, name: "Nested" }] }];
    assert.equal((yield* resolve()).id, other.id);
    projects = [first, other, registered];
    assert.equal((yield* resolve()).id, registered.id);
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.Platform, process.platform),
  ),
);

it.effect("show counts the replacement reply even when a withdrawn draft sorts last", () =>
  Effect.gen(function* () {
    const message = { type: "assistant_message", status: "completed", text: "" };
    const items = [
      { ...message, position: 0 },
      { ...message, position: 1, status: "cancelled", text: "Partial" },
      { ...message, position: 2, text: "Recovered" },
      { ...message, position: 3, status: "cancelled" },
    ];
    const { tools } = scriptedTools({
      cox_thread_read: [{ thread: { itemCount: items.length } }, { items, hasMore: false }],
    });
    const { messages } = yield* readLatestMessages(tools, threadId, 3);
    assert.deepStrictEqual(
      messages.map((item) => item.text),
      ["", "Partial", "Recovered"],
    );
  }),
);

/** Serves cox_thread_read pages the way the server does: positions count every item. */
const timelineTools = (types: ReadonlyArray<string>) => {
  const items = types.map((type, position) => ({ position, itemId: `item-${position}`, type }));
  const served: Array<number> = [];
  const call = ((_tool: string, input: unknown) => {
    const args = input as { readonly afterPosition?: number; readonly limit: number };
    const isMessage = (item: (typeof items)[number]) =>
      ["user_message", "assistant_message", "proposed_plan"].includes(item.type);
    if (args.afterPosition === undefined) {
      const page = items.filter(isMessage).slice(-args.limit);
      served.push(page.length);
      return Effect.succeed({
        thread: { itemCount: items.length },
        items: page,
        nextPosition: null,
        hasMore: false,
      });
    }
    // Scanning one match past the page keeps reads of huge fixtures linear.
    const matching: typeof items = [];
    for (let position = args.afterPosition + 1; position < items.length; position++) {
      const item = items[position]!;
      if (isMessage(item)) {
        matching.push(item);
        if (matching.length > args.limit) break;
      }
    }
    const page = matching.slice(0, args.limit);
    served.push(page.length);
    return Effect.succeed({
      thread: { itemCount: items.length },
      items: page,
      nextPosition: page.at(-1)?.position ?? null,
      hasMore: matching.length > page.length,
    });
  }) as ThreadTools["call"];
  const latest = (count: number) =>
    items
      .filter((item) => item.type === "user_message" || item.type === "assistant_message")
      .slice(-count)
      .map((item) => item.itemId);
  return { tools: { call } satisfies ThreadTools, served, latest };
};

const tail = (tools: number) => [...Array<string>(tools).fill("tool_call"), "assistant_message"];

it.effect("show retains pull request metadata when reading a later message window", () =>
  Effect.gen(function* () {
    const link = {
      host: "github.com",
      repository: "owner/repo",
      number: 1,
      url: "https://github.com/owner/repo/pull/1",
      source: "manual",
      state: "open",
      watching: false,
      watchStartedAt: null,
    } as const;
    const call = ((_tool: string, input: unknown) => {
      const args = input as { afterPosition?: number; limit: number };
      const first = args.afterPosition === undefined && args.limit === 1;
      return Effect.succeed({
        thread: {
          itemCount: 200,
          status: first ? "running" : "completed",
          ...(first ? { pullRequests: [link] } : {}),
        },
        items: first ? [] : [{ position: 199, itemId: "message", type: "assistant_message" }],
        nextPosition: 199,
        hasMore: false,
      });
    }) as ThreadTools["call"];
    const { thread } = yield* readLatestMessages({ call }, threadId, 1);
    assert.strictEqual(thread.status, "completed");
    assert.deepStrictEqual(thread.pullRequests, [link]);
  }),
);

it.effect("show reads the end of a long thread, not its whole history", () =>
  Effect.gen(function* () {
    const { tools, served, latest } = timelineTools([
      ...Array.from({ length: 1000 }, (_, index) =>
        index % 2 === 0 ? "user_message" : "assistant_message",
      ),
      ...Array.from({ length: 10 }, () => tail(30)).flat(),
      "proposed_plan",
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.isBelow(
      served.reduce((sum, count) => sum + count, 0),
      100,
    );
  }),
);

it.effect("show widens back to the first item when the thread has fewer messages", () =>
  Effect.gen(function* () {
    const { tools, latest } = timelineTools([
      "user_message",
      ...Array.from({ length: 4 }, () => tail(150)).flat(),
    ]);

    const { messages } = yield* readLatestMessages(tools, threadId, 10);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(10),
    );
    assert.lengthOf(messages, 5);
  }),
);

it.effect("show returns a --messages count larger than one call can spread", () =>
  Effect.gen(function* () {
    const { tools, latest } = timelineTools(Array<string>(200_000).fill("assistant_message"));

    const { messages } = yield* readLatestMessages(tools, threadId, 200_000);

    assert.deepStrictEqual(
      messages.map((item) => item.itemId),
      latest(200_000),
    );
  }),
);

it.effect("show rejects a negative --messages before reaching the server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-thread-show-messages-" });
    const show = (messages: string) =>
      Command.runWith(threadCommand, { version: "0.0.0" })([
        "show",
        threadId,
        "--messages",
        messages,
        "--base-dir",
        baseDir,
      ]).pipe(Effect.flip);

    const error = yield* show("-1");
    if (!CliError.isCliError(error) || error._tag !== "ShowHelp") {
      assert.fail(`Expected ShowHelp, got ${String(error)}`);
    }
    const flagError = error.errors[0];
    if (flagError?._tag !== "InvalidValue") {
      assert.fail(`Expected InvalidValue, got ${String(flagError?._tag)}`);
    }
    assert.strictEqual(flagError.option, "messages");
    assert.strictEqual(flagError.value, "-1");
    // Zero is valid: it shows the thread's state with no messages.
    assert.strictEqual((yield* show("0"))._tag, "ThreadServerNotRunningError");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COX_PORT: "3773" } })),
      ),
    ),
  ),
);

it.effect("list and start reject a blank project before reaching the server", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-thread-project-blank-" });
    const run = (args: ReadonlyArray<string>) =>
      Command.runWith(threadCommand, { version: "0.0.0" })([...args, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );
    const invalidValue = (error: unknown) => {
      if (!CliError.isCliError(error) || error._tag !== "ShowHelp") {
        assert.fail(`Expected ShowHelp, got ${String(error)}`);
      }
      return error.errors[0];
    };
    const blankList = invalidValue(yield* run(["list", "--project", " "]));
    if (blankList?._tag !== "InvalidValue") {
      assert.fail(`Expected InvalidValue, got ${String(blankList?._tag)}`);
    }
    assert.strictEqual(blankList.option, "project");
    assert.strictEqual(blankList.value, " ");
    const blankStart = invalidValue(yield* run(["start", " ", "message"]));
    if (blankStart?._tag !== "InvalidValue") {
      assert.fail(`Expected InvalidValue, got ${String(blankStart?._tag)}`);
    }
    assert.strictEqual(blankStart.value, " ");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { COX_PORT: "3773" } })),
      ),
    ),
  ),
);

it.effect("show gives the latest run's last error only when that run did not complete", () =>
  Effect.gen(function* () {
    const page = {
      thread: {},
      items: [
        { itemId: "item-0", runId: RunId.make("run-0"), type: "error", text: "earlier run" },
        { itemId: "item-1", runId, type: "error", text: "first try" },
        { itemId: "item-2", runId, type: "error", text: "Usage limit reached" },
      ],
      nextPosition: null,
      hasMore: false,
    };
    const { tools, calls } = scriptedTools({ cox_thread_read: [page] });

    assert.strictEqual(
      yield* latestRunError(tools, { threadId, status: "failed", latestRunId: runId }),
      "Usage limit reached",
    );
    assert.deepInclude(calls[0]?.args, { view: "activity" });
    for (const status of ["completed", "running", "queued", "idle"] as const) {
      assert.isNull(yield* latestRunError(tools, { threadId, status, latestRunId: runId }), status);
    }
    assert.lengthOf(calls, 1);
  }),
);

it("titles from a long first line without splitting an emoji", () => {
  const title = titleFromMessage(`${"a".repeat(78)}😀 and the rest of a long first line`);
  assert.strictEqual(title, `${"a".repeat(78)}…`);
});

it("titles from a long first line without cutting a combining mark off its letter", () => {
  const title = titleFromMessage(`${"a".repeat(78)}कि and the rest of a long first line`);
  assert.strictEqual(title, `${"a".repeat(78)}…`);
  const decomposed = titleFromMessage(`${"a".repeat(78)}e\u0301 and the rest of a long first line`);
  assert.strictEqual(decomposed, `${"a".repeat(78)}…`);
});

it("keeps a Myanmar vowel sign, flag, and joined emoji whole when shortening the title", () => {
  for (const [size, text] of [
    [78, "ကာ"],
    [77, "🇺🇸"],
    [76, "👨‍👩‍👧"],
  ] as const) {
    const prefix = "a".repeat(size);
    assert.strictEqual(
      titleFromMessage(prefix + text + " and the rest of a long line"),
      prefix + "…",
    );
  }
});

it("titles from a long first line without cutting a mark outside the BMP off its letter", () => {
  const title = titleFromMessage(
    `${"a".repeat(77)}\u{11107}\u{11127} and the rest of a long first line`,
  );
  assert.strictEqual(title, `${"a".repeat(77)}…`);
  const midMark = titleFromMessage(
    `${"a".repeat(76)}\u{11107}\u{11127} and the rest of a long first line`,
  );
  assert.strictEqual(midMark, `${"a".repeat(76)}…`);
});

const git = Effect.fn("test.git")(function* (cwd: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(ChildProcess.make("git", args, { cwd }));
  assert.strictEqual(Number(exitCode), 0, `git ${args.join(" ")}`);
});

const commitAll = (cwd: string) =>
  Effect.andThen(
    git(cwd, ["add", "."]),
    git(cwd, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--quiet",
      "-m",
      "initial",
    ]),
  );

it.live("resolves a path inside a git worktree of the project's repository to that project", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-thread-worktree-" });
    const repo = path.join(root, "sample");
    const worktree = path.join(root, "worktrees", "sample", "t3-8ff64c24");
    const feature = path.join(root, "wt", "feature");
    const featureWorktree = path.join(root, "worktrees", "feature", "t3-1a2b3c4d");
    yield* fileSystem.makeDirectory(path.join(repo, "pkg"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(repo, "pkg", "index.ts"), "export {};\n");
    yield* git(repo, ["init", "--quiet", "-b", "main"]);
    yield* commitAll(repo);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "t3/8ff64c24", worktree]);
    yield* git(repo, ["worktree", "add", "--quiet", "-b", "feature", feature]);
    yield* git(feature, ["worktree", "add", "--quiet", "-b", "t3/1a2b3c4d", featureWorktree]);

    const project = (id: string, workspaceRoot: string) => ({
      id: ProjectId.make(id),
      title: path.basename(workspaceRoot),
      workspaceRoot,
    });
    const sample = project("project-sample", repo);
    const featureProject = project("project-feature", feature);
    const resolveFrom = (
      projects: ReadonlyArray<ReturnType<typeof project>>,
      workingDirectory: string,
      identifier = ".",
    ) =>
      resolveProject(
        scriptedTools({ cox_project_list: [{ projects, nextCursor: null }] }).tools,
        identifier,
      ).pipe(Effect.provideService(HostProcess.WorkingDirectory, workingDirectory));

    assert.deepStrictEqual(yield* resolveFrom([sample], worktree), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], path.join(worktree, "pkg")), sample);
    assert.deepStrictEqual(yield* resolveFrom([sample], worktree, "pkg/index.ts"), sample);
    const worktreeAlias = path.join(root, "worktree-alias");
    yield* fileSystem.symlink(worktree, worktreeAlias);
    assert.deepStrictEqual(
      yield* resolveFrom([sample], worktreeAlias, "pkg/not-created/yet.ts"),
      sample,
    );
    assert.deepStrictEqual(yield* resolveFrom([featureProject], featureWorktree), featureProject);
    const ambiguous = yield* Effect.flip(resolveFrom([sample, featureProject], featureWorktree));
    assert.strictEqual(ambiguous._tag, "ThreadUsageError");
    assert.include(ambiguous.message, "sample (project-sample)");
    assert.include(ambiguous.message, "feature (project-feature)");

    const aliasRoot = path.join(root, "sample-alias");
    yield* fileSystem.symlink(repo, aliasRoot);
    const alias = project("project-alias", aliasRoot);
    const nested = project("project-nested", path.join(repo, "pkg"));
    assert.deepStrictEqual(
      yield* resolveFrom([sample, alias, nested], path.join(worktree, "pkg")),
      nested,
    );
    const aliased = yield* Effect.flip(resolveFrom([sample, alias], worktree));
    assert.strictEqual(aliased._tag, "ThreadUsageError");
    assert.include(aliased.message, "sample (project-sample)");
    assert.include(aliased.message, "sample-alias (project-alias)");

    const otherRoot = path.join(root, "other-alias");
    yield* fileSystem.symlink(repo, otherRoot);
    const other = project("project-other", otherRoot);
    for (const file of ["pkg/index.ts", "pkg/new.ts"]) {
      const error = yield* Effect.flip(resolveFrom([alias, other], repo, file));
      assert.strictEqual(error._tag, "ThreadUsageError");
      assert.include(error.message, "sample-alias (project-alias)");
      assert.include(error.message, "other-alias (project-other)");
    }

    // A moved checkout stays listed as prunable, even once its old path exists again.
    yield* fileSystem.rename(feature, path.join(root, "moved-feature"));
    yield* fileSystem.makeDirectory(feature);
    assert.deepStrictEqual(yield* resolveFrom([sample, featureProject], featureWorktree), sample);

    // An inherited relative GIT_DIR resolves against Git's cwd, where no repository is.
    vi.stubEnv("GIT_DIR", ".git");
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
    assert.deepStrictEqual(yield* resolveFrom([sample], path.join(worktree, "pkg")), sample);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("start lets a /compact launch be retitled unless --title chose it", () => {
  assert.deepStrictEqual(launchTitle(Option.none(), "/compact"), {
    title: "/compact",
    generateTitle: true,
  });
  assert.deepStrictEqual(launchTitle(Option.some("/compact"), "/compact"), {
    title: "/compact",
    generateTitle: false,
  });
  assert.deepStrictEqual(launchTitle(Option.none(), "Fix the build"), {
    title: "Fix the build",
    generateTitle: false,
  });
});

it.effect("thread send resolves labels to option values and respects selection limits", () =>
  Effect.gen(function* () {
    const question = {
      id: "color",
      options: [{ label: "Blue", value: "blue" }],
      multiSelect: true,
      allowCustomAnswer: false,
    };
    const { tools, calls } = scriptedTools({
      cox_pending_request: [
        { requestIds: ["one"] },
        { questions: [question] },
        { sequence: 1 },
        { requestIds: ["two"] },
        { questions: [{ ...question, minSelections: 2 }] },
        { requestIds: ["three"] },
        { questions: [question] },
      ],
    });
    assert.equal(yield* answerPendingQuestion(tools, threadId, " Blue ", false), "one");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId,
      requestId: "one",
      answers: { color: ["blue"] },
    });
    for (const message of ["blue", "purple"]) {
      const error = yield* Effect.flip(answerPendingQuestion(tools, threadId, message, false));
      assert.match(error.message, /does not answer/);
    }
    assert.lengthOf(calls, 7);
  }),
);

it.effect("thread send keeps an incomplete custom multiselect answer pending", () =>
  Effect.gen(function* () {
    const { tools, calls } = scriptedTools({
      cox_pending_request: [
        { requestIds: ["one"] },
        {
          questions: [
            {
              id: "color",
              options: [{ label: "Blue", value: "blue" }],
              multiSelect: true,
              minSelections: 2,
              allowCustomAnswer: true,
            },
          ],
        },
      ],
    });
    const error = yield* Effect.flip(answerPendingQuestion(tools, threadId, "blue", false));
    assert.match(error.message, /does not answer/);
    assert.lengthOf(calls, 2);
  }),
);

it.effect("thread send selects a named single choice even when custom answers are allowed", () =>
  Effect.gen(function* () {
    const question = {
      id: "color",
      options: [{ label: "Blue", value: "blue" }],
      allowCustomAnswer: true,
    };
    const { tools, calls } = scriptedTools({
      cox_pending_request: [
        { requestIds: ["one"] },
        { questions: [question] },
        { sequence: 1 },
        { requestIds: ["two"] },
        { questions: [question] },
        { sequence: 2 },
      ],
    });
    assert.equal(yield* answerPendingQuestion(tools, threadId, "Blue", false), "one");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId,
      requestId: "one",
      answers: { color: "blue" },
    });
    assert.equal(yield* answerPendingQuestion(tools, threadId, "teal", false), "two");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId,
      requestId: "two",
      answers: { color: "teal" },
    });
  }),
);

it.effect("thread send selects a named checkbox even when custom answers are allowed", () =>
  Effect.gen(function* () {
    const question = {
      id: "color",
      options: [{ label: "Blue", value: "blue" }],
      multiSelect: true,
      allowCustomAnswer: true,
    };
    const { tools, calls } = scriptedTools({
      cox_pending_request: [
        { requestIds: ["one"] },
        { questions: [question] },
        { sequence: 1 },
        { requestIds: ["two"] },
        { questions: [question] },
        { sequence: 2 },
      ],
    });
    assert.equal(yield* answerPendingQuestion(tools, threadId, "Blue", false), "one");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId,
      requestId: "one",
      answers: { color: ["blue"] },
    });
    assert.equal(yield* answerPendingQuestion(tools, threadId, "teal", false), "two");
    assert.deepEqual(calls.at(-1)?.args, {
      action: "respond",
      threadId,
      requestId: "two",
      answers: { color: "teal" },
    });
  }),
);
