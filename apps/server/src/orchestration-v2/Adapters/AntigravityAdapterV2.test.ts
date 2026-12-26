import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Duration from "effect/Duration";
import * as Ref from "effect/Ref";
// @effect-diagnostics nodeBuiltinImport:off - Tests run the native status fixture on a loopback HTTP server.
import * as NodeHttp from "node:http";
// @effect-diagnostics nodeBuiltinImport:off -- this fixture writes a native session database.
import * as NodeSqlite from "node:sqlite";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ChatFileAttachment,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { htmlRenderFromToolItem, toolOutputImages } from "@t3tools/shared/toolOutput";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Result from "effect/Result";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as EffectAcpErrors from "effect-acp/errors";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { makeAcpAdapterV2 } from "@t3tools/provider-acp/server/adapter";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { makeAntigravityAcpRuntime } from "../../provider/acp/AntigravityAcpSupport.ts";
import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { normalizeAntigravitySessionUpdate } from "../../provider/acp/AntigravityProtocol.ts";
import { ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE } from "../../provider/antigravityAuthSupport.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeTurnInput } from "./AcpAdapterV2.testkit.ts";
import {
  type AntigravityAdapterV2RuntimeInput,
  type AntigravityAdapterV2Options,
  makeAntigravityAcpAdapterFlavor,
  makeAntigravityAdapterV2,
} from "./AntigravityAdapterV2.ts";

const flavor = makeAntigravityAcpAdapterFlavor({
  instanceId: ProviderInstanceId.make("antigravity-test"),
  random: undefined as never,
  fileSystem: undefined as never,
  path: undefined as never,
  host: undefined as never,
  selfInvocation: undefined as never,
  makeRuntime: () => Effect.die("not spawned in this test"),
  withProcess: (_stop, task) => task,
  // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
  defaultModel: Effect.succeed(undefined),
});

function permissionRequest(
  toolCallId: string,
  options: ReadonlyArray<EffectAcpSchema.PermissionOption>,
): EffectAcpSchema.RequestPermissionRequest {
  return {
    sessionId: "session-1",
    options,
    toolCall: { toolCallId, title: "Which branch?" },
  };
}

describe("AntigravityAdapterV2 flavor", () => {
  it("opts in to a fifteen-minute prompt inactivity timeout", () => {
    assert.equal(flavor.promptInactivityTimeout, "15 minutes");
  });

  it("keeps an opened session open for 30 minutes of idle", () => {
    assert.equal(flavor.idleTimeoutMs, 30 * 60_000);
  });

  it("keeps a successful subagent launch running until the parent turn becomes idle", () => {
    const batch = flavor.extractSubagentUpdate?.({
      toolCallId: "trajectory:4",
      title: "Running start_subagent",
      kind: "other",
      status: "completed",
      data: { rawOutput: "Started two agents." },
    });
    assert.equal(batch?.status, "running");
    assert.equal(batch?.prompt, "Started two agents.");
    assert.isNull(batch?.result);
    assert.isTrue(flavor.subagentsIdleOnTurnCompletion);
  });

  it("routes interaction_* permission requests to the question card", () => {
    const question = flavor.extractPermissionQuestion?.(
      permissionRequest("interaction_1", [
        { optionId: "main", name: "main", kind: "allow_once" },
        { optionId: "dev", name: "dev", kind: "allow_once" },
      ]),
    );
    assert.isDefined(question);
    assert.deepEqual(
      question?.question.options.map((option) => option.label),
      ["main", "dev"],
    );
    assert.deepEqual(question?.respond({ interaction_1: "dev" }), {
      outcome: { outcome: "selected", optionId: "dev" },
    });
    assert.isUndefined(question?.respond({ interaction_1: "nope" }));
    assert.isUndefined(
      flavor.extractPermissionQuestion?.(
        permissionRequest("tool_1", [{ optionId: "allow", name: "Allow", kind: "allow_once" }]),
      ),
    );
  });

  it("keeps the question card to the agent's own options so a typed answer cannot be sent", () => {
    const question = flavor.extractPermissionQuestion?.(
      permissionRequest("interaction_2", [
        { optionId: "opt-main", name: "main", kind: "allow_once" },
        { optionId: "opt-dev", name: "dev", kind: "allow_once" },
      ]),
    );
    assert.strictEqual(question?.question.allowCustomAnswer, false);
    assert.deepEqual(
      question?.question.options.map((option) => option.value),
      ["opt-main", "opt-dev"],
    );
    assert.deepEqual(question?.respond({ interaction_2: "opt-dev" }), {
      outcome: { outcome: "selected", optionId: "opt-dev" },
    });
  });

  it("shows each ask_question question as the question body, not the generic form message", () => {
    // agy's ask_question puts each question in its field's title, with no description,
    // and a generic count in the form message.
    const choice = (title: string) => ({
      type: "string",
      title,
      oneOf: [
        { const: "npm", title: "npm" },
        { const: "pnpm", title: "pnpm" },
      ],
    });
    const form = flavor.extractElicitationForm?.({
      sessionId: "session-1",
      mode: "form",
      message: "The agent has 2 questions.",
      requestedSchema: {
        type: "object",
        properties: {
          q0: choice("Which package manager should this new TypeScript project use?"),
          q0_other: { type: "string", title: "Other" },
          q1: choice("Which package manager should the docs site use?"),
          q1_other: { type: "string", title: "Other" },
        },
      },
    } as EffectAcpSchema.CreateElicitationRequest);
    assert.deepEqual(
      form?.questions.map((question) => question.question),
      [
        "Which package manager should this new TypeScript project use?",
        "Which package manager should the docs site use?",
      ],
    );
    for (const question of form?.questions ?? []) {
      assert.notStrictEqual(question.header, question.question);
    }
  });
});

const layerSession = Layer.mergeAll(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

describe("AntigravityAdapterV2 compaction", () => {
  it.effect("does not expose unsupported manual compaction on the provider session", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const instanceId = ProviderInstanceId.make("antigravity-compaction-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(Effect.provideService(SecureRandom.SecureRandom, crypto)),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const session = yield* adapter.openSession({
        threadId: ThreadId.make("thread-antigravity-compaction"),
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-compaction"),
        modelSelection: { instanceId, model: "gemini-test-low" },
        runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        }),
      });
      assert.isUndefined(session.compactThread);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 profile MCP wait", () => {
  it.live.each(["ready", "stopped"] as const)(
    "keeps another process's cache from releasing a prompt that is $0",
    (outcome) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const random = yield* SecureRandom.SecureRandom;
        const profileDirectory = yield* fileSystem.makeTempDirectoryScoped();
        yield* fileSystem.makeDirectory(path.join(profileDirectory, "config"));
        yield* fileSystem.writeFileString(
          path.join(profileDirectory, "config", "mcp_config.json"),
          '{"mcpServers":{"slow":{"command":"x"},"disabled":{"disabled":true}}}',
        );
        yield* fileSystem.makeDirectory(
          path.join(profileDirectory, "antigravity-acp", "mcp", "slow"),
          { recursive: true },
        );
        const checked = Promise.withResolvers<void>();
        let serverReady = false;
        const requests: Array<string | undefined> = [];
        const server = yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<NodeHttp.Server>((resolve) => {
                const server = NodeHttp.createServer((request, response) => {
                  requests.push(request.url);
                  response.setHeader("Content-Type", "application/json");
                  response.end(
                    JSON.stringify({
                      states: [
                        {
                          spec: { serverName: "slow" },
                          status: serverReady
                            ? "MCP_SERVER_STATUS_READY"
                            : "MCP_SERVER_STATUS_PENDING",
                        },
                      ],
                    }),
                  );
                  checked.resolve();
                });
                server.listen(0, "127.0.0.1", () => resolve(server));
              }),
          ),
          (server) =>
            Effect.sync(() => {
              server.close();
              server.closeAllConnections();
            }),
        );
        const address = server.address();
        assert.isObject(address);
        if (!address || typeof address === "string") throw new Error("Expected an HTTP listener");

        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        const calls: Array<string> = [];
        const inner = {
          prompt: () =>
            Effect.sync(() => calls.push("prompt")).pipe(Effect.as({ stopReason: "end_turn" })),
          cancel: Effect.sync(() => void calls.push("cancel")),
        } as unknown as RuntimeService;
        const flavor = makeAntigravityAcpAdapterFlavor({
          instanceId: ProviderInstanceId.make("antigravity-mcp-wait-test"),
          random,
          fileSystem,
          path,
          host: { paths: { attachmentsDir: profileDirectory } } as never,
          selfInvocation: undefined as never,
          makeRuntime: ({ profileMcpLogFile }) =>
            Effect.gen(function* () {
              assert.isDefined(profileMcpLogFile);
              yield* fileSystem.makeDirectory(path.dirname(profileMcpLogFile!), {
                recursive: true,
              });
              yield* fileSystem.writeFileString(
                profileMcpLogFile!,
                `I1207 12:00:00.000000      50 server.go:1427] Language server listening on random port at ${address.port} for HTTP\n`,
              );
              return inner;
            }).pipe(Effect.orDie),
          withProcess: (_stop, task) => task,
          defaultModel: Effect.undefined,
          profileDirectory,
        });
        const runtime = yield* flavor.makeRuntime({
          cwd: profileDirectory,
          mcpServers: [],
        } as unknown as Parameters<typeof flavor.makeRuntime>[0]);
        const dispatched = yield* Deferred.make<void>();
        const prompt = yield* Effect.forkChild(runtime.prompt({ prompt: [] }, { dispatched }), {
          startImmediately: true,
        });

        yield* Effect.promise(() => checked.promise);
        assert.deepEqual(calls, []);
        assert.deepEqual(requests, [
          "/exa.language_server_pb.LanguageServerService/GetMcpServerStates",
        ]);

        if (outcome === "stopped") {
          yield* runtime.cancel;
          assert.deepEqual(yield* Fiber.join(prompt), { stopReason: "cancelled" });
          assert.isTrue(yield* Deferred.isDone(dispatched));
          assert.deepEqual(calls, ["cancel"]);
        } else {
          serverReady = true;
          assert.deepEqual(yield* Fiber.join(prompt), { stopReason: "end_turn" });
          assert.lengthOf(requests, 2);
          assert.deepEqual(calls, ["prompt"]);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.live("sends a steer after the first prompt that waited on profile MCP", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const profileDirectory = yield* fileSystem.makeTempDirectoryScoped();
      yield* fileSystem.makeDirectory(path.join(profileDirectory, "config"));
      yield* fileSystem.writeFileString(
        path.join(profileDirectory, "config", "mcp_config.json"),
        '{"mcpServers":{"slow":{"command":"x"},"disabled":{"disabled":true}}}',
      );
      yield* fileSystem.makeDirectory(
        path.join(profileDirectory, "antigravity-acp", "mcp", "slow"),
        { recursive: true },
      );
      const checked = Promise.withResolvers<void>();
      let serverReady = false;
      const requests: Array<string | undefined> = [];
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve) => {
              const server = NodeHttp.createServer((request, response) => {
                requests.push(request.url);
                response.setHeader("Content-Type", "application/json");
                response.end(
                  JSON.stringify({
                    states: [
                      {
                        spec: { serverName: "slow" },
                        status: serverReady
                          ? "MCP_SERVER_STATUS_READY"
                          : "MCP_SERVER_STATUS_PENDING",
                      },
                    ],
                  }),
                );
                checked.resolve();
              });
              server.listen(0, "127.0.0.1", () => resolve(server));
            }),
        ),
        (server) =>
          Effect.sync(() => {
            server.close();
            server.closeAllConnections();
          }),
      );
      const address = server.address();
      assert.isObject(address);
      if (!address || typeof address === "string") throw new Error("Expected an HTTP listener");

      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const calls: Array<string> = [];
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const inner = {
        prompt: (payload: { readonly prompt: ReadonlyArray<{ readonly text: string }> }) =>
          Effect.gen(function* () {
            const text = payload.prompt[0]?.text ?? "";
            calls.push(text);
            if (text === "first") {
              yield* Deferred.succeed(firstStarted, undefined);
              yield* Deferred.await(releaseFirst);
            }
            return { stopReason: "end_turn" };
          }),
        cancel: Effect.sync(() => void calls.push("cancel")),
      } as unknown as RuntimeService;
      const flavor = makeAntigravityAcpAdapterFlavor({
        instanceId: ProviderInstanceId.make("antigravity-mcp-wait-test"),
        random,
        fileSystem,
        path,
        host: { paths: { attachmentsDir: profileDirectory } } as never,
        selfInvocation: undefined as never,
        makeRuntime: ({ profileMcpLogFile }) =>
          Effect.gen(function* () {
            assert.isDefined(profileMcpLogFile);
            yield* fileSystem.makeDirectory(path.dirname(profileMcpLogFile!), {
              recursive: true,
            });
            yield* fileSystem.writeFileString(
              profileMcpLogFile!,
              `I1207 12:00:00.000000      50 server.go:1427] Language server listening on random port at ${address.port} for HTTP\n`,
            );
            return inner;
          }).pipe(Effect.orDie),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        profileDirectory,
      });
      const runtime = yield* flavor.makeRuntime({
        cwd: profileDirectory,
        mcpServers: [],
      } as unknown as Parameters<typeof flavor.makeRuntime>[0]);
      const send = (text: string) =>
        Effect.forkChild(
          runtime.prompt({ prompt: [{ type: "text", text }] } as Parameters<
            typeof runtime.prompt
          >[0]),
          { startImmediately: true },
        );
      const first = yield* send("first");
      yield* Effect.promise(() => checked.promise);
      const steer = yield* send("steer");
      serverReady = true;
      yield* Deferred.await(firstStarted);
      yield* Deferred.succeed(releaseFirst, undefined);
      assert.deepEqual(yield* Fiber.join(first), { stopReason: "end_turn" });
      assert.deepEqual(yield* Fiber.join(steer), { stopReason: "end_turn" });
      assert.deepEqual(calls, ["first", "steer"]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("AntigravityAdapterV2 profile MCP servers", () => {
  it.effect(
    "leaves out of every session a server the profile's mcp_config.json already loads",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const logs = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ag-profile-mcp-" });
        const requestLog = path.join(logs, "requests.ndjson");
        const t3 = { name: "t3-code", command: "t3", args: [], env: [] };
        const echoes = { name: "echoes", command: "node", args: ["echoes.mjs"], env: [] };
        const other = { name: "other", command: "node", args: ["other.mjs"], env: [] };
        const runtime = yield* makeAntigravityAcpRuntime({
          cwd: logs,
          childProcessSpawner,
          spawn: {
            command: process.execPath,
            args: [mockAgentPath],
            cwd: logs,
            env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_REQUEST_LOG_PATH: requestLog },
          },
          mcpServers: [t3, echoes, other],
          profileMcpNames: ["echoes"],
        });
        yield* runtime.start();
        yield* runtime.newSession({ mcpServers: [t3, echoes, other] });
        const sessionNews = (yield* fileSystem.readFileString(requestLog))
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                method?: string;
                params?: { mcpServers?: ReadonlyArray<{ name: string }> };
              },
          )
          .filter((request) => request.method === "session/new")
          .map((request) => request.params?.mcpServers?.map((server) => server.name));
        // agy keeps both copies of a same-named server and renames the second `echoes_<hash>`.
        assert.deepEqual(sessionNews, [
          ["t3-code", "other"],
          ["t3-code", "other"],
        ]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("AntigravityAdapterV2 plugin MCP wait", () => {
  it.live("holds the first prompt until a profile plugin's MCP server is ready", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const random = yield* SecureRandom.SecureRandom;
      const profileDirectory = yield* fileSystem.makeTempDirectoryScoped();
      const pluginDirectory = path.join(profileDirectory, "config", "plugins", "slowprobe");
      yield* fileSystem.makeDirectory(pluginDirectory, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(pluginDirectory, "plugin.json"),
        '{"name":"slowprobe"}',
      );
      yield* fileSystem.writeFileString(
        path.join(pluginDirectory, "mcp_config.json"),
        '{"mcpServers":{"srv":{"command":"x"}}}',
      );
      const checked = Promise.withResolvers<void>();
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve) => {
              const server = NodeHttp.createServer((_request, response) => {
                response.setHeader("Content-Type", "application/json");
                // agy names a plugin's server `<plugin>_<server>` in its MCP states.
                response.end(
                  JSON.stringify({
                    states: [
                      {
                        spec: { serverName: "slowprobe_srv" },
                        status: "MCP_SERVER_STATUS_PENDING",
                      },
                    ],
                  }),
                );
                checked.resolve();
              });
              server.listen(0, "127.0.0.1", () => resolve(server));
            }),
        ),
        (server) =>
          Effect.sync(() => {
            server.close();
            server.closeAllConnections();
          }),
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected an HTTP listener");

      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const calls: Array<string> = [];
      const inner = {
        prompt: () =>
          Effect.sync(() => calls.push("prompt")).pipe(Effect.as({ stopReason: "end_turn" })),
        cancel: Effect.sync(() => void calls.push("cancel")),
      } as unknown as RuntimeService;
      const flavor = makeAntigravityAcpAdapterFlavor({
        instanceId: ProviderInstanceId.make("antigravity-plugin-mcp-wait-test"),
        random,
        fileSystem,
        path,
        host: undefined as never,
        selfInvocation: undefined as never,
        makeRuntime: ({ profileMcpLogFile }) =>
          Effect.gen(function* () {
            assert.isDefined(profileMcpLogFile);
            yield* fileSystem.makeDirectory(path.dirname(profileMcpLogFile!), {
              recursive: true,
            });
            yield* fileSystem.writeFileString(
              profileMcpLogFile!,
              `I1207 12:00:00.000000      50 server.go:1427] Language server listening on random port at ${address.port} for HTTP\n`,
            );
            return inner;
          }).pipe(Effect.orDie),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        profileDirectory,
      });
      const runtime = yield* flavor.makeRuntime({
        cwd: profileDirectory,
        mcpServers: [],
      } as unknown as Parameters<typeof flavor.makeRuntime>[0]);
      const prompt = yield* Effect.forkChild(runtime.prompt({ prompt: [] }), {
        startImmediately: true,
      });

      yield* Effect.raceFirst(
        Effect.promise(() => checked.promise),
        Fiber.await(prompt),
      );
      assert.deepEqual(calls, []);
      yield* runtime.cancel;
      yield* Fiber.join(prompt);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("AntigravityAdapterV2 session open", () => {
  it.effect.each([
    {
      name: "browser sign-in",
      cause: new EffectAcpErrors.AcpTransportError({
        detail: ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE,
        cause: undefined,
      }),
      requiresSignIn: true,
    },
    {
      name: "ACP authentication required",
      cause: EffectAcpErrors.AcpRequestError.authRequired(),
      requiresSignIn: true,
    },
    {
      name: "transport failure",
      cause: new EffectAcpErrors.AcpTransportError({
        detail: "Connection closed",
        cause: undefined,
      }),
      requiresSignIn: undefined,
    },
  ] as const)("classifies $name during session open", ({ cause, requiresSignIn }) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("antigravity-sign-in-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: () => Effect.fail(cause),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const threadId = ThreadId.make("thread-antigravity-sign-in");
      const error = yield* adapter
        .openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-sign-in"),
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: process.cwd(),
          }),
        })
        .pipe(Effect.flip);

      assert.equal(error._tag, "ProviderAdapterOpenSessionError");
      assert.equal(
        error._tag === "ProviderAdapterOpenSessionError" && error.requiresSignIn,
        requiresSignIn,
      );
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

// regression: #58400 agy ignores the cwd sent with session/resume
describe("AntigravityAdapterV2 workspace change", () => {
  const NATIVE_SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";
  it.effect.each(["old", "new"] as const)(
    "resumes the native session only in the checkout it recorded ($0 checkout)",
    (recordedCwd) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const random = yield* SecureRandom.SecureRandom;
        const profileDirectory = yield* fileSystem.makeTempDirectoryScoped();
        const checkout = yield* fileSystem.makeTempDirectoryScoped();
        const worktree = yield* fileSystem.makeTempDirectoryScoped();
        const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(conversations, `${NATIVE_SESSION_ID}.meta`),
          JSON.stringify({ cwd: recordedCwd === "old" ? checkout : worktree }),
        );
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let starts = 0;
        const inner = {
          start: () =>
            Effect.sync(() => {
              starts += 1;
              return { sessionId: NATIVE_SESSION_ID };
            }),
        } as unknown as RuntimeService;
        const flavor = makeAntigravityAcpAdapterFlavor({
          instanceId: ProviderInstanceId.make("antigravity-workspace-change-test"),
          random,
          fileSystem,
          path,
          host: { paths: { attachmentsDir: profileDirectory } } as never,
          selfInvocation: undefined as never,
          makeRuntime: () => Effect.succeed(inner),
          withProcess: (_stop, task) => task,
          defaultModel: Effect.undefined,
          profileDirectory,
        });
        const runtime = yield* flavor.makeRuntime({
          cwd: worktree,
          mcpServers: [],
          resumeSessionId: NATIVE_SESSION_ID,
        } as unknown as Parameters<typeof flavor.makeRuntime>[0]);
        const result = yield* Effect.result(runtime.start());
        if (recordedCwd === "old") {
          assert.isTrue(Result.isFailure(result));
          if (Result.isFailure(result)) {
            assert.deepInclude(result.failure, {
              _tag: "AcpRequestError",
              method: "session/resume",
            });
          }
          assert.equal(starts, 0);
        } else {
          assert.isTrue(Result.isSuccess(result));
          assert.equal(starts, 1);
        }
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("AntigravityAdapterV2 client file system", () => {
  it.effect("serves confined reads and leaves edits to the agent's diff tools", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const host = yield* ProviderHost.ProviderHost;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      // effect-acp keeps the last handler registered per method; so does this.
      let readTextFile: Parameters<RuntimeService["handleReadTextFile"]>[0] | undefined;
      let writeTextFile: Parameters<RuntimeService["handleWriteTextFile"]>[0] | undefined;
      const logs = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-antigravity-log-" });
      const requestLog = path.join(logs, "requests.ndjson");
      const crypto = yield* SecureRandom.SecureRandom;
      const instanceId = ProviderInstanceId.make("antigravity-containment-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_REQUEST_LOG_PATH: requestLog },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleReadTextFile: (handler) =>
                Effect.sync(() => {
                  readTextFile = handler;
                }).pipe(Effect.andThen(runtime.handleReadTextFile(handler))),
              handleWriteTextFile: (handler) =>
                Effect.sync(() => {
                  writeTextFile = handler;
                }).pipe(Effect.andThen(runtime.handleWriteTextFile(handler))),
            })),
          ),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-antigravity-workspace-",
      });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-antigravity-outside-",
      });
      const outsideFile = path.join(outside, "secret.txt");
      yield* fileSystem.writeFileString(outsideFile, "secret");
      const attachment = path.join(host.paths.attachmentsDir, "pasted.txt");
      yield* fileSystem.writeFileString(attachment, "pasted");

      const threadId = ThreadId.make("thread-antigravity-containment");
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-containment"),
        modelSelection,
        runtimePolicy,
      });
      yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
      const initialize = (yield* fileSystem.readFileString(requestLog))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              method?: string;
              params?: { clientCapabilities?: { fs?: unknown }; clientInfo?: { name?: string } };
            },
        )
        .find((request) => request.method === "initialize");
      assert.deepEqual(initialize?.params?.clientCapabilities?.fs, {
        readTextFile: true,
        writeTextFile: false,
      });
      assert.equal(initialize?.params?.clientInfo?.name, "cox");
      assert.isUndefined(writeTextFile);
      if (readTextFile === undefined) {
        return yield* Effect.die("Antigravity sessions must serve client file reads");
      }
      const context = (method: string) => ({ requestId: `test-${method}`, method });

      const insidePath = path.join(workspace, "src", "inside.ts");
      yield* fileSystem.makeDirectory(path.dirname(insidePath), { recursive: true });
      yield* fileSystem.writeFileString(insidePath, "inside");
      const pasted = yield* readTextFile(
        { sessionId: "mock-session-1", path: attachment },
        context("fs/read_text_file"),
      );
      assert.equal(pasted.content, "pasted");
      yield* fileSystem.writeFileString(insidePath, "\uFEFFfirst\né中🙂\nlast");
      const sliced = yield* readTextFile(
        { sessionId: "mock-session-1", path: insidePath, line: 2, limit: 1 },
        context("fs/read_text_file"),
      );
      assert.equal(sliced.content, "é中🙂");
      yield* fileSystem.writeFileString(insidePath, "inside");
      for (const [name, bytes] of [
        ["image.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        ["data.bin", new Uint8Array([0x61, 0, 0x62])],
      ] as const) {
        const binaryPath = path.join(workspace, name);
        yield* fileSystem.writeFile(binaryPath, bytes);
        const binaryRead = yield* readTextFile(
          { sessionId: "mock-session-1", path: binaryPath },
          context("fs/read_text_file"),
        ).pipe(Effect.flip);
        assert.propertyVal(binaryRead, "code", -32602, `${name} is refused as binary`);
      }

      const outsideRead = yield* readTextFile(
        { sessionId: "mock-session-1", path: outsideFile },
        context("fs/read_text_file"),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(outsideRead));
      const linkPath = path.join(workspace, "linked-secret.txt");
      yield* fileSystem.symlink(outsideFile, linkPath);
      const linkedRead = yield* readTextFile(
        { sessionId: "mock-session-1", path: linkPath },
        context("fs/read_text_file"),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(linkedRead), "a read through an escaping symlink is denied");
      const insideLink = path.join(workspace, "inside-link.ts");
      yield* fileSystem.symlink(insidePath, insideLink);
      const viaInsideLink = yield* readTextFile(
        { sessionId: "mock-session-1", path: insideLink },
        context("fs/read_text_file"),
      );
      assert.equal(viaInsideLink.content, "inside");
      const relativeInside = yield* readTextFile(
        { sessionId: "mock-session-1", path: path.join("src", "inside.ts") },
        context("fs/read_text_file"),
      );
      assert.equal(relativeInside.content, "inside");
      const dotDotFile = path.join(workspace, "..notes.txt");
      yield* fileSystem.writeFileString(dotDotFile, "dotdot");
      const dotDotRead = yield* readTextFile(
        { sessionId: "mock-session-1", path: dotDotFile },
        context("fs/read_text_file"),
      );
      assert.equal(dotDotRead.content, "dotdot");
      const relativeEscape = yield* readTextFile(
        { sessionId: "mock-session-1", path: path.relative(workspace, outsideFile) },
        context("fs/read_text_file"),
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(relativeEscape), "a relative path escaping cwd is denied");
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 workspace changes", () => {
  it.effect("confines file requests to the workspace of the turn in progress", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const promptReceived = yield* Deferred.make<Parameters<RuntimeService["prompt"]>[0]>();
      const host = yield* ProviderHost.ProviderHost;
      const document = ChatFileAttachment.make({
        type: "file",
        id: "native-pdf",
        name: "diagram.pdf",
        mimeType: "application/pdf",
        sizeBytes: 9,
      });
      const documentPath = resolveAttachmentPath({
        attachmentsDir: host.paths.attachmentsDir,
        attachment: document,
      })!;
      yield* fileSystem.writeFileString(documentPath, "%PDF-1.7");
      let readTextFile: Parameters<RuntimeService["handleReadTextFile"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("antigravity-workspace-change-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_HANG_PROMPT_FOREVER: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              prompt: (request) =>
                Deferred.succeed(promptReceived, request).pipe(
                  Effect.andThen(runtime.prompt(request)),
                ),
              start: () =>
                runtime.start().pipe(
                  Effect.map((started) => ({
                    ...started,
                    initializeResult: {
                      ...started.initializeResult,
                      agentCapabilities: {
                        ...started.initializeResult.agentCapabilities,
                        promptCapabilities: { image: true, audio: true, embeddedContext: true },
                      },
                    },
                  })),
                ),
              handleReadTextFile: (handler) =>
                Effect.sync(() => {
                  readTextFile = handler;
                }).pipe(Effect.andThen(runtime.handleReadTextFile(handler))),
            })),
          ),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const workspaceA = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ag-a-" });
      const workspaceB = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ag-b-" });
      yield* fileSystem.writeFileString(path.join(workspaceA, "a.txt"), "from a");
      yield* fileSystem.writeFileString(path.join(workspaceB, "b.txt"), "from b");
      const policyFor = (cwd: string) =>
        ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd,
        });
      const threadId = ThreadId.make("thread-antigravity-workspace-change");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-workspace-change"),
        modelSelection,
        runtimePolicy: policyFor(workspaceA),
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: policyFor(workspaceA),
      });
      const now = yield* DateTime.now;
      yield* session
        .startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project-antigravity-workspace-change"),
            title: "Antigravity workspace change",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: workspaceB,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-antigravity-workspace-change"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-antigravity-workspace-change"),
          rootNodeId: NodeId.make("node-antigravity-workspace-change"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-antigravity-workspace-change"),
            text: "read b.txt",
            attachments: [document],
          },
          modelSelection,
          runtimePolicy: policyFor(workspaceB),
        })
        .pipe(Effect.forkScoped);
      yield* session.events.pipe(
        Stream.filter((event) => event.type === "provider_turn.updated"),
        Stream.runHead,
      );
      const sent = yield* Deferred.await(promptReceived);
      assert.deepEqual(
        sent.prompt.filter((block) => block.type === "resource_link"),
        [
          {
            type: "resource_link",
            uri: (yield* path.toFileUrl(documentPath)).href,
            name: "diagram.pdf",
            mimeType: "application/pdf",
          },
        ],
      );
      assert.include(
        JSON.stringify(sent.prompt),
        JSON.stringify(host.resolveAttachmentPath(document)!).slice(1, -1),
      );
      if (readTextFile === undefined) {
        return yield* Effect.die("Antigravity sessions must serve client file requests");
      }
      const context = { requestId: "test-read", method: "fs/read_text_file" };
      const fromB = yield* readTextFile(
        { sessionId: "mock-session-1", path: path.join(workspaceB, "b.txt") },
        context,
      );
      assert.equal(fromB.content, "from b");
      const fromA = yield* readTextFile(
        { sessionId: "mock-session-1", path: path.join(workspaceA, "a.txt") },
        context,
      ).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(fromA), "the previous workspace is no longer readable");
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("reads the folders the policy adds until they change or are removed", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let readTextFile: Parameters<RuntimeService["handleReadTextFile"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("antigravity-added-folders-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleReadTextFile: (handler) =>
                Effect.sync(() => {
                  readTextFile = handler;
                }).pipe(Effect.andThen(runtime.handleReadTextFile(handler))),
            })),
          ),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
      });
      const folderWith = Effect.fn(function* (name: string) {
        const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: `t3-ag-${name}-` });
        const file = path.join(folder, "note.txt");
        yield* fileSystem.writeFileString(file, `from ${name}`);
        return { folder, file };
      });
      const primary = yield* folderWith("primary");
      const added = yield* folderWith("added");
      const replacement = yield* folderWith("replacement");
      const linkTarget = yield* folderWith("link-target");
      const unrelated = yield* folderWith("unrelated");
      // The user added this folder by a path that is a link to it.
      const linkedFolder = path.join(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ag-links-" }),
        "linked",
      );
      yield* fileSystem.symlink(linkTarget.folder, linkedFolder);
      const escapingLink = path.join(added.folder, "escape.txt");
      yield* fileSystem.symlink(unrelated.file, escapingLink);

      const policyFor = (extraRoots: ReadonlyArray<string>) =>
        ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: primary.folder,
          ...(extraRoots.length === 0
            ? {}
            : {
                workspace: {
                  folders: extraRoots.map((folder) => ({
                    name: path.basename(folder),
                    path: folder,
                    isGitRepository: false,
                  })),
                  extraRoots,
                },
              }),
        });
      const threadId = ThreadId.make("thread-antigravity-added-folders");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const openPolicy = policyFor([added.folder, linkedFolder]);
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-added-folders"),
        modelSelection,
        runtimePolicy: openPolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: openPolicy,
      });
      const handleRead = readTextFile;
      if (handleRead === undefined) {
        return yield* Effect.die("Antigravity sessions must serve client file requests");
      }
      const read = (filePath: string) =>
        handleRead(
          { sessionId: "mock-session-1", path: filePath },
          { requestId: "test-read", method: "fs/read_text_file" },
        ).pipe(
          Effect.match({
            onFailure: (error) => error.message,
            onSuccess: (response) => response.content,
          }),
        );
      const outside = (filePath: string) => `Path '${filePath}' is outside the session workspace.`;
      const settleTurnWith = Effect.fn(function* (
        ordinal: number,
        extraRoots: ReadonlyArray<string>,
      ) {
        const terminal = yield* session.events.pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* session
          .startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              modelSelection,
              runtimePolicy: policyFor(extraRoots),
              now: yield* DateTime.now,
              ordinal,
            }),
          )
          .pipe(Effect.forkScoped);
        yield* Fiber.join(terminal);
      });

      assert.equal(yield* read(added.file), "from added");
      const viaLinkedFolder = path.join(linkedFolder, "note.txt");
      assert.equal(yield* read(viaLinkedFolder), "from link-target");
      assert.equal(yield* read(linkTarget.file), "from link-target");
      assert.equal(yield* read(escapingLink), outside(escapingLink));
      assert.equal(yield* read(unrelated.file), outside(unrelated.file));
      assert.equal(yield* read(replacement.file), outside(replacement.file));

      yield* settleTurnWith(1, [replacement.folder]);
      assert.equal(yield* read(replacement.file), "from replacement");
      assert.equal(yield* read(added.file), outside(added.file));
      assert.equal(yield* read(viaLinkedFolder), outside(viaLinkedFolder));
      assert.equal(yield* read(linkTarget.file), outside(linkTarget.file));

      yield* settleTurnWith(2, []);
      assert.equal(yield* read(replacement.file), outside(replacement.file));
      assert.equal(yield* read(primary.file), "from primary");
    }).pipe(Effect.provide(layerSession)),
  );
});

describe("AntigravityAdapterV2 silent prompts", () => {
  // regression: #44286 agy finished the reply but never answered session/prompt
  it.effect("completes a silent prompt whose session log already records the finished reply", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const profileDirectory = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "cox-antigravity-silent-",
      });
      const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fileSystem.makeDirectory(conversations, { recursive: true });
      const appendStep = (type: number, status: number, payload: string) => {
        const database = new NodeSqlite.DatabaseSync(path.join(conversations, "mock-session-1.db"));
        try {
          database.exec(
            "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)",
          );
          database
            .prepare("INSERT INTO steps (step_type, status, step_payload) VALUES (?, ?, ?)")
            .run(type, status, Buffer.from(payload));
        } finally {
          database.close();
        }
      };
      // USER_INPUT before the prompt, so the outcome check reads only this turn's steps.
      appendStep(14, 3, "Summarize the README.");
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const replied = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("antigravity-silent-reply-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        profileDirectory,
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_HANG_PROMPT_FOREVER: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdate = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              // The reply streams and the session log records it DONE; session/prompt never answers.
              prompt: (request, promptOptions) =>
                Effect.gen(function* () {
                  const fiber = yield* runtime
                    .prompt(request, promptOptions)
                    .pipe(Effect.forkChild);
                  yield* Deferred.await(promptOptions!.dispatched!);
                  yield* sessionUpdate!(
                    normalizeAntigravitySessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: "The README describes Cox." },
                      },
                    }),
                  );
                  appendStep(15, 3, "The README describes Cox.");
                  yield* Deferred.succeed(replied, undefined);
                  return yield* Fiber.join(fiber);
                }),
            })),
          ),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const threadId = ThreadId.make("thread-antigravity-silent-reply");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-silent-reply"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const terminal = yield* session.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
        Effect.forkScoped,
      );
      const now = yield* DateTime.now;
      yield* session
        .startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project-antigravity-silent-reply"),
            title: "Antigravity subagent reads",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: process.cwd(),
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-antigravity-silent-reply"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-antigravity-silent-reply"),
          rootNodeId: NodeId.make("node-antigravity-silent-reply"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-antigravity-silent-reply"),
            text: "review the codebase",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(replied);
      // Exactly the deadline: a longer jump would also fire the outcome check's own timeout.
      yield* TestClock.adjust("15 minutes");
      const ended = Option.getOrUndefined(yield* Fiber.join(terminal));
      assert.equal(
        ended?.type === "turn.terminal" && ended.status,
        "completed",
        ended?.type === "turn.terminal" ? ended.failure?.message : undefined,
      );
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 html_render pages", () => {
  it.effect("shows the page html_render published when the agent reports only a summary", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const fs = yield* FileSystem.FileSystem;
      const profileDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "cox-agy-model-" });
      const logs = path.join(
        profileDirectory,
        "antigravity-acp",
        "brain",
        "mock-session-1",
        ".system_generated",
        "logs",
      );
      yield* fs.makeDirectory(logs, { recursive: true });
      yield* fs.writeFileString(
        path.join(logs, "transcript.jsonl"),
        [
          JSON.stringify({ type: "PLANNER_RESPONSE", model: "stale-model" }),
          JSON.stringify({ type: "USER_INPUT" }),
          JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-test-high" }),
        ].join("\n"),
      );
      const instanceId = ProviderInstanceId.make("antigravity-html-render-test");
      const threadId = ThreadId.make("thread-antigravity-html-render");
      const page = (name: string) => ({
        attachmentId: `${threadId}-${name}-html`,
        title: "Revenue",
        height: 240,
      });
      // Long enough that Antigravity bounds the html the adapter sees.
      const rows = Array.from({ length: 500 }, (_, row) => `<tr><td>Row ${row}</td></tr>`);
      const report = { html: `<table>${rows.join("")}</table>`, title: "Revenue", height: 240 };
      const failed = { ...report, html: "<p>Revenue</p>" };
      const errored = { ...report, html: "<p>Revenue error</p>" };
      const editError = "target content not found in the file";
      const adapter = yield* makeAntigravityAdapterV2({
        profileDirectory,
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdate = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              // agy_acp_server 1.3/1.4 without a permission prompt: the call is
              // titled "Running <tool>" and completes with the step's summary
              // in place of the MCP result.
              prompt: () =>
                Effect.gen(function* () {
                  const send = (update: EffectAcpSchema.SessionUpdate) =>
                    sessionUpdate === undefined
                      ? Effect.die("the adapter must handle session updates")
                      : sessionUpdate(
                          normalizeAntigravitySessionUpdate({
                            sessionId: "mock-session-1",
                            update,
                          }),
                        );
                  for (const hasContent of [true, false]) {
                    const toolCallId = hasContent ? "failed-edit-content" : "failed-edit";
                    yield* send({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      kind: "edit",
                      title: "File example.py",
                      status: "in_progress",
                      locations: [{ path: "/project/example.py" }],
                      rawInput: { Path: "/project/example.py", Target: "old", Replacement: "new" },
                    });
                    yield* send({
                      sessionUpdate: "tool_call_update",
                      toolCallId,
                      status: "failed",
                      rawOutput: editError,
                      ...(hasContent
                        ? {
                            content: [
                              { type: "content", content: { type: "text", text: editError } },
                            ],
                          }
                        : {}),
                    });
                  }
                  const calls = [
                    ["published", report],
                    ["unpublished", { ...report, html: "<p>Costs</p>" }],
                    ["failed", failed],
                    ["error", errored],
                  ] as const;
                  for (const [toolCallId, rawInput] of calls) {
                    yield* send({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: "Running html_render",
                      kind: "other",
                      status: "in_progress",
                      rawInput,
                    });
                  }
                  yield* mcpSessions.recordHtmlRender(threadId, report, page("report"));
                  yield* mcpSessions.recordHtmlRender(threadId, failed, page("failed"));
                  yield* mcpSessions.recordHtmlRender(threadId, errored, page("error"));
                  for (const [toolCallId, status] of [
                    ["unpublished", "completed"],
                    ["failed", "failed"],
                    ["published", "completed"],
                    ["published", "completed"],
                  ] as const) {
                    yield* send({
                      sessionUpdate: "tool_call_update",
                      toolCallId,
                      status,
                      rawOutput: `Summary of ${toolCallId}`,
                    });
                  }
                  yield* send({
                    sessionUpdate: "tool_call_update",
                    toolCallId: "error",
                    status: "completed",
                    rawOutput: { result: { isError: true, content: [] } },
                  });
                  for (const [name, rawInput] of [
                    ["failed", failed],
                    ["error", errored],
                  ] as const) {
                    const toolCallId = `${name}-retry`;
                    yield* send({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: "Running html_render",
                      kind: "other",
                      status: "in_progress",
                      rawInput,
                    });
                    yield* mcpSessions.recordHtmlRender(threadId, rawInput, page(toolCallId));
                    yield* send({
                      sessionUpdate: "tool_call_update",
                      toolCallId: name,
                      status: name === "failed" ? "failed" : "completed",
                      rawOutput:
                        name === "failed"
                          ? "Summary of failed"
                          : { result: { isError: true, content: [] } },
                    });
                    yield* send({
                      sessionUpdate: "tool_call_update",
                      toolCallId,
                      status: "completed",
                      rawOutput: `Summary of ${toolCallId}`,
                    });
                  }
                  yield* mcpSessions.recordHtmlRender(threadId, report, page("replacement"));
                  yield* send({
                    sessionUpdate: "tool_call_update",
                    toolCallId: "published",
                    status: "completed",
                    rawOutput: { htmlRender: page("replacement") },
                  });
                  yield* send({
                    sessionUpdate: "tool_call_update",
                    toolCallId: "published",
                    status: "completed",
                    rawOutput: "Summary of published",
                  });
                  return { stopReason: "end_turn" as const };
                }),
            })),
          ),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-html-render"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-antigravity-html-render"),
          title: "Antigravity html_render",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make("run-antigravity-html-render"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt-antigravity-html-render"),
        rootNodeId: NodeId.make("node-antigravity-html-render"),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-antigravity-html-render"),
          text: "chart the revenue",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      const events = Array.from(
        yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      for (const nativeId of ["failed-edit-content", "failed-edit"]) {
        const event = events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId,
        );
        if (event?.type !== "turn_item.updated") throw new Error("Missing failed edit event");
        const item = event.turnItem;
        assert.equal(item.type, "file_change");
        assert.equal(item.status, "failed");
        assert.equal(item.type === "file_change" ? item.diffStr : undefined, editError);
      }
      const completed = events.findLast(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert.deepEqual(
        completed?.type === "provider_turn.updated"
          ? completed.providerTurn.turnTokenUsage?.models
          : undefined,
        ["gemini-test-high"],
      );
      const tool = (nativeId: string) => {
        const event = events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId,
        );
        if (event?.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool") {
          return undefined;
        }
        const item = event.turnItem;
        return {
          status: item.status,
          toolName: item.toolName,
          page: htmlRenderFromToolItem(item),
          output: item.output,
        };
      };

      assert.deepEqual(tool("published"), {
        status: "completed",
        toolName: "cox.html_render",
        page: page("replacement"),
        output: { htmlRender: page("replacement") },
      });
      assert.deepEqual(tool("unpublished"), {
        status: "completed",
        toolName: "cox.html_render",
        page: undefined,
        output: "Summary of unpublished",
      });
      assert.deepEqual(tool("failed"), {
        status: "failed",
        toolName: "cox.html_render",
        page: undefined,
        output: "Summary of failed",
      });
      assert.deepEqual(tool("error"), {
        status: "completed",
        toolName: "cox.html_render",
        page: undefined,
        output: [],
      });
      assert.deepEqual(
        events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.nativeItemRef?.nativeId === "published" &&
          event.turnItem.status === "completed"
            ? [htmlRenderFromToolItem(event.turnItem)]
            : [],
        ),
        [page("report"), page("report"), page("replacement"), page("replacement")],
      );
      for (const name of ["failed-retry", "error-retry"]) {
        assert.deepEqual(tool(name), {
          status: "completed",
          toolName: "cox.html_render",
          page: page(name),
          output: { htmlRender: page(name) },
        });
      }
      assert.strictEqual(yield* mcpSessions.takeHtmlRender(threadId, report), undefined);
      assert.strictEqual(yield* mcpSessions.takeHtmlRender(threadId, failed), undefined);
      assert.strictEqual(yield* mcpSessions.takeHtmlRender(threadId, errored), undefined);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("recovers dropped screenshot outputs within the turn's image budget", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("antigravity-screenshot-recovery-test");
      const threadId = ThreadId.make("thread-antigravity-screenshot-recovery");
      const largeShot = "A".repeat(12 * 1024 * 1024);
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdate = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              // The agent offloads a screenshot and completes the call with no result.
              prompt: () =>
                Effect.gen(function* () {
                  const send = (update: EffectAcpSchema.SessionUpdate) =>
                    sessionUpdate === undefined
                      ? Effect.die("the adapter must handle session updates")
                      : sessionUpdate(
                          normalizeAntigravitySessionUpdate({
                            sessionId: "mock-session-1",
                            update,
                          }),
                        );
                  const startTool = (toolCallId: string, rawInput: Record<string, unknown>) =>
                    send({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: "Running preview_snapshot",
                      kind: "other",
                      status: "in_progress",
                      rawInput,
                    });
                  const completeTool = (toolCallId: string) =>
                    send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
                  yield* startTool("snapshot", { includeImage: true });
                  yield* mcpSessions.recordToolResult(
                    threadId,
                    "preview_snapshot",
                    { includeImage: true },
                    { content: [{ type: "image", mimeType: "image/png", data: "AAAA" }] },
                  );
                  yield* completeTool("snapshot");
                  // Recovered screenshots stay with the turn, so their bytes are bounded.
                  for (const tabId of ["tab-1", "tab-2", "tab-3"]) {
                    yield* startTool(`large-${tabId}`, { tabId });
                    yield* mcpSessions.recordToolResult(
                      threadId,
                      "preview_snapshot",
                      { tabId },
                      { content: [{ type: "image", mimeType: "image/png", data: largeShot }] },
                    );
                    yield* completeTool(`large-${tabId}`);
                  }
                  return { stopReason: "end_turn" as const };
                }),
            })),
          ),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-screenshots"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-antigravity-screenshots"),
          title: "Antigravity screenshots",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make("run-antigravity-screenshots"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt-antigravity-screenshots"),
        rootNodeId: NodeId.make("node-antigravity-screenshots"),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-antigravity-screenshots"),
          text: "screenshot the page",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      const events = Array.from(
        yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      const tool = (nativeId: string) => {
        const event = events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId,
        );
        return event?.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? event.turnItem
          : undefined;
      };

      assert.equal(tool("snapshot")?.toolName, "cox.preview_snapshot");
      assert.deepEqual(toolOutputImages(tool("snapshot")?.output), [
        { mimeType: "image/png", data: "AAAA" },
      ]);
      assert.isTrue(yield* mcpSessions.areToolResultImagesRecovered(instanceId));
      assert.deepEqual(
        ["tab-1", "tab-2", "tab-3"].map((tabId) =>
          toolOutputImages(tool(`large-${tabId}`)?.output).map((image) => image.data?.length),
        ),
        [[largeShot.length], [largeShot.length], [undefined]],
      );
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect(
    "does not promote short pre-reasoning narration to final_answer before a much longer reply",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const path = yield* Path.Path;
        const crypto = yield* SecureRandom.SecureRandom;
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const narration = "I'm checking the updated render metrics before wrapping up.";
        const instanceId = ProviderInstanceId.make("antigravity-narration-phase-test");
        const threadId = ThreadId.make("thread-antigravity-narration-phase");
        const adapter = yield* makeAntigravityAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          makeRuntime: (input) =>
            makeAntigravityAcpRuntime({
              ...input,
              childProcessSpawner,
              spawn: {
                command: process.execPath,
                args: [mockAgentPath],
                cwd: input.cwd,
                env: { T3_ACP_ANTIGRAVITY: "1" },
              },
            }).pipe(
              Effect.provideService(SecureRandom.SecureRandom, crypto),
              Effect.map((runtime): RuntimeService => ({
                ...runtime,
                handleSessionUpdate: (handler) => {
                  sessionUpdate = handler;
                  return runtime.handleSessionUpdate(handler);
                },
                prompt: () =>
                  Effect.gen(function* () {
                    if (sessionUpdate === undefined) {
                      return yield* Effect.die("session update handler not registered");
                    }
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: narration },
                      },
                    });
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_thought_chunk",
                        content: { type: "text", text: "Preparing the full summary." },
                      },
                    });
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: {
                          type: "text",
                          text: "Audited every virtualized surface across the web app and replaced DOM-unmounting lists with plain flow layout. All browser tests and visual checks are now passing.",
                        },
                      },
                    });
                    return { stopReason: "end_turn" };
                  }),
              })),
            ),
          withProcess: (_stop, task) => task,
          defaultModel: Effect.undefined,
        });
        const modelSelection = { instanceId, model: "gemini-test-low" };
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-narration"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* session.startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project-antigravity-narration"),
            title: "Antigravity narration",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: runtimePolicy.runtimeMode,
            interactionMode: runtimePolicy.interactionMode,
            branch: null,
            worktreePath: process.cwd(),
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-antigravity-narration"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-antigravity-narration"),
          rootNodeId: NodeId.make("node-antigravity-narration"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-antigravity-narration"),
            text: "summarize metrics",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const run = Array.from(
          yield* session.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          ),
        );
        const replies = new Map<string, { readonly text: string; readonly phase: unknown }>();
        for (const event of run) {
          if (event.type !== "turn_item.updated" || event.turnItem.type !== "assistant_message") {
            continue;
          }
          replies.set(event.turnItem.id, {
            text: event.turnItem.text,
            phase: event.turnItem.phase,
          });
        }
        const [first] = [...replies.values()];
        assert.equal(replies.size, 2);
        assert.equal(first?.text, narration);
        assert.equal(first?.phase, undefined);
      }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 subagent reads", () => {
  it.effect("completes a read T3 served when the agent later fails it with a step error", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-antigravity-reads-",
      });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-antigravity-reads-outside-",
      });
      const served = path.join(workspace, "served.ts");
      yield* fileSystem.writeFileString(served, "export {};");
      const denied = path.join(outside, "secret.txt");
      yield* fileSystem.writeFileString(denied, "secret");
      const unseen = path.join(workspace, "unseen.ts");
      const retried = path.join(workspace, "retried.ts");
      const stepError = 'Model produced invalid output. ("model output error")';
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      let readTextFile: Parameters<RuntimeService["handleReadTextFile"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("antigravity-subagent-reads-test");
      const threadId = ThreadId.make("thread-antigravity-subagent-reads");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdate = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              handleReadTextFile: (handler) =>
                Effect.sync(() => {
                  readTextFile = handler;
                }).pipe(Effect.andThen(runtime.handleReadTextFile(handler))),
              // agy_acp_server announces a subagent's client_view_file on the parent session,
              // never completes it, then fails every open call with the next step error.
              prompt: () =>
                Effect.gen(function* () {
                  if (sessionUpdate === undefined || readTextFile === undefined) {
                    return yield* Effect.die("the adapter must handle updates and reads");
                  }
                  const send = sessionUpdate;
                  const handleRead = readTextFile;
                  const update = (update: EffectAcpSchema.SessionUpdate) =>
                    send(
                      normalizeAntigravitySessionUpdate({ sessionId: "mock-session-1", update }),
                    );
                  // The agent's own view_file never reaches T3, so it must not take a served read.
                  const reads = [
                    ["call_native", served, "Running view_file"],
                    ["call_served", served, "Running client_view_file"],
                    ["call_missing", retried, "Running client_view_file"],
                    ["call_retried", retried, "Running client_view_file"],
                    ["call_denied", denied, "Running client_view_file"],
                    ["call_unseen", unseen, "Running client_view_file"],
                  ] as const;
                  for (const [toolCallId, target, title] of reads) {
                    yield* update({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title,
                      kind: "read",
                      status: "in_progress",
                      rawInput: { absolute_path: target },
                      locations: [{ path: target }],
                    });
                  }
                  const serve = (target: string) =>
                    handleRead(
                      { sessionId: "subagent-conversation", path: target },
                      { requestId: `read-${target}`, method: "fs/read_text_file" },
                    ).pipe(Effect.exit);
                  yield* serve(served);
                  yield* serve(retried);
                  yield* fileSystem.writeFileString(retried, "export {};").pipe(Effect.orDie);
                  yield* serve(retried);
                  yield* serve(denied);
                  for (const [toolCallId] of reads) {
                    yield* update({
                      sessionUpdate: "tool_call_update",
                      toolCallId,
                      status: "failed",
                      rawOutput: stepError,
                    });
                  }
                  return { stopReason: "end_turn" as const };
                }),
            })),
          ),
        withProcess: (_stop, task) => task,
        // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
        defaultModel: Effect.succeed(undefined),
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-subagent-reads"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-antigravity-subagent-reads"),
          title: "Antigravity subagent reads",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: workspace,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make("run-antigravity-subagent-reads"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt-antigravity-subagent-reads"),
        rootNodeId: NodeId.make("node-antigravity-subagent-reads"),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-antigravity-subagent-reads"),
          text: "review the codebase",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      const events = Array.from(
        yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );
      const read = (nativeId: string) => {
        const event = events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId,
        );
        return event?.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? { status: event.turnItem.status, output: event.turnItem.output }
          : undefined;
      };

      const firstEvent = (nativeId: string, status: string) =>
        events.findIndex(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId &&
            event.turnItem.status === status,
        );
      // T3 completes a served read itself instead of leaving it running until the flush.
      assert.isAbove(firstEvent("call_served", "completed"), -1);
      assert.isBelow(firstEvent("call_served", "completed"), firstEvent("call_native", "failed"));
      const failed = { status: "failed" as const, output: stepError };
      assert.deepEqual(read("call_served"), { status: "completed", output: undefined });
      assert.deepEqual(read("call_retried"), { status: "completed", output: undefined });
      assert.deepEqual(read("call_native"), failed);
      assert.deepEqual(read("call_missing"), failed);
      assert.deepEqual(read("call_denied"), failed);
      assert.deepEqual(read("call_unseen"), failed);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect(
    "projects Antigravity child thinking, typed tools, and replies on the child timeline",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const crypto = yield* SecureRandom.SecureRandom;
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const workspace = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-antigravity-reads-",
        });
        const profileDirectory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "cox-antigravity-transcript-",
        });
        const childId = "a357bf2720914589dd1ec49f7a816115";
        const transcriptDirectory = path.join(
          profileDirectory,
          "antigravity-acp",
          "brain",
          childId,
          ".system_generated",
          "logs",
        );
        yield* fileSystem.makeDirectory(transcriptDirectory, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(transcriptDirectory, "transcript.jsonl"),
          [
            { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", content: "Read README.md" },
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              thinking: "Checking the README",
              tool_calls: [{ name: "read_file", args: { Path: '"/project/README.md"' } }],
            },
            { step_index: 2, type: "GENERIC", status: "DONE", content: "Found the marker" },
            {
              step_index: 3,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              content: "The marker is present.",
              model: "gemini-4-neon-high",
            },
          ]
            .map((line) => JSON.stringify(line))
            .join("\n") + "\n",
        );
        const rootRecords = path.join(
          profileDirectory,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
        );
        for (const directory of ["subagents", "messages"])
          yield* fileSystem.makeDirectory(path.join(rootRecords, directory), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(rootRecords, "subagents", childId + ".json"),
          "{}",
        );
        const rootLogs = path.join(rootRecords, "logs");
        yield* fileSystem.makeDirectory(rootLogs);
        yield* fileSystem.writeFileString(
          path.join(rootLogs, "transcript.jsonl"),
          '{"step_index":0,"type":"USER_INPUT"}\n{"step_index":1,"type":"PLANNER_RESPONSE","model":"gemini-test-high"}\n',
        );
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const instanceId = ProviderInstanceId.make("antigravity-subagent-reads-test");
        const threadId = ThreadId.make("thread-antigravity-subagent-reads");
        const adapter = yield* makeAntigravityAdapterV2({
          instanceId,
          profileDirectory,
          selfInvocation: yield* resolveSelfInvocation(),
          makeRuntime: (input) =>
            makeAntigravityAcpRuntime({
              ...input,
              childProcessSpawner,
              spawn: {
                command: process.execPath,
                args: [mockAgentPath],
                cwd: input.cwd,
                env: { T3_ACP_ANTIGRAVITY: "1" },
              },
            }).pipe(
              Effect.provideService(SecureRandom.SecureRandom, crypto),
              Effect.map((runtime): RuntimeService => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdate = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () =>
                  Effect.gen(function* () {
                    if (sessionUpdate === undefined)
                      return yield* Effect.die("missing ACP session update handler");
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "tool_call",
                        toolCallId: "call_spawn",
                        title: "Running swarm",
                        kind: "other",
                        status: "completed",
                        rawInput: { action: "add", name: "reader", brief: "Read README.md" },
                        rawOutput: { conversation_id: childId },
                      },
                    });
                    yield* fileSystem
                      .writeFileString(
                        path.join(rootRecords, "messages", "report.json"),
                        '{"sender":"' + childId + '"}',
                      )
                      .pipe(Effect.orDie);
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: { sessionUpdate: "usage_update", used: 12, size: 100 },
                    });
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: "The child has reported." },
                      },
                    });
                    return { stopReason: "end_turn" as const };
                  }),
              })),
            ),
          withProcess: (_stop, task) => task,
          // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
          defaultModel: Effect.succeed(undefined),
          models: Effect.succeed([
            {
              slug: "gemini-4-neon",
              name: "Gemini 4 Neon",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thought_level",
                    label: "Thinking",
                    type: "select",
                    role: "reasoning",
                    options: [{ id: "high", label: "High" }],
                  },
                ],
              },
            },
          ]),
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: workspace,
        });
        const modelSelection = { instanceId, model: "gemini-test-low" } as const;
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-subagent-reads"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* session.startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project-antigravity-subagent-reads"),
            title: "Antigravity subagent reads",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: workspace,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-antigravity-subagent-reads"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-antigravity-subagent-reads"),
          rootNodeId: NodeId.make("node-antigravity-subagent-reads"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-antigravity-subagent-reads"),
            text: "review the codebase",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const events = Array.from(
          yield* session.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          ),
        );
        const completed = events.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        assert.equal(
          completed?.type === "provider_turn.updated" && completed.providerTurn.model,
          "gemini-test-high",
        );
        const childSubagent = events.find(
          (event) =>
            event.type === "subagent.updated" && event.subagent.modelSelection !== undefined,
        );
        assert.deepEqual(
          childSubagent?.type === "subagent.updated" && childSubagent.subagent.modelSelection,
          {
            instanceId,
            model: "gemini-4-neon",
            options: [{ id: "thought_level", value: "high" }],
          },
        );
        const idle = events.findIndex(
          (event) => event.type === "subagent.updated" && event.subagent.status === "idle",
        );
        const reply = events.findIndex(
          (event) =>
            event.type === "message.updated" &&
            event.message.text.includes("The child has reported."),
        );
        assert.isAtLeast(idle, 0);
        assert.isAbove(reply, idle);
        const child = events.find((event) => event.type === "app_thread.created");
        assert.isDefined(child);
        if (child === undefined) return;
        const items = events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.threadId === child.appThread.id
            ? [event.turnItem]
            : [],
        );
        assert.includeMembers(
          items.map((item) => item.type),
          ["reasoning", "dynamic_tool", "assistant_message"],
        );
        assert.isTrue(
          items.some(
            (item) => item.type === "assistant_message" && item.text === "The marker is present.",
          ),
        );
      }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

// regression: #39917 a runtime that replaced a dead agent loaded the session, lost the model list,
// and every later send failed on the rejected model.
describe("AntigravityAdapterV2 runtime restart", () => {
  const threadAfterAgentExit = (env: Record<string, string>) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const activations: Array<"load" | "resume"> = [];
      let terminate: Parameters<AntigravityAdapterV2Options["makeRuntime"]>[0]["onTermination"];
      const instanceId = ProviderInstanceId.make("antigravity-restart-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) => {
          terminate = input.onTermination;
          return makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1", ...env },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              loadSession: (sessionId, options) =>
                Effect.sync(() => void activations.push("load")).pipe(
                  Effect.andThen(runtime.loadSession(sessionId, options)),
                ),
              resumeSession: (sessionId, options) =>
                Effect.sync(() => void activations.push("resume")).pipe(
                  Effect.andThen(runtime.resumeSession(sessionId, options)),
                ),
            })),
          );
        },
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
      });
      const threadId = ThreadId.make("thread-antigravity-restart");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-restart"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* session.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const send = (ordinal: number) =>
        Effect.gen(function* () {
          yield* session.startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              modelSelection,
              now: yield* DateTime.now,
              ordinal,
            }),
          );
          const terminal = yield* Stream.fromQueue(events).pipe(
            Stream.filter((event) => event.type === "turn.terminal"),
            Stream.runHead,
          );
          return Option.map(terminal, (event) => event.status);
        });
      assert.deepEqual(yield* send(1), Option.some("completed"));
      yield* terminate!(
        new EffectAcpErrors.AcpTransportError({ detail: "agent exited", cause: "exit" }),
      );
      return { send, activations };
    });

  it.effect("resumes the session when loading it would drop the model list", () =>
    Effect.gen(function* () {
      const thread = yield* threadAfterAgentExit({ T3_ACP_LOAD_OMITS_CONFIG_OPTIONS: "1" });
      assert.deepEqual(yield* thread.send(2), Option.some("completed"));
      assert.deepEqual(thread.activations, ["resume"]);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("activates the session again on the send after its model was rejected", () =>
    Effect.gen(function* () {
      const thread = yield* threadAfterAgentExit({
        T3_ACP_RESUMES_OMITTING_CONFIG_OPTIONS: "1",
        T3_ACP_REJECT_UNLISTED_MODEL: "1",
      });
      const rejected = yield* Effect.flip(thread.send(2));
      assert.instanceOf(rejected, ProviderAdapter.ProviderAdapterTurnStartError);
      assert.deepEqual(yield* thread.send(3), Option.some("completed"));
      assert.deepEqual(thread.activations, ["resume", "resume"]);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 session system prompt", () => {
  it.effect.each(["1.5.1"])(
    "carries PR linking once per turn on %s, which does not advertise a system prompt append",
    (agentVersion) =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const crypto = yield* SecureRandom.SecureRandom;
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const workspace = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-antigravity-reads-",
        });
        const profileDirectory = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "cox-antigravity-transcript-",
        });
        const childId = "a357bf2720914589dd1ec49f7a816115";
        const transcriptDirectory = path.join(
          profileDirectory,
          "antigravity-acp",
          "brain",
          childId,
          ".system_generated",
          "logs",
        );
        yield* fileSystem.makeDirectory(transcriptDirectory, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(transcriptDirectory, "transcript.jsonl"),
          [
            { step_index: 0, type: "SYSTEM_MESSAGE", status: "DONE", content: "Read README.md" },
            {
              step_index: 1,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              thinking: "Checking the README",
              tool_calls: [{ name: "read_file", args: { Path: '"/project/README.md"' } }],
            },
            { step_index: 2, type: "GENERIC", status: "DONE", content: "Found the marker" },
            {
              step_index: 3,
              type: "PLANNER_RESPONSE",
              status: "DONE",
              content: "The marker is present.",
              model: "gemini-4-neon-high",
            },
          ]
            .map((line) => JSON.stringify(line))
            .join("\n") + "\n",
        );
        const rootRecords = path.join(
          profileDirectory,
          "antigravity-acp",
          "brain",
          "mock-session-1",
          ".system_generated",
        );
        for (const directory of ["subagents", "messages"])
          yield* fileSystem.makeDirectory(path.join(rootRecords, directory), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(rootRecords, "subagents", childId + ".json"),
          "{}",
        );
        const rootLogs = path.join(rootRecords, "logs");
        yield* fileSystem.makeDirectory(rootLogs);
        yield* fileSystem.writeFileString(
          path.join(rootLogs, "transcript.jsonl"),
          '{"step_index":0,"type":"USER_INPUT"}\n{"step_index":1,"type":"PLANNER_RESPONSE","model":"gemini-test-high"}\n',
        );
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const instanceId = ProviderInstanceId.make("antigravity-subagent-reads-test");
        const threadId = ThreadId.make("thread-antigravity-subagent-reads");
        const adapter = yield* makeAntigravityAdapterV2({
          instanceId,
          profileDirectory,
          selfInvocation: yield* resolveSelfInvocation(),
          makeRuntime: (input) =>
            makeAntigravityAcpRuntime({
              ...input,
              childProcessSpawner,
              spawn: {
                command: process.execPath,
                args: [mockAgentPath],
                cwd: input.cwd,
                env: { T3_ACP_ANTIGRAVITY: "1" },
              },
            }).pipe(
              Effect.provideService(SecureRandom.SecureRandom, crypto),
              Effect.map((runtime): RuntimeService => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdate = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                prompt: () =>
                  Effect.gen(function* () {
                    if (sessionUpdate === undefined)
                      return yield* Effect.die("missing ACP session update handler");
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "tool_call",
                        toolCallId: "call_spawn",
                        title: "Running swarm",
                        kind: "other",
                        status: "completed",
                        rawInput: { action: "add", name: "reader", brief: "Read README.md" },
                        rawOutput: { conversation_id: childId },
                      },
                    });
                    yield* fileSystem
                      .writeFileString(
                        path.join(rootRecords, "messages", "report.json"),
                        '{"sender":"' + childId + '"}',
                      )
                      .pipe(Effect.orDie);
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: { sessionUpdate: "usage_update", used: 12, size: 100 },
                    });
                    yield* sessionUpdate({
                      sessionId: "mock-session-1",
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: "The child has reported." },
                      },
                    });
                    return { stopReason: "end_turn" as const };
                  }),
              })),
            ),
          withProcess: (_stop, task) => task,
          // @effect-diagnostics-next-line effectSucceedWithVoid:off - This optional result requires undefined, not the wider void type.
          defaultModel: Effect.succeed(undefined),
          models: Effect.succeed([
            {
              slug: "gemini-4-neon",
              name: "Gemini 4 Neon",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thought_level",
                    label: "Thinking",
                    type: "select",
                    role: "reasoning",
                    options: [{ id: "high", label: "High" }],
                  },
                ],
              },
            },
          ]),
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: workspace,
        });
        const modelSelection = { instanceId, model: "gemini-test-low" } as const;
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-subagent-reads"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* session.startTurn({
          appThread: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project-antigravity-subagent-reads"),
            title: "Antigravity subagent reads",
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: workspace,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-antigravity-subagent-reads"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-antigravity-subagent-reads"),
          rootNodeId: NodeId.make("node-antigravity-subagent-reads"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-antigravity-subagent-reads"),
            text: "review the codebase",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const events = Array.from(
          yield* session.events.pipe(
            Stream.takeUntil((event) => event.type === "turn.terminal"),
            Stream.runCollect,
          ),
        );
        const completed = events.findLast(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        assert.equal(
          completed?.type === "provider_turn.updated" && completed.providerTurn.model,
          "gemini-test-high",
        );
        const childSubagent = events.find(
          (event) =>
            event.type === "subagent.updated" && event.subagent.modelSelection !== undefined,
        );
        assert.deepEqual(
          childSubagent?.type === "subagent.updated" && childSubagent.subagent.modelSelection,
          {
            instanceId,
            model: "gemini-4-neon",
            options: [{ id: "thought_level", value: "high" }],
          },
        );
        const idle = events.findIndex(
          (event) => event.type === "subagent.updated" && event.subagent.status === "idle",
        );
        const reply = events.findIndex(
          (event) =>
            event.type === "message.updated" &&
            event.message.text.includes("The child has reported."),
        );
        assert.isAtLeast(idle, 0);
        assert.isAbove(reply, idle);
        const child = events.find((event) => event.type === "app_thread.created");
        assert.isDefined(child);
        if (child === undefined) return;
        const items = events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.threadId === child.appThread.id
            ? [event.turnItem]
            : [],
        );
        assert.includeMembers(
          items.map((item) => item.type),
          ["reasoning", "dynamic_tool", "assistant_message"],
        );
        assert.isTrue(
          items.some(
            (item) => item.type === "assistant_message" && item.text === "The marker is present.",
          ),
        );
      }).pipe(Effect.provide(layerSession), Effect.scoped),
  );
});

describe("AntigravityAdapterV2 update_steps checklist", () => {
  it.effect("shows agy's update_steps calls as the thread's task list, not tool rows", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
      const instanceId = ProviderInstanceId.make("antigravity-update-steps-test");
      const threadId = ThreadId.make("thread-antigravity-update-steps");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              handleSessionUpdate: (handler) =>
                Effect.sync(() => {
                  sessionUpdate = handler;
                }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
              // agy 1.5.15/1.5.16 report the checklist only as tool calls, never as ACP `plan`.
              prompt: () =>
                Effect.gen(function* () {
                  const send = (update: EffectAcpSchema.SessionUpdate) =>
                    sessionUpdate === undefined
                      ? Effect.die("the adapter must handle session updates")
                      : sessionUpdate(
                          normalizeAntigravitySessionUpdate({
                            sessionId: "mock-session-1",
                            update,
                          }),
                        );
                  const calls = [
                    [
                      { title: "Create a.txt", status: "in_progress" },
                      { title: "Create b.txt", status: "pending" },
                    ],
                    [
                      { title: "Create a.txt", status: "done" },
                      { title: "Create b.txt", status: "in_progress" },
                    ],
                  ];
                  for (const [index, steps] of calls.entries()) {
                    const toolCallId = `update-steps-${index + 1}`;
                    yield* send({
                      sessionUpdate: "tool_call",
                      toolCallId,
                      title: "Run update_steps",
                      kind: "other",
                      status: "in_progress",
                      rawInput: { steps },
                    });
                    yield* send({
                      sessionUpdate: "tool_call_update",
                      toolCallId,
                      status: "completed",
                    });
                  }
                  return { stopReason: "end_turn" as const };
                }),
            })),
          ),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
      });
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-update-steps"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-antigravity-update-steps"),
          title: "Antigravity update_steps",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make("run-antigravity-update-steps"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make("attempt-antigravity-update-steps"),
        rootNodeId: NodeId.make("node-antigravity-update-steps"),
        providerThread,
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("message-antigravity-update-steps"),
          text: "create a.txt and b.txt",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });
      const events = Array.from(
        yield* session.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
        ),
      );

      const toolRows = events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
          ? [event.turnItem.toolName]
          : [],
      );
      assert.deepEqual(toolRows, []);
      const plans = events.flatMap((event) =>
        event.type === "plan.updated" && event.plan.kind === "todo_list"
          ? [event.plan.steps.map((step) => [step.text, step.status])]
          : [],
      );
      assert.deepEqual(plans.at(-1), [
        ["Create a.txt", "completed"],
        ["Create b.txt", "running"],
      ]);
    }).pipe(Effect.provide(layerSession)),
  );
});

describe("AntigravityAdapterV2 command exits", () => {
  it("normalizes a completed run_command with a nonzero exit code as failed", () => {
    const flavor = makeAntigravityAcpAdapterFlavor({
      instanceId: ProviderInstanceId.make("antigravity-command-exit-test"),
      random: undefined as never,
      fileSystem: undefined as never,
      path: undefined as never,
      host: undefined as never,
      selfInvocation: undefined as never,
      makeRuntime: () => Effect.die("unused"),
      withProcess: (_stop, task) => task,
      defaultModel: Effect.undefined,
    });
    const normalized = flavor.normalizeToolCall!({
      toolCallId: "call_nonzero_cmd",
      kind: "execute",
      title: "Running vp test",
      status: "completed",
      data: {
        rawInput: { CommandLine: "vp test" },
        rawOutput: { output: "1 test failed", exit_code: 1 },
      },
    });
    assert.equal(normalized.status, "failed");
    assert.equal((normalized.data.item as { readonly exitCode?: number } | undefined)?.exitCode, 1);
  });
});

describe("AntigravityAdapterV2 mid-turn restart recovery", () => {
  const writePlannerStep = (
    databasePath: string,
    index: number,
    options?: { readonly status?: number; readonly withToolCall?: boolean },
  ) => {
    const varint = (value: number) => {
      const bytes: number[] = [];
      let remaining = value;
      do {
        let byte = remaining & 0x7f;
        remaining >>>= 7;
        if (remaining > 0) byte |= 0x80;
        bytes.push(byte);
      } while (remaining > 0);
      return Buffer.from(bytes);
    };
    const protoField = (field: number, body: Uint8Array) =>
      Buffer.concat([varint((field << 3) | 2), varint(body.length), body]);
    const body =
      options?.withToolCall === true
        ? Buffer.concat([
            protoField(1, Buffer.from("Running tool.")),
            protoField(7, protoField(1, Buffer.from("call_1"))),
          ])
        : protoField(1, Buffer.from("Recovered reply."));
    const database = new NodeSqlite.DatabaseSync(databasePath);
    try {
      database.exec(
        "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)",
      );
      database
        .prepare("INSERT INTO steps VALUES (?, ?, ?, ?, ?)")
        .run(index, 15, options?.status ?? 3, 0, protoField(20, body));
    } finally {
      database.close();
    }
  };

  // regression: #47620 an off-by-one agy process emits usage_update and writes PLANNER_RESPONSE
  // DONE without settling session/prompt; verify shortly after usage_update and recycle the process.
  it.effect(
    "completes a silent prompt after usage_update once the native log finishes and recycles the runtime",
    () =>
      Effect.gen(function* () {
        const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const crypto = yield* SecureRandom.SecureRandom;
        const mockAgentPath = yield* path.fromFileUrl(
          new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
        );
        const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-silent-" });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const sessionId = "mock-session-1";
        const databasePath = path.join(conversations, `${sessionId}.db`);
        type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
        let runtimeCount = 0;
        let pendingReply = true;
        const resumedSessions: Array<string> = [];
        let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
        const usageSent = yield* Deferred.make<void>();
        const pendingReplyHeld = yield* Deferred.make<void>();
        const replyVerified = yield* Deferred.make<void>();
        const instanceId = ProviderInstanceId.make("antigravity-silent-verify-test");
        const selfInvocation = yield* resolveSelfInvocation();
        const baseFlavor = makeAntigravityAcpAdapterFlavor({
          instanceId,
          selfInvocation,
          profileDirectory: profile,
          random: crypto,
          fileSystem,
          path,
          host: yield* ProviderHost.ProviderHost,
          withProcess: (_stop, task) => task,
          defaultModel: Effect.undefined,
          makeRuntime: (input) => {
            const runtimeOrdinal = ++runtimeCount;
            return makeAntigravityAcpRuntime({
              ...input,
              childProcessSpawner,
              spawn: {
                command: process.execPath,
                args: [mockAgentPath],
                cwd: input.cwd,
                env: { T3_ACP_ANTIGRAVITY: "1" },
              },
            }).pipe(
              Effect.provideService(SecureRandom.SecureRandom, crypto),
              Effect.map((runtime): RuntimeService => ({
                ...runtime,
                handleSessionUpdate: (handler) =>
                  Effect.sync(() => {
                    sessionUpdate = handler;
                  }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
                resumeSession: (targetSessionId, activationOptions) =>
                  Effect.sync(() => void resumedSessions.push(targetSessionId)).pipe(
                    Effect.andThen(runtime.resumeSession(targetSessionId, activationOptions)),
                  ),
                prompt: (payload, promptOptions) => {
                  if (runtimeOrdinal > 1) return runtime.prompt(payload, promptOptions);
                  return Effect.gen(function* () {
                    if (promptOptions?.dispatched) {
                      yield* Deferred.succeed(promptOptions.dispatched, undefined);
                    }
                    yield* sessionUpdate!({
                      sessionId,
                      update: {
                        sessionUpdate: "agent_message_chunk",
                        content: { type: "text", text: "Recovered reply." },
                      },
                    });
                    writePlannerStep(databasePath, 0, { status: 3 });
                    yield* sessionUpdate!({
                      sessionId,
                      update: { sessionUpdate: "usage_update", used: 9000, size: 1048576 },
                    });
                    yield* Deferred.succeed(usageSent, undefined);
                    return yield* Effect.never;
                  });
                },
              })),
            );
          },
        });
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          flavor: {
            ...baseFlavor,
            hasPendingReply: () =>
              Effect.sync(() => pendingReply).pipe(
                Effect.tap((pending) =>
                  Deferred.succeed(pending ? pendingReplyHeld : replyVerified, undefined),
                ),
              ),
          },
          selfInvocation,
        });
        const threadId = ThreadId.make("thread-antigravity-silent-verify");
        const modelSelection = { instanceId, model: "gemini-test-low" } as const;
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-silent-verify"),
          modelSelection,
          runtimePolicy,
        });
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        yield* session.events.pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const now = yield* DateTime.now;
        yield* session.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            modelSelection,
            now,
            ordinal: 1,
          }),
        );
        yield* Deferred.await(usageSent);

        // While a queued wake reply is still pending, verification must leave the turn open.
        yield* TestClock.adjust("10 seconds");
        yield* Deferred.await(pendingReplyHeld);
        const blocked = yield* session
          .startTurn(
            makeTurnInput({
              threadId,
              providerThread,
              instanceId,
              runtimePolicy,
              modelSelection,
              now,
              ordinal: 2,
            }),
          )
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(blocked), "a pending wake reply must hold the unsettled turn");

        // Once the follow-up reply finishes with no pending wake, verification settles the turn.
        pendingReply = false;
        yield* sessionUpdate!({
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: " Done." },
          },
        });
        writePlannerStep(databasePath, 1, { status: 3 });
        yield* sessionUpdate!({
          sessionId,
          update: { sessionUpdate: "usage_update", used: 9100, size: 1048576 },
        });
        yield* TestClock.adjust("10 seconds");
        // The verifier reads background activity from disk before it takes the permit.
        yield* Deferred.await(replyVerified);

        // The next turn (such as a recurring scheduled run) replaces the wedged agy process.
        // Calling startTurn immediately also proves turn 1 already settled within the grace window.
        yield* session.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            modelSelection,
            now,
            ordinal: 2,
          }),
        );
        const [firstTerminal, secondTerminal] = [
          Option.getOrThrow(
            yield* Stream.fromQueue(events).pipe(
              Stream.filter((event) => event.type === "turn.terminal"),
              Stream.runHead,
            ),
          ),
          Option.getOrThrow(
            yield* Stream.fromQueue(events).pipe(
              Stream.filter((event) => event.type === "turn.terminal"),
              Stream.runHead,
            ),
          ),
        ];
        assert.equal(firstTerminal.status, "completed");
        assert.equal(firstTerminal.failure, null);
        assert.equal(secondTerminal.status, "completed");
        assert.equal(
          runtimeCount,
          2,
          "the wedged agy process must be replaced before the next run",
        );
        assert.deepEqual(resumedSessions, [sessionId]);
      }).pipe(Effect.provide(layerSession)),
  );

  // regression: #53466 agy 1.5.15+ holds session/prompt open behind a running non-daemon
  // run_command even after PLANNER_RESPONSE DONE; detach the command as awaited background work
  // so queued turns run without cancelling or restarting agy, and wake when it finishes.
  const openSessionWithRunningCommand = Effect.fn("openSessionWithRunningCommand")(function* (
    commandInput: Record<string, unknown>,
    /** The prompt launches one agy 1.5 subagent instead; its records live below this profile. */
    detachedChildProfile?: string,
    /** agy 1.5.11 answers a steered prompt once the next one arrives, which runs to `releaseSteer`. */
    steering?: { readonly agentVersion: string; readonly holdsFirstPrompt: boolean },
    options?: {
      readonly profileDirectory?: string;
      readonly initialToolCalls?: ReadonlyArray<EffectAcpSchema.SessionUpdate>;
      readonly skipInitialReply?: boolean;
      readonly skipInitialUsage?: boolean;
      readonly runtimeMode?: "full-access" | "approval-required";
      readonly hasPendingReply?: () => Effect.Effect<boolean>;
      readonly onSteerPrompt?: (input: {
        readonly attempt: number;
        readonly prompt: ReadonlyArray<EffectAcpSchema.ContentBlock>;
        readonly send: (
          update: EffectAcpSchema.SessionUpdate,
        ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
      }) => Effect.Effect<EffectAcpSchema.PromptResponse | undefined, EffectAcpErrors.AcpError>;
      readonly steerDispatchGate?: {
        readonly reached: Deferred.Deferred<void>;
        readonly release: Deferred.Deferred<void>;
      };
      /** Finalization pauses here between marking the turn finalized and clearing it. */
      readonly finalizeGate?: {
        readonly reached: Deferred.Deferred<void>;
        readonly release: Deferred.Deferred<void>;
      };
      /** Trailing transcript reads pause here while holding transcriptDrainPermit. */
      readonly trailingTranscriptGate?: {
        readonly armed: Ref.Ref<boolean>;
        readonly reached: Deferred.Deferred<void>;
        readonly release: Deferred.Deferred<void>;
        readonly reconcileChecked: Deferred.Deferred<void>;
      };
    },
  ) {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const crypto = yield* SecureRandom.SecureRandom;
    const mockAgentPath = yield* path.fromFileUrl(
      new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
    );
    type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
    let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;
    let requestPermission: Parameters<RuntimeService["handleRequestPermission"]>[0] | undefined;
    const send = (update: EffectAcpSchema.SessionUpdate) =>
      sessionUpdate === undefined
        ? Effect.die("the adapter must handle session updates")
        : sessionUpdate(normalizeAntigravitySessionUpdate({ sessionId: "mock-session-1", update }));
    const command = {
      toolCallId: "call_fetch",
      kind: "execute",
      title: "node fetch_throughput.mjs",
      rawInput: { CommandLine: "node fetch_throughput.mjs", ...commandInput },
    } as const;
    let cancels = 0;
    const prompts: Array<{
      readonly prompt: ReadonlyArray<EffectAcpSchema.ContentBlock>;
      readonly released: Deferred.Deferred<void> | undefined;
    }> = [];
    const steered = yield* Deferred.make<void>();
    const releaseSteer = yield* Deferred.make<void>();
    let terminate: AntigravityAdapterV2RuntimeInput["onTermination"];
    const usage = { sessionUpdate: "usage_update", used: 9000, size: 1048576 } as const;
    const offers: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
    const scheduledFinalizes = yield* Queue.unbounded<Duration.Input>();
    const promptSettledWithBackgroundWork = yield* Queue.unbounded<void>();
    const promptCallbacks = yield* Queue.unbounded<void>();
    const inactivityChecks = yield* Queue.unbounded<"done" | "rearm" | "retired">();
    const instanceId = ProviderInstanceId.make("antigravity-wake-test");
    const threadId = ThreadId.make("thread-antigravity-wake");
    const selfInvocation = yield* resolveSelfInvocation();
    const profileDirectory = options?.profileDirectory ?? detachedChildProfile;
    const adapterOptions: AntigravityAdapterV2Options = {
      instanceId,
      selfInvocation,
      continuationRequests: { offer: (request) => Effect.sync(() => void offers.push(request)) },
      makeRuntime: (input) => {
        terminate = input.onTermination;
        return makeAntigravityAcpRuntime({
          ...input,
          childProcessSpawner,
          spawn: {
            command: process.execPath,
            args: [mockAgentPath],
            cwd: input.cwd,
            env: {
              T3_ACP_ANTIGRAVITY: "1",
              ...(steering === undefined ? {} : { T3_ACP_AGENT_VERSION: steering.agentVersion }),
            },
          },
        }).pipe(
          Effect.provideService(SecureRandom.SecureRandom, crypto),
          Effect.map((runtime): RuntimeService => ({
            ...runtime,
            cancel: Effect.sync(() => {
              cancels += 1;
            }),
            handleSessionUpdate: (handler) =>
              Effect.sync(() => {
                sessionUpdate = handler;
              }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            handleRequestPermission: (handler) =>
              Effect.sync(() => {
                requestPermission = handler;
              }).pipe(Effect.andThen(runtime.handleRequestPermission(handler))),
            prompt: (payload, promptOptions) =>
              Effect.gen(function* () {
                prompts.push({ prompt: payload.prompt, released: promptOptions?.released });
                if (prompts.length > 1 && options?.steerDispatchGate !== undefined) {
                  yield* Deferred.succeed(options.steerDispatchGate.reached, undefined);
                  yield* Deferred.await(options.steerDispatchGate.release);
                }
                if (promptOptions?.dispatched !== undefined) {
                  yield* Deferred.succeed(promptOptions.dispatched, undefined);
                }
                if (prompts.length > 1) {
                  yield* Deferred.succeed(steered, undefined);
                  if (options?.onSteerPrompt !== undefined) {
                    const handled = yield* options.onSteerPrompt({
                      attempt: prompts.length - 1,
                      prompt: payload.prompt,
                      send,
                    });
                    if (handled !== undefined) return handled;
                  }
                  yield* Deferred.await(releaseSteer);
                  return { stopReason: "end_turn" as const };
                }
                if (options?.initialToolCalls !== undefined) {
                  for (const toolUpdate of options.initialToolCalls) {
                    yield* send(toolUpdate);
                  }
                } else {
                  yield* send(
                    detachedChildProfile === undefined
                      ? { sessionUpdate: "tool_call", ...command, status: "in_progress" }
                      : {
                          sessionUpdate: "tool_call",
                          toolCallId: "call_research",
                          kind: "other",
                          title: "Run invoke_subagent",
                          status: "completed",
                          rawInput: { TypeName: "research", Role: "Researcher", Prompt: "Read it" },
                        },
                  );
                }
                if (options?.skipInitialReply !== true) {
                  yield* send({
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "I'll render once the fetch finishes." },
                  });
                }
                if (options?.skipInitialUsage !== true) yield* send(usage);
                if (steering?.holdsFirstPrompt === true) yield* Deferred.await(steered);
                return { stopReason: "end_turn" as const };
              }),
          })),
        );
      },
      withProcess: (_stop, task) => task,
      defaultModel: Effect.undefined,
      ...(profileDirectory === undefined ? {} : { profileDirectory }),
    };
    const finalizeGate = options?.finalizeGate;
    const trailingTranscriptGate = options?.trailingTranscriptGate;
    const baseFlavor =
      options === undefined
        ? undefined
        : makeAntigravityAcpAdapterFlavor({
            ...adapterOptions,
            random: crypto,
            fileSystem: yield* FileSystem.FileSystem,
            path,
            host: yield* ProviderHost.ProviderHost,
          });
    const adapter =
      baseFlavor === undefined
        ? yield* makeAntigravityAdapterV2(adapterOptions)
        : yield* makeAcpAdapterV2({
            instanceId,
            flavor: {
              ...baseFlavor,
              ...(options?.hasPendingReply === undefined
                ? {}
                : { hasPendingReply: () => options.hasPendingReply!() }),
              ...(finalizeGate === undefined
                ? {}
                : {
                    executedModel: () =>
                      Deferred.succeed(finalizeGate.reached, undefined).pipe(
                        Effect.andThen(Deferred.await(finalizeGate.release)),
                        Effect.as(undefined),
                      ),
                  }),
              ...(trailingTranscriptGate === undefined
                ? {}
                : {
                    ...(baseFlavor.readSubagentTranscript === undefined
                      ? {}
                      : {
                          readSubagentTranscript: (readInput) =>
                            Effect.gen(function* () {
                              if (
                                readInput.finalize &&
                                (yield* Ref.get(trailingTranscriptGate.armed))
                              ) {
                                yield* Ref.set(trailingTranscriptGate.armed, false);
                                yield* Deferred.succeed(trailingTranscriptGate.reached, undefined);
                                yield* Deferred.await(trailingTranscriptGate.release);
                              }
                              return yield* baseFlavor.readSubagentTranscript!(readInput);
                            }),
                        }),
                    ...(baseFlavor.subagentsOutlivingPrompt === undefined
                      ? {}
                      : {
                          subagentsOutlivingPrompt: (queryInput) =>
                            baseFlavor.subagentsOutlivingPrompt!(queryInput).pipe(
                              Effect.tap((working) =>
                                Effect.gen(function* () {
                                  if (
                                    working.atWork.length > 0 &&
                                    (yield* Deferred.isDone(trailingTranscriptGate.reached))
                                  ) {
                                    yield* Deferred.succeed(
                                      trailingTranscriptGate.reconcileChecked,
                                      undefined,
                                    );
                                  }
                                }),
                              ),
                            ),
                        }),
                  }),
            },
            selfInvocation,
            ...(adapterOptions.continuationRequests === undefined
              ? {}
              : { continuationRequests: adapterOptions.continuationRequests }),
            testHooks: {
              afterPromptCallback: () => Queue.offer(promptCallbacks, undefined),
              onDeferredFinalizeScheduled: (debounce) => Queue.offer(scheduledFinalizes, debounce),
              afterPromptSettledWithBackgroundWork: () =>
                Queue.offer(promptSettledWithBackgroundWork, undefined),
              onPromptInactivityCheck: (outcome) => Queue.offer(inactivityChecks, outcome),
            },
          });
    const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
      runtimeMode: options?.runtimeMode ?? "full-access",
      interactionMode: "default",
      cwd: process.cwd(),
    });
    const modelSelection = { instanceId, model: "gemini-test-low" } as const;
    const session = yield* adapter.openSession({
      threadId,
      providerSessionId: ProviderSessionId.make("provider-session-antigravity-wake"),
      modelSelection,
      runtimePolicy,
    });
    const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
    yield* session.events.pipe(
      Stream.runForEach((event) => Queue.offer(events, event)),
      Effect.forkScoped,
    );
    const until = (done: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean) =>
      Effect.gen(function* () {
        const seen: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        while (true) {
          const event = yield* Queue.take(events);
          seen.push(event);
          if (done(event)) return seen;
        }
      });
    const providerThread = yield* session.ensureThread({
      threadId,
      modelSelection,
      runtimePolicy,
    });
    const now = yield* DateTime.now;
    const startTurn = (ordinal: number, continuation: boolean) =>
      session.startTurn({
        appThread: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-antigravity-wake"),
          title: "Antigravity wake",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: process.cwd(),
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        threadId,
        runId: RunId.make(`run-antigravity-wake-${ordinal}`),
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId: RunAttemptId.make(`attempt-antigravity-wake-${ordinal}`),
        rootNodeId: NodeId.make(`node-antigravity-wake-${ordinal}`),
        providerThread,
        message: {
          ...(continuation
            ? { createdBy: "agent" as const, creationSource: "provider" as const }
            : { createdBy: "user" as const, creationSource: "web" as const }),
          messageId: MessageId.make(`message-antigravity-wake-${ordinal}`),
          text: "chart the throughput",
          attachments: [],
        },
        modelSelection,
        runtimePolicy,
      });

    return {
      session,
      providerThread,
      threadId,
      command,
      usage,
      offers,
      scheduledFinalizes,
      promptSettledWithBackgroundWork,
      promptCallbacks,
      inactivityChecks,
      send,
      events,
      startTurn,
      until,
      throughTerminal: until((event) => event.type === "turn.terminal"),
      // The reply before end_turn closes when the prompt settles, held open or not.
      throughPromptSettled: until(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.status === "completed",
      ),
      requestPermission: (...args: Parameters<NonNullable<typeof requestPermission>>) =>
        requestPermission === undefined
          ? Effect.die("the adapter must handle permission requests")
          : requestPermission(...args),
      cancels: () => cancels,
      prompts,
      releaseSteer: Deferred.succeed(releaseSteer, undefined),
      runtimeDies: Effect.suspend(
        () =>
          terminate?.(
            new EffectAcpErrors.AcpTransportError({ detail: "agent exited", cause: "exit" }),
          ) ?? Effect.die("the adapter must watch its runtime"),
      ),
    };
  });

  it.effect("keeps a long reply final when a background wakeup runs tools before replying", () =>
    Effect.gen(function* () {
      const encode = {
        sessionUpdate: "tool_call",
        toolCallId: "call_encode",
        kind: "execute",
        title: "node encode.mjs",
        rawInput: { CommandLine: "node encode.mjs" },
        status: "in_progress",
      } as const;
      const check = (id: string, command: string) =>
        ({
          sessionUpdate: "tool_call",
          toolCallId: id,
          kind: "execute",
          title: command,
          status: "completed",
          rawInput: { CommandLine: command },
          rawOutput: { output: "ok", exit_code: 0 },
        }) as const;
      const message = (text: string) =>
        ({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text },
        }) as const;
      const usage = { sessionUpdate: "usage_update", used: 9000, size: 1048576 } as const;
      const narration = `The log has the encode's result. ${"Reading it and its size tells whether every frame was written. ".repeat(3)}`;
      const analysis = `## Codec tradeoffs\n\n${"AV1 keeps screen text sharp at the lowest bitrate. ".repeat(12)}`;
      const { startTurn, throughTerminal } = yield* openSessionWithRunningCommand(
        {},
        undefined,
        undefined,
        {
          skipInitialReply: true,
          skipInitialUsage: true,
          initialToolCalls: [
            encode,
            message(analysis),
            usage,
            // agy reports a model step's usage before that step's tool calls.
            usage,
            check("call_ls", "ls -la"),
            check("call_ps", "ps -ef"),
            message("The encode is still running."),
            usage,
            {
              ...encode,
              sessionUpdate: "tool_call_update",
              status: "completed",
              rawOutput: { output: "done", exit_code: 0 },
            },
            message(narration),
            usage,
            check("call_cat", "cat encode.log"),
            check("call_stat", "stat encode.log"),
            message("The encode finished with no errors."),
            usage,
          ],
        },
      );
      yield* startTurn(1, false);
      const events = yield* throughTerminal;
      const finals = events.flatMap((event) =>
        event.type === "turn_item.updated" &&
        event.turnItem.type === "assistant_message" &&
        event.turnItem.status === "completed"
          ? [event.turnItem.text]
          : [],
      );
      assert.include(finals, analysis);
      assert.notInclude(finals, narration);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "detaches a running background command after reply end so queued turns run and its completion wakes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-detach-" });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");

        const turn2UsageSent = yield* Deferred.make<void>();
        const {
          session,
          command,
          usage,
          offers,
          send,
          startTurn,
          until,
          throughTerminal,
          cancels,
          prompts,
          releaseSteer,
          promptCallbacks,
        } = yield* openSessionWithRunningCommand(
          { WaitMsBeforeAsync: 10000 },
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          {
            profileDirectory: profile,
            skipInitialUsage: true,
            onSteerPrompt: ({ send: sendUpdate }) =>
              Effect.gen(function* () {
                yield* sendUpdate({
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "Queued check-in answered." },
                });
                writePlannerStep(databasePath, 1, { status: 3 });
                yield* sendUpdate({
                  sessionUpdate: "usage_update",
                  used: 9000,
                  size: 1048576,
                });
                yield* Deferred.succeed(turn2UsageSent, undefined);
                return undefined;
              }),
          },
        );
        assert.isTrue(session.backgroundTasksEndWithProcess);

        // Turn 1 replies while the background command keeps running and emitting progress.
        yield* startTurn(1, false);
        const beforeDetach = yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        const originalCommandItem = beforeDetach.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId,
        );
        assert.isDefined(originalCommandItem);
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("5 seconds");
        yield* send({
          sessionUpdate: "tool_call_update",
          ...command,
          status: "in_progress",
          rawOutput: { output: "step 10/100" },
        });
        yield* TestClock.adjust("6 seconds");
        const turn1Events = [...beforeDetach, ...(yield* throughTerminal)];
        const turn1Terminal = turn1Events.at(-1);
        assert.equal(turn1Terminal?.type === "turn.terminal" && turn1Terminal.status, "completed");
        assert.equal(cancels(), 0, "detaching a running command must not send session/cancel");
        assert.isTrue(
          yield* Deferred.isDone(prompts[0]!.released!),
          "turn 1 must release foregroundIdle so queued turns can send",
        );
        const commandAtTurn1End = turn1Events.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId,
        );
        assert.equal(
          commandAtTurn1End?.type === "turn_item.updated" && commandAtTurn1End.turnItem.status,
          "running",
          "the detached command must stay running, not be marked completed",
        );
        const threadAtTurn1End = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          threadAtTurn1End?.type === "provider_thread.updated"
            ? threadAtTurn1End.providerThread.pendingBackgroundTasks
            : undefined,
          [
            {
              taskId: command.toolCallId,
              kind: "command",
              description: command.title,
              awaited: true,
            },
          ],
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);

        // Follow-up Turn 2 (queued user message) runs on the same agy session and also settles
        // without restarting agy while Turn 1's detached command is still running.
        yield* startTurn(2, false);
        yield* Deferred.await(turn2UsageSent);
        yield* TestClock.adjust("10 seconds");
        const turn2Events = yield* throughTerminal;
        const turn2Terminal = turn2Events.at(-1);
        assert.equal(turn2Terminal?.type === "turn.terminal" && turn2Terminal.status, "completed");
        assert.equal(cancels(), 0);
        assert.lengthOf(prompts, 2);
        assert.isTrue(yield* Deferred.isDone(prompts[1]!.released!));
        assert.isTrue(yield* session.hasPendingBackgroundWork!);
        const threadAtTurn2End = turn2Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          threadAtTurn2End?.type === "provider_thread.updated"
            ? threadAtTurn2End.providerThread.pendingBackgroundTasks
            : undefined,
          [
            {
              taskId: command.toolCallId,
              kind: "command",
              description: command.title,
              awaited: true,
            },
          ],
        );

        // When Turn 1's detached command finally finishes, it updates Turn 1's row and wakes Turn 3.
        yield* send({
          sessionUpdate: "tool_call_update",
          ...command,
          status: "completed",
          rawOutput: { output: "Command exited with code 0.", exit_code: 0 },
        });
        const completedCommand = (yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId &&
            event.turnItem.status === "completed",
        )).at(-1);
        assert.equal(
          completedCommand?.type === "turn_item.updated" && completedCommand.turnItem.id,
          originalCommandItem?.type === "turn_item.updated" && originalCommandItem.turnItem.id,
        );
        assert.lengthOf(offers, 1);
        yield* offers[0]!.dispatchIfCurrent!(Effect.void);
        yield* startTurn(3, true);
        // Model takes 8 s before streaming its wake reply; continuation must wait past the 3 s debounce.
        yield* TestClock.adjust("8 seconds");
        yield* send({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Background fetch succeeded." },
        });
        yield* send(usage);
        yield* TestClock.adjust("3 seconds");
        const turn3Events = yield* throughTerminal;
        const turn3Terminal = turn3Events.at(-1);
        assert.equal(turn3Terminal?.type === "turn.terminal" && turn3Terminal.status, "completed");
        assert.include(JSON.stringify(turn3Events), "Background fetch succeeded.");
        const threadAtTurn3End = turn3Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.deepEqual(
          threadAtTurn3End?.type === "provider_thread.updated"
            ? threadAtTurn3End.providerThread.pendingBackgroundTasks
            : undefined,
          [],
        );
        assert.isTrue(yield* session.hasPendingBackgroundWork!);
        yield* releaseSteer;
        yield* Queue.take(promptCallbacks);
        yield* Queue.take(promptCallbacks);
        assert.isFalse(yield* session.hasPendingBackgroundWork!);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect(
    "drops a finished detached command from pendingBackgroundTasks when its wake ends without starting",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profile = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-agy-abandoned-wake-roster-",
        });
        const conversations = path.join(profile, "antigravity-acp", "conversations");
        yield* fileSystem.makeDirectory(conversations, { recursive: true });
        const databasePath = path.join(conversations, "mock-session-1.db");
        const { command, usage, offers, send, startTurn, until, throughTerminal } =
          yield* openSessionWithRunningCommand(
            { WaitMsBeforeAsync: 10000 },
            undefined,
            { agentVersion: "1.5.29", holdsFirstPrompt: true },
            { profileDirectory: profile, skipInitialUsage: true },
          );
        yield* startTurn(1, false);
        yield* until(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
        );
        writePlannerStep(databasePath, 0, { status: 3 });
        yield* send(usage);
        yield* TestClock.adjust("5 seconds");
        yield* send({
          sessionUpdate: "tool_call_update",
          ...command,
          status: "in_progress",
          rawOutput: { output: "step 10/100" },
        });
        yield* TestClock.adjust("6 seconds");
        const turn1Events = yield* throughTerminal;
        const terminal = turn1Events.at(-1);
        assert.equal(terminal?.type === "turn.terminal" ? terminal.status : undefined, "completed");
        const threadAtTurn1End = turn1Events.findLast(
          (event) => event.type === "provider_thread.updated",
        );
        assert.lengthOf(
          threadAtTurn1End?.type === "provider_thread.updated"
            ? (threadAtTurn1End.providerThread.pendingBackgroundTasks ?? [])
            : [],
          1,
        );

        yield* send({
          sessionUpdate: "tool_call_update",
          ...command,
          status: "completed",
          rawOutput: { output: "Command exited with code 0.", exit_code: 0 },
        });
        yield* until(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === command.toolCallId &&
            event.turnItem.status === "completed",
        );
        assert.lengthOf(offers, 1);
        yield* offers[0]!.onRunEndedWithoutStarting!();
        const abandonedUpdate = yield* until(
          (event) =>
            event.type === "provider_thread.updated" &&
            (event.providerThread.pendingBackgroundTasks ?? []).length === 0,
        );
        const abandoned = abandonedUpdate.at(-1);
        assert.equal(
          abandoned?.type === "provider_thread.updated" && abandoned.providerThread.status,
          "idle",
        );
        assert.deepEqual(
          abandoned?.type === "provider_thread.updated"
            ? (abandoned.providerThread.pendingBackgroundTasks ?? [])
            : null,
          [],
        );
      }).pipe(Effect.provide(layerSession)),
  );

  // A detached command blocked on stdin must not hold a finished thread forever.
  it.effect("stops awaiting a detached command that never reports again", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-silent-" });
      const conversations = path.join(profile, "antigravity-acp", "conversations");
      yield* fileSystem.makeDirectory(conversations, { recursive: true });
      const databasePath = path.join(conversations, "mock-session-1.db");
      const { usage, send, startTurn, until, throughTerminal, events } =
        yield* openSessionWithRunningCommand(
          { WaitMsBeforeAsync: 10000 },
          undefined,
          { agentVersion: "1.5.29", holdsFirstPrompt: true },
          { profileDirectory: profile, skipInitialUsage: true },
        );
      yield* startTurn(1, false);
      yield* until(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
      );
      writePlannerStep(databasePath, 0, { status: 3 });
      yield* send(usage);
      yield* TestClock.adjust("11 seconds");
      const turnEvents = yield* throughTerminal;
      const terminal = turnEvents.at(-1);
      assert.equal(terminal?.type === "turn.terminal" && terminal.status, "completed");
      const settled = turnEvents.findLast((event) => event.type === "provider_thread.updated");
      assert.lengthOf(
        settled?.type === "provider_thread.updated"
          ? (settled.providerThread.pendingBackgroundTasks ?? [])
          : [],
        1,
      );

      yield* TestClock.adjust("3 hours");
      yield* Effect.yieldNow;
      const later = yield* Queue.takeAll(events);
      const released = later.find(
        (event) =>
          event.type === "provider_thread.updated" &&
          (event.providerThread.pendingBackgroundTasks ?? []).length === 0,
      );
      assert.isDefined(released, "the thread still awaits a command silent for 3 hours");
    }).pipe(Effect.provide(layerSession)),
  );

  // Guard: do not detach a running command when the native log still records pending tool calls.
  it.effect("keeps an open prompt running when PLANNER_RESPONSE still has pending tool calls", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-toolcall-" });
      const conversations = path.join(profile, "antigravity-acp", "conversations");
      yield* fileSystem.makeDirectory(conversations, { recursive: true });
      const databasePath = path.join(conversations, "mock-session-1.db");

      const { events, send, usage, startTurn, until } = yield* openSessionWithRunningCommand(
        { WaitMsBeforeAsync: 10000 },
        undefined,
        { agentVersion: "1.5.29", holdsFirstPrompt: true },
        { profileDirectory: profile, skipInitialUsage: true },
      );
      yield* startTurn(1, false);
      yield* until(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message",
      );
      writePlannerStep(databasePath, 0, {
        status: 3,
        withToolCall: true,
      });
      yield* send(usage);
      yield* TestClock.adjust("2 minutes");
      const later = yield* Queue.clear(events);
      assert.isFalse(later.some((event) => event.type === "turn.terminal"));
    }).pipe(Effect.provide(layerSession)),
  );

  // regression: #47620 Stop on an unsettled prompt must recycle the desynchronized agy process.
  it.effect("recycles the Antigravity runtime after Stop on an unsettled prompt", () =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      let runtimeCount = 0;
      let firstRuntimePrompts = 0;
      const resumedSessions: Array<string> = [];
      const promptStarted = yield* Deferred.make<void>();
      const promptCancelled = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("antigravity-stop-recycle-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        makeRuntime: (input) => {
          const runtimeOrdinal = ++runtimeCount;
          return makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              resumeSession: (targetSessionId, activationOptions) =>
                Effect.sync(() => void resumedSessions.push(targetSessionId)).pipe(
                  Effect.andThen(runtime.resumeSession(targetSessionId, activationOptions)),
                ),
              cancel:
                runtimeOrdinal === 1
                  ? Deferred.succeed(promptCancelled, undefined).pipe(Effect.asVoid)
                  : runtime.cancel,
              prompt: (payload, promptOptions) => {
                if (runtimeOrdinal > 1 || ++firstRuntimePrompts > 1) {
                  return runtime.prompt(payload, promptOptions);
                }
                return Effect.gen(function* () {
                  if (promptOptions?.dispatched) {
                    yield* Deferred.succeed(promptOptions.dispatched, undefined);
                  }
                  yield* Deferred.succeed(promptStarted, undefined);
                  yield* Deferred.await(promptCancelled);
                  return { stopReason: "cancelled" as const };
                });
              },
            })),
          );
        },
      });
      const threadId = ThreadId.make("thread-antigravity-stop-recycle");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-stop-recycle"),
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* session.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          modelSelection,
          now,
          ordinal: 1,
        }),
      );
      yield* Deferred.await(promptStarted);
      const startedTurn = Option.getOrThrow(
        yield* Stream.fromQueue(events).pipe(
          Stream.filter((event) => event.type === "provider_turn.updated"),
          Stream.runHead,
        ),
      );
      yield* session.interruptTurn({
        providerThread,
        providerTurnId: startedTurn.providerTurn.id,
        requestRuntimeRestart: true,
      });
      const firstTerminal = Option.getOrThrow(
        yield* Stream.fromQueue(events).pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        ),
      );
      assert.equal(firstTerminal.status, "interrupted");

      yield* session.startTurn(
        makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          modelSelection,
          now,
          ordinal: 2,
        }),
      );
      const secondTerminal = Option.getOrThrow(
        yield* Stream.fromQueue(events).pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        ),
      );
      assert.equal(secondTerminal.status, "completed");
      assert.equal(
        runtimeCount,
        2,
        "Stop on an unsettled Antigravity prompt must replace the runtime process",
      );
      assert.deepEqual(resumedSessions, ["mock-session-1"]);
    }).pipe(Effect.provide(layerSession)),
  );

  // regression: #47620 agy auto-resumes interrupted turns during startup before session/resume
  // attaches client MCP servers; cancel that auto-resume before RestartContinuation prompts.
  it.effect.each([
    {
      label: "cancels before a restart continuation on a freshly resumed session",
      restartContinuation: true,
      withDetachedSubagent: false,
      expectedOps: ["cancel", "prompt", "prompt"],
    },
    {
      label: "skips cancel when detached subagents are still at work on disk",
      restartContinuation: true,
      withDetachedSubagent: true,
      expectedOps: ["prompt", "prompt"],
    },
    {
      label: "skips cancel on a regular turn after session/resume",
      restartContinuation: false,
      withDetachedSubagent: false,
      expectedOps: ["prompt", "prompt"],
    },
  ] as const)("$label", ({ restartContinuation, withDetachedSubagent, expectedOps }) =>
    Effect.gen(function* () {
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const crypto = yield* SecureRandom.SecureRandom;
      const mockAgentPath = yield* path.fromFileUrl(
        new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
      );
      const profile = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-resume-" });
      const subagentRecordPath = path.join(
        profile,
        "antigravity-acp",
        "brain",
        "mock-session-1",
        ".system_generated",
        "subagents",
        "child-1.json",
      );
      if (withDetachedSubagent) {
        const write = (conversationId: string, kind: string, name: string, value: unknown) => {
          const directory = path.join(
            profile,
            "antigravity-acp",
            "brain",
            conversationId,
            ".system_generated",
            kind,
          );
          return fileSystem
            .makeDirectory(directory, { recursive: true })
            .pipe(
              Effect.andThen(
                fileSystem.writeFileString(path.join(directory, name), JSON.stringify(value)),
              ),
            );
        };
        yield* write("mock-session-1", "subagents", "child-1.json", {
          conversationId: "child-1",
          state: "SUBAGENT_STATE_ALIVE",
        });
        yield* write("child-1", "messages", "launch.json", {
          sender: "mock-session-1",
          recipient: "child-1",
          id: "launch",
          timestamp: "2026-12-06T23:13:53.264Z",
          content: "Continue the child task",
          sourceMetadata: {
            tool: {
              conversationId: "mock-session-1",
              toolCall: {
                id: "call_child",
                name: "invoke_subagent",
                argumentsJson: JSON.stringify({ Role: "self", Prompt: "Continue the child task" }),
              },
            },
          },
        });
      }
      type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
      const ops: Array<"cancel" | "prompt"> = [];
      const instanceId = ProviderInstanceId.make("antigravity-resume-cancel-test");
      const adapter = yield* makeAntigravityAdapterV2({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        profileDirectory: profile,
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        makeRuntime: (input) =>
          makeAntigravityAcpRuntime({
            ...input,
            childProcessSpawner,
            spawn: {
              command: process.execPath,
              args: [mockAgentPath],
              cwd: input.cwd,
              env: { T3_ACP_ANTIGRAVITY: "1" },
            },
          }).pipe(
            Effect.provideService(SecureRandom.SecureRandom, crypto),
            Effect.map((runtime): RuntimeService => ({
              ...runtime,
              cancel: Effect.sync(() => void ops.push("cancel")).pipe(
                Effect.andThen(runtime.cancel),
              ),
              prompt: (payload, promptOptions) =>
                Effect.gen(function* () {
                  ops.push("prompt");
                  // Clear the detached child after pre-prompt checks so turn 1 can settle.
                  if (withDetachedSubagent && ops.length === 1) {
                    yield* fileSystem.remove(subagentRecordPath).pipe(Effect.ignore);
                  }
                  return yield* runtime.prompt(payload, promptOptions);
                }),
            })),
          ),
      });
      const threadId = ThreadId.make("thread-antigravity-resume-cancel");
      const modelSelection = { instanceId, model: "gemini-test-low" } as const;
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-resume-cancel"),
        initialNativeThreadId: "mock-session-1",
        modelSelection,
        runtimePolicy,
      });
      const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* session.events.pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      yield* session.startTurn({
        ...makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          modelSelection,
          now,
          ordinal: 1,
          messageCreatedBy: restartContinuation ? "agent" : "user",
          messageCreationSource: restartContinuation ? "server" : "web",
          messageText: restartContinuation ? "Continue where you left off." : "Hello",
        }),
        ...(restartContinuation ? { restartContinuationOfRunId: RunId.make("run:cut-short") } : {}),
      });
      const firstTerminal = Option.getOrThrow(
        yield* Stream.fromQueue(events).pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        ),
      );
      assert.equal(firstTerminal.status, "completed");

      yield* session.startTurn({
        ...makeTurnInput({
          threadId,
          providerThread,
          instanceId,
          runtimePolicy,
          modelSelection,
          now,
          ordinal: 2,
        }),
        // A second continuation proves the first prompt consumed the resume marker.
        ...(restartContinuation ? { restartContinuationOfRunId: RunId.make("run:cut-short") } : {}),
      });
      const secondTerminal = Option.getOrThrow(
        yield* Stream.fromQueue(events).pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        ),
      );
      assert.equal(secondTerminal.status, "completed");
      assert.deepEqual(ops, [...expectedOps]);
    }).pipe(Effect.provide(layerSession)),
  );
});
