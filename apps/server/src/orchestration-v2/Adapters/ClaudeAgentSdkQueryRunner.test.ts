// @effect-diagnostics nodeBuiltinImport:off -- the fake CLI and its leftover child are real processes.
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as LaunchedChild from "../../process/launchedChild.ts";
import * as ProcessLauncher from "../../process/ProcessLauncher.ts";
import {
  ClaudeAgentSdkQueryRunner,
  type ClaudeAgentSdkQueryOpenInput,
  layerQueryRunner,
  spawnClaudeProcessGroup,
  spawnClaudeWindowsProcess,
} from "./ClaudeAdapterV2.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

it.live.runIf(HostProcess.Platform.defaultValue() === "win32")(
  "ends a detached grandchild when terminating the Windows Claude CLI",
  () =>
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal;
      const child = spawnClaudeWindowsProcess(
        {
          command: process.execPath,
          args: [
            "-e",
            "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{detached:true,stdio:'ignore'});process.stdout.write(String(c.pid));process.stdin.resume()",
          ],
          env: process.env,
          signal,
        },
        process.env,
      );
      const grandchild = yield* Effect.promise(
        () =>
          new Promise<number>((resolve) =>
            child.stdout.once("data", (pid) => resolve(Number(String(pid)))),
          ),
      );
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      yield* Effect.promise(() => exited);
      const survived = (() => {
        try {
          return process.kill(grandchild, 0);
        } catch {
          return false;
        }
      })();
      if (survived) process.kill(grandchild);
      assert.isFalse(survived);
    }),
);

const FORK_SESSION_ID = "11111111-1111-4111-8111-111111111111";

const writeClaudeSession = Effect.fnUntraced(function* (configDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectDir = path.join(configDir, "projects", "-repo");
  const entry = (uuid: string, parentUuid: string | null, message: unknown) => ({
    type: parentUuid === null ? "user" : "assistant",
    uuid,
    parentUuid,
    sessionId: FORK_SESSION_ID,
    cwd: "/repo",
    isSidechain: false,
    timestamp: "2026-10-01T00:00:00.000Z",
    message,
  });
  yield* fileSystem.makeDirectory(projectDir, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(projectDir, `${FORK_SESSION_ID}.jsonl`),
    [
      entry("aaaaaaaa-0000-4000-8000-000000000001", null, { role: "user", content: "hello" }),
      entry("aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000001", {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
      }),
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  );
  return projectDir;
});

const forkRunnerLayer = layerQueryRunner.pipe(
  Layer.provide(PortScanner.layerTest),
  Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
);

it.effect("forks a session stored under the instance's own CLAUDE_CONFIG_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-fork-config-",
      });
      const projectDir = yield* writeClaudeSession(configDir);
      const hostConfigDir = process.env.CLAUDE_CONFIG_DIR;
      const inProcessFork = vi.spyOn(ClaudeSdk, "forkSession");
      yield* Effect.addFinalizer(() => Effect.sync(() => inProcessFork.mockRestore()));

      const runner = yield* ClaudeAgentSdkQueryRunner;
      const forked = yield* runner.forkSession({
        sessionId: FORK_SESSION_ID,
        options: { dir: "/repo" },
        environment: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        threadId: ThreadId.make("thread-fork-config-dir"),
        providerSessionId: ProviderSessionId.make("session-fork-config-dir"),
      });

      assert.notEqual(forked.sessionId, FORK_SESSION_ID);
      const transcript = yield* fileSystem.readFileString(
        path.join(projectDir, `${forked.sessionId}.jsonl`),
      );
      assert.include(transcript, '"content":"hello"');
      assert.include(transcript, '"text":"hi"');
      const inheritedHead = transcript
        .trim()
        .split("\n")
        .findLast((line) => line.includes('"type":"assistant"'))
        ?.match(/"uuid"\s*:\s*"([^"]+)"/)?.[1];
      assert.isString(inheritedHead);
      assert.equal(forked.headMessageId, inheritedHead);
      assert.equal(process.env.CLAUDE_CONFIG_DIR, hostConfigDir);
      assert.equal(inProcessFork.mock.calls.length, 0);
    }).pipe(Effect.provide(forkRunnerLayer)),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("finds a subagent's launch call under the instance's own CLAUDE_CONFIG_DIR", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-subagent-config-",
      });
      const subagentsDir = path.join(
        yield* writeClaudeSession(configDir),
        FORK_SESSION_ID,
        "subagents",
      );
      yield* fileSystem.makeDirectory(subagentsDir, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(subagentsDir, "agent-a1.jsonl"),
        JSON.stringify({
          type: "user",
          uuid: "bbbbbbbb-0000-4000-8000-000000000001",
          parentUuid: null,
          sessionId: FORK_SESSION_ID,
          cwd: "/repo",
          isSidechain: true,
          agentId: "a1",
          timestamp: "2026-10-01T00:00:00.000Z",
          message: { role: "user", content: "launch brief" },
        }),
      );
      // Current CLIs record the launch call only in this sidecar, not in the transcript.
      yield* fileSystem.writeFileString(
        path.join(subagentsDir, "agent-a1.meta.json"),
        JSON.stringify({ agentType: "general-purpose", toolUseId: "toolu_launch" }),
      );

      const runner = yield* ClaudeAgentSdkQueryRunner;
      const toolUseId = yield* runner.subagentLaunchToolUseId({
        sessionId: FORK_SESSION_ID,
        agentId: "a1",
        dir: "/repo",
        environment: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        threadId: ThreadId.make("thread-subagent-config-dir"),
        providerSessionId: ProviderSessionId.make("session-subagent-config-dir"),
      });

      assert.equal(toolUseId, "toolu_launch");
    }).pipe(Effect.provide(forkRunnerLayer)),
  ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const realQueryRunner = layerQueryRunner.pipe(
  Layer.provide(PortScanner.layerTest),
  Layer.provide(
    Layer.succeed(ProviderEventLoggers, {
      native: undefined,
      canonical: undefined,
    }),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const resumedMcpQueryInput = {
  threadId: ThreadId.make("thread-restart-registration"),
  providerSessionId: ProviderSessionId.make("session-restart-registration"),
  options: {
    resume: FORK_SESSION_ID,
    model: "claude-sonnet-4-6",
    tools: [],
    permissionMode: "default",
    mcpServers: {
      cox: {
        type: "http",
        url: "http://localhost:4773/mcp",
        headers: { Authorization: "Bearer test-mcp-credential" },
      },
    },
  },
} satisfies ClaudeAgentSdkQueryOpenInput;

it.effect("reopens a stalled MCP registration before delivering the resumed prompt", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registrationStarted = Promise.withResolvers<void>();
      const disposalStarted = Promise.withResolvers<void>();
      const finishDisposal = Promise.withResolvers<void>();
      const prompts: AsyncIterable<ClaudeSdk.SDKUserMessage>[] = [];
      const firstClose = vi.fn();
      const secondClose = vi.fn();
      const firstRegistration = vi.fn(() => {
        registrationStarted.resolve();
        return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
      });
      const secondRegistration = vi.fn(async () => ({
        added: ["cox"],
        removed: [],
        errors: {},
      }));
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ prompt }) => {
        assert.notTypeOf(prompt, "string");
        if (typeof prompt === "string") throw new Error("Expected streaming input");
        prompts.push(prompt);
        return {
          setMcpServers: prompts.length === 1 ? firstRegistration : secondRegistration,
          close: prompts.length === 1 ? firstClose : secondClose,
          [Symbol.asyncDispose]: async () => {
            firstClose();
            disposalStarted.resolve();
            await finishDisposal.promise;
          },
        } as unknown as ClaudeSdk.Query;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const phases: Array<string | undefined> = [];
      const opening = yield* runner
        .open({
          ...resumedMcpQueryInput,
          onStartupPhase: (phase) =>
            Effect.sync(() => {
              phases.push(phase);
            }),
        })
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => registrationStarted.promise);
      assert.deepEqual(phases, ["mcp"]);
      yield* TestClock.adjust("90 seconds");
      yield* Effect.promise(() => disposalStarted.promise);
      assert.deepEqual(phases, ["mcp", undefined]);
      assert.equal(querySpy.mock.calls.length, 1);
      finishDisposal.resolve();
      const session = yield* Fiber.join(opening);
      yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));

      assert.equal(firstClose.mock.calls.length, 1);
      assert.equal(secondClose.mock.calls.length, 0);
      assert.equal(querySpy.mock.calls.length, 2);
      for (const [call] of querySpy.mock.calls) {
        assert.equal(call.options?.resume, FORK_SESSION_ID);
        assert.isUndefined(call.options?.mcpServers);
      }
      assert.deepEqual(phases, ["mcp", undefined, "mcp", undefined]);
      assert.deepEqual(secondRegistration.mock.calls, [[resumedMcpQueryInput.options.mcpServers]]);
      const message = {
        type: "user",
        message: { role: "user", content: "Continue where you left off." },
        parent_tool_use_id: null,
        session_id: FORK_SESSION_ID,
      } satisfies ClaudeSdk.SDKUserMessage;
      yield* session.offer(message);
      assert.isTrue((yield* Effect.promise(() => prompts[0]![Symbol.asyncIterator]().next())).done);
      const delivered = yield* Effect.promise(() => prompts[1]![Symbol.asyncIterator]().next());
      assert.deepEqual(delivered.value, message);
      assert.isFalse(delivered.done);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect.each([{ applied: true }, { applied: false }])(
  "delivers retried MCP servers at initialize and keeps applied ones out of setMcpServers",
  ({ applied }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const setServers = vi.fn(async () => ({ added: [], removed: [], errors: {} }));
        const forget = vi.fn();
        const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
          () =>
            ({
              initializationResult: async () => ({ mcp_servers_applied: applied }),
              setMcpServers: setServers,
              close: () => {},
              [Symbol.asyncDispose]: async () => {},
            }) as unknown as ClaudeSdk.Query,
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
        const docs = { type: "stdio" as const, command: "docs", args: [], env: {} };
        const cox = resumedMcpQueryInput.options.mcpServers.cox;
        const runner = yield* ClaudeAgentSdkQueryRunner;
        const session = yield* runner.open({
          ...resumedMcpQueryInput,
          forgetMcpTimeouts: forget,
          retryMcpInBackground: (name) => name === "docs",
          options: {
            ...resumedMcpQueryInput.options,
            mcpServers: { ...resumedMcpQueryInput.options.mcpServers, docs },
          },
        });
        yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
        const call = querySpy.mock.calls[0]?.[0];
        assert.deepEqual(call?.options?.mcpServers, { docs });
        assert.equal(call?.options?.mcpServersDelivery, "initialize");
        assert.deepEqual(session.retriedMcpServers, ["docs"]);
        assert.deepEqual(setServers.mock.calls, [[applied ? { cox } : { cox, docs }]]);
        assert.equal(forget.mock.calls.length, applied ? 0 : 1);
      }).pipe(Effect.provide(realQueryRunner)),
    ),
);

it.effect.each([
  { case: "a readable rule list", errors: undefined, readable: true },
  { case: "a settings file Claude skipped", errors: [{ file: "settings.json" }], readable: false },
  { case: "a reply without a rule list", response: {}, readable: false },
])("reads Claude's permission rules only when no settings file was skipped: $case", (testCase) =>
  Effect.scoped(
    Effect.gen(function* () {
      const rules = [{ behavior: "deny" as const, rule: "mcp__probe__redeploy" }];
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
        () =>
          ({
            close: vi.fn(),
            request: async () => ({
              response:
                "response" in testCase
                  ? testCase.response
                  : { state: { rules, errors: testCase.errors } },
            }),
          }) as unknown as ClaudeSdk.Query,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
      const session = yield* runner.open({ ...resumedMcpQueryInput, options });
      yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
      const exit = yield* Effect.exit(session.listPermissionRules);
      if (testCase.readable) assert.deepEqual(exit, Exit.succeed(rules));
      else assert.isTrue(Exit.isFailure(exit));
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect("sends app control requests through the live query without a model turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const result = { content: [{ type: "text", text: "refreshed" }], _meta: { app: true } };
      const status = [
        { name: "probe", status: "connected", tools: [] },
      ] satisfies ReadonlyArray<ClaudeSdk.McpServerStatus>;
      const resource = { contents: [{ uri: "ui://probe/app.html", text: "<html></html>" }] };
      const request = vi.fn(async () => ({ response: result }));
      const readMcpResource = vi.fn(async () => resource);
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
        () =>
          ({
            close: vi.fn(),
            request,
            mcpServerStatus: async () => status,
            readMcpResource,
          }) as unknown as ClaudeSdk.Query,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
      const session = yield* runner.open({ ...resumedMcpQueryInput, options });
      yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
      assert.deepEqual(yield* session.mcpServerStatus, status);
      assert.deepEqual(
        yield* session.readMcpResource({ server: "probe", uri: "ui://probe/app.html" }),
        resource,
      );
      assert.deepEqual(
        yield* session.callMcpTool({ tool: "mcp__probe__refresh", arguments: { city: "Oslo" } }),
        result,
      );
      assert.deepEqual(request.mock.calls, [
        [
          {
            subtype: "mcp_call",
            tool: "mcp__probe__refresh",
            arguments: { city: "Oslo" },
            result_not_for_model: true,
          },
        ],
      ]);
      assert.deepEqual(readMcpResource.mock.calls, [["probe", "ui://probe/app.html"]]);
      assert.equal(querySpy.mock.calls.length, 1);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect("reports unavailable legacy control methods without calling a provider", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const querySpy = vi
        .spyOn(ClaudeSdk, "query")
        .mockImplementation(() => ({ close: vi.fn() }) as unknown as ClaudeSdk.Query);
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
      const session = yield* runner.open({ ...resumedMcpQueryInput, options });
      yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
      for (const operation of [
        session.listPermissionRules,
        session.callMcpTool({ tool: "mcp__probe__refresh", arguments: {} }),
      ]) {
        const exit = yield* Effect.exit(operation);
        assert.isTrue(Exit.isFailure(exit));
      }
      assert.equal(querySpy.mock.calls.length, 1);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect.each([true, false])("only retries after confirmed process exit: %s", (exits) =>
  Effect.scoped(
    Effect.gen(function* () {
      const registrationStarted = Promise.withResolvers<void>();
      const cleanupProgress = Promise.withResolvers<"kill" | "retry">();
      const events = new NodeEvents.EventEmitter();
      const stdin = new NodeStream.PassThrough();
      const stdout = new NodeStream.PassThrough();
      const child = {
        stdin,
        stdout,
        killed: false,
        exitCode: null,
        kill: vi.fn(() => {
          cleanupProgress.resolve("kill");
          return true;
        }),
        on: events.on.bind(events),
        once: events.once.bind(events),
        off: events.off.bind(events),
      } satisfies ClaudeSdk.SpawnedProcess;
      const signal = yield* Effect.abortSignal;
      const disposed = vi.fn(async () => {});
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
        const first = querySpy.mock.calls.length === 1;
        if (first) {
          options?.spawnClaudeCodeProcess?.({ command: "claude", args: [], env: {}, signal });
        } else {
          cleanupProgress.resolve("retry");
        }
        return {
          setMcpServers: () => {
            registrationStarted.resolve();
            return first
              ? new Promise<ClaudeSdk.McpSetServersResult>(() => {})
              : Promise.resolve({ added: ["cox"], removed: [], errors: {} });
          },
          close: vi.fn(),
          [Symbol.asyncDispose]: disposed,
        } as unknown as ClaudeSdk.Query;
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          querySpy.mockRestore();
          stdin.destroy();
          stdout.destroy();
        }),
      );
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const opening = yield* runner
        .open({
          ...resumedMcpQueryInput,
          options: { ...resumedMcpQueryInput.options, spawnClaudeCodeProcess: () => child },
        })
        .pipe(Effect.exit, Effect.forkChild);
      yield* Effect.promise(() => registrationStarted.promise);
      yield* TestClock.adjust("90 seconds");

      assert.equal(yield* Effect.promise(() => cleanupProgress.promise), "kill");
      assert.equal(querySpy.mock.calls.length, 1);
      assert.deepEqual(child.kill.mock.calls, [["SIGKILL"]]);
      if (exits) events.emit("exit", null, "SIGKILL");
      else yield* TestClock.adjust("10 seconds");
      const result = yield* Fiber.join(opening);
      assert.equal(Exit.isSuccess(result), exits);
      if (Exit.isSuccess(result)) yield* result.value.close;
      assert.equal(querySpy.mock.calls.length, exits ? 2 : 1);
      assert.equal(disposed.mock.calls.length, 1);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect("stops retrying MCP registration after two timeouts and reports the cause", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const firstRegistration = Promise.withResolvers<void>();
      const secondRegistration = Promise.withResolvers<void>();
      const disposed = vi.fn(async () => {});
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(() => {
        const started = querySpy.mock.calls.length === 1 ? firstRegistration : secondRegistration;
        return {
          setMcpServers: () => {
            started.resolve();
            return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
          },
          [Symbol.asyncDispose]: disposed,
        } as unknown as ClaudeSdk.Query;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const opening = yield* runner
        .open(resumedMcpQueryInput)
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => firstRegistration.promise);
      yield* TestClock.adjust("90 seconds");
      yield* Effect.promise(() => secondRegistration.promise);
      yield* TestClock.adjust("90 seconds");
      const result = yield* Fiber.join(opening);

      assert.equal(result._tag, "Failure");
      if (result._tag !== "Failure") return;
      assert.equal(querySpy.mock.calls.length, 2);
      assert.equal(disposed.mock.calls.length, 2);
      assert.equal(
        makeProviderFailure({
          cause: { _tag: "ProviderAdapterTurnStartError", cause: result.failure },
        }).message,
        "Claude timed out while registering its MCP tools. Retry the turn; if it keeps failing, check Claude and the server logs.",
      );
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect("cancels a stalled registration without retrying or retaining its prompt queue", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registrationStarted = Promise.withResolvers<void>();
      const disposed = vi.fn(async () => {});
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
        () =>
          ({
            setMcpServers: () => {
              registrationStarted.resolve();
              return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
            },
            [Symbol.asyncDispose]: disposed,
          }) as unknown as ClaudeSdk.Query,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const opening = yield* runner.open(resumedMcpQueryInput).pipe(Effect.forkChild);
      yield* Effect.promise(() => registrationStarted.promise);
      yield* Fiber.interrupt(opening);

      assert.equal(querySpy.mock.calls.length, 1);
      assert.equal(disposed.mock.calls.length, 1);
      const prompt = querySpy.mock.calls[0]![0].prompt;
      if (typeof prompt === "string") throw new Error("Expected streaming input");
      assert.isTrue((yield* Effect.promise(() => prompt[Symbol.asyncIterator]().next())).done);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

it.effect("does not reuse a fresh session ID after MCP registration times out", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registrationStarted = Promise.withResolvers<void>();
      const disposed = vi.fn(async () => {});
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(
        () =>
          ({
            setMcpServers: () => {
              registrationStarted.resolve();
              return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
            },
            [Symbol.asyncDispose]: disposed,
          }) as unknown as ClaudeSdk.Query,
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { resume, ...options } = resumedMcpQueryInput.options;
      const opening = yield* runner
        .open({
          ...resumedMcpQueryInput,
          options: { ...options, sessionId: resume },
        })
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => registrationStarted.promise);
      yield* TestClock.adjust("90 seconds");
      const result = yield* Fiber.join(opening);

      assert.equal(result._tag, "Failure");
      assert.equal(querySpy.mock.calls.length, 1);
      assert.equal(disposed.mock.calls.length, 1);
    }).pipe(Effect.provide(realQueryRunner)),
  ),
);

function fakeClaudeCli(script: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-claude-cli-"));
  const cli = NodePath.join(dir, "claude");
  NodeFS.writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return cli;
}

const openFakeCli = (cli: string) =>
  Effect.gen(function* () {
    const runner = yield* ClaudeAgentSdkQueryRunner;
    return yield* runner.open({
      threadId: ThreadId.make("thread-fake-cli"),
      providerSessionId: ProviderSessionId.make("session-fake-cli"),
      options: {
        sessionId: "native-session-fake-cli",
        model: "claude-sonnet-4-6",
        tools: [],
        permissionMode: "default",
        pathToClaudeCodeExecutable: cli,
      },
    });
  });

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Claude CLI process", () => {
  // The leftover child holds a FIFO open; its death produces EOF without polling.
  it.effect("stops what the CLI left running when the session closes", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          'sleep 600 > "$dir/alive" &',
          'echo $! > "$dir/leftover.pid"',
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const leftoverStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const leftoverStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();

      const stopped = yield* Deferred.make<string>();
      const session = yield* openFakeCli(cli).pipe(
        Effect.provide(
          realQueryRunner.pipe(
            Layer.provide(
              Layer.succeed(AgentScope, {
                ...AgentScope.defaultValue(),
                wrap: ({ command, args }) =>
                  Effect.succeed({ command, args, unit: "t3code-claude-test.scope" }),
                stop: (unit) => Deferred.succeed(stopped, unit).pipe(Effect.asVoid),
              }),
            ),
          ),
        ),
      );
      yield* Effect.promise(() => leftoverStarted);
      yield* session.close;
      yield* Effect.promise(() => leftoverStopped);
      assert.strictEqual(yield* Deferred.await(stopped), "t3code-claude-test.scope");
    }),
  );

  // regression: #62600 the next CLI of a conversation waits for the closed one to exit
  it.effect("starts the next CLI of a session once the closed one has exited", () =>
    Effect.gen(function* () {
      const clis: Array<NodeEvents.EventEmitter & { pid: number | undefined }> = [];
      let queryIndex = 0;
      const querySpy = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
        const { signal } = new AbortController();
        options?.spawnClaudeCodeProcess?.({ command: "claude", args: [], env: {}, signal });
        const init = { type: "system", subtype: "init", session_id: "cleared" };
        const answer = Promise.withResolvers<void>();
        answer.promise.catch(() => {});
        queryIndex += 1;
        if (queryIndex === 1) answer.reject(new Error("The first CLI rejects a Stop."));
        return {
          next: async () => ({ done: false, value: init }),
          interrupt: () => answer.promise,
          // The SDK rejects the interrupts that wait, and every later one.
          close: () => answer.reject(new Error("Query closed before response received")),
        } as unknown as ClaudeSdk.Query;
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => querySpy.mockRestore()));
      const runner = yield* ClaudeAgentSdkQueryRunner;
      const { mcpServers: _mcpServers, ...options } = resumedMcpQueryInput.options;
      const spawnClaudeCodeProcess = () => {
        const pid: number | undefined = Number.MAX_SAFE_INTEGER;
        const cli = Object.assign(new NodeEvents.EventEmitter(), { exitCode: null, pid });
        clis.push(cli);
        return cli as unknown as ClaudeSdk.SpawnedProcess;
      };
      const open = (resume: string) =>
        runner.open({
          ...resumedMcpQueryInput,
          options: { ...options, resume, spawnClaudeCodeProcess },
        });

      const closed = yield* open(FORK_SESSION_ID);
      // After `/clear` it writes the transcript of another session.
      yield* closed.messages.pipe(Stream.take(1), Stream.runDrain);
      // It goes on after a Stop that it rejects, so that Stop does not count.
      yield* Effect.flip(closed.interrupt);
      yield* closed.close;
      const next = yield* Effect.forkChild(open("cleared"));
      clis[0]!.emit("error", new Error("An aborted CLI still runs."));
      yield* TestClock.adjust("9 seconds");
      assert.lengthOf(clis, 1);
      clis[0]!.emit("exit", 0, null);
      const stopped = yield* Fiber.join(next);

      // From here on no CLI answers or exits. After a forced Stop the next one starts at once,
      // both while the Stop still waits and after a second Stop.
      const stop = yield* Effect.forkChild(Effect.flip(stopped.interrupt), {
        startImmediately: true,
      });
      yield* stopped.close;
      yield* Fiber.join(stop);
      yield* stopped.close;
      const stoppedTwice = yield* open("cleared");
      const firstStop = yield* stoppedTwice.interrupt.pipe(
        Effect.timeoutOption("10 seconds"),
        Effect.forkChild,
      );
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(firstStop);
      yield* stoppedTwice.close;
      yield* Effect.flip(stoppedTwice.interrupt);
      yield* stoppedTwice.close;
      const hanging = yield* open("cleared");

      yield* hanging.close;
      const late = yield* Effect.forkChild(open("cleared"));
      yield* TestClock.adjust("10 seconds");
      yield* Fiber.join(late);
      // One wait is enough, for example when the open is retried or it is closed again.
      yield* hanging.close;
      const failed = yield* open("cleared");

      clis[5]!.pid = undefined;
      clis[5]!.emit("error", new Error("A CLI that never started emits no exit."));
      yield* failed.close;
      yield* open("cleared");
      assert.lengthOf(clis, 7);
    }).pipe(Effect.provide(realQueryRunner)),
  );

  const rootRefusal =
    "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons";

  const startupFailureMessage = (stderr: string, result?: object) =>
    Effect.gen(function* () {
      const output = result === undefined ? "" : `${JSON.stringify(result)}\n`;
      const cli = fakeClaudeCli(`printf '%s\\n' '${stderr}' >&2\nprintf '%s' '${output}'\nexit 1`);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
      );
      const session = yield* openFakeCli(cli);
      const exit = yield* Stream.runDrain(session.messages).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      return Exit.isFailure(exit)
        ? makeProviderFailure({ cause: exit.cause, class: "transport_error" }).message
        : "";
    });

  // Claude Code refuses bypassPermissions as root and explains why only on
  // stderr, so the turn failure has to carry that line.
  it.effect("reports the CLI's root refusal when it exits before answering", () =>
    Effect.gen(function* () {
      assert.include(yield* startupFailureMessage(rootRefusal), rootRefusal);
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // Startup stderr can carry paths, tokens, or settings, so only the known
  // refusal reaches the failure the client shows.
  it.effect("keeps other startup stderr out of the turn failure", () =>
    Effect.gen(function* () {
      const surrounded = yield* startupFailureMessage(
        `token=sk-private-123\n${rootRefusal}\nat /home/private/settings.json`,
      );
      assert.include(surrounded, rootRefusal);
      assert.notInclude(surrounded, "sk-private-123");
      assert.notInclude(surrounded, "/home/private");

      const unknown = yield* startupFailureMessage("token=sk-private-123");
      assert.notInclude(unknown, "sk-private-123");
      const invalidProxy = yield* startupFailureMessage("token=sk-private-123", {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: [
          'Invalid proxy URL in HTTPS_PROXY: "user:pa ss-private-123@proxy" cannot be parsed',
        ],
        startup_failure_reason: "proxy_invalid",
      });
      assert.include(invalidProxy, "HTTPS_PROXY is not a valid proxy URL");
      assert.notInclude(invalidProxy, "private-123");
    }).pipe(Effect.provide(realQueryRunner)),
  );

  // The CLI keeps running its turn after its pipes close, so a server that
  it.effect("stops the CLI when the server that started it goes away", () =>
    Effect.gen(function* () {
      const cli = fakeClaudeCli(
        ["trap '' TERM", 'exec /bin/sleep 600 > "$(dirname "$0")/alive"'].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      const shadowSleep = NodePath.join(dir, "bin", "sleep");
      NodeFS.mkdirSync(NodePath.dirname(shadowSleep));
      NodeFS.writeFileSync(shadowSleep, `#!/bin/sh\n: > '${dir}/shadow-slept'\n`, { mode: 0o755 });
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
      const child = spawnClaudeProcessGroup({
        command: cli,
        args: [],
        cwd: dir,
        env: { ...process.env, PATH: `${NodePath.dirname(shadowSleep)}:${process.env.PATH}` },
        // @effect-diagnostics-next-line abortControllerInEffect:off - This crash fixture closes pipes itself; aborting on test teardown raises an unrelated process error.
        signal: new AbortController().signal,
      }) as NodeChildProcess.ChildProcess;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          try {
            signalProcessGroup(child.pid ?? 0, "SIGKILL");
          } catch {}
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }),
      );
      const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
      const turnStarted = new Promise<void>((resolve) => alive.once("open", () => resolve()));
      const turnStopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
      alive.resume();
      yield* Effect.promise(() => turnStarted);

      // A dying server's descriptors close; the kernel would do this for it.
      for (const pipe of child.stdio) pipe?.destroy();
      yield* Effect.promise(() => turnStopped);
      assert.isFalse(NodeFS.existsSync(NodePath.join(dir, "shadow-slept")));
    }),
  );

  it.effect("reports a CLI's SIGKILL to its scope, but not the one that closes the session", () =>
    Effect.gen(function* () {
      const open = Effect.fnUntraced(function* (script: string) {
        const cli = fakeClaudeCli(script);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => NodeFS.rmSync(NodePath.dirname(cli), { recursive: true, force: true })),
        );
        const stopped = yield* Deferred.make<boolean | undefined>();
        const session = yield* openFakeCli(cli).pipe(
          Effect.provide(
            realQueryRunner.pipe(
              Layer.provide(
                Layer.succeed(AgentScope, {
                  ...AgentScope.defaultValue(),
                  wrap: ({ command, args }) =>
                    Effect.succeed({ command, args, unit: "t3code-claude.scope" }),
                  stop: (_unit, options) =>
                    Deferred.succeed(stopped, options?.sigkill).pipe(Effect.asVoid),
                }),
              ),
            ),
          ),
        );
        return { session, stopped: Deferred.await(stopped) };
      });

      const killed = yield* open("kill -KILL $$");
      assert.strictEqual(yield* killed.stopped, true);

      const closed = yield* open("trap 'kill -KILL $$' TERM\ncat > /dev/null");
      yield* closed.session.close;
      assert.strictEqual(yield* closed.stopped, false);
    }),
  );

  it.effect("marks the CLI's jobs with its thread and counts it as an agent until it exits", () => {
    let runningAgents = 0;
    let releaseAgent!: () => void;
    const agentReleased = new Promise<void>((resolve) => (releaseAgent = resolve));
    const runner = layerQueryRunner.pipe(
      Layer.provide(
        Layer.mock(PortScanner.PortDiscovery)({
          trackAgent: () => {
            runningAgents += 1;
            return () => {
              runningAgents -= 1;
              releaseAgent();
            };
          },
        }),
      ),
      Layer.provide(
        Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined }),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    return Effect.gen(function* () {
      const cli = fakeClaudeCli(
        [
          'dir=$(dirname "$0")',
          `printf '%s %s' "$${PortScanner.AGENT_THREAD_ENV}" "$CLAUDE_CODE_TASK_LIST_ID" > "$dir/thread"`,
          "cat > /dev/null",
        ].join("\n"),
      );
      const dir = NodePath.dirname(cli);
      NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "thread")]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const threadRead = new Promise<string>((resolve) => {
        let thread = "";
        NodeFS.createReadStream(NodePath.join(dir, "thread"), "utf8")
          .on("data", (chunk) => (thread += chunk))
          .once("end", () => resolve(thread));
      });

      const session = yield* openFakeCli(cli);
      assert.equal(yield* Effect.promise(() => threadRead), "thread-fake-cli thread-fake-cli");
      assert.equal(runningAgents, 1);
      yield* session.close;
      yield* Effect.promise(() => agentReleased);
      assert.equal(runningAgents, 0);
    }).pipe(Effect.provide(runner));
  });

  // Under memory pressure a healthy launcher can answer one unrelated spawn after the deadline.
  it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "keeps a running CLI alive when the launcher is late to answer another spawn",
    () =>
      Effect.gen(function* () {
        const cli = fakeClaudeCli('echo "$$ $PPID" > "$(dirname "$0")/pids"; exec sleep 600');
        const dir = NodePath.dirname(cli);
        NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "pids")]);
        const spawner = Context.get(
          yield* Layer.build(Layer.effectContext(ProcessLauncher.make("1 second"))),
          ChildProcessSpawner.ChildProcessSpawner,
        );
        const child = spawnClaudeProcessGroup(
          {
            command: cli,
            args: [],
            cwd: dir,
            env: process.env,
            // @effect-diagnostics-next-line abortControllerInEffect:off - The finalizer kills the group.
            signal: new AbortController().signal,
          },
          undefined,
          undefined,
          undefined,
          LaunchedChild.makeLaunch(spawner),
        );
        const exited = yield* Deferred.make<string | null>();
        child.once("exit", (_code: number | null, signal: string | null) =>
          Deferred.doneUnsafe(exited, Exit.succeed(signal)),
        );
        const [cliPid, launcherPid] = (yield* Effect.promise(() =>
          NodeFS.promises.readFile(NodePath.join(dir, "pids"), "utf8"),
        ))
          .trim()
          .split(" ")
          .map(Number);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            try {
              process.kill(launcherPid!, "SIGCONT");
            } catch {}
            try {
              signalProcessGroup(cliPid ?? 0, "SIGKILL");
            } catch {}
            NodeFS.rmSync(dir, { recursive: true, force: true });
          }),
        );
        assert.notEqual(launcherPid, process.pid, "the CLI was launched by the helper");

        // A stall: the launcher answers, but only after the one-second deadline.
        process.kill(launcherPid!, "SIGSTOP");
        // @effect-diagnostics-next-line globalTimersInEffect:off - Ends the stall while the spawn below waits.
        const resume = setTimeout(() => {
          try {
            process.kill(launcherPid!, "SIGCONT");
          } catch {}
        }, 1500);
        yield* Effect.addFinalizer(() => Effect.sync(() => clearTimeout(resume)));
        const runTrue = spawner.spawn(ChildProcess.make("true", [])).pipe(
          Effect.flatMap((handle) => handle.exitCode),
          Effect.scoped,
        );
        yield* Effect.ignore(runTrue);
        // A launch that completes once the stall is over shows the launcher has settled.
        yield* runTrue;

        // A killed CLI stays a zombie until reaped, so its state is read rather than signalled.
        const state = NodeFS.promises.readFile(`/proc/${cliPid}/stat`, "utf8").then(
          (stat) => stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0],
          () => "gone",
        );
        assert.notInclude(
          ["Z", "X", "gone"],
          yield* Effect.promise(() => state),
          "the running CLI was killed",
        );
        assert.isFalse(Deferred.isDoneUnsafe(exited), "the running CLI was reported as exited");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
