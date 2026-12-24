// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Native fixture drives the omp CLI over raw RPC.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { OrchestrationV2OmpControlResult, type OmpControlAction } from "@t3tools/contracts";
import {
  type PiRpcError,
  type PiRpcRecord,
  type PiRpcTimeoutError,
} from "@t3tools/provider-pi/server";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { strict as assert } from "node:assert";
import { createServer, type ServerResponse } from "node:http";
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
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
});
const decodeModelRequest = Schema.decodeUnknownSync(ModelRequest);
type DecodedModelRequest = {
  readonly model: string;
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
  readonly tools?: ReadonlyArray<unknown> | undefined;
};

const expectControlError = Effect.fnUntraced(function* (
  effect: Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError>,
) {
  const failure = yield* Effect.flip(Effect.asVoid(effect));
  assert.equal(failure._tag, "PiRpcError");
  if (failure._tag !== "PiRpcError") throw failure;
  return failure.detail ?? "";
});

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof part.text === "string"
      )
        return part.text;
      return "";
    })
    .join("\n");
}

function lastUserText(messages: DecodedModelRequest["messages"]): string {
  return contentText(messages.findLast((message) => message.role === "user")?.content ?? "");
}

function toolNames(tools: DecodedModelRequest["tools"]): string[] {
  return (tools ?? []).flatMap((tool) => {
    if (typeof tool !== "object" || tool === null || !("function" in tool)) return [];
    const fn = tool.function;
    if (typeof fn !== "object" || fn === null || !("name" in fn)) return [];
    return typeof fn.name === "string" ? [fn.name] : [];
  });
}

function sseChunk(id: string, delta: object, finish: string | null): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: 1,
    model: "fixture",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

function writeTextResponse(response: ServerResponse, text: string, id: string): void {
  if (!response.headersSent) response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(sseChunk(id, { role: "assistant", content: text }, null));
  response.write(sseChunk(id, {}, "stop"));
  response.end("data: [DONE]\n\n");
}

it.skipIf(!nativeOmpLauncher)(
  "controls native goal budgets, loop limits, conditions, pause resume off and session isolation",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const requests: DecodedModelRequest[] = [];
    const pauseSeen = Promise.withResolvers<void>();
    const resumeSeen = Promise.withResolvers<void>();
    let resumeResponse: ServerResponse | undefined;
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
        requests.push(parsed);
        const user = lastUserText(parsed.messages);
        if (user.includes("QA_LOOP_PAUSE")) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          pauseSeen.resolve();
          return;
        }
        if (user.includes("QA_LOOP_RESUME")) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          resumeResponse = response;
          resumeSeen.resolve();
          return;
        }
        writeTextResponse(response, "Fixture reply.", `fixture-${requests.length}`);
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
          const temporary = yield* nativeFixtureDirectory("omp-loop-native-");
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(agent, { recursive: true });
          yield* fs.makeDirectory(workspace, { recursive: true });
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            JSON.stringify({
              modelRoles: { default: "fixture/fixture" },
              retry: { enabled: false, maxRetries: 0 },
            }),
          );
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
          const initial = ompRecord(yield* connection.request({ type: "get_state" }));
          const nativeThreadId = initial.sessionFile;
          assert(typeof nativeThreadId === "string" && nativeThreadId.length > 0);
          const control = (action: OmpControlAction, threadId: string = nativeThreadId) =>
            connection
              .request({
                type: "extension_request",
                name: "cox.omp.control",
                data: { nativeThreadId: threadId, action },
              })
              .pipe(Effect.map((value) => decodeResult(value)));
          const waitForEvent = (predicate: (event: PiRpcRecord) => boolean) =>
            Effect.gen(function* () {
              while (true) {
                const record = ompRecord(yield* Queue.take(connection.events));
                if (predicate(record)) return record;
              }
            }).pipe(Effect.timeout("30 seconds"));

          if (!slashSupported) {
            const inspected = yield* control({ type: "inspect" });
            assert.equal(inspected.loop, undefined);
            const unsupportedLoop = yield* expectControlError(
              control({ type: "loopStart", limit: { kind: "iterations", iterations: 1 } }),
            );
            assert(unsupportedLoop.includes("does not support loop controls"));
            const created = yield* control({
              type: "goal",
              op: "create",
              objective: "Old version budget goal",
            });
            assert.equal(created.goal?.status, "active");
            const goalId = created.goal?.id;
            assert(goalId);
            const unsupportedBudget = yield* expectControlError(
              control({ type: "goalBudget", expectedId: goalId, tokenBudget: 50 }),
            );
            assert(unsupportedBudget.includes("does not support native slash controls"));
            assert.equal(requests.length, 0);
            yield* connection.terminate;
            return;
          }

          const created = yield* control({
            type: "goal",
            op: "create",
            objective: "Native budget goal",
            tokenBudget: 500,
          });
          assert.equal(created.goal?.objective, "Native budget goal");
          assert.equal(created.goal?.status, "active");
          assert.equal(created.goal?.tokenBudget, 500);
          const goalId = created.goal?.id;
          assert(goalId);
          assert.equal(requests.length, 0);
          const staleBudget = yield* expectControlError(
            control({ type: "goalBudget", expectedId: "goal-stale", tokenBudget: 200 }),
          );
          assert(staleBudget.includes("changed"));
          const updated = yield* control({
            type: "goalBudget",
            expectedId: goalId,
            tokenBudget: 120,
          });
          assert.equal(updated.goal?.id, goalId);
          assert.equal(updated.goal?.tokenBudget, 120);
          let state = ompRecord(yield* connection.request({ type: "get_state" }));
          let rawGoal = ompRecord(ompRecord(state.goal).goal);
          assert.equal(rawGoal.tokenBudget, 120);
          const cleared = yield* control({
            type: "goalBudget",
            expectedId: goalId,
            tokenBudget: null,
          });
          assert.equal(cleared.goal?.id, goalId);
          assert.equal(cleared.goal?.tokenBudget, undefined);
          if (cleared.goal !== null)
            assert.equal(Object.hasOwn(cleared.goal, "tokenBudget"), false);
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          rawGoal = ompRecord(ompRecord(state.goal).goal);
          assert.equal(Object.hasOwn(rawGoal, "tokenBudget"), false);
          assert.equal(requests.length, 0);
          const dropped = yield* control({ type: "goal", op: "drop", expectedId: goalId });
          assert.equal(dropped.goal, null);
          assert.equal(requests.length, 0);

          let before = requests.length;
          const iterations = yield* control({
            type: "loopStart",
            limit: { kind: "iterations", iterations: 1 },
          });
          assert.equal(iterations.loop?.state, "waiting");
          assert.deepEqual(iterations.loop?.limit, {
            kind: "iterations",
            initial: 1,
            remaining: 1,
          });
          assert.equal(iterations.loop?.condition, undefined);
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          assert.deepEqual(ompRecord(state.loop).limit, {
            kind: "iterations",
            initial: 1,
            remaining: 1,
          });
          assert.equal(ompRecord(state.loop).state, "waiting");
          assert.equal(requests.length, before);
          const waitingPause = yield* expectControlError(control({ type: "loopPause" }));
          assert(waitingPause.includes("waiting for a prompt"));
          assert.equal(requests.length, before);
          yield* connection.request({ type: "prompt", message: "QA_LOOP_TURN" });
          const limitNotice = yield* waitForEvent(
            (event) =>
              event.type === "notice" &&
              event.source === "loop" &&
              typeof event.message === "string" &&
              event.message.includes("Loop limit reached"),
          );
          assert(typeof limitNotice.message === "string");
          assert.equal(requests.length, before + 2);
          assert(
            requests.every((request) => JSON.stringify(request.messages).includes("QA_LOOP_TURN")),
          );
          const afterIterations = yield* control({ type: "inspect" });
          assert.equal(afterIterations.loop, null);
          assert(afterIterations.loopNotice?.includes("Loop limit reached"));
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          assert.equal(state.loop, null);

          before = requests.length;
          const durationArm = yield* control({
            type: "loopStart",
            limit: { kind: "duration", seconds: 60 },
            condition: { command: "exit 0", until: true },
          });
          assert.equal(durationArm.loop?.state, "waiting");
          const durationLimit = durationArm.loop?.limit;
          if (durationLimit?.kind !== "duration") throw new Error("Expected a duration loop limit");
          assert.equal(durationLimit.durationMs, 60_000);
          assert.equal(typeof durationLimit.deadlineMs, "number");
          assert(Number.isFinite(durationLimit.deadlineMs));
          assert(durationLimit.deadlineMs > durationLimit.durationMs);
          assert.deepEqual(durationArm.loop?.condition, { command: "exit 0", until: true });
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          const durationState = ompRecord(state.loop);
          assert.equal(durationState.state, "waiting");
          assert.deepEqual(durationState.condition, { command: "exit 0", until: true });
          const durationStateLimit = ompRecord(durationState.limit);
          assert.equal(durationStateLimit.kind, "duration");
          assert.equal(durationStateLimit.durationMs, 60_000);
          assert.equal(durationStateLimit.deadlineMs, durationLimit.deadlineMs);
          assert.equal(requests.length, before);
          yield* connection.request({ type: "prompt", message: "QA_LOOP_UNTIL" });
          const untilNotice = yield* waitForEvent(
            (event) =>
              event.type === "notice" &&
              event.source === "loop" &&
              typeof event.message === "string" &&
              event.message.includes("is now satisfied"),
          );
          assert(typeof untilNotice.message === "string" && untilNotice.message.includes("exit 0"));
          assert.equal(requests.length, before + 1);
          const afterUntil = yield* control({ type: "inspect" });
          assert.equal(afterUntil.loop, null);
          assert(afterUntil.loopNotice?.includes("is now satisfied"));

          before = requests.length;
          const whileArm = yield* control({
            type: "loopStart",
            limit: { kind: "iterations", iterations: 5 },
            condition: { command: "exit 1", until: false },
          });
          assert.equal(whileArm.loop?.state, "waiting");
          assert.deepEqual(whileArm.loop?.limit, {
            kind: "iterations",
            initial: 5,
            remaining: 5,
          });
          assert.deepEqual(whileArm.loop?.condition, { command: "exit 1", until: false });
          yield* connection.request({ type: "prompt", message: "QA_LOOP_WHILE" });
          const whileNotice = yield* waitForEvent(
            (event) =>
              event.type === "notice" &&
              event.source === "loop" &&
              typeof event.message === "string" &&
              event.message.includes("no longer holds"),
          );
          assert(typeof whileNotice.message === "string" && whileNotice.message.includes("exit 1"));
          assert.equal(requests.length, before + 1);
          const afterWhile = yield* control({ type: "inspect" });
          assert.equal(afterWhile.loop, null);
          assert(afterWhile.loopNotice?.includes("no longer holds"));

          before = requests.length;
          const pauseArm = yield* control({
            type: "loopStart",
            limit: { kind: "iterations", iterations: 2 },
          });
          assert.equal(pauseArm.loop?.state, "waiting");
          assert.deepEqual(pauseArm.loop?.limit, {
            kind: "iterations",
            initial: 2,
            remaining: 2,
          });
          yield* connection.request({ type: "prompt", message: "QA_LOOP_PAUSE" });
          yield* Effect.promise(() => pauseSeen.promise);
          assert.equal(requests.length, before + 1);
          const running = yield* control({ type: "inspect" });
          assert.equal(running.loop?.state, "running");
          assert.deepEqual(running.loop?.limit, {
            kind: "iterations",
            initial: 2,
            remaining: 2,
          });
          const paused = yield* control({ type: "loopPause" });
          assert.equal(paused.loop?.state, "paused");
          assert.deepEqual(paused.loop?.limit, {
            kind: "iterations",
            initial: 2,
            remaining: 2,
          });
          assert.equal(requests.length, before + 1);
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          assert.equal(ompRecord(state.loop).state, "paused");
          yield* connection.request({ type: "prompt", message: "QA_LOOP_RESUME" });
          yield* Effect.promise(() => resumeSeen.promise);
          assert.equal(requests.length, before + 2);
          const resumed = yield* control({ type: "inspect" });
          assert.equal(resumed.loop?.state, "running");
          assert.deepEqual(resumed.loop?.limit, {
            kind: "iterations",
            initial: 2,
            remaining: 2,
          });
          assert.equal(requests.length, before + 2);
          const off = yield* control({ type: "loopOff" }).pipe(Effect.timeout("10 seconds"));
          assert.equal(off.loop, null);
          assert.equal(requests.length, before + 2);
          state = ompRecord(yield* connection.request({ type: "get_state" }));
          assert.equal(state.loop, null);
          assert.equal(state.isStreaming, true);
          if (resumeResponse === undefined) throw new Error("Expected a held loop resume response");
          writeTextResponse(resumeResponse, "Resumed fixture reply.", "resume-fixture");
          yield* waitForEvent(
            (event) =>
              event.type === "agent_end" &&
              JSON.stringify(event.messages ?? []).includes("Resumed fixture reply."),
          );
          assert.equal(requests.length, before + 2);
          const afterOff = yield* control({ type: "inspect" });
          assert.equal(afterOff.loop, null);
          const idleOff = yield* control({ type: "loopOff" });
          assert.equal(idleOff.loop, null);
          assert.equal(requests.length, before + 2);

          before = requests.length;
          const sessionGoal = yield* control({
            type: "goal",
            op: "create",
            objective: "Session isolated goal",
            tokenBudget: 300,
          });
          assert.equal(sessionGoal.goal?.status, "active");
          assert.equal(requests.length, before);
          const sessionLoop = yield* control({
            type: "loopStart",
            limit: { kind: "iterations", iterations: 3 },
          });
          assert.equal(sessionLoop.loop?.state, "waiting");
          assert.equal(requests.length, before);
          yield* connection.request({ type: "new_session" });
          const nextState = ompRecord(yield* connection.request({ type: "get_state" }));
          const nextThreadId = nextState.sessionFile;
          assert(typeof nextThreadId === "string" && nextThreadId.length > 0);
          assert.notEqual(nextThreadId, nativeThreadId);
          assert.equal(nextState.goal, null);
          assert.equal(nextState.loop, null);
          const clean = yield* control({ type: "inspect" }, nextThreadId);
          assert.equal(clean.goal, null);
          assert.equal(clean.loop, null);
          const staleSession = yield* expectControlError(
            control({ type: "inspect" }, nativeThreadId),
          );
          assert(staleSession.includes("no longer active"));
          assert.equal(requests.length, before);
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

it.skipIf(!nativeOmpLauncher)(
  "starts the guided-goal interview as a model prompt and controls native text tools",
  async () => {
    const launcher = nativeOmpLauncher;
    assert(launcher);
    const requests: DecodedModelRequest[] = [];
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
        requests.push(parsed);
        writeTextResponse(response, "Interview question fixture.", `fixture-${requests.length}`);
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
          const temporary = yield* nativeFixtureDirectory("omp-guided-native-");
          const agent = path.join(temporary, "agent");
          const workspace = path.join(temporary, "workspace");
          yield* fs.makeDirectory(agent, { recursive: true });
          yield* fs.makeDirectory(workspace, { recursive: true });
          yield* fs.writeFileString(
            path.join(agent, "config.yml"),
            JSON.stringify({
              modelRoles: { default: "fixture/fixture" },
              retry: { enabled: false, maxRetries: 0 },
            }),
          );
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
          const textToolsSupported = compareSemverVersions(version, "19.8.12") >= 0;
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
          const waitForEvent = (predicate: (event: PiRpcRecord) => boolean) =>
            Effect.gen(function* () {
              while (true) {
                const record = ompRecord(yield* Queue.take(connection.events));
                if (predicate(record)) return record;
              }
            }).pipe(Effect.timeout("30 seconds"));

          const rough = "Build a native guided loop";
          const beforeGuided = requests.length;
          if (slashSupported) {
            yield* connection.request({
              type: "prompt",
              message: `/guided-goal ${rough}`,
            });
            yield* waitForEvent(
              (event) =>
                event.type === "agent_end" &&
                JSON.stringify(event.messages ?? []).includes("Interview question fixture."),
            );
            assert.equal(requests.length, beforeGuided + 1);
            const interview = requests.at(-1);
            assert(interview);
            const user = lastUserText(interview.messages);
            assert(user.includes("one persistent autonomous objective loop"));
            assert(user.includes("Before other work, interview in normal conversation"));
            assert(user.includes("<rough-goal>"));
            assert(user.includes(rough));
            assert(!user.includes(`/guided-goal ${rough}`));
            assert.notEqual(user.trim(), `/guided-goal ${rough}`);
            assert(toolNames(interview.tools).includes("goal"));
          }

          const model = "fixture/fixture";
          if (!slashSupported) {
            const unsupported = yield* expectControlError(
              control({ type: "textTools", op: "status", expectedModel: model }),
            );
            assert(unsupported.includes("does not support native slash controls"));
            assert.equal(requests.length, beforeGuided);
          } else if (!textToolsSupported) {
            const unsupported = yield* expectControlError(
              control({ type: "textTools", op: "status", expectedModel: model }),
            );
            assert(unsupported.includes("does not advertise the text-tools command"));
            assert.equal(requests.length, beforeGuided + 1);
          } else {
            const inspected = yield* control({ type: "inspect" });
            assert.equal(inspected.textToolsModel, model);
            const beforeTools = requests.length;
            const status = yield* control({
              type: "textTools",
              op: "status",
              expectedModel: model,
            });
            assert.equal(status.textToolsModel, model);
            assert(typeof status.textToolsStatus === "string");
            assert(status.textToolsStatus.includes("Text tool calls for fixture/fixture"));
            assert(status.textToolsStatus.includes("off"));
            assert.equal(requests.length, beforeTools);
            const mismatch = yield* expectControlError(
              control({ type: "textTools", op: "status", expectedModel: "fixture/other" }),
            );
            assert(mismatch.includes("model changed"));
            assert.equal(requests.length, beforeTools);
            const on = yield* control({ type: "textTools", op: "on", expectedModel: model });
            assert.equal(on.textToolsModel, model);
            assert(typeof on.textToolsStatus === "string");
            assert(on.textToolsStatus.includes("on (dangerous)"));
            assert.equal(requests.length, beforeTools);
            const off = yield* control({ type: "textTools", op: "off", expectedModel: model });
            assert.equal(off.textToolsModel, model);
            assert(typeof off.textToolsStatus === "string");
            assert(off.textToolsStatus.includes("off, set for this model"));
            assert.equal(requests.length, beforeTools);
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
