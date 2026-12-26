import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ThreadId,
  ProviderInstanceId,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

import * as CommandRelay from "./CommandRelay.ts";
import { prepareClaudeCommands } from "./StdioClaude.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpGateway from "./McpGateway.ts";
import { agentTools } from "./resolveAgentTools.ts";
import { makeSharedStdioRoute, makeStdioRoute } from "./StdioMcp.ts";

const rpc = (method: string, params: object = {}) =>
  new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
const text = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.promise(() => HttpServerResponse.toWeb(response).text());

it.live("starts a server on each client's first call, once a thread has saved its tools", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped();
    const log = path.join(cwd, "starts");
    const script = `
      if (process.env.COX_AUTH_PASSWORD || process.env.COX_MODEL_SERVICE_KEY || process.env.OPENAI_API_KEY) process.exit(1);
      if (process.env.COX_THREAD_ID !== process.env.T3CODE_THREAD_ID) process.exit(2);
      require("node:fs").appendFileSync("starts", process.env.T3CODE_THREAD_ID + " ");
      let calls = 0;
      require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
        const {method,id}=JSON.parse(line);
        if(id===undefined)return;
        const result=method==="initialize"?{protocolVersion:"2025-06-18",capabilities:{tools:{}}}:
          method==="tools/list"?{tools:[{name:"count"}]}:
          {content:[{type:"text",text:"call "+ ++calls}]};
        console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
      });`;
    const command = {
      type: "stdio" as const,
      command: process.execPath,
      args: ["-e", script],
      env: [],
    };
    const relayFor = Effect.fnUntraced(function* (thread: string) {
      const relay = yield* CommandRelay.CommandRelay;
      const gateway = yield* McpGateway.McpGateway;
      const tools = agentTools(
        [
          { name: "counter", transport: command },
          { name: "watcher", transport: command, eager: true },
        ],
        [],
      );
      const session: McpProviderSessionConfig = {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make(thread),
        providerSessionId: thread,
        providerInstanceId: ProviderInstanceId.make("codex"),
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: `Bearer ${thread}`,
        browserToolsAvailable: false,
        tools,
      };
      yield* gateway.route({ ...session, tools, enabled: true, credentialId: thread });
      const host = {
        agent: "codex",
        cwd,
        environment: {
          COX_AUTH_PASSWORD: "dummy-password",
          COX_MODEL_SERVICE_KEY: "dummy-model-key",
          OPENAI_API_KEY: "dummy-model-key",
        },
      };
      const relayed = yield* relay.relay(session, host);
      assert.deepEqual((yield* relay.relay(session, host)).tools, relayed.tools);
      const [counter, watcher] = relayed.tools?.servers ?? [];
      assert.deepEqual(watcher?.transport, command);
      if (counter?.transport.type !== "http") return assert.fail("not relayed");
      assert.deepEqual(
        counter.transport.headers.map(({ value }) => value),
        [`Bearer ${thread}`],
      );
      const routes = yield* gateway.stdio(session.threadId, thread);
      yield* Effect.addFinalizer(() => gateway.forgetThread(session.threadId));
      const route = routes?.get(counter.transport.url.split("/up/")[1]!);
      return route ?? assert.fail("no route");
    });
    const starts = fs.readFileString(log).pipe(Effect.map((all) => all.trim().split(" ")));

    yield* Effect.gen(function* () {
      const connect = Effect.fnUntraced(function* (
        route: Effect.Success<ReturnType<typeof relayFor>>,
      ) {
        const hello = yield* route.handle("POST", undefined, rpc("initialize"));
        const id = hello.headers["mcp-session-id"];
        const list = yield* text(yield* route.handle("POST", id, rpc("tools/list")));
        assert.include(list, "count");
        return {
          id,
          call: route.handle("POST", id, rpc("tools/call")).pipe(Effect.flatMap(text)),
        };
      });
      yield* connect(yield* relayFor("first"));
      assert.deepEqual(yield* starts, ["first"]);

      const second = yield* relayFor("second");
      const parent = yield* connect(second);
      const subagent = yield* connect(second);
      assert.deepEqual(yield* starts, ["first"]);
      assert.include(yield* parent.call, "call 1");
      assert.include(yield* parent.call, "call 2");
      assert.include(yield* subagent.call, "call 1");
      assert.deepEqual(yield* starts, ["first", "second", "second"]);
      yield* second.handle("DELETE", subagent.id, undefined);
      assert.include(yield* parent.call, "call 3");

      const gateway = yield* McpGateway.McpGateway;
      yield* gateway.policyChanged(DEFAULT_SERVER_SETTINGS);
      assert.include(yield* parent.call, "call 1");
      yield* gateway.revokeCredential("second");
      assert.equal((yield* second.handle("POST", parent.id, rpc("tools/call"))).status, 404);
      assert.isUndefined(yield* gateway.stdio(ThreadId.make("second"), "second"));
    }).pipe(
      Effect.provide(
        CommandRelay.layer.pipe(
          Layer.provideMerge(McpGateway.layer),
          Layer.provideMerge(
            ProjectionStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
          ),
          Layer.provide(McpClientOAuth.layer),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerConfig.layerTest(cwd, { prefix: "t3-command-relay-test-" })),
          Layer.provide(Layer.merge(FetchHttpClient.layer, NodeCrypto.layer)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("defers to the Claude CLI for command policies and restricted launches", () =>
  Effect.gen(function* () {
    const session: McpProviderSessionConfig = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("thread"),
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("claude"),
      endpoint: "http://127.0.0.1:3773/mcp",
      authorizationHeader: "Bearer dummy",
      browserToolsAvailable: false,
      tools: agentTools(
        [{ name: "local", transport: { type: "stdio", command: "local", args: [], env: [] } }],
        [],
      ),
      relayCommands: () => Effect.die("policy bypass"),
    };
    for (const options of [
      { strictMcpConfig: true },
      { extraArgs: { "safe-mode": null } },
      { settings: { deniedMcpServers: [{ serverName: "local" }] } },
    ]) {
      const result = yield* prepareClaudeCommands(
        session,
        {
          model: "fake",
          sessionId: "session",
          permissionMode: "default",
          tools: [],
          cwd: "/project",
          env: {},
          mcpServers: {},
          ...options,
        },
        "/project",
        new Map(),
      );
      assert.isUndefined(result);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("stops the server of a client that left without ending its session", () =>
  Effect.gen(function* () {
    const running = new Set<number>();
    let started = 0;
    let launched = Promise.resolve();
    const server = {
      name: "browser",
      transport: { type: "stdio" as const, command: "browser-mcp", args: [], env: [] },
    };
    const route = yield* makeSharedStdioRoute(
      server,
      Effect.suspend(() => {
        const session = `client-${started}`;
        return makeStdioRoute(
          server,
          async () => {
            const id = ++started;
            running.add(id);
            await launched;
            return {
              get closed() {
                return !running.has(id);
              },
              close: () => void running.delete(id),
              send: () => {},
              initialize: async () => ({}),
              ask: async () => ({ result: { capabilities: {}, content: [] } }),
            };
          },
          undefined,
          () => session,
          Effect.void,
        );
      }),
    );
    const connect = route
      .handle("POST", undefined, rpc("initialize"))
      .pipe(Effect.map((response) => response.headers["mcp-session-id"]));
    const first = yield* connect;
    yield* TestClock.adjust("25 minutes");
    assert.deepEqual([...running], [1]);
    yield* connect;
    yield* TestClock.adjust("25 minutes");
    assert.deepEqual([...running], [2]);
    yield* route.handle("POST", first, rpc("tools/call"));
    assert.deepEqual([...running], [2, 3]);
    const events = HttpServerResponse.toWeb(yield* route.handle("GET", first, undefined));
    const reader = events.body!.getReader();
    const reading = reader.read();
    yield* TestClock.adjust("25 minutes");
    assert.include([...running], 3);
    yield* Effect.promise(() => reader.cancel());
    yield* Effect.promise(() => reading);
    yield* TestClock.adjust("1 minute");
    assert.notInclude([...running], 3);

    yield* route.reset;
    const launching = Promise.withResolvers<void>();
    launched = launching.promise;
    const call = route.handle("POST", first, rpc("tools/call"));
    const stopped = yield* call.pipe(Effect.forkChild({ startImmediately: true }));
    assert.deepEqual([...running], [4]);
    yield* route.reset;
    launching.resolve();
    assert.include(yield* text(yield* Fiber.join(stopped)), "error");
    assert.equal(running.size, 0);
    assert.include(yield* text(yield* call), "content");
    yield* route.reset;
    const connecting = Promise.withResolvers<void>();
    launched = connecting.promise;
    const refused = yield* connect.pipe(Effect.forkChild({ startImmediately: true }));
    assert.equal(running.size, 1);
    yield* route.reset;
    connecting.resolve();
    assert.isUndefined(yield* Fiber.join(refused));
    assert.equal(running.size, 0);
    assert.isDefined(yield* connect);
    route.close();
    assert.equal(running.size, 0);
  }),
);
