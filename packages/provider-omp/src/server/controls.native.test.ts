// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OrchestrationV2OmpControlResult, type OmpControlAction } from "@t3tools/contracts";
import { type PiRpcError, type PiRpcTimeoutError } from "@t3tools/provider-pi/server";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { it } from "vite-plus/test";
import { buildOmpLaunch } from "./extension.ts";
import { ompRecord } from "./framing.ts";
import {
  nativeFixtureDirectory,
  nativeOmpLauncher,
  ompNativeEnvironment,
  ompRawCommand,
  probeOmpVersion,
} from "./ompNativeTestkit.ts";
import { makeOmpRpcConnection } from "./runtime.ts";

const decodeResult = Schema.decodeUnknownSync(OrchestrationV2OmpControlResult);
const ModelRequest = Schema.Struct({
  model: Schema.String,
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.Unknown })),
});
const decodeModelRequest = Schema.decodeUnknownSync(ModelRequest);

const expectControlError = Effect.fnUntraced(function* (
  effect: Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>,
) {
  const failure = yield* Effect.flip(Effect.asVoid(effect));
  assert.equal(failure._tag, "PiRpcError");
  if (failure._tag !== "PiRpcError") throw failure;
  return failure.detail ?? "";
});

it.skipIf(!nativeOmpLauncher)(
  "drives native OMP goal, queue, cache, retry and queue-mode controls end to end",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const held = Promise.withResolvers<void>();
    let modelRequests = 0;
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on("end", () => {
        if (request.method !== "POST") {
          if (request.url !== "/v1/models") {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ object: "list", data: [{ id: "fixture", object: "model" }] }),
          );
          return;
        }
        const parsed = decodeModelRequest(JSON.parse(body));
        modelRequests += 1;
        const user = JSON.stringify(
          parsed.messages.findLast((message) => message.role === "user")?.content ?? "",
        );
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (user.includes("QA_HOLD")) {
          response.flushHeaders();
          held.resolve();
          return;
        }
        const chunk = (delta: object, finish: string | null) =>
          `data: ${JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        response.write(chunk({ role: "assistant", content: "Fixture reply." }, null));
        response.write(chunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const listening = Promise.withResolvers<void>();
    server.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const temporary = yield* nativeFixtureDirectory("omp-controls-native-");
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(agent, { recursive: true });
          yield* fs.makeDirectory(workspace, { recursive: true });
          const configSource = JSON.stringify({
            modelRoles: { default: "fixture/fixture" },
            retry: { enabled: false, maxRetries: 0 },
          });
          yield* fs.writeFileString(path.join(agent, "config.yml"), configSource);
          yield* fs.writeFileString(
            path.join(agent, "models.yml"),
            JSON.stringify({
              providers: {
                fixture: {
                  baseUrl: `http://127.0.0.1:${address.port}/v1`,
                  api: "openai-completions",
                  apiKey: "offline-fixture",
                  models: [
                    {
                      id: "fixture",
                      name: "Fixture",
                      contextWindow: 32000,
                      maxTokens: 1024,
                      reasoning: false,
                    },
                  ],
                },
              },
            }),
          );
          const environment = ompNativeEnvironment(temporary, agent);
          const version = yield* Effect.promise(() => probeOmpVersion(launcher, environment));
          const slashSupported = compareSemverVersions(version, "19.8.7") >= 0;
          const launch = buildOmpLaunch({
            launchArgs: [
              "--no-skills",
              "--no-rules",
              "--no-context-files",
              "--no-title",
              "--no-lsp",
              "--no-pty",
              "--no-judge",
              "--no-spotlight",
              "--no-prewalk",
            ],
            environment,
            mcpSession: undefined,
            extensionPath: undefined,
            disableExtensions: true,
          });
          const raw = ompRawCommand(launcher, launch.args, process.env.COX_OMP_BUN_PATH);
          const connection = yield* makeOmpRpcConnection({
            command: raw.command,
            args: raw.args,
            cwd: workspace,
            env: { ...environment, ...launch.env },
          });
          const configBefore = yield* fs.readFileString(path.join(agent, "config.yml"));
          const initial = ompRecord(yield* connection.request({ type: "get_state" }));
          const nativeThreadId = initial.sessionFile;
          assert(typeof nativeThreadId === "string" && nativeThreadId.length > 0);
          const control = (action: OmpControlAction) =>
            connection
              .request({
                type: "extension_request",
                name: "cox.omp.control",
                data: { nativeThreadId, action },
              })
              .pipe(Effect.map((value) => decodeResult(value)));

          const inspected = yield* control({ type: "inspect" });
          assert.equal(inspected.goalSupported, true);
          assert.equal(inspected.goal, null);
          assert.equal(inspected.queue?.steering.length, 0);
          assert.equal(inspected.queue?.followUp.length, 0);
          assert.equal(inspected.cacheWarming, undefined);
          assert.equal(inspected.autoRetry, undefined);
          assert.equal(inspected.retrying, false);
          assert.equal(inspected.steeringMode, "one-at-a-time");
          assert.equal(inspected.followUpMode, "one-at-a-time");
          assert.equal(inspected.interruptMode, "immediate");

          const beforeBlocked = modelRequests;
          const transcriptBefore = yield* fs
            .readFileString(nativeThreadId)
            .pipe(Effect.orElseSucceed(() => ""));
          for (const message of ["/loop 1 --while 'exit 0'", "/loop 1 --until 'exit 0'"]) {
            const refusal = yield* expectControlError(
              connection.request({ type: "prompt", message }),
            );
            assert.equal(
              refusal,
              "Loops with a shell condition can only be started from the loop controls.",
            );
          }
          for (const message of ["/text-tools on", "/text-tools off", "/text-tools reset"]) {
            const refusal = yield* expectControlError(
              connection.request({ type: "prompt", message }),
            );
            assert.equal(
              refusal,
              "Text tool calls can only be changed from the text tools controls.",
            );
          }
          assert.equal(modelRequests, beforeBlocked);
          assert.equal(
            yield* fs.readFileString(nativeThreadId).pipe(Effect.orElseSucceed(() => "")),
            transcriptBefore,
          );

          const created = yield* control({
            type: "goal",
            op: "create",
            objective: "Native objective",
            tokenBudget: 500,
          });
          assert.equal(created.goal?.objective, "Native objective");
          assert.equal(created.goal?.status, "active");
          assert.equal(created.goal?.tokenBudget, 500);
          assert.equal(created.goal?.tokensUsed, 0);
          const goalId = created.goal?.id;
          assert(goalId);
          const fetched = yield* control({ type: "goal", op: "get", expectedId: goalId });
          assert.equal(fetched.goal?.id, goalId);
          const stalePause = yield* expectControlError(
            control({ type: "goal", op: "pause", expectedId: "goal-stale" }),
          );
          assert(stalePause.includes("changed"));
          const stillActive = yield* control({ type: "inspect" });
          assert.equal(stillActive.goal?.status, "active");
          const paused = yield* control({ type: "goal", op: "pause", expectedId: goalId });
          assert.equal(paused.goal?.status, "paused");
          const resumed = yield* control({ type: "goal", op: "resume", expectedId: goalId });
          assert.equal(resumed.goal?.status, "active");
          const dropped = yield* control({ type: "goal", op: "drop", expectedId: goalId });
          assert.equal(dropped.goal, null);

          const cachedIdle = yield* control({ type: "cache", mode: "idle" });
          assert.equal(cachedIdle.cacheWarming, "idle");
          const cachedStreaming = yield* control({ type: "cache", mode: "streaming" });
          assert.equal(cachedStreaming.cacheWarming, "streaming");
          const cachedOff = yield* control({ type: "cache", mode: "off" });
          assert.equal(cachedOff.cacheWarming, "off");
          const retryOn = yield* control({ type: "retry", enabled: true });
          assert.equal(retryOn.autoRetry, true);
          const retryOff = yield* control({ type: "retry", enabled: false });
          assert.equal(retryOff.autoRetry, false);
          const retryAborted = yield* control({ type: "abortRetry" });
          assert.equal(retryAborted.autoRetry, false);

          const steering = yield* control({ type: "steeringMode", mode: "all" });
          assert.equal(steering.steeringMode, "all");
          const followUpMode = yield* control({ type: "followUpMode", mode: "all" });
          assert.equal(followUpMode.followUpMode, "all");
          const interrupt = yield* control({ type: "interruptMode", mode: "wait" });
          assert.equal(interrupt.interruptMode, "wait");
          assert.equal(yield* fs.readFileString(path.join(agent, "config.yml")), configBefore);

          yield* connection.request({ type: "prompt", message: "QA_HOLD" });
          yield* Effect.promise(() => held.promise);
          yield* connection.request({
            type: "prompt",
            message: "queued-remove",
            streamingBehavior: "followUp",
          });
          yield* connection.request({
            type: "prompt",
            message: "queued-promote",
            streamingBehavior: "followUp",
          });
          yield* Effect.gen(function* () {
            while (true) {
              const event = yield* Queue.take(connection.events);
              if (event.type !== "queue_update") continue;
              const followUp = Array.isArray(event.followUp) ? event.followUp : [];
              if (followUp.includes("queued-remove") && followUp.includes("queued-promote")) return;
            }
          }).pipe(Effect.timeout("10 seconds"));
          const queued = yield* control({ type: "inspect" });
          assert(
            queued.queue?.followUp.includes("queued-remove") === true &&
              queued.queue?.followUp.includes("queued-promote") === true,
          );
          const removed = yield* control({
            type: "remove",
            queue: "followUp",
            message: "queued-remove",
          });
          assert.equal(removed.queue?.followUp.includes("queued-remove"), false);
          assert.equal(removed.queue?.followUp.includes("queued-promote"), true);
          const promoted = yield* control({ type: "promote", message: "queued-promote" });
          assert.equal(promoted.queue?.followUp.includes("queued-promote"), false);
          const gone = yield* expectControlError(
            control({ type: "remove", queue: "followUp", message: "queued-remove" }),
          );
          assert(gone.includes("no longer queued"));
          if (slashSupported) {
            const beforeActiveLoopOff = modelRequests;
            const activeLoopOff = yield* connection
              .request({ type: "prompt", message: "/loop off" })
              .pipe(Effect.timeout("10 seconds"));
            assert.equal(ompRecord(activeLoopOff).agentInvoked, false);
            assert.equal(modelRequests, beforeActiveLoopOff);
          }
          yield* connection.terminate;
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("100 seconds")),
      );
    } finally {
      server.closeAllConnections();
      const closed = Promise.withResolvers<void>();
      server.close(() => closed.resolve());
      await closed.promise;
    }
  },
);
