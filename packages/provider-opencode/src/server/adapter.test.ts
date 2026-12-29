import * as Digest from "effect/crypto/Digest";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Exercise HTTP authentication with the real SDK.
import * as NodeHttp from "node:http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { OpencodeClient, ToolPart } from "@opencode-ai/sdk/v2";
import {
  CheckpointId,
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  MessageId,
  ThreadId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import { OpenCodeSettings } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as TestClock from "effect/testing/TestClock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import type * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";

import {
  advanceOpenCodePromptAdmission,
  cancelOpenCodePromptAdmission,
  openCodeBoundaryAfterProviderTurn,
  openCodeChildPermissionRules,
  openCodePermissionRules,
  makeOpenCodeProtocolLogger,
  makeOpenCodeAdapterV2,
  OPENCODE_PROVIDER,
  reconcileOpenCodePromptAdmissionStatus,
} from "./adapter.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeEventNdjsonLogStore } from "../../../../apps/server/src/provider/EventNdjsonLogger.ts";

const encodeUnknownJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeNativeProtocolLog = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.Struct({
        payload: Schema.Struct({ method: Schema.String, messageKind: Schema.String }),
      }),
    }),
  ),
);
const decodeOpenCodeSettings = Schema.decodeEffect(OpenCodeSettings);
const OPEN_CODE_TEST_SETTINGS = Schema.decodeSync(OpenCodeSettings)({
  serverUrl: "http://test.invalid",
});

function promiseGate<A>() {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function asyncEventStream() {
  const values: Array<{ value: unknown; handled: ReturnType<typeof promiseGate<void>> }> = [];
  const waiters: Array<(value: IteratorResult<unknown>) => void> = [];
  let previousHandled: ReturnType<typeof promiseGate<void>> | undefined;
  let closed = false;
  return {
    close() {
      closed = true;
      for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined });
    },
    push(value: unknown) {
      const handled = promiseGate<void>();
      const waiter = waiters.shift();
      if (waiter) {
        previousHandled = handled;
        waiter({ done: false, value });
      } else values.push({ value, handled });
      return handled.promise;
    },
    stream: {
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            previousHandled?.resolve();
            if (closed) return Promise.resolve({ done: true as const, value: undefined });
            const entry = values.shift();
            if (entry !== undefined) {
              previousHandled = entry.handled;
              return Promise.resolve({ done: false as const, value: entry.value });
            }
            return new Promise<IteratorResult<unknown>>((resolve) => waiters.push(resolve));
          },
        };
      },
    },
  };
}

const OPENCODE_TEST_SETTINGS = Schema.decodeSync(OpenCodeSettings)({});

const layerSession = Layer.merge(IdAllocator.layer, McpProviderSessions.layer).pipe(
  Layer.provide(NodeCrypto.layerSecureRandom),
);

function runtimePolicy(
  runtimeMode: ProviderAdapter.ProviderAdapterV2RuntimePolicy["runtimeMode"],
  override: Partial<ProviderAdapter.ProviderAdapterV2RuntimePolicy> = {},
): ProviderAdapter.ProviderAdapterV2RuntimePolicy {
  return ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode,
    interactionMode: "default",
    cwd: null,
    ...override,
  });
}

function permissionAction(rules: ReturnType<typeof openCodePermissionRules>, permission: string) {
  return rules.findLast((rule) => rule.permission === "*" || rule.permission === permission)
    ?.action;
}

function providerTurn(input: {
  readonly id: string;
  readonly ordinal: number;
  readonly nativeId: string | null;
}): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: ProviderThreadId.make("provider-thread:opencode-test"),
    nodeId: NodeId.make(`node:${input.id}`),
    runAttemptId: null,
    nativeTurnRef:
      input.nativeId === null
        ? null
        : { driver: OPENCODE_PROVIDER, nativeId: input.nativeId, strength: "weak" },
    ordinal: input.ordinal,
    status: "completed",
    startedAt: null,
    completedAt: null,
  };
}

// Turns reach orchestration only as `provider_turn.updated` events, so tests read them there.
function trackProviderTurns(
  runtime: Pick<ProviderAdapter.ProviderAdapterV2SessionRuntime, "events">,
) {
  const turns = new Map<string, OrchestrationV2ProviderTurn>();
  const events = runtime.events.pipe(
    Stream.tap((event) =>
      Effect.sync(() => {
        if (event.type === "provider_turn.updated") {
          turns.set(event.providerTurn.id, event.providerTurn);
        }
      }),
    ),
  );
  const awaitTurns = Effect.fnUntraced(function* (
    predicate: (turns: ReadonlyArray<OrchestrationV2ProviderTurn>) => boolean,
  ) {
    const seen = () => [...turns.values()];
    if (!predicate(seen())) {
      yield* events.pipe(
        Stream.takeUntil(() => predicate(seen())),
        Stream.runDrain,
      );
    }
    return seen();
  });
  const awaitLatestTurn = (
    predicate: (turn: OrchestrationV2ProviderTurn) => boolean = () => true,
  ) =>
    awaitTurns((seen) => seen.length > 0 && predicate(seen.at(-1)!)).pipe(
      Effect.map((seen) => seen.at(-1)!),
    );
  return { events, awaitTurns, awaitLatestTurn };
}

const makeOpenCodeRuntimeHarness = Effect.fn("makeOpenCodeRuntimeHarness")(function* (
  suffix: string,
  nativeSessionId: string,
  client: object,
  {
    host,
    external,
    ...logging
  }: {
    readonly host?: Partial<ProviderHost.ProviderHost["Service"]>;
    readonly nativeEventLogger?: ProviderEventLoggers.EventNdjsonLogger;
    readonly external?: boolean;
  } = {},
  turnSettings: { readonly backgroundCompaction?: boolean | Effect.Effect<boolean> } = {},
) {
  const instanceId = ProviderInstanceId.make(`opencode-${suffix}`);
  const threadId = ThreadId.make(`thread-opencode-${suffix}`);
  const modelSelection = {
    instanceId,
    model: "anthropic/claude-sonnet",
    options: [],
  };
  const policy = runtimePolicy("full-access", { cwd: "/workspace" });
  const adapter = yield* makeOpenCodeAdapterV2({
    instanceId,
    settings: OPEN_CODE_TEST_SETTINGS,
    environment: {},
    ...logging,
  }).pipe(
    Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
      connectToOpenCodeServer: () =>
        Effect.succeed({
          url: "http://test.invalid",
          external: external ?? true,
          exitCode: Effect.never,
        }),
      createOpenCodeSdkClient: () => client,
    } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
    Effect.provideService(ProviderHost.ProviderHost, {
      paths: { cwd: "/workspace" },
      resolveAttachmentPath: () => null,
      ...host,
    } as unknown as ProviderHost.ProviderHost["Service"]),
    Effect.provide(NodeServices.layer),
  );
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`session-opencode-${suffix}`),
    modelSelection,
    runtimePolicy: policy,
    backgroundCompaction: Effect.isEffect(turnSettings.backgroundCompaction)
      ? turnSettings.backgroundCompaction
      : Effect.succeed(turnSettings.backgroundCompaction ?? false),
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy: policy,
  });
  const now = yield* DateTime.now;
  const startTurn = (
    text = "hello",
    startProviderThread: OrchestrationV2ProviderThread = providerThread,
    turnPolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy = policy,
  ) =>
    runtime.startTurn({
      appThread: {
        id: threadId,
        projectId: ProjectId.make(`project-opencode-${suffix}`),
        title: suffix,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make(`run-opencode-${suffix}`),
      runOrdinal: 1,
      providerTurnOrdinal: 1,
      attemptId: RunAttemptId.make(`attempt-opencode-${suffix}`),
      rootNodeId: NodeId.make(`node-opencode-${suffix}`),
      providerThread: startProviderThread,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`message-opencode-${suffix}`),
        text,
        attachments: [],
      },
      modelSelection,
      runtimePolicy: turnPolicy,
    });
  return {
    ...trackProviderTurns(runtime),
    modelSelection,
    nativeSessionId,
    now,
    policy,
    providerThread,
    runId: RunId.make(`run-opencode-${suffix}`),
    runtime,
    startTurn,
    threadId,
  };
});

const NATIVE_MODEL = { providerID: "anthropic", modelID: "claude-sonnet" };

function nativeUser(id: string, text: string, model = NATIVE_MODEL) {
  return {
    info: { id, role: "user", time: { created: 1 }, agent: "build", model },
    parts: [{ type: "text", text }],
  };
}

function nativeAssistant(
  id: string,
  parts: ReadonlyArray<Record<string, unknown>>,
  info: Record<string, unknown> = {},
) {
  return { info: { id, role: "assistant", time: { created: 1, completed: 2 }, ...info }, parts };
}

function compactedCopy(prefix: string, copied: number, keptFrom?: number) {
  return [
    ...BACKGROUND_COMPACTION_SOURCE.slice(0, copied).map(({ info, parts }, index) => ({
      info: { ...info, id: `${prefix}-${index}` },
      parts,
    })),
    {
      info: { id: `${prefix}-compaction`, role: "user", time: { created: 3 }, agent: "build" },
      parts: [
        {
          type: "compaction",
          auto: false,
          ...(keptFrom === undefined ? {} : { tail_start_id: `${prefix}-${keptFrom}` }),
        },
      ],
    },
    nativeAssistant(`${prefix}-summary`, [{ type: "text", text: "summary" }], {
      summary: true,
      finish: "stop",
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    }),
  ];
}

// Source with a completed step at msg-4; what follows it is the tail.
const BACKGROUND_COMPACTION_SOURCE = [
  nativeUser("msg-1", "remember the code"),
  nativeAssistant("msg-2", [
    { type: "text", text: "ok" },
    { type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" },
  ]),
  nativeUser("msg-3", "run the tests"),
  nativeAssistant("msg-4", [{ type: "text", text: "running them" }]),
];

const makeBackgroundCompactionHarness = Effect.fn("makeBackgroundCompactionHarness")(function* (
  suffix: string,
  fixture: {
    readonly source: ReadonlyArray<unknown>;
    readonly copy: ReadonlyArray<unknown>;
    readonly sourceRevert?: boolean;
    readonly onCopyDelete?: () => void;
    readonly onCopyAbort?: (stored: Map<string, ReadonlyArray<unknown>>, id: string) => void;
    readonly copyHasChild?: boolean;
    readonly duringTurn?: boolean;
    readonly onPrompt?: (
      events: ReturnType<typeof asyncEventStream>,
      part: { text: string; metadata?: unknown },
    ) => Promise<unknown>;
    readonly limit?: { readonly context: number; readonly output: number } | null;
  },
) {
  const sourceId = `bg-${suffix}`;
  const copyId = `bg-${suffix}-copy`;
  const calls = {
    fork: [] as Array<unknown>,
    summarize: [] as Array<unknown>,
    prompt: [] as Array<{ readonly sessionID: string; readonly [key: string]: unknown }>,
    promptAsync: [] as Array<{ readonly sessionID: string }>,
    abort: 0,
  };
  const sessions = new Map<string, ReadonlyArray<unknown>>([
    [sourceId, fixture.duringTurn ? fixture.source : BACKGROUND_COMPACTION_SOURCE],
    [copyId, fixture.copy.slice(0, -2)],
  ]);
  const nativeEvents = asyncEventStream();
  const harness = yield* makeOpenCodeRuntimeHarness(
    suffix,
    sourceId,
    {
      event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
      config: { get: async () => ({ data: {} }) },
      provider: {
        list: async () => ({
          data: {
            all: [
              {
                id: NATIVE_MODEL.providerID,
                models: {
                  [NATIVE_MODEL.modelID]: {
                    limit:
                      fixture.limit === null
                        ? undefined
                        : (fixture.limit ?? { context: 200_000, output: 32_000 }),
                  },
                },
              },
            ],
          },
        }),
      },
      session: {
        create: async () => ({ data: { id: sourceId, time: { created: 1, updated: 1 } } }),
        get: async ({ sessionID }: { sessionID: string }) => ({
          data: {
            id: sessionID,
            time: { created: 1, updated: 1 },
            ...(sessionID === sourceId && calls.summarize.length > 0 && fixture.sourceRevert
              ? { revert: { messageID: "msg-3" } }
              : {}),
          },
        }),
        update: async () => ({ data: {} }),
        messages: async ({ sessionID }: { sessionID: string }) => ({
          data: sessions.get(sessionID) ?? [],
        }),
        // The first fork is the compaction copy; later ones copy what precedes messageID.
        fork: async (input: { readonly sessionID: string; readonly messageID?: string }) => {
          calls.fork.push(input);
          if (calls.summarize.length === 0) {
            return { data: { id: copyId, time: { created: 1, updated: 1 } } };
          }
          const id = `${sourceId}-fork-${calls.fork.length}`;
          const messages = (sessions.get(input.sessionID) ?? []) as ReadonlyArray<{
            readonly info: { readonly id: string };
          }>;
          const end = messages.findIndex((message) => message.info.id === input.messageID);
          const retained = end < 0 ? messages : messages.slice(0, end);
          sessions.set(
            id,
            retained.map((message, i) => ({
              ...message,
              info: { ...message.info, id: `${id}-msg-${i}` },
            })),
          );
          return { data: { id, time: { created: 1, updated: 1 } } };
        },
        summarize: async (input: unknown) => {
          calls.summarize.push(input);
          sessions.set(copyId, fixture.copy);
          return { data: true };
        },
        prompt: async (input: {
          readonly sessionID: string;
          readonly messageID: string;
          readonly parts: ReadonlyArray<{ text: string; metadata?: unknown }>;
        }) => {
          calls.prompt.push(input);
          await fixture.onPrompt?.(nativeEvents, input.parts[0]!);
          sessions.set(input.sessionID, [
            ...(sessions.get(input.sessionID) ?? []),
            {
              info: { id: input.messageID, role: "user", time: { created: 4 } },
              parts: input.parts,
            },
          ]);
          return { data: {} };
        },
        promptAsync: async (input: { readonly sessionID: string }) => {
          calls.promptAsync.push(input);
          return { data: true };
        },
        abort: async ({ sessionID }: { sessionID: string }) => {
          if (sessionID === copyId) fixture.onCopyAbort?.(sessions, sessionID);
          calls.abort += 1;
          return { data: true };
        },
        delete: async ({ sessionID }: { sessionID: string }) => {
          if (sessionID === copyId) fixture.onCopyDelete?.();
          sessions.delete(sessionID);
          return { data: true };
        },
        children: async ({ sessionID }: { sessionID: string }) => ({
          data: sessionID === copyId && fixture.copyHasChild ? [{ id: "child" }] : [],
        }),
      },
    },
    {},
    { backgroundCompaction: true },
  );

  if (fixture.duringTurn) yield* harness.startTurn("run the tests");
  const prepared = yield* harness.runtime.prepareCompaction!({
    providerThread: harness.providerThread,
    modelSelection: harness.modelSelection,
  });
  assert(prepared !== null);
  sessions.set(sourceId, fixture.source);
  if (!fixture.duringTurn) calls.fork.length = 0;
  return { ...harness, calls, copyId, nativeEvents, prepared, sessions, sourceId };
});

describe("OpenCodeAdapterV2", () => {
  it.effect.each([
    {
      message: "<none>",
      statusCode: 503,
      responseBody: "<title> Service\n unavailable </title>",
      expected: "Service unavailable (HTTP 503).",
    },
    {
      message: " <NoNe> ",
      statusCode: 502,
      responseBody: "bad gateway",
      expected: "The model provider failed the request (HTTP 502).",
    },
    {
      message: "<none>",
      expected: "The model provider failed the request and did not include an error message.",
    },
    {
      message: "provider says no",
      statusCode: 503,
      responseBody: "<title>Unavailable</title>",
      expected: "provider says no",
    },
    {
      message: "<none>",
      statusCode: 503,
      responseBody: "<title>https://user:secret@example.com/error?token=secret</title>",
      expected: "https://example.com/error (HTTP 503).",
    },
  ])("reports readable and sanitized session and turn failures: $expected", (sample) =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const harness = yield* makeOpenCodeRuntimeHarness("provider-error", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.error",
          properties: { sessionID: "root", error: { name: "APIError", data: sample } },
        }),
      );
      const events = yield* Fiber.join(received);
      const session = events.findLast((event) => event.type === "provider_session.updated");
      const terminal = events.findLast((event) => event.type === "turn.terminal");
      assert.strictEqual(session?.providerSession.lastError, sample.expected);
      assert.strictEqual(terminal?.failure?.message, sample.expected);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("starts user MCP servers side by side and waits one timeout window for a hang", () =>
    Effect.gen(function* () {
      const suffix = "mcp-side-by-side";
      const threadId = ThreadId.make(`thread-opencode-${suffix}`);
      const instanceId = ProviderInstanceId.make(`opencode-${suffix}`);
      const added: Array<string> = [];
      const mcp = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.addFinalizer(() => mcp.clear(threadId));
      yield* mcp.set({
        environmentId: EnvironmentId.make("environment-opencode-mcp"),
        threadId,
        providerSessionId: `session-opencode-${suffix}`,
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:4773/mcp",
        authorizationHeader: "Bearer credential",
        browserToolsAvailable: false,
        tools: {
          servers: ["hangs", "reports"].map((name) => ({
            name,
            transport: { type: "stdio" as const, command: `${name}-mcp`, args: [], env: [] },
          })),
          disabledSkills: [],
          fingerprint: "hangs,reports",
        },
      });
      const opened = yield* makeOpenCodeRuntimeHarness(
        suffix,
        "root",
        {
          event: { subscribe: async () => ({ stream: asyncEventStream().stream }) },
          session: {
            create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
            promptAsync: async () => ({ data: true }),
            abort: async () => ({ data: true }),
            children: async () => ({ data: [] }),
          },
          mcp: {
            add: async ({ name }: { name: string }) => {
              added.push(name);
              if (name === "hangs") await new Promise<never>(() => {});
              return { data: { [name]: { status: "connected" } } };
            },
          },
        },
        { external: false },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("11 seconds");
      yield* Fiber.join(opened);
      assert.deepEqual(added, ["cox", "hangs", "reports"]);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("keeps the first line's indentation of a multi-line prompt", () =>
    Effect.gen(function* () {
      const fragment = '    if ready:\n        print("go")';
      const sent: unknown[] = [];
      const harness = yield* makeOpenCodeRuntimeHarness("prompt-indentation", "root", {
        event: { subscribe: async () => ({ stream: asyncEventStream().stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async (input: { parts: unknown }) => {
            sent.push(input.parts);
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn(`\n${fragment}\n`);
      assert.deepEqual(sent, [[{ type: "text", text: fragment }]]);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("classifies APIError 429 as a usage limit", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const harness = yield* makeOpenCodeRuntimeHarness("usage-limit", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.error",
          properties: {
            sessionID: "root",
            error: {
              name: "APIError",
              data: {
                message: "Provider rejected request",
                statusCode: 429,
                isRetryable: true,
              },
            },
          },
        }),
      );
      const terminal = (yield* Fiber.join(received)).find(
        (event) => event.type === "turn.terminal",
      );
      assert.equal(terminal?.status, "failed");
      assert.equal(terminal?.failure?.class, "usage_limit");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("surfaces usage-limit retries with their reset time", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      let promptId = "";
      const harness = yield* makeOpenCodeRuntimeHarness("usage-limit-retry", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async (input: { messageID: string }) => {
            promptId = input.messageID;
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn("hello");
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      const freeTierMessage =
        "You've used today's free messages. They reset at Dec 19, 2026, 10:21 PM.";
      const next = DateTime.toEpochMillis(yield* DateTime.now) + 3_600_000;
      const retry = (message: string, attempt: number) => ({
        type: "session.status",
        properties: {
          sessionID: "root",
          status: { type: "retry", attempt, message, next },
        },
      });
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: promptId, sessionID: "root", role: "user", time: { created: 1 } },
        },
      });
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "busy" } },
      });
      yield* push(retry(freeTierMessage, 2));
      yield* push({
        type: "message.part.updated",
        properties: {
          sessionID: "root",
          part: {
            id: "part-recovered",
            sessionID: "root",
            messageID: "assistant",
            type: "text",
            text: "Recovered",
            time: { start: 4, end: 5 },
          },
        },
      });
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "idle" } },
      });
      const events = yield* Fiber.join(received);
      const items = events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "error"
          ? [event.turnItem]
          : [],
      );
      const running = items.find((item) => item.status === "running");
      assert.isDefined(running);
      assert.equal(running!.failure.class, "usage_limit");
      assert.equal(running!.failure.message, freeTierMessage);
      assert.isUndefined(running!.failure.resetAt);
      assert.equal(running!.retry?.attempt, 2);
      assert.isAbove(running!.retry?.retryDelayMs ?? 0, 3_500_000);
      const recovered = items.find((item) => item.status === "completed");
      assert.equal(recovered?.id, running!.id);
      const terminal = events.findLast((event) => event.type === "turn.terminal");
      assert.equal(terminal?.status, "completed");
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("keeps the retry reset time on a terminal usage-limit failure", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      let promptId = "";
      const harness = yield* makeOpenCodeRuntimeHarness("usage-limit-reset", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async (input: { messageID: string }) => {
            promptId = input.messageID;
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn("hello");
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      const expectedRetryResetAt = "2026-12-19T22:21:00.000Z";
      const next = DateTime.toEpochMillis(yield* DateTime.now) + 3_600_000;
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: promptId, sessionID: "root", role: "user", time: { created: 1 } },
        },
      });
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "busy" } },
      });
      yield* push({
        type: "session.status",
        properties: {
          sessionID: "root",
          status: {
            type: "retry",
            attempt: 2,
            message: "You've hit your session limit · Resets at 2026-12-19T16:21:00-06:00",
            next,
          },
        },
      });
      yield* push({
        type: "session.status",
        properties: {
          sessionID: "root",
          status: { type: "retry", attempt: 3, message: "Rate limit exceeded", next },
        },
      });
      yield* push({
        type: "session.error",
        properties: {
          sessionID: "root",
          error: {
            name: "APIError",
            data: { message: "Rate limit exceeded", statusCode: 429 },
          },
        },
      });
      const events = yield* Fiber.join(received);
      const terminal = events.findLast((event) => event.type === "turn.terminal");
      assert.equal(terminal?.status, "failed");
      if (terminal?.type !== "turn.terminal" || terminal.status !== "failed")
        return assert.fail("expected a failed turn terminal");
      assert.equal(terminal.failure.class, "usage_limit");
      assert.equal(terminal.failure.resetAt, expectedRetryResetAt);
      assert.equal(terminal.retry?.attempt, 3);
      assert.isDefined(terminal.retryStartedAt);
      const failed = events.findLast(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.status === "failed",
      );
      if (
        failed?.type !== "turn_item.updated" ||
        failed.turnItem.type !== "error" ||
        failed.turnItem.status !== "failed"
      )
        return assert.fail("expected a failed retry turn item");
      assert.equal(failed.turnItem.retry?.attempt, 3);
      assert.equal(failed.turnItem.failure.resetAt, expectedRetryResetAt);
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("applies a changed runtime policy to the session on resume and turn start", () =>
    Effect.gen(function* () {
      const updates: Array<{ sessionID: string; permission: unknown }> = [];
      const fullAccess = runtimePolicy("full-access", { cwd: "/workspace" });
      const supervised = runtimePolicy("approval-required", { cwd: "/workspace" });
      const harness = yield* makeOpenCodeRuntimeHarness("policy-change", "root", {
        event: { subscribe: async () => ({ stream: asyncEventStream().stream }) },
        session: {
          create: async (input: { permission: unknown }) => ({
            data: {
              id: "root",
              permission: input.permission,
              time: { created: 1, updated: 1 },
            },
          }),
          get: async () => ({
            data: {
              id: "root",
              directory: "/workspace",
              permission: openCodePermissionRules(fullAccess),
              time: { created: 1, updated: 1 },
            },
          }),
          update: async (input: { sessionID: string; permission: unknown }) => {
            updates.push(input);
            return { data: { id: input.sessionID, time: { created: 1, updated: 2 } } };
          },
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });

      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: fullAccess,
      });
      assert.deepStrictEqual(updates, []);

      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: supervised,
      });
      assert.deepStrictEqual(updates, [
        { sessionID: "root", permission: openCodePermissionRules(supervised) },
      ]);

      yield* harness.startTurn("hello", harness.providerThread, fullAccess);
      assert.deepStrictEqual(updates.slice(1), [
        { sessionID: "root", permission: openCodePermissionRules(fullAccess) },
      ]);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("prompts a session bound to the thread's cwd after a worktree handoff", () =>
    Effect.gen(function* () {
      // OpenCode 1.x runs a session in the directory it was created in and publishes its
      // events on that directory's /event stream, not the one the adapter subscribed to.
      const directories = new Map<string, string>();
      const prompted: string[] = [];
      let created = 0;
      const harness = yield* makeOpenCodeRuntimeHarness("worktree-handoff", "root", {
        event: { subscribe: async () => ({ stream: asyncEventStream().stream }) },
        session: {
          create: async () => {
            // The first session predates the handoff and lives in the repository root.
            const id = created++ === 0 ? "root" : `ses_worktree_${created}`;
            directories.set(id, id === "root" ? "/repo" : "/workspace");
            return {
              data: { id, directory: directories.get(id), time: { created: 1, updated: 1 } },
            };
          },
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: {
              id: sessionID,
              directory: directories.get(sessionID),
              time: { created: 1, updated: 1 },
            },
          }),
          update: async (input: { sessionID: string }) => ({
            data: { id: input.sessionID, time: { created: 1, updated: 2 } },
          }),
          promptAsync: async ({ sessionID }: { sessionID: string }) => {
            prompted.push(sessionID);
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
        path: { get: async () => ({ data: { directory: "/workspace" } }) },
        client: {
          post: async (input: {
            url: string;
            body: { sessionID: string; destination: { directory: string } };
          }) => {
            assert.equal(input.url, "/experimental/control-plane/move-session");
            directories.set(input.body.sessionID, input.body.destination.directory);
            return { data: undefined };
          },
        },
      });
      assert.equal(directories.get("root"), "/repo");

      const resumed = yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: harness.policy,
      });
      yield* harness.startTurn("continue in the worktree", resumed);

      assert.equal(prompted.length, 1);
      assert.equal(directories.get(prompted[0]!), harness.policy.cwd);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("resumes a child written before the marker within a raised policy", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      const fullAccess = runtimePolicy("full-access", { cwd: "/workspace" });
      const supervised = runtimePolicy("approval-required", { cwd: "/workspace" });
      const root = "ses_legacy_root";
      const child = "ses_legacy_child";
      const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };
      // Written by a T3 without the marker while the thread was supervised; then T3 restarted.
      const nativePermissions = new Map<string, ReturnType<typeof openCodePermissionRules>>([
        [child, [...openCodePermissionRules(supervised), taskDeny]],
      ]);
      const harness = yield* makeOpenCodeRuntimeHarness("legacy-child", root, {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: root, time: { created: 1, updated: 1 } } }),
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: {
              id: sessionID,
              directory: "/workspace",
              ...(sessionID === child ? { parentID: root } : {}),
              permission: nativePermissions.get(sessionID),
              time: { created: 1, updated: 1 },
            },
          }),
          // OpenCode appends the rules of an update to the session's stored rules.
          update: async (input: {
            sessionID: string;
            permission: ReturnType<typeof openCodePermissionRules>;
          }) => {
            nativePermissions.set(input.sessionID, [
              ...(nativePermissions.get(input.sessionID) ?? []),
              ...input.permission,
            ]);
            return { data: { id: input.sessionID, time: { created: 1, updated: 2 } } };
          },
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });

      yield* harness.startTurn("hello", harness.providerThread, fullAccess);
      yield* push({
        type: "message.part.updated",
        properties: {
          sessionID: root,
          part: {
            id: "prt_task_resume",
            sessionID: root,
            messageID: "msg_root_assistant",
            type: "tool",
            tool: "task",
            callID: "call_task_resume",
            state: {
              status: "running",
              input: {
                description: "Explore",
                prompt: "continue",
                subagent_type: "general",
                task_id: child,
              },
              title: "Explore",
              metadata: { parentSessionId: root, sessionId: child },
              time: { start: 3 },
            },
          },
        },
      });
      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: fullAccess,
      });
      const rules = nativePermissions.get(child)!;
      assert.equal(permissionAction(rules, "read"), "allow");
      assert.equal(permissionAction(rules, "bash"), "allow");
      assert.equal(permissionAction(rules, "task"), "deny");

      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: supervised,
      });
      assert.equal(permissionAction(nativePermissions.get(child)!, "bash"), "ask");
      assert.equal(permissionAction(nativePermissions.get(child)!, "task"), "deny");
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("applies a changed runtime policy to existing subagent sessions", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      const updates: Array<{
        sessionID: string;
        permission: ReturnType<typeof openCodePermissionRules>;
      }> = [];
      const fullAccess = runtimePolicy("full-access", { cwd: "/workspace" });
      const supervised = runtimePolicy("approval-required", { cwd: "/workspace" });
      const root = "ses_root";
      const child = "ses_child";
      const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };
      const nativePermissions = new Map<string, (typeof updates)[number]["permission"]>([
        [root, openCodePermissionRules(fullAccess)],
        [child, [taskDeny]],
      ]);
      let failNextChildUpdate = false;
      const harness = yield* makeOpenCodeRuntimeHarness("child-policy-change", root, {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: root, time: { created: 1, updated: 1 } } }),
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: {
              id: sessionID,
              directory: "/workspace",
              ...(sessionID === child ? { parentID: root } : {}),
              permission: nativePermissions.get(sessionID),
              time: { created: 1, updated: 1 },
            },
          }),
          update: async (input: (typeof updates)[number]) => {
            if (input.sessionID === child && failNextChildUpdate) {
              failNextChildUpdate = false;
              throw new Error("child update failed");
            }
            updates.push(input);
            nativePermissions.set(input.sessionID, input.permission);
            return { data: { id: input.sessionID, time: { created: 1, updated: 2 } } };
          },
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });

      yield* harness.startTurn("hello", harness.providerThread, fullAccess);
      yield* push({
        type: "message.part.updated",
        properties: {
          sessionID: root,
          part: {
            id: "prt_task",
            sessionID: root,
            messageID: "msg_root_assistant",
            type: "tool",
            tool: "task",
            callID: "call_task",
            state: {
              status: "running",
              input: { description: "Explore", prompt: "look around", subagent_type: "general" },
              title: "Explore",
              metadata: { parentSessionId: root, sessionId: child },
              time: { start: 3 },
            },
          },
        },
      });
      const childUpdates = () => updates.filter((update) => update.sessionID === child);
      assert.equal(permissionAction(childUpdates().at(-1)!.permission, "bash"), "allow");

      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: supervised,
      });
      const childRules = childUpdates().at(-1)!.permission;
      assert.equal(childUpdates().length, 2);
      assert.equal(permissionAction(childRules, "bash"), "ask");
      assert.equal(permissionAction(childRules, "task"), "deny");
      assert.deepStrictEqual(
        childRules,
        openCodeChildPermissionRules(openCodePermissionRules(supervised), [taskDeny]),
      );

      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: fullAccess,
      });
      assert.equal(permissionAction(nativePermissions.get(child)!, "bash"), "allow");

      failNextChildUpdate = true;
      const failed = yield* Effect.exit(
        harness.runtime.resumeThread({
          providerThread: harness.providerThread,
          runtimePolicy: supervised,
        }),
      );
      assert.isTrue(Exit.isFailure(failed));
      yield* harness.runtime.resumeThread({
        providerThread: harness.providerThread,
        runtimePolicy: supervised,
      });
      assert.equal(permissionAction(nativePermissions.get(child)!, "bash"), "ask");
      assert.equal(permissionAction(nativePermissions.get(child)!, "task"), "deny");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("publishes a streaming part's running node once per change and coalesces deltas", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      let promptId = "";
      const harness = yield* makeOpenCodeRuntimeHarness("delta-coalesce", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        provider: {
          list: async () => ({
            data: {
              all: [
                { id: "anthropic", models: { "claude-sonnet": { limit: { context: 200_000 } } } },
              ],
            },
          }),
        },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async (input: { messageID: string }) => {
            promptId = input.messageID;
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn("hello");
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const delta = (text: string) => ({
        type: "message.part.delta",
        properties: {
          sessionID: "root",
          messageID: "msg_a",
          partID: "t",
          field: "text",
          delta: text,
        },
      });
      const watcher = {
        type: "file.watcher.updated",
        properties: { file: "/repo/src/index.ts", event: "change" },
      };
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: promptId, role: "user", time: { created: 1 } },
        },
      });
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "busy" } },
      });
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: "msg_a", role: "assistant", time: { created: 1 }, parentID: promptId },
        },
      });
      yield* push({
        type: "message.part.updated",
        properties: {
          sessionID: "root",
          part: {
            id: "t",
            sessionID: "root",
            messageID: "msg_a",
            type: "text",
            text: "a",
            time: { start: 3 },
          },
        },
      });
      for (let index = 0; index < 20; index += 1) {
        yield* push(delta("b"));
        yield* push(watcher);
      }
      yield* TestClock.adjust("50 millis");
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "idle" } },
      });
      const events = yield* Fiber.join(received);
      yield* TestClock.adjust("200 millis");
      const textItems = events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
          ? [event.turnItem]
          : [],
      );
      assert.deepEqual(
        textItems.map((item) => [item.status, item.text]),
        [
          ["running", "a"],
          ["running", `a${"b".repeat(20)}`],
          ["completed", `a${"b".repeat(20)}`],
        ],
      );
      const nodes = events.filter(
        (event) => event.type === "node.updated" && event.node.kind === "assistant_message",
      );
      assert.equal(nodes.length, 2);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("publishes a text part only once it holds more than whitespace", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      let promptId = "";
      const harness = yield* makeOpenCodeRuntimeHarness("blank-text", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        provider: {
          list: async () => ({
            data: {
              all: [
                { id: "anthropic", models: { "claude-sonnet": { limit: { context: 200_000 } } } },
              ],
            },
          }),
        },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async (input: { messageID: string }) => {
            promptId = input.messageID;
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn("hello");
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const delta = (partID: string, text: string) => ({
        type: "message.part.delta",
        properties: {
          sessionID: "root",
          messageID: "asst-msg",
          partID,
          field: "text",
          delta: text,
        },
      });
      const textPart = (partID: string, text: string, time: Record<string, number>) => ({
        type: "message.part.updated",
        properties: {
          sessionID: "root",
          part: {
            id: partID,
            sessionID: "root",
            messageID: "asst-msg",
            type: "text",
            text,
            time,
          },
        },
      });
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: promptId, role: "user", time: { created: 1 } },
        },
      });
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "busy" } },
      });
      yield* push({
        type: "message.updated",
        properties: {
          sessionID: "root",
          info: { id: "asst-msg", role: "assistant", time: { created: 1 }, parentID: promptId },
        },
      });
      yield* push(textPart("prt_blank", "", { start: 1 }));
      yield* push(delta("prt_blank", "\n\n"));
      yield* push(textPart("prt_blank", "\n\n", { start: 1, end: 2 }));
      yield* push(textPart("prt_answer", "", { start: 1 }));
      yield* push(delta("prt_answer", "\n\n"));
      yield* push(delta("prt_answer", "Hello"));
      yield* push(textPart("prt_answer", "\n\nHello", { start: 1, end: 2 }));
      yield* push({
        type: "session.status",
        properties: { sessionID: "root", status: { type: "idle" } },
      });
      const events = yield* Fiber.join(received);
      const items = events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
          ? [event.turnItem]
          : [],
      );
      assert.isFalse(items.some((item) => item.nativeItemRef?.nativeId === "prt_blank"));
      assert.isTrue(items.some((item) => item.text === "\n\nHello" && item.status === "completed"));
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect.each(["completed", "failed", "unavailable", "compacted"] as const)(
    "normalizes OpenCode step usage for %s turns",
    (ending) =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        let promptId = "";
        const harness = yield* makeOpenCodeRuntimeHarness(`usage-${ending}`, "root", {
          event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
          provider: {
            list: async () => ({
              data: {
                all: [
                  { id: "anthropic", models: { "claude-sonnet": { limit: { context: 200_000 } } } },
                ],
              },
            }),
          },
          session: {
            create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
            promptAsync: async (input: { messageID: string }) => {
              promptId = input.messageID;
              return { data: true };
            },
            abort: async () => ({ data: true }),
            children: async () => ({ data: [] }),
          },
        });
        yield* harness.startTurn();
        const received = yield* harness.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.updated",
            properties: {
              sessionID: "root",
              info: { id: promptId, role: "user", time: { created: 1 } },
            },
          }),
        );
        const step = (id: string, messageID = "assistant") => ({
          type: "message.part.updated",
          properties: {
            part: {
              type: "step-finish",
              id,
              sessionID: "root",
              messageID,
              reason: "stop",
              cost: 0.01,
              tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 4 } },
            },
          },
        });
        if (ending !== "unavailable") {
          yield* Effect.promise(() => nativeEvents.push(step("one")));
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.updated",
              properties: {
                sessionID: "root",
                info: {
                  id: "assistant",
                  role: "assistant",
                  time: { created: 1 },
                  parentID: promptId,
                },
              },
            }),
          );
          yield* Effect.promise(() => nativeEvents.push(step("one")));
          yield* Effect.promise(() => nativeEvents.push(step("two")));
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.part.removed",
              properties: { sessionID: "root", messageID: "assistant", partID: "one" },
            }),
          );
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.updated",
              properties: {
                sessionID: "root",
                info: {
                  id: "old-assistant",
                  role: "assistant",
                  time: { created: 1 },
                  parentID: "old-prompt",
                },
              },
            }),
          );
          yield* Effect.promise(() => nativeEvents.push(step("old", "old-assistant")));
        }
        if (ending === "compacted") {
          yield* Effect.promise(() =>
            nativeEvents.push({ type: "session.compacted", properties: { sessionID: "root" } }),
          );
        }
        if (ending === "failed") {
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "session.error",
              properties: {
                sessionID: "root",
                error: { name: "UnknownError", data: { message: "failed" } },
              },
            }),
          );
        } else {
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "session.status",
              properties: { sessionID: "root", status: { type: "busy" } },
            }),
          );
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "session.status",
              properties: { sessionID: "root", status: { type: "idle" } },
            }),
          );
        }
        const events = yield* Fiber.join(received);
        const completed = events.findLast((event) => event.type === "provider_turn.updated");
        assert.deepEqual(
          completed?.providerTurn.turnTokenUsage,
          ending === "unavailable"
            ? { usageStatus: "unavailable", usageScope: "main_agent", hasSubagents: false }
            : {
                usageStatus: ending === "failed" ? "partial" : "complete",
                usageScope: "main_agent",
                inputTokens: 34,
                cachedInputTokens: 6,
                cacheCreationTokens: 8,
                outputTokens: 14,
                reasoningTokens: 4,
                hasSubagents: false,
              },
        );

        if (ending === "completed") {
          assert.equal(completed?.providerTurn.tokenUsage?.usedTokens, 22);
          assert.equal(completed?.providerTurn.tokenUsage?.maxTokens, 200_000);
        } else if (ending === "compacted") {
          assert.isUndefined(completed?.providerTurn.tokenUsage);
        }
      }).pipe(
        Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
        Effect.scoped,
      ),
  );

  it.effect("preserves native multi-select and custom-answer flags through a live reply", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      let delivered: unknown;
      const harness = yield* makeOpenCodeRuntimeHarness("question-flags", "root", {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
        question: {
          reply: async (input: unknown) => {
            delivered = input;
            return { data: true };
          },
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "runtime_request.updated" ||
            (event.type === "turn_item.updated" && event.turnItem.type === "user_input_request"),
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "question.asked",
          properties: {
            id: "question",
            sessionID: "root",
            questions: [
              {
                header: "Drinks",
                question: "Which drinks?",
                multiple: true,
                custom: false,
                options: [
                  { label: "Tea", description: "Hot" },
                  { label: "Water", description: "Cold" },
                ],
              },
            ],
          },
        }),
      );
      const events = yield* Fiber.join(received);
      assert.deepEqual(
        events.map((event) => event.type),
        ["turn_item.updated", "runtime_request.updated"],
      );
      const item = events.find((event) => event.type === "turn_item.updated");
      const request = events.find((event) => event.type === "runtime_request.updated");
      assert.equal(item?.type, "turn_item.updated");
      if (
        item?.type !== "turn_item.updated" ||
        item.turnItem.type !== "user_input_request" ||
        request?.type !== "runtime_request.updated"
      )
        throw new Error("Native question missing");
      assert.equal(item.turnItem.questions[0]?.multiSelect, true);
      assert.equal(item.turnItem.questions[0]?.allowCustomAnswer, false);
      yield* harness.runtime.respondToRuntimeRequest({
        requestId: request.runtimeRequest.id,
        answers: { "question-0-drinks": ["Tea", "Water"] },
      });
      assert.deepInclude(delivered, { answers: [["Tea", "Water"]] });
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect(
    "preserves tool lifecycle, approval kinds, and late assistant text without cached tool payloads",
    () =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        const nativeSessionId = "native-opencode-tool-lifecycle";
        const harness = yield* makeOpenCodeRuntimeHarness("tool-lifecycle", nativeSessionId, {
          event: {
            subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
              options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
              return { stream: nativeEvents.stream };
            },
          },
          session: {
            create: async () => ({
              data: { id: nativeSessionId, time: { created: 1, updated: 1 } },
            }),
            promptAsync: async () => ({ data: true }),
          },
        });
        yield* harness.startTurn();
        const received = yield* harness.events.pipe(
          Stream.takeUntil(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
          ),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const states = [
          { status: "pending", input: { command: "pwd" }, raw: "" },
          {
            status: "running",
            input: { command: "pwd" },
            title: "Working directory",
            time: { start: 1 },
          },
          {
            status: "completed",
            input: { command: "pwd" },
            output: "/repo\n",
            title: "Working directory",
            metadata: {},
            time: { start: 1, end: 2 },
          },
          {
            status: "error",
            input: { command: "pwd" },
            error: "Command failed",
            time: { start: 3, end: 4 },
          },
          {
            status: "error",
            input: { command: "sleep 60" },
            error: "Interrupted",
            metadata: { interrupted: true },
            time: { start: 5, end: 6 },
          },
          {
            status: "error",
            input: { command: "sleep 90" },
            error: "Tool execution aborted",
            time: { start: 6, end: 7 },
          },
        ] satisfies ReadonlyArray<ToolPart["state"]>;
        for (const state of states) {
          const callID =
            state.status === "error" ? `call-ended-${state.time.start}` : "call-working";
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.part.updated",
              properties: {
                sessionID: nativeSessionId,
                part: {
                  id: `part-${callID}`,
                  sessionID: nativeSessionId,
                  messageID: "late-assistant",
                  type: "tool",
                  callID,
                  tool: "bash",
                  state,
                },
              },
            }),
          );
        }
        for (const error of ["Task cancelled", "Task failed"]) {
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.part.updated",
              properties: {
                sessionID: nativeSessionId,
                part: {
                  id: `part-${error}`,
                  sessionID: nativeSessionId,
                  messageID: "late-assistant",
                  type: "tool",
                  callID: `call-${error}`,
                  tool: "task",
                  state: {
                    status: "error",
                    input: {
                      description: "Sleep task",
                      prompt: "sleep 120",
                      subagent_type: "general",
                    },
                    error,
                    time: { start: 7, end: 8 },
                  },
                },
              },
            }),
          );
        }
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: "part-exit",
                sessionID: nativeSessionId,
                messageID: "late-assistant",
                type: "tool",
                callID: "call-exit",
                tool: "bash",
                state: {
                  status: "completed",
                  input: { command: "vp test" },
                  output: "1 failed\n",
                  title: "Run tests",
                  metadata: { output: "1 failed\n", exit: 1, truncated: false },
                  time: { start: 4, end: 5 },
                },
              },
            },
          }),
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: "part-read",
                sessionID: nativeSessionId,
                messageID: "late-assistant",
                type: "tool",
                callID: "call-read",
                tool: "read",
                state: { status: "pending", input: { filePath: "/outside/file" }, raw: "" },
              },
            },
          }),
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "permission.asked",
            properties: {
              id: "read-permission",
              sessionID: nativeSessionId,
              permission: "external_directory",
              patterns: ["/outside/*"],
              always: [],
              metadata: {},
              tool: { messageID: "late-assistant", callID: "call-read" },
            },
          }),
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: "part-text",
                sessionID: nativeSessionId,
                messageID: "late-assistant",
                type: "text",
                text: "Tool results received",
                time: { start: 4 },
              },
            },
          }),
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.updated",
            properties: {
              sessionID: nativeSessionId,
              info: {
                id: "late-assistant",
                sessionID: nativeSessionId,
                role: "assistant",
                time: { created: 1, completed: 4 },
              },
            },
          }),
        );
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "session.compacted",
            properties: { sessionID: nativeSessionId },
          }),
        );
        const events = yield* Fiber.join(received);
        const items = events.flatMap((event) =>
          event.type === "turn_item.updated" ? [event.turnItem] : [],
        );
        const commands = items.filter((item) => item.type === "command_execution");
        assert.deepEqual(
          commands.map((item) => item.status),
          ["pending", "running", "completed", "failed", "interrupted", "interrupted", "failed"],
        );
        assert.deepEqual(
          commands.map((item) => item.input),
          ["pwd", "pwd", "pwd", "pwd", "sleep 60", "sleep 90", "vp test"],
        );
        assert.equal(commands[2]?.output, "/repo\n");
        assert.equal(commands[3]?.output, "Command failed");
        assert.equal(commands[6]?.exitCode, 1);
        assert.equal(
          events
            .flatMap((event) => (event.type === "node.updated" ? [event.node] : []))
            .findLast((node) => node.id === commands[6]?.nodeId)?.status,
          "failed",
        );
        assert.deepEqual(
          items.filter((item) => item.type === "subagent").map((item) => item.status),
          ["interrupted", "failed"],
        );
        assert.deepEqual(
          events.flatMap((event) =>
            event.type === "subagent.updated" ? [event.subagent.status] : [],
          ),
          ["interrupted", "failed"],
        );
        assert.isTrue(
          events.some(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.kind === "file-read",
          ),
        );
        const assistant = items.filter((item) => item.type === "assistant_message");
        assert.equal(assistant.at(-1)?.text, "Tool results received");
        assert.equal(assistant.at(-1)?.status, "completed");
      }).pipe(
        Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
        Effect.scoped,
      ),
  );

  // OpenCode 1.18.32 background tasks complete at launch; children stay busy after root settlement.
  // Event order from a live 1.19.5 run: the child reports busy only after the launch completes.
  it.effect.each([
    { case: "finishes", ending: "idle", outcome: "completed" },
    { case: "is aborted", ending: "abort", outcome: "interrupted" },
    { case: "fails before its first turn", ending: "error", outcome: "failed" },
    { case: "never starts and the thread is stopped", ending: "stop", outcome: "interrupted" },
  ])("keeps a background task's subagent running until its child $case", ({ ending, outcome }) =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const push = (event: unknown) => Effect.promise(() => nativeEvents.push(event));
      const root = "ses_root";
      const child = "ses_child";
      let promptId = "";
      const harness = yield* makeOpenCodeRuntimeHarness("background-child", root, {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: root, time: { created: 1, updated: 1 } } }),
          get: async () => ({
            data: { id: child, parentID: root, permission: [], time: { created: 2, updated: 2 } },
          }),
          update: async () => ({ data: { id: child, parentID: root } }),
          promptAsync: async (input: { messageID: string }) => {
            promptId = input.messageID;
            return { data: true };
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      const hasPendingBackgroundWork = harness.runtime.hasPendingBackgroundWork;
      if (hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("OpenCode runtime must expose hasPendingBackgroundWork.");
      }
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.status !== "running",
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const taskPart = (status: "running" | "completed") => ({
        type: "message.part.updated",
        properties: {
          sessionID: root,
          part: {
            id: "prt_task",
            sessionID: root,
            messageID: "msg_root_assistant",
            type: "tool",
            tool: "task",
            callID: "call_task",
            state: {
              status,
              input: {
                description: "Background sleep task",
                prompt: "sleep",
                subagent_type: "general",
              },
              title: "Background sleep task",
              metadata: { parentSessionId: root, sessionId: child, background: true },
              time: { start: 3, ...(status === "completed" ? { end: 3 } : {}) },
              ...(status === "completed" ? { output: "Background task started" } : {}),
            },
          },
        },
      });
      const status = (sessionID: string, type: "busy" | "idle") => ({
        type: "session.status",
        properties: { sessionID, status: { type } },
      });

      yield* push({
        type: "message.updated",
        properties: {
          sessionID: root,
          info: { id: promptId, sessionID: root, role: "user", time: { created: 1 } },
        },
      });
      yield* push(status(root, "busy"));
      yield* push({
        type: "session.created",
        properties: {
          sessionID: child,
          info: { id: child, parentID: root, time: { created: 2, updated: 2 } },
        },
      });
      yield* push(taskPart("running"));
      const starts = ending !== "stop" && ending !== "error";
      if (starts) {
        yield* push({
          type: "message.updated",
          properties: {
            sessionID: child,
            info: { id: "msg_child_prompt", sessionID: child, role: "user", time: { created: 2 } },
          },
        });
      }
      yield* push(taskPart("completed"));
      if (starts) yield* push(status(child, "busy"));
      yield* push(status(root, "idle"));
      assert.equal(yield* hasPendingBackgroundWork, starts, "a running child pins idle release");

      if (ending === "stop") {
        yield* harness.runtime.interruptTurn({
          providerThread: harness.providerThread,
          providerTurnId: ProviderTurnId.make("provider-turn:settled"),
          requestRuntimeRestart: true,
        });
      } else {
        if (ending !== "idle") {
          yield* push({
            type: "session.error",
            properties: {
              sessionID: child,
              error:
                ending === "abort"
                  ? { name: "MessageAbortedError", data: {} }
                  : { name: "UnknownError", data: { message: "model unavailable" } },
            },
          });
        }
        yield* push(status(child, "idle"));
        yield* push({ type: "session.idle", properties: { sessionID: child } });
      }
      assert.isFalse(yield* hasPendingBackgroundWork, "an idle child must not pin idle release");
      assert.deepEqual(
        (yield* Fiber.join(received)).flatMap((event) =>
          event.type === "subagent.updated"
            ? [`subagent ${event.subagent.status}`]
            : event.type === "turn.terminal"
              ? [`root turn ${event.status}`]
              : [],
        ),
        ["subagent running", "subagent running", "root turn completed", `subagent ${outcome}`],
      );
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("projects OpenCode read output and search titles from native tool calls", () =>
    Effect.gen(function* () {
      const directoryOutput =
        "<path>/workspace/src</path>\n<type>directory</type>\n<entries>\nenv.ts\nlib/\n\n(2 entries)\n</entries>";
      const fileOutput =
        "<path>/workspace/src/env.ts</path>\n<type>file</type>\n<content>\n1: hello\n2: </content> literal\n3: world\n</content>";
      const fileWithInstructions =
        "<path>/workspace/src/env.ts</path>\n<type>file</type>\n<content>1: hello\n\n(End of file - total 1 lines)\n</content>\n\n<system-reminder>\nProject instructions\n</system-reminder>";
      const missingPath = directoryOutput.slice(directoryOutput.indexOf("<type>"));
      const missingClose = fileOutput.slice(0, fileOutput.lastIndexOf("\n</content>"));
      const nativeEvents = asyncEventStream();
      const nativeSessionId = "native-opencode-search";
      const harness = yield* makeOpenCodeRuntimeHarness("search-projection", nativeSessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        mcp: { status: async () => ({ data: {} }) },
        session: {
          create: async () => ({
            data: { id: nativeSessionId, time: { created: 1, updated: 1 } },
          }),
          promptAsync: async () => ({ data: true }),
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const toolCalls = [
        ["read", { filePath: "src/env.ts" }, "---\nfile body"],
        ["read", { filePath: "/workspace/src" }, directoryOutput],
        ["read", { filePath: "/workspace/src/env.ts" }, fileOutput],
        ["read", { filePath: "/workspace/src/env.ts" }, fileWithInstructions],
        ["read", { filePath: "/workspace/src" }, missingPath],
        ["read", { filePath: "/workspace/src/env.ts" }, missingClose],
        ["custom_read", { filePath: "/workspace/src" }, directoryOutput],
        ["grep", { pattern: "TODO", path: "apps/web" }, "---\nfile body"],
        ["websearch", { query: "OpenCode documentation" }, "---\nfile body"],
        ["glob", { pattern: "missing", path: "apps/web" }, ""],
        ["codesearch", {}, " \n\t"],
      ] as const;
      for (const [index, [tool, input, output]] of toolCalls.entries()) {
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: `part-${index}`,
                sessionID: nativeSessionId,
                messageID: "assistant-search",
                type: "tool",
                callID: `call-${index}`,
                tool,
                state: {
                  status: "completed",
                  input,
                  output,
                  title: tool,
                  metadata: {},
                  time: { start: 1, end: 2 },
                },
              },
            },
          }),
        );
      }
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.compacted",
          properties: { sessionID: nativeSessionId },
        }),
      );
      const items = (yield* Fiber.join(received)).flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      const reads = items.filter((item) => item.type === "dynamic_tool");
      assert.equal(reads[0]?.title, "Read src/env.ts");
      assert.deepEqual(
        reads.map((item) => ({ toolName: item.toolName, output: item.output })),
        [
          { toolName: "read", output: "---\nfile body" },
          { toolName: "read", output: "env.ts\nlib/\n\n(2 entries)" },
          { toolName: "read", output: "1: hello\n2: </content> literal\n3: world" },
          {
            toolName: "read",
            output:
              "1: hello\n\n(End of file - total 1 lines)\n\n<system-reminder>\nProject instructions\n</system-reminder>",
          },
          { toolName: "read", output: missingPath },
          { toolName: "read", output: missingClose },
          { toolName: "custom_read", output: directoryOutput },
        ],
      );
      const grep = items.find((item) => item.type === "file_search");
      assert.equal(grep?.title, "Searched TODO in web");
      assert.equal(grep?.type === "file_search" ? grep.pattern : null, "TODO");
      assert.deepEqual(grep?.type === "file_search" ? grep.results : null, [
        { fileName: "apps/web", preview: "---\nfile body" },
      ]);
      const webSearch = items.find((item) => item.type === "web_search");
      assert.deepEqual(webSearch?.type === "web_search" ? webSearch.patterns : null, [
        "OpenCode documentation",
      ]);
      assert.deepEqual(webSearch?.type === "web_search" ? webSearch.results : null, [
        { snippet: "---\nfile body" },
      ]);
      const emptyFileSearch = items.find(
        (item) => item.type === "file_search" && item.pattern === "missing",
      );
      assert.ok(emptyFileSearch?.type === "file_search");
      assert.equal(emptyFileSearch.results, undefined);
      const emptyWebSearch = items.find(
        (item) => item.type === "web_search" && item.patterns === undefined,
      );
      assert.ok(emptyWebSearch?.type === "web_search");
      assert.equal(emptyWebSearch.results, undefined);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("drops cancelled OpenCode todos so a finished list completes", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const nativeSessionId = "native-opencode-todos";
      const harness = yield* makeOpenCodeRuntimeHarness("todos", nativeSessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        mcp: { status: async () => ({ data: {} }) },
        session: {
          create: async () => ({
            data: { id: nativeSessionId, time: { created: 1, updated: 1 } },
          }),
          promptAsync: async () => ({ data: true }),
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "plan.updated"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "todo.updated",
          properties: {
            sessionID: nativeSessionId,
            todos: [
              { content: "Write the fix", status: "completed", priority: "high" },
              { content: "Try another approach", status: "cancelled", priority: "low" },
              { content: "Add a test", status: "completed", priority: "medium" },
            ],
          },
        }),
      );
      const plan = (yield* Fiber.join(received)).flatMap((event) =>
        event.type === "plan.updated" ? [event.plan] : [],
      )[0];
      assert.ok(plan?.kind === "todo_list");
      assert.deepEqual(
        plan.steps.map((step) => ({ text: step.text, status: step.status })),
        [
          { text: "Write the fix", status: "completed" },
          { text: "Add a test", status: "completed" },
        ],
      );
      assert.equal(plan.status, "completed");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("presents OpenCode MCP calls without treating remote tools as local edits", () =>
    Effect.gen(function* () {
      const output =
        "<path>/workspace/src</path>\n<type>directory</type>\n<entries>\nenv.ts\nlib/\n\n(2 entries)\n</entries>";
      const nativeEvents = asyncEventStream();
      const nativeSessionId = "native-opencode-mcp";
      let statusReads = 0;
      const harness = yield* makeOpenCodeRuntimeHarness("mcp-presentation", nativeSessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        session: {
          create: async () => ({ data: { id: nativeSessionId, time: { created: 1, updated: 1 } } }),
          promptAsync: async () => ({ data: true }),
        },
        mcp: {
          status: async () => {
            statusReads++;
            return {
              data: {
                "my.server_with_underscores": { status: "connected" },
                ambiguous: { status: "connected" },
                ambiguous_server: { status: "connected" },
                code: { status: "connected" },
                apply: { status: "connected" },
              },
            };
          },
        },
      });
      yield* harness.startTurn();
      const received = yield* harness.events.pipe(
        Stream.takeUntil(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );
      for (const status of ["running", "completed", "error"] as const) {
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: "mcp-part",
                sessionID: nativeSessionId,
                messageID: "mcp-assistant",
                type: "tool",
                callID: "mcp-call",
                tool: "my_server_with_underscores_edit_document",
                state: {
                  status,
                  input: { document: "remote-doc" },
                  title: "Edit remote document",
                  metadata: {},
                  output,
                  error: "failed",
                  time: { start: 1, end: 2 },
                },
              },
            },
          }),
        );
      }
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.part.updated",
          properties: {
            sessionID: nativeSessionId,
            part: {
              id: "ambiguous-part",
              sessionID: nativeSessionId,
              messageID: "mcp-assistant",
              type: "tool",
              callID: "ambiguous-call",
              tool: "ambiguous_server_edit_document",
              state: {
                status: "completed",
                input: {},
                title: "Ambiguous tool",
                metadata: {},
                output: "",
                time: { start: 1, end: 2 },
              },
            },
          },
        }),
      );
      for (const tool of ["code_search", "apply_patch"]) {
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: nativeSessionId,
              part: {
                id: `native-${tool}`,
                sessionID: nativeSessionId,
                messageID: "mcp-assistant",
                type: "tool",
                callID: `native-${tool}`,
                tool,
                state: {
                  status: "completed",
                  input: { query: "needle", filePath: "local.ts" },
                  title: `Native ${tool}`,
                  metadata: {},
                  output: "done",
                  time: { start: 1, end: 2 },
                },
              },
            },
          }),
        );
      }
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.compacted",
          properties: { sessionID: nativeSessionId },
        }),
      );
      const allItems = (yield* Fiber.join(received)).flatMap((event) =>
        event.type === "turn_item.updated" ? [event.turnItem] : [],
      );
      assert.equal(
        allItems.find((item) => item.title === "Native code_search")?.type,
        "web_search",
      );
      assert.equal(
        allItems.find((item) => item.title === "Native apply_patch")?.type,
        "file_change",
      );
      const items = allItems.filter((item) => item.type === "dynamic_tool");
      assert.deepEqual(
        items.slice(0, 3).map((item) => item.status),
        ["running", "completed", "failed"],
      );
      assert.deepEqual(
        items.slice(0, 3).map((item) => item.title),
        ["Edit remote document", "Edit remote document", "edit document"],
      );
      for (const item of items.slice(0, 3)) {
        assert.deepEqual(item.toolSource, {
          key: "mcp:my.server_with_underscores",
          name: "my.server with underscores",
          kind: "integration",
        });
        assert.deepEqual(item.input, { document: "remote-doc" });
      }
      assert.equal(items[1]?.output, output);
      assert.equal(items[3]?.toolName, "ambiguous_server_edit_document");
      assert.isUndefined(items[3]?.toolSource);
      assert.equal(statusReads, 1);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("admits a native command on its user receipt before generation completes", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const release = promiseGate<void>();
      const calls = yield* Queue.unbounded<{
        messageID: string;
        command: string;
        arguments: string;
        model: string;
      }>();
      let promptCalls = 0;
      const sessionId = "native-command";
      const harness = yield* makeOpenCodeRuntimeHarness("native-command", sessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        command: { list: async () => ({ data: [{ name: "git/review" }] }) },
        session: {
          create: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
          command: async (input: {
            messageID: string;
            command: string;
            arguments: string;
            model: string;
          }) => {
            Queue.offerUnsafe(calls, input);
            await release.promise;
            return { data: true };
          },
          promptAsync: async () => {
            promptCalls++;
            return { data: true };
          },
        },
      });
      const start = yield* harness.startTurn("/git/review staged changes").pipe(Effect.forkScoped);
      const call = yield* Queue.take(calls);
      assert.equal(call.command, "git/review");
      assert.equal(call.arguments, "staged changes");
      assert.equal(call.model, "anthropic/claude-sonnet");
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: sessionId,
            info: {
              id: call.messageID,
              sessionID: sessionId,
              role: "user",
              time: { created: DateTime.toEpochMillis(harness.now) },
            },
          },
        }),
      );
      yield* Fiber.join(start);
      assert.equal(promptCalls, 0);
      release.resolve();
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("keeps an admitted native command running when its HTTP request times out", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const commandCalled = promiseGate<string>();
      let rejectCommand!: (cause: unknown) => void;
      const commandResponse = new Promise<never>((_, reject) => {
        rejectCommand = reject;
      });
      const sessionId = "native-command-timeout";
      const harness = yield* makeOpenCodeRuntimeHarness("native-command-timeout", sessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        command: { list: async () => ({ data: [{ name: "review" }] }) },
        session: {
          create: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
          command: (input: { messageID: string }) => {
            commandCalled.resolve(input.messageID);
            return commandResponse;
          },
        },
      });
      const start = yield* harness.startTurn("/review staged changes").pipe(Effect.forkScoped);
      const messageID = yield* Effect.promise(() => commandCalled.promise);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: sessionId,
            info: {
              id: messageID,
              sessionID: sessionId,
              role: "user",
              time: { created: DateTime.toEpochMillis(harness.now) },
            },
          },
        }),
      );
      yield* Fiber.join(start);
      const terminal = yield* harness.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkScoped,
      );

      rejectCommand(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("Headers Timeout Error"), {
            name: "HeadersTimeoutError",
            code: "UND_ERR_HEADERS_TIMEOUT",
          }),
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: sessionId, status: { type: "busy" } },
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({ type: "session.idle", properties: { sessionID: sessionId } }),
      );

      const [event] = yield* Fiber.join(terminal);
      assert.equal(
        event?.type === "turn.terminal" ? event.status : undefined,
        "completed",
        "a command admitted by its user receipt must not fail when its HTTP request times out",
      );
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("compacts with the native summarize API and emits a completed compaction", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const summarizeCalls: Array<unknown> = [];
      let promptCalls = 0;
      const harness = yield* makeOpenCodeRuntimeHarness("compact", "native-opencode-compact", {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        session: {
          create: async () => ({
            data: { id: "native-opencode-compact", time: { created: 1, updated: 1 } },
          }),
          summarize: async (input: unknown) => {
            summarizeCalls.push(input);
            return { data: true };
          },
          promptAsync: async () => {
            promptCalls += 1;
            return { data: true };
          },
        },
      });
      yield* harness.startTurn("/compact");
      const events = yield* harness.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
      );
      assert.deepEqual(summarizeCalls, [
        {
          sessionID: "native-opencode-compact",
          providerID: "anthropic",
          modelID: "claude-sonnet",
          auto: false,
        },
      ]);
      assert.equal(promptCalls, 0);
      assert.equal(
        events.filter(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "compaction" &&
            event.turnItem.status === "completed",
        ).length,
        1,
      );
      assert.isTrue(
        events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
      );
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("prepares a background compaction on a fork while the turn keeps running", () =>
    Effect.gen(function* () {
      const harness = yield* makeBackgroundCompactionHarness("prepare", {
        source: [
          ...BACKGROUND_COMPACTION_SOURCE,
          { info: { id: "msg-5", role: "assistant", time: { created: 3 } }, parts: [] },
        ],
        copy: compactedCopy("copy", 4),
        duringTurn: true,
      });
      assert.equal(harness.prepared.nativeThreadId, harness.copyId);
      assert.deepEqual(harness.calls.fork, [{ sessionID: harness.sourceId, messageID: "msg-5" }]);
      assert.deepEqual(harness.calls.summarize, [
        { sessionID: harness.copyId, ...NATIVE_MODEL, auto: false },
      ]);
      assert.equal(harness.calls.abort, 0);
      assert.deepEqual(
        harness.calls.promptAsync.map((call) => call.sessionID),
        [harness.sourceId],
      );
      const again = yield* harness.startTurn("again").pipe(Effect.flip);
      assert.propertyVal(again.cause, "reason", "previous_turn_active");

      const continued = [...harness.sessions.get(harness.copyId)!, nativeUser("msg-7", "keep me")];
      harness.sessions.set(harness.copyId, continued);
      yield* harness.runtime.discardPreparedCompaction!(harness.prepared);
      assert.deepEqual(harness.sessions.get(harness.copyId), continued);

      const edited = yield* makeBackgroundCompactionHarness("edited-at-creation", {
        source: BACKGROUND_COMPACTION_SOURCE,
        copy: compactedCopy("copy", 4).with(0, nativeUser("copy-0", "edited")),
      }).pipe(Effect.flip);
      assert.propertyVal(edited, "detail", "OpenCode's copy does not match the cut");

      const empty = yield* makeBackgroundCompactionHarness("empty-summary", {
        source: BACKGROUND_COMPACTION_SOURCE,
        copy: [
          ...compactedCopy("copy", 4).slice(0, -1),
          nativeAssistant("summary", [], { summary: true, finish: "stop" }),
        ],
      }).pipe(Effect.flip);
      assert.propertyVal(empty, "detail", "OpenCode did not compact the copy");
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect.each(["streaming", "completed", "edited", "replaced"])(
    "retries a failed abort on close only for our own summary (%s)",
    (outcome) =>
      Effect.gen(function* () {
        let attempts = 0;
        let sessions: Map<string, ReadonlyArray<unknown>> | undefined;
        const copy = [
          ...compactedCopy("copy", 4).slice(0, -1),
          nativeAssistant("summary", [], {
            summary: true,
            parentID: "copy-compaction",
            time: { created: 4 },
          }),
        ];
        yield* Effect.scoped(
          makeBackgroundCompactionHarness("retry", {
            source: BACKGROUND_COMPACTION_SOURCE,
            copy,
            onCopyAbort: (stored, id) => {
              sessions = stored;
              if (++attempts === 1) {
                if (outcome === "edited") stored.set(id, [...copy, nativeUser("new", "keep this")]);
                else {
                  const completed = outcome === "completed";
                  stored.set(id, [
                    ...compactedCopy("copy", 4, completed ? 2 : undefined).slice(0, -1),
                    nativeAssistant("summary", [{ type: "text", text: "new text" }], {
                      summary: true,
                      parentID: "copy-compaction",
                      time: { created: 4, ...(completed ? { completed: 5 } : {}) },
                    }),
                  ]);
                }
                throw new Error("abort failed");
              }
              if (outcome === "replaced") {
                stored.set(id, [
                  ...copy.slice(0, -1),
                  nativeAssistant("replacement", [], {
                    summary: true,
                    parentID: "copy-compaction",
                  }),
                ]);
              }
            },
          }).pipe(Effect.flip),
        );
        const edited = outcome === "edited";
        assert.equal(attempts, edited ? 1 : 2);
        assert.isTrue(sessions?.has("bg-retry"));
        assert.equal(sessions?.has("bg-retry-copy"), edited || outcome === "replaced");
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect("releases only unused compaction forks before the provider disconnects", () =>
    Effect.gen(function* () {
      for (const action of ["idle", "discard", "apply", "reject", "retry", "edited"]) {
        const harness = yield* Effect.scoped(
          Effect.gen(function* () {
            let failDelete = action === "retry" || action === "edited";
            const h = yield* makeBackgroundCompactionHarness("idle", {
              source: BACKGROUND_COMPACTION_SOURCE,
              copy: compactedCopy("copy", 4),
              sourceRevert: action === "reject",
              onCopyDelete: () => {
                if (!failDelete) return;
                failDelete = false;
                throw new Error("delete failed");
              },
            });
            if (action === "discard") {
              yield* Effect.forkChild(h.runtime.discardPreparedCompaction!(h.prepared), {
                startImmediately: true,
              });
            } else if (failDelete) {
              yield* h.runtime.discardPreparedCompaction!(h.prepared);
              assert.isTrue(h.sessions.has(h.copyId));
              if (action === "edited")
                h.sessions.set(h.copyId, [
                  ...compactedCopy("copy", 4),
                  nativeUser("new", "keep this"),
                ]);
            }
            if (action === "apply" || action === "reject" || action === "retry") {
              const moved = yield* h.runtime.applyPreparedCompaction!({
                providerThread: h.providerThread,
                prepared: h.prepared,
                modelSelection: h.modelSelection,
              });
              if (action === "apply") assert.equal(moved?.nativeThreadRef?.nativeId, h.copyId);
              else assert.isNull(moved);
            }
            return h;
          }),
        );
        assert.isTrue(harness.sessions.has(harness.sourceId));
        assert.equal(
          harness.sessions.has(harness.copyId),
          action === "apply" || action === "edited",
        );
      }
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("moves the thread to the compacted copy with the work done since the cut", () =>
    Effect.gen(function* () {
      const harness = yield* makeBackgroundCompactionHarness("apply", {
        source: [
          ...BACKGROUND_COMPACTION_SOURCE,
          nativeAssistant("msg-5", [
            {
              type: "tool",
              tool: "bash",
              callID: "call-1",
              state: {
                status: "completed",
                input: { command: "echo TAIL" },
                output: "TAIL-OUTPUT",
                title: "echo",
                metadata: {},
                time: { start: 1, end: 2 },
              },
            },
          ]),
          nativeAssistant("msg-6", [{ type: "text", text: "The tests print TAIL-OUTPUT." }]),
        ],
        copy: compactedCopy("copy", 4),
      });

      const moved = yield* harness.runtime.applyPreparedCompaction!({
        providerThread: harness.providerThread,
        prepared: harness.prepared,
        modelSelection: harness.modelSelection,
      });

      assert.equal(moved?.id, harness.providerThread.id);
      assert.equal(moved?.nativeThreadRef?.nativeId, harness.copyId);
      assert.equal(harness.calls.prompt.length, 1);
      const [tail] = harness.calls.prompt;
      assert.deepInclude(tail, {
        sessionID: harness.copyId,
        model: NATIVE_MODEL,
        agent: "build",
        noReply: true,
      });
      const [part] = (tail?.["parts"] ?? []) as ReadonlyArray<{
        synthetic?: boolean;
        text: string;
        metadata?: unknown;
      }>;
      assert.isTrue(part?.synthetic);
      assert.include(part?.text ?? "", 'Assistant called bash with {"command":"echo TAIL"}');
      assert.include(part?.text ?? "", "bash returned: TAIL-OUTPUT");
      assert.include(part?.text ?? "", "Assistant: The tests print TAIL-OUTPUT.");
      assert.notInclude(part?.text ?? "", "running them");

      // A late status from the original session must not switch the thread back.
      for (const sessionID of [harness.sourceId, harness.copyId]) {
        yield* Effect.promise(() =>
          harness.nativeEvents.push({
            type: "session.status",
            properties: { sessionID, status: { type: "busy" } },
          }),
        );
      }
      const active = yield* harness.events.pipe(
        Stream.filter((event) => event.type === "provider_thread.updated"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(active.providerThread.nativeThreadRef?.nativeId, harness.copyId);

      // Turns from before the switch name the source's messages; it still holds them uncompacted.
      const turns = [
        providerTurn({ id: "turn-1", ordinal: 1, nativeId: "msg-1" }),
        providerTurn({ id: "turn-2", ordinal: 2, nativeId: "msg-3" }),
      ];
      const original = harness.sessions.get(harness.sourceId)!;
      harness.sessions.set(harness.sourceId, [...original, nativeUser("later", "more work")]);
      const rewound = yield* harness.runtime.rollbackThread({
        providerThread: moved!,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("bg-rewind"),
          appRunOrdinal: 1,
          providerTurn: turns[0]!,
        },
        providerThreadTurns: turns,
      });
      const forked = yield* harness.runtime.forkThread({
        sourceProviderThread: moved!,
        sourceProviderTurns: turns,
        providerTurnId: turns[0]!.id,
        targetThreadId: ThreadId.make("thread-opencode-bg-fork"),
      });
      assert.equal(rewound.providerThread.nativeThreadRef?.nativeId, `${harness.sourceId}-fork-1`);
      assert.equal(forked.nativeThreadRef?.nativeId, `${harness.sourceId}-fork-2`);
      const lost = yield* harness.runtime
        .forkThread({
          sourceProviderThread: moved!,
          sourceProviderTurns: [
            ...turns,
            providerTurn({ id: "turn-3", ordinal: 3, nativeId: "msg-gone" }),
          ],
          providerTurnId: turns[1]!.id,
          targetThreadId: ThreadId.make("thread-opencode-bg-lost"),
        })
        .pipe(Effect.flip);
      assert.equal(lost._tag, "ProviderAdapterForkThreadError");
      assert.deepEqual(harness.calls.fork, [
        { sessionID: harness.sourceId, messageID: "msg-3" },
        { sessionID: harness.sourceId, messageID: "msg-3" },
      ]);

      harness.sessions.set(harness.sourceId, original.with(0, nativeUser("msg-1", "edited")));
      const stale = yield* harness.runtime
        .forkThread({
          sourceProviderThread: moved!,
          sourceProviderTurns: turns,
          providerTurnId: turns[0]!.id,
          targetThreadId: ThreadId.make("thread-opencode-bg-edited"),
        })
        .pipe(Effect.flip);
      assert.equal(stale._tag, "ProviderAdapterForkThreadError");
      harness.sessions.set(harness.sourceId, original);

      // Nine switches later the first source still holds the turn's boundary.
      let head = harness.copyId;
      for (let switches = 2; switches <= 9; switches += 1) {
        const next = `${harness.copyId}-${switches}`;
        const messages = harness.sessions.get(head)!;
        const snapshot = yield* Digest.Digest.use((digest) =>
          digest.digestHex(Digest.sha256, new TextEncoder().encode(encodeUnknownJson(messages))),
        ).pipe(Effect.provide(Digest.layerWebCrypto));
        const source = { id: head, count: messages.length, snapshot };
        harness.sessions.set(next, [
          {
            info: { id: `${next}-tail`, role: "user", time: { created: 5 } },
            parts: [
              {
                type: "text",
                text: "since",
                synthetic: true,
                metadata: { t3CompactedFrom: source },
              },
            ],
          },
        ]);
        head = next;
      }
      yield* harness.runtime.forkThread({
        sourceProviderThread: {
          ...moved!,
          nativeThreadRef: { ...moved!.nativeThreadRef!, nativeId: head },
        },
        sourceProviderTurns: turns,
        providerTurnId: turns[0]!.id,
        targetThreadId: ThreadId.make("thread-opencode-bg-deep"),
      });
      assert.deepEqual(harness.calls.fork.at(-1), {
        sessionID: harness.sourceId,
        messageID: "msg-3",
      });

      yield* harness.startTurn("next", moved!);
      assert.deepEqual(
        harness.calls.promptAsync.map((call) => call.sessionID),
        [harness.copyId],
      );
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("forgets an applied copy that turn start did not commit", () =>
    Effect.gen(function* () {
      const harness = yield* makeBackgroundCompactionHarness("uncommitted", {
        source: BACKGROUND_COMPACTION_SOURCE,
        copy: compactedCopy("copy", 4),
      });
      const moved = yield* harness.runtime.applyPreparedCompaction!({
        providerThread: harness.providerThread,
        prepared: harness.prepared,
        modelSelection: harness.modelSelection,
      });
      assert.equal(moved?.nativeThreadRef?.nativeId, harness.copyId);
      assert.isDefined(yield* harness.runtime.compactionThreshold!(harness.copyId));

      yield* harness.runtime.discardPreparedCompaction!(harness.prepared);

      assert.isFalse(harness.sessions.has(harness.copyId));
      assert.isUndefined(yield* harness.runtime.compactionThreshold!(harness.copyId));
      yield* harness.startTurn("next");
      assert.deepEqual(
        harness.calls.promptAsync.map((call) => call.sessionID),
        [harness.sourceId],
      );
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect.each([
    "gains a message",
    "rewrites a message",
    "rewinds",
    "rewrites the tail",
    "drops the metadata",
  ] as const)(
    "keeps the source when a client or plugin %s while the copy is being written",
    (change) =>
      Effect.gen(function* () {
        const tailMessage = nativeAssistant("msg-5", [{ type: "text", text: "first answer" }]);
        const source = [...BACKGROUND_COMPACTION_SOURCE, tailMessage];
        let changeSession = () => {};
        const fixture = {
          source,
          copy: compactedCopy("copy", 4),
          sourceRevert: false,
          onPrompt: async (_events: unknown, part: { text: string; metadata?: unknown }) => {
            if (change === "rewrites the tail") part.text = "edited";
            else if (change === "drops the metadata") delete part.metadata;
            else changeSession();
          },
        };
        const harness = yield* makeBackgroundCompactionHarness(
          `late-${change.replaceAll(" ", "-")}`,
          fixture,
        );
        changeSession = () => {
          if (change === "rewinds") fixture.sourceRevert = true;
          else
            harness.sessions.set(
              harness.sourceId,
              change === "gains a message"
                ? [...source, nativeUser("msg-6", "one more thing")]
                : [
                    ...BACKGROUND_COMPACTION_SOURCE,
                    { ...tailMessage, parts: [{ type: "text", text: "rewritten answer" }] },
                  ],
            );
        };

        const moved = yield* harness.runtime.applyPreparedCompaction!({
          providerThread: harness.providerThread,
          prepared: harness.prepared,
          modelSelection: harness.modelSelection,
        });

        assert.equal(harness.calls.prompt.length, 1);
        assert.isNull(moved);
      }).pipe(Effect.provide(layerSession)),
  );

  it.effect("keeps the source when its work arrives while the copy is being written", () =>
    Effect.gen(function* () {
      const harness = yield* makeBackgroundCompactionHarness("late-wake", {
        source: BACKGROUND_COMPACTION_SOURCE,
        copy: compactedCopy("copy", 4),
        onPrompt: (events) =>
          events.push({
            type: "message.updated",
            properties: {
              sessionID: "bg-late-wake",
              info: {
                id: "msg-late",
                sessionID: "bg-late-wake",
                role: "user",
                time: { created: 5 },
              },
            },
          }),
      });

      const moved = yield* harness.runtime.applyPreparedCompaction!({
        providerThread: harness.providerThread,
        prepared: harness.prepared,
        modelSelection: harness.modelSelection,
      });

      assert.isNull(moved);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect.each([
    ["the source has a pending revert", { sourceRevert: true }],
    ["the cut is gone from the source", { source: BACKGROUND_COMPACTION_SOURCE.slice(0, 3) }],
    [
      "an earlier message was edited in place",
      { source: BACKGROUND_COMPACTION_SOURCE.with(2, nativeUser("msg-3", "cancel the tests")) },
    ],
    [
      "the tail contains an attachment",
      {
        source: [
          ...BACKGROUND_COMPACTION_SOURCE,
          nativeAssistant("msg-5", [
            { type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" },
          ]),
        ],
      },
    ],
    [
      "the source compacted itself",
      { source: [...BACKGROUND_COMPACTION_SOURCE, ...compactedCopy("source", 0)] },
    ],
    [
      "the thread changed model since the cut",
      {
        source: [
          ...BACKGROUND_COMPACTION_SOURCE,
          nativeUser("msg-5", "go on", { providerID: "anthropic", modelID: "claude-opus" }),
        ],
      },
    ],
    [
      "the copy was edited",
      { changedCopy: compactedCopy("copy", 4).with(0, nativeUser("copy-0", "edited")) },
    ],
    ["a turn runs on the source", { startTurn: true }],
    ["the copy has a child session", { copyHasChild: true }],
    ["the copy keeps an attachment", { copy: compactedCopy("copy", 4, 0) }],
    // The summary and empty tail fit under 45 tokens. The retained turns do not.
    [
      "the copy's kept turns leave no room",
      { copy: compactedCopy("copy", 4, 2), limit: { context: 55, output: 10 } },
    ],
    ["OpenCode cannot say where it compacts", { limit: null }],
  ] as const)("keeps the source when %s", ([, override]) =>
    Effect.gen(function* () {
      const harness = yield* makeBackgroundCompactionHarness("stale", {
        source: "source" in override ? override.source : BACKGROUND_COMPACTION_SOURCE,
        copy: "copy" in override ? override.copy : compactedCopy("copy", 4),
        sourceRevert: "sourceRevert" in override,
        copyHasChild: "copyHasChild" in override,
        ...("limit" in override ? { limit: override.limit } : {}),
      });
      if ("changedCopy" in override) harness.sessions.set(harness.copyId, override.changedCopy);
      if ("startTurn" in override) yield* harness.startTurn("still working");

      const moved = yield* harness.runtime.applyPreparedCompaction!({
        providerThread: harness.providerThread,
        prepared: harness.prepared,
        modelSelection: harness.modelSelection,
      });

      if ("copyHasChild" in override) {
        yield* harness.runtime.discardPreparedCompaction!(harness.prepared);
        assert.isTrue(harness.sessions.has(harness.copyId));
      }
      assert.isNull(moved);
      assert.deepEqual(harness.calls.prompt, []);
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("ends a turn on the provider thread it started on", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const harness = yield* makeOpenCodeRuntimeHarness(
        "forked-row",
        "native-opencode-forked-row",
        {
          event: {
            subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
              options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
              return { stream: nativeEvents.stream };
            },
          },
          session: {
            create: async () => ({
              data: { id: "native-opencode-forked-row", time: { created: 1, updated: 1 } },
            }),
            summarize: async () => ({ data: true }),
          },
        },
      );
      const forkedRow = {
        ...harness.providerThread,
        id: ProviderThreadId.make("provider-thread:opencode-test:forked-run-row"),
      };
      yield* harness.startTurn("/compact", forkedRow);
      const terminal = yield* harness.events.pipe(
        Stream.filter(
          (event): event is Extract<typeof event, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        ),
        Stream.runHead,
      );
      assert.equal(Option.getOrUndefined(terminal)?.providerThreadId, forkedRow.id);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("does not restore messages beyond OpenCode's persisted revert boundary", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const nativeSessionId = "native-opencode-reverted-snapshot";
      const messages = [
        {
          info: {
            id: "user-kept",
            sessionID: nativeSessionId,
            role: "user",
            time: { created: 1 },
          },
          parts: [{ type: "text", text: "keep this prompt" }],
        },
        {
          info: {
            id: "assistant-kept",
            sessionID: nativeSessionId,
            role: "assistant",
            time: { created: 2, completed: 3 },
          },
          parts: [{ type: "text", text: "keep this answer" }],
        },
        {
          info: {
            id: "user-reverted",
            sessionID: nativeSessionId,
            role: "user",
            time: { created: 4 },
          },
          parts: [{ type: "text", text: "remove this prompt" }],
        },
        {
          info: {
            id: "assistant-reverted",
            sessionID: nativeSessionId,
            role: "assistant",
            time: { created: 5, completed: 6 },
          },
          parts: [{ type: "text", text: "remove this answer" }],
        },
      ];
      const harness = yield* makeOpenCodeRuntimeHarness("reverted-snapshot", nativeSessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), {
              once: true,
            });
            return { stream: nativeEvents.stream };
          },
        },
        session: {
          create: async () => ({
            data: { id: nativeSessionId, time: { created: 1, updated: 1 } },
          }),
          get: async () => ({
            data: {
              id: nativeSessionId,
              time: { created: 1, updated: 6 },
              revert: { messageID: "user-reverted" },
            },
          }),
          messages: async () => ({ data: messages }),
        },
      });

      const snapshot = yield* harness.runtime.readThreadSnapshot({
        providerThread: harness.providerThread,
      });

      assert.deepEqual(
        snapshot.messages.map((message) => message.text),
        ["keep this prompt", "keep this answer"],
      );
      const providerPayload = snapshot.providerPayload as ReadonlyArray<{
        readonly info: { readonly id: string };
      }>;
      assert.deepEqual(
        providerPayload.map((entry) => entry.info.id),
        ["user-kept", "assistant-kept"],
      );
      assert.equal(snapshot.providerThread.nativeConversationHeadRef?.nativeId, "user-kept");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("keeps a newly admitted prompt alive across stale idle and delayed busy evidence", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const prompt = promiseGate<void>();
      const promptStarted = promiseGate<void>();
      const steerPrompt = promiseGate<void>();
      const steerPromptStarted = promiseGate<void>();
      const stopPromptStarted = promiseGate<void>();
      const statusCalled = promiseGate<void>();
      const steerStatusCalled = promiseGate<void>();
      const abortCalled = promiseGate<void>();
      let status: "idle" | "busy" = "busy";
      let promptCalls = 0;
      let statusCalls = 0;
      const promptInputs: Array<{ readonly messageID?: string }> = [];
      const client = {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        session: {
          create: async () => ({
            data: { id: "native-opencode-race", time: { created: 1, updated: 1 } },
          }),
          get: async () => ({
            data: { id: "native-opencode-race", time: { created: 1, updated: 1 } },
          }),
          promptAsync: async (
            input: { readonly messageID?: string },
            options?: { readonly signal?: AbortSignal },
          ) => {
            promptInputs.push(input);
            promptCalls += 1;
            if (promptCalls === 1) {
              promptStarted.resolve();
              await prompt.promise;
            } else if (promptCalls === 2) {
              steerPromptStarted.resolve();
              await steerPrompt.promise;
            } else {
              stopPromptStarted.resolve();
              await new Promise<void>((_resolve, reject) =>
                options?.signal?.addEventListener("abort", () => reject(options.signal!.reason), {
                  once: true,
                }),
              );
            }
            return { data: true };
          },
          status: async () => ({
            data: (() => {
              statusCalls += 1;
              if (statusCalls === 1) statusCalled.resolve();
              else steerStatusCalled.resolve();
              return { "native-opencode-race": { type: status } };
            })(),
          }),
          messages: async () => ({ data: [] }),
          children: async () => ({ data: [] }),
          abort: async () => {
            abortCalled.resolve();
            return { data: true };
          },
        },
        mcp: { add: async () => ({ data: true }) },
      };
      const adapter = yield* makeOpenCodeAdapterV2({
        instanceId: ProviderInstanceId.make("opencode-test"),
        settings: OPEN_CODE_TEST_SETTINGS,
        environment: {},
      }).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
          connectToOpenCodeServer: () =>
            Effect.succeed({ url: "http://test.invalid", external: true }),
          createOpenCodeSdkClient: () => client,
        } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
        Effect.provideService(ProviderHost.ProviderHost, {
          paths: { cwd: "/workspace" },
          resolveAttachmentPath: () => null,
        } as unknown as ProviderHost.ProviderHost["Service"]),
        Effect.provide(NodeServices.layer),
      );
      const threadId = ThreadId.make("thread-opencode-admission-race");
      const providerSessionId = ProviderSessionId.make("session-opencode-admission-race");
      const modelSelection = {
        instanceId: ProviderInstanceId.make("opencode-test"),
        model: "anthropic/claude-sonnet",
        options: [],
      };
      const policy = runtimePolicy("full-access", { cwd: "/workspace" });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy: policy,
      });
      const tracked = trackProviderTurns(runtime);
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: policy,
      });
      const now = yield* DateTime.now;
      const attemptId = RunAttemptId.make("attempt-opencode-admission-race");
      const runId = RunId.make("run-opencode-admission-race");
      const start = yield* runtime
        .startTurn({
          appThread: {
            id: threadId,
            projectId: ProjectId.make("project-opencode-admission-race"),
            title: "race",
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId,
          rootNodeId: NodeId.make("node-opencode-admission-race"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-opencode-admission-race"),
            text: "hello",
            attachments: [],
          },
          modelSelection,
          runtimePolicy: policy,
        })
        .pipe(Effect.forkScoped);

      yield* Effect.promise(() => promptStarted.promise);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "idle" } },
        }),
      );
      prompt.resolve();
      yield* Fiber.join(start);
      assert.match(promptInputs[0]?.messageID ?? "", /^msg_[0-9a-f]{12}[0-9A-Za-z]{28}$/);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "busy" } },
        }),
      );
      status = "busy";
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: "native-opencode-race",
            info: {
              id: "stale-user-message",
              sessionID: "native-opencode-race",
              role: "user",
              time: { created: DateTime.toEpochMillis(now) },
            },
          },
        }),
      );
      assert.equal(statusCalls, 0, "an unrelated user message must not release prompt admission");
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "idle" } },
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: "native-opencode-race",
            info: {
              id: promptInputs[0]!.messageID!,
              sessionID: "native-opencode-race",
              role: "user",
              time: { created: DateTime.toEpochMillis(now) },
            },
          },
        }),
      );

      yield* Effect.promise(() => statusCalled.promise);

      const activeTurn = yield* tracked.awaitLatestTurn();
      assert.equal(activeTurn.status, "running");
      const steer = yield* runtime
        .steerTurn({
          threadId,
          runId,
          providerThread,
          providerTurnId: activeTurn.id,
          message: {
            messageId: MessageId.make("message-opencode-steer-race"),
            text: "follow up",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => steerPromptStarted.promise);
      assert.notEqual(promptInputs[1]?.messageID, promptInputs[0]?.messageID);
      steerPrompt.resolve();
      yield* Fiber.join(steer);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "busy" } },
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: "native-opencode-race",
            info: {
              id: promptInputs[0]!.messageID!,
              sessionID: "native-opencode-race",
              role: "user",
              time: { created: DateTime.toEpochMillis(now) },
            },
          },
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "idle" } },
        }),
      );
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: "native-opencode-race",
            info: {
              id: promptInputs[1]!.messageID!,
              sessionID: "native-opencode-race",
              role: "user",
              time: { created: DateTime.toEpochMillis(now) },
            },
          },
        }),
      );
      yield* Effect.promise(() => steerStatusCalled.promise);
      const pendingSteer = yield* runtime
        .steerTurn({
          threadId,
          runId,
          providerThread,
          providerTurnId: activeTurn.id,
          message: {
            messageId: MessageId.make("message-opencode-stop-pending"),
            text: "pending when stopped",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Effect.promise(() => stopPromptStarted.promise);
      const interrupt = yield* runtime
        .interruptTurn({ providerThread, providerTurnId: activeTurn.id })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => abortCalled.promise);
      yield* Fiber.join(interrupt);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(pendingSteer)));
      const promptWhileStopping = yield* Effect.exit(
        runtime.steerTurn({
          threadId,
          runId,
          providerThread,
          providerTurnId: activeTurn.id,
          message: {
            messageId: MessageId.make("message-opencode-after-stop"),
            text: "must not pass the pending stop",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        }),
      );
      assert.isTrue(Exit.isFailure(promptWhileStopping));
      assert.equal(promptCalls, 3);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: { sessionID: "native-opencode-race", status: { type: "idle" } },
        }),
      );
      const interrupted = yield* tracked.awaitLatestTurn((turn) => turn.completedAt !== null);
      assert.equal(interrupted.status, "interrupted");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("rejects steering when stop wins the extracted-text lookup", () =>
    Effect.gen(function* () {
      const events = asyncEventStream();
      const lookup = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let prompts = 0;
      const harness = yield* makeOpenCodeRuntimeHarness(
        "extraction-stop",
        "root",
        {
          event: {
            subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
              options.signal?.addEventListener("abort", () => events.close(), { once: true });
              return { stream: events.stream };
            },
          },
          session: {
            create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
            get: async () => ({
              data: { id: "root", directory: "/workspace", time: { created: 1, updated: 1 } },
            }),
            promptAsync: async () => {
              prompts++;
              return { data: true };
            },
            status: async () => ({ data: { root: { type: "busy" } } }),
            messages: async () => ({ data: [] }),
            children: async () => ({ data: [] }),
            abort: async () => ({ data: true }),
          },
          mcp: { add: async () => ({ data: true }) },
        },
        {
          host: {
            resolveAttachmentPath: () => "/workspace/report.docx",
            resolveExtractedTextPath: () =>
              Deferred.succeed(lookup, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as("/workspace/report.docx.txt"),
              ),
          },
        },
      );
      yield* harness.startTurn();
      const turn = yield* harness.awaitLatestTurn();
      const steer = yield* harness.runtime
        .steerTurn({
          threadId: harness.threadId,
          runId: harness.runId,
          providerThread: harness.providerThread,
          providerTurnId: turn.id,
          message: {
            messageId: MessageId.make("steer-extraction-stop"),
            text: "read this",
            createdBy: "user",
            creationSource: "web",
            attachments: [
              {
                type: "file",
                id: "report-docx",
                name: "report.docx",
                mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                sizeBytes: 1,
              },
            ],
          },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(lookup);
      yield* harness.runtime.interruptTurn({
        providerThread: harness.providerThread,
        providerTurnId: turn.id,
      });
      yield* Deferred.succeed(release, undefined);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(steer)));
      assert.equal(prompts, 1);
      yield* Effect.promise(() =>
        events.push({
          type: "session.status",
          properties: { sessionID: "root", status: { type: "idle" } },
        }),
      );
      const stopped = yield* harness.awaitLatestTurn((turn) => turn.completedAt !== null);
      assert.equal(stopped.status, "interrupted");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect.each([
    "during",
    "idle-during-status",
    "busy-during-status",
    "after-refused-connection",
  ] as const)("completes the turn when the session goes idle %s a rejected steer", (idleTiming) =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const sessionId = `native-steer-rejected-${idleTiming}`;
      const idle = {
        type: "session.status",
        properties: { sessionID: sessionId, status: { type: "idle" } },
      };
      const promptIds: Array<string> = [];
      const terminal = yield* Deferred.make<void>();
      const statusRead = promiseGate<void>();
      const statusRechecked = promiseGate<void>();
      let statusCalls = 0;
      const harness = yield* makeOpenCodeRuntimeHarness(`steer-rejected-${idleTiming}`, sessionId, {
        event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
        session: {
          create: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
          get: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
          messages: async () => ({ data: [] }),
          status: async () => {
            statusCalls++;
            statusRead.resolve();
            if (idleTiming === "busy-during-status") {
              if (statusCalls === 1) {
                await nativeEvents.push({
                  type: "session.status",
                  properties: { sessionID: sessionId, status: { type: "busy" } },
                });
                return { data: { [sessionId]: { type: "idle" } } };
              }
              statusRechecked.resolve();
              return { data: { [sessionId]: { type: statusCalls === 2 ? "busy" : "idle" } } };
            }
            if (idleTiming === "idle-during-status" && statusCalls === 1) {
              await nativeEvents.push(idle);
              return { data: { [sessionId]: { type: "busy" } } };
            }
            return {
              data: {
                [sessionId]: { type: idleTiming === "after-refused-connection" ? "busy" : "idle" },
              },
            };
          },
          promptAsync: async (input: { messageID: string }) => {
            promptIds.push(input.messageID);
            if (promptIds.length === 1) return { data: true };
            if (idleTiming === "during") await nativeEvents.push(idle);
            if (idleTiming === "after-refused-connection") {
              throw new TypeError("fetch failed", {
                cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
              });
            }
            // The SDK wraps an HTTP error reply in an Error with its status on `cause`.
            throw new Error("steer rejected", { cause: { body: "steer rejected", status: 503 } });
          },
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      });
      yield* harness.startTurn();
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "message.updated",
          properties: {
            sessionID: sessionId,
            info: {
              id: promptIds[0],
              sessionID: sessionId,
              role: "user",
              time: { created: DateTime.toEpochMillis(harness.now) },
            },
          },
        }),
      );
      const running = yield* harness.awaitLatestTurn();
      yield* harness.events.pipe(
        Stream.tap((event) =>
          event.type === "turn.terminal" ? Deferred.succeed(terminal, undefined) : Effect.void,
        ),
        Stream.runDrain,
        Effect.forkScoped,
      );
      const steer = yield* Effect.exit(
        harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: harness.runId,
          providerThread: harness.providerThread,
          providerTurnId: running.id,
          message: {
            messageId: MessageId.make(`message-steer-rejected-${idleTiming}`),
            text: "also cover the README",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        }),
      );
      assert.isTrue(Exit.isFailure(steer));
      yield* Effect.promise(() => statusRead.promise);
      if (idleTiming === "busy-during-status") {
        const outcome = yield* Effect.raceFirst(
          Effect.promise(() => statusRechecked.promise).pipe(Effect.as("rechecked")),
          Deferred.await(terminal).pipe(Effect.as("completed")),
        );
        assert.equal(outcome, "rechecked");
        const active = yield* harness.awaitLatestTurn();
        assert.equal(active.status, "running");
        yield* Effect.promise(() => nativeEvents.push(idle));
      }
      if (idleTiming === "after-refused-connection") {
        const active = yield* harness.awaitLatestTurn();
        assert.equal(active.status, "running");
        yield* Effect.promise(() => nativeEvents.push(idle));
      }
      yield* Deferred.await(terminal);
      if (idleTiming !== "busy-during-status") {
        assert.equal(statusCalls, idleTiming === "idle-during-status" ? 2 : 1);
      }

      const settled = yield* harness.awaitLatestTurn((turn) => turn.completedAt !== null);
      assert.equal(settled.status, "completed");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect(
    "keeps the turn for a steer whose reply was lost until its output lands, even after a retry is rejected",
    () =>
      Effect.gen(function* () {
        const nativeEvents = asyncEventStream();
        const sessionId = "native-steer-reply-lost";
        const promptIds: Array<string> = [];
        const harness = yield* makeOpenCodeRuntimeHarness(sessionId, sessionId, {
          event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
          session: {
            create: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
            get: async () => ({ data: { id: sessionId, time: { created: 1, updated: 1 } } }),
            messages: async () => ({ data: [] }),
            // OpenCode took the steer but has not saved its message yet.
            status: async () => ({ data: { [sessionId]: { type: "idle" } } }),
            promptAsync: async (input: { messageID: string }) => {
              promptIds.push(input.messageID);
              if (promptIds.length === 1) return { data: true };
              if (promptIds.length === 3) {
                throw new Error("Service Unavailable", { cause: { status: 503 } });
              }
              throw new TypeError("fetch failed", {
                cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
              });
            },
            abort: async () => ({ data: true }),
            children: async () => ({ data: [] }),
          },
        });
        yield* harness.startTurn();
        const userMessage = (id: string | undefined) =>
          Effect.promise(() =>
            nativeEvents.push({
              type: "message.updated",
              properties: {
                sessionID: sessionId,
                info: { id, sessionID: sessionId, role: "user", time: { created: 1 } },
              },
            }),
          );
        yield* userMessage(promptIds[0]);
        const running = yield* harness.awaitLatestTurn();
        const received = yield* harness.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runCollect,
          Effect.forkScoped,
        );
        const steer = harness.runtime.steerTurn({
          threadId: harness.threadId,
          runId: harness.runId,
          providerThread: harness.providerThread,
          providerTurnId: running.id,
          message: {
            messageId: MessageId.make("message-steer-reply-lost"),
            text: "also cover the README",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
        });
        assert.isTrue(Exit.isFailure(yield* Effect.exit(steer)));
        // T3 retries a failed steer; this retry's request is refused outright.
        assert.isTrue(Exit.isFailure(yield* Effect.exit(steer)));
        // A real status read answers before OpenCode saves the steer's message.
        yield* Effect.yieldNow;
        yield* userMessage(promptIds[1]);
        const assistant = (completed?: number) =>
          Effect.promise(() =>
            nativeEvents.push({
              type: "message.updated",
              properties: {
                sessionID: sessionId,
                info: {
                  id: "steer-answer",
                  sessionID: sessionId,
                  role: "assistant",
                  time: completed === undefined ? { created: 2 } : { created: 2, completed },
                },
              },
            }),
          );
        yield* assistant();
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "message.part.updated",
            properties: {
              sessionID: sessionId,
              part: {
                id: "steer-answer-text",
                sessionID: sessionId,
                messageID: "steer-answer",
                type: "text",
                text: "README covered",
                time: { start: 2 },
              },
            },
          }),
        );
        yield* assistant(3);
        yield* Effect.promise(() =>
          nativeEvents.push({
            type: "session.status",
            properties: { sessionID: sessionId, status: { type: "idle" } },
          }),
        );
        const events = yield* Fiber.join(received);
        const answers = events.flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
            ? [event.turnItem.text]
            : [],
        );
        assert.include(answers, "README covered");
        const terminal = events.at(-1);
        assert.equal(terminal?.type === "turn.terminal" ? terminal.status : undefined, "completed");
      }).pipe(
        Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
        Effect.scoped,
      ),
  );

  it.effect.each(["preparing", "submitted"])("stops a pending prompt (%s)", (stage) =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const promptStarted = promiseGate<void>();
      const abortCalled = promiseGate<void>();
      let abortCalls = 0;
      let promptCalls = 0;
      const client = {
        command: {
          list: async (_input: unknown, options?: { readonly signal?: AbortSignal }) => {
            promptStarted.resolve();
            await new Promise<void>((resolve) => {
              const signal = options?.signal;
              if (signal?.aborted) resolve();
              else signal?.addEventListener("abort", () => resolve(), { once: true });
            });
            return { data: [] };
          },
        },
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
            return { stream: nativeEvents.stream };
          },
        },
        session: {
          create: async () => ({
            data: { id: "native-opencode-initial-stop", time: { created: 1, updated: 1 } },
          }),
          get: async () => ({
            data: { id: "native-opencode-initial-stop", time: { created: 1, updated: 1 } },
          }),
          promptAsync: async (_input: unknown, options?: { readonly signal?: AbortSignal }) => {
            promptCalls += 1;
            promptStarted.resolve();
            await new Promise<void>((_resolve, reject) => {
              const signal = options?.signal;
              if (signal?.aborted) {
                reject(signal.reason);
                return;
              }
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
            return { data: true };
          },
          status: async () => ({
            data: { "native-opencode-initial-stop": { type: "idle" as const } },
          }),
          message: async () => ({
            response: { status: 404 },
            error: { name: "NotFoundError" },
          }),
          children: async () => ({ data: [] }),
          abort: async () => {
            abortCalls += 1;
            abortCalled.resolve();
            return { data: true };
          },
        },
        mcp: { add: async () => ({ data: true }) },
      };
      const adapter = yield* makeOpenCodeAdapterV2({
        instanceId: ProviderInstanceId.make("opencode-initial-stop-test"),
        settings: OPEN_CODE_TEST_SETTINGS,
        environment: {},
      }).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
          connectToOpenCodeServer: () =>
            Effect.succeed({ url: "http://test.invalid", external: true }),
          createOpenCodeSdkClient: () => client,
        } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
        Effect.provideService(ProviderHost.ProviderHost, {
          paths: { cwd: "/workspace" },
          resolveAttachmentPath: () => null,
        } as unknown as ProviderHost.ProviderHost["Service"]),
        Effect.provide(NodeServices.layer),
      );
      const threadId = ThreadId.make("thread-opencode-initial-stop");
      const providerSessionId = ProviderSessionId.make("session-opencode-initial-stop");
      const modelSelection = {
        instanceId: ProviderInstanceId.make("opencode-initial-stop-test"),
        model: "anthropic/claude-sonnet",
        options: [],
      };
      const policy = runtimePolicy("full-access", { cwd: "/workspace" });
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy: policy,
      });
      const tracked = trackProviderTurns(runtime);
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: policy,
      });
      const terminalEvents = yield* tracked.events.pipe(
        Stream.takeUntil((event) => event.type === "turn.terminal"),
        Stream.runCollect,
        Effect.forkScoped,
      );
      const now = yield* DateTime.now;
      const start = yield* runtime
        .startTurn({
          appThread: {
            id: threadId,
            projectId: ProjectId.make("project-opencode-initial-stop"),
            title: "initial stop",
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: providerThread.id,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
          threadId,
          runId: RunId.make("run-opencode-initial-stop"),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: RunAttemptId.make("attempt-opencode-initial-stop"),
          rootNodeId: NodeId.make("node-opencode-initial-stop"),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make("message-opencode-initial-stop"),
            text: stage === "preparing" ? "/hello" : "hello",
            attachments: [],
          },
          modelSelection,
          runtimePolicy: policy,
        })
        .pipe(Effect.forkScoped);

      yield* Effect.promise(() => promptStarted.promise);
      const activeTurn = yield* tracked.awaitLatestTurn();
      const interrupt = yield* runtime
        .interruptTurn({ providerThread, providerTurnId: activeTurn.id })
        .pipe(Effect.forkScoped);

      yield* Effect.promise(() => abortCalled.promise);
      yield* Fiber.join(start);
      yield* Fiber.join(interrupt);
      yield* Effect.promise(() =>
        nativeEvents.push({
          type: "session.status",
          properties: {
            sessionID: "native-opencode-initial-stop",
            status: { type: "idle" },
          },
        }),
      );

      const events = Array.from(yield* Fiber.join(terminalEvents));
      const terminals = events.filter((event) => event.type === "turn.terminal");
      assert.equal(abortCalls, 1);
      assert.equal(promptCalls, stage === "preparing" ? 0 : 1);
      assert.lengthOf(terminals, 1);
      assert.equal(terminals[0]?.status, "interrupted");
      assert.equal(terminals[0]?.promptDropped, stage === "preparing" ? true : undefined);
      const finalTurn = events
        .filter((event) => event.type === "provider_turn.updated")
        .findLast((event) => event.providerTurn.status === "interrupted");
      assert.equal(finalTurn?.providerTurn.promptDropped, stage === "preparing" ? true : undefined);
      assert.isNull(terminals[0]?.failure ?? null);
      assert.isFalse(
        events.some(
          (event) =>
            (event.type === "turn.terminal" && event.status === "failed") ||
            (event.type === "provider_session.updated" && event.providerSession.status === "error"),
        ),
      );
    }).pipe(Effect.provide(layerSession), Effect.scoped),
  );

  it.effect("fails an active turn when the OpenCode event stream ends cleanly", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const harness = yield* makeOpenCodeRuntimeHarness(
        "clean-event-eof",
        "native-opencode-clean-event-eof",
        {
          event: {
            subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
              options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
              return { stream: nativeEvents.stream };
            },
          },
          session: {
            create: async () => ({
              data: { id: "native-opencode-clean-event-eof", time: { created: 1, updated: 1 } },
            }),
            promptAsync: async () => ({ data: true }),
          },
        },
      );
      yield* harness.startTurn();
      const terminalEvents = yield* harness.events.pipe(Stream.runCollect, Effect.forkScoped);

      nativeEvents.close();
      const received = Array.from(yield* Fiber.join(terminalEvents));
      assert.isTrue(
        received.some(
          (event) =>
            event.type === "provider_session.updated" && event.providerSession.status === "error",
        ),
      );
      const terminal = received.find((event) => event.type === "turn.terminal");
      assert.equal(terminal?.status, "failed");
      assert.equal(terminal?.failure?.class, "transport_error");
      assert.equal(terminal?.threadDisposition, "broken");
      assert.equal((yield* Effect.exit(harness.startTurn()))._tag, "Failure");
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("fails compaction when its response races stream termination", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      const summarizeStarted = promiseGate<void>();
      const summarizeResult = promiseGate<{ data: boolean }>();
      const baseClock = yield* Clock.Clock;
      const eofClockRead = yield* Deferred.make<void>();
      const releaseEofClockRead = yield* Deferred.make<void>();
      let blockNextClockRead = false;
      const blockingClock: Clock.Clock = {
        ...baseClock,
        currentTimeMillis: Effect.suspend(() => {
          if (!blockNextClockRead) return baseClock.currentTimeMillis;
          blockNextClockRead = false;
          return Deferred.succeed(eofClockRead, undefined).pipe(
            Effect.andThen(Deferred.await(releaseEofClockRead)),
            Effect.andThen(baseClock.currentTimeMillis),
          );
        }),
      };
      const harness = yield* makeOpenCodeRuntimeHarness(
        "compaction-eof-race",
        "native-opencode-compaction-eof-race",
        {
          event: { subscribe: async () => ({ stream: nativeEvents.stream }) },
          session: {
            create: async () => ({
              data: { id: "native-opencode-compaction-eof-race", time: { created: 1, updated: 1 } },
            }),
            summarize: () => {
              summarizeStarted.resolve();
              return summarizeResult.promise;
            },
          },
        },
      ).pipe(Effect.provideService(Clock.Clock, blockingClock));
      const events = yield* harness.events.pipe(Stream.runCollect, Effect.forkScoped);
      const start = yield* harness.startTurn("/compact").pipe(Effect.forkScoped);
      yield* Effect.promise(() => summarizeStarted.promise);
      blockNextClockRead = true;
      nativeEvents.close();
      yield* Deferred.await(eofClockRead);
      summarizeResult.resolve({ data: true });
      yield* Fiber.join(start);
      yield* Deferred.succeed(releaseEofClockRead, undefined);
      const received = Array.from(yield* Fiber.join(events));
      const terminals = received.filter((event) => event.type === "turn.terminal");
      assert.lengthOf(terminals, 1);
      assert.equal(terminals[0]?.status, "failed");
      assert.equal(terminals[0]?.failure?.class, "transport_error");
      assert.isFalse(
        received.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "compaction" &&
            event.turnItem.status === "completed",
        ),
      );
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it.effect("does not register a turn after the OpenCode event stream ends", () =>
    Effect.gen(function* () {
      const nativeEvents = asyncEventStream();
      let promptCalls = 0;
      const harness = yield* makeOpenCodeRuntimeHarness(
        "event-eof-start-race",
        "native-opencode-event-eof-start-race",
        {
          event: {
            subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
              options.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true });
              return { stream: nativeEvents.stream };
            },
          },
          session: {
            create: async () => ({
              data: {
                id: "native-opencode-event-eof-start-race",
                time: { created: 1, updated: 1 },
              },
            }),
            promptAsync: async () => {
              promptCalls += 1;
              return { data: true };
            },
          },
        },
      );
      const baseClock = yield* Clock.Clock;
      const startClockRead = yield* Deferred.make<void>();
      const releaseStartClockRead = yield* Deferred.make<void>();
      let blockNextClockRead = true;
      const blockingClock: Clock.Clock = {
        ...baseClock,
        currentTimeMillis: Effect.suspend(() => {
          if (!blockNextClockRead) return baseClock.currentTimeMillis;
          blockNextClockRead = false;
          return Deferred.succeed(startClockRead, undefined).pipe(
            Effect.andThen(Deferred.await(releaseStartClockRead)),
            Effect.andThen(baseClock.currentTimeMillis),
          );
        }),
      };
      const start = yield* harness
        .startTurn()
        .pipe(Effect.provideService(Clock.Clock, blockingClock), Effect.exit, Effect.forkScoped);
      yield* Deferred.await(startClockRead);

      const events = yield* harness.events.pipe(Stream.runCollect, Effect.forkScoped);
      nativeEvents.close();
      yield* Fiber.join(events);
      yield* Deferred.succeed(releaseStartClockRead, undefined);

      assert.isTrue(Exit.isFailure(yield* Fiber.join(start)));
      assert.equal(promptCalls, 0);
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
  );

  it("holds stale idle through prompt admission until the new user message is observed", () => {
    const admission = {
      admissionPending: true,
      admissionAccepted: false,
      admissionMessageObserved: false,
      idleDuringAdmission: false,
    };

    assert.equal(advanceOpenCodePromptAdmission(admission, "idle"), "hold");
    assert.equal(advanceOpenCodePromptAdmission(admission, "accepted"), "hold");
    assert.isTrue(admission.admissionPending);
    assert.equal(advanceOpenCodePromptAdmission(admission, "user-message"), "reconcile-idle");
    assert.isTrue(admission.admissionPending);
  });

  it("releases admission when an assistant completes under a provider-assigned message id", () => {
    const admission = {
      admissionPending: true,
      admissionAccepted: false,
      admissionMessageObserved: false,
      idleDuringAdmission: true,
    };

    assert.equal(advanceOpenCodePromptAdmission(admission, "assistant-completed"), "release");
    assert.isTrue(admission.admissionAccepted);
    assert.isTrue(admission.admissionMessageObserved);
    assert.isFalse(admission.admissionPending);
  });

  it("invalidates pending admission before aborting a turn", () => {
    const admission = {
      admissionGeneration: 4,
      admissionPending: true,
      admissionAccepted: false,
      admissionMessageObserved: false,
      idleDuringAdmission: false,
    };

    cancelOpenCodePromptAdmission(admission, 5);

    assert.equal(admission.admissionGeneration, 5);
    assert.isFalse(admission.admissionPending);
    assert.equal(advanceOpenCodePromptAdmission(admission, "accepted"), "release");
  });

  it.effect("keeps admission pending after a transient status failure", () =>
    Effect.gen(function* () {
      const admission = { admissionGeneration: 4, admissionPending: true };
      assert.equal(
        yield* reconcileOpenCodePromptAdmissionStatus(admission, 4, Effect.succeed("unknown")),
        "unknown",
      );
      assert.isTrue(admission.admissionPending);
      const stalled = yield* reconcileOpenCodePromptAdmissionStatus(
        admission,
        4,
        Effect.never,
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("10 seconds");
      assert.isDefined(stalled.pollUnsafe());
      assert.equal(yield* Fiber.join(stalled), "unknown");
      assert.isTrue(admission.admissionPending);
      assert.equal(
        yield* reconcileOpenCodePromptAdmissionStatus(admission, 4, Effect.succeed("idle")),
        "idle",
      );
      assert.isFalse(admission.admissionPending);
    }),
  );

  it.effect("ignores a delayed status reply after steering starts a newer admission", () =>
    Effect.gen(function* () {
      const admission = { admissionGeneration: 4, admissionPending: true };
      const status = yield* Deferred.make<"idle" | "busy" | "unknown">();
      const fiber = yield* reconcileOpenCodePromptAdmissionStatus(
        admission,
        4,
        Deferred.await(status),
      ).pipe(Effect.forkChild({ startImmediately: true }));

      admission.admissionGeneration = 5;
      admission.admissionPending = true;
      yield* Deferred.succeed(status, "idle");

      assert.equal(yield* Fiber.join(fiber), "stale");
      assert.equal(admission.admissionGeneration, 5);
      assert.isTrue(admission.admissionPending);
    }),
  );

  it.effect("logs bounded structural protocol diagnostics without native payload values", () =>
    Effect.gen(function* () {
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const records: Array<unknown> = [];
      const nativeEventLogger: ProviderEventLoggers.EventNdjsonLogger = {
        filePath: "/tmp/provider-native.ndjson",
        write: (event) => Effect.sync(() => void records.push(event)),
        close: () => Effect.void,
      };
      const logProtocolEvent = makeOpenCodeProtocolLogger({
        nativeEventLogger,
        idAllocator,
        providerInstanceId: ProviderInstanceId.make("opencode-test"),
        providerSessionId: ProviderSessionId.make("provider-session-opencode-test"),
        threadId: ThreadId.make("thread-opencode-test"),
      });
      const secret = "secret-opencode-prompt";

      yield* logProtocolEvent({
        direction: "outgoing",
        messageKind: "request",
        method: "session.prompt",
        payload: { prompt: secret, nested: { token: secret } },
      });

      const serialized = encodeUnknownJson(records);
      assert.notInclude(serialized, secret);
      assert.include(serialized, '"protocol":"opencode-sdk.sse"');
      assert.include(serialized, '"method":"session.prompt"');
      assert.include(serialized, '"fieldCount":2');
    }).pipe(Effect.provide(layerSession)),
  );

  it.effect("streams text deltas without allocating or writing native log records for them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cox-opencode-native-log-" });
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      let deltaAllocations = 0;
      const { threadId, messages } = yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* Effect.acquireRelease(
            makeEventNdjsonLogStore(path.join(directory, "provider-native.ndjson")),
            (store) => store.close(),
          );
          const nativeEvents = asyncEventStream();
          const harness = yield* makeOpenCodeRuntimeHarness(
            "native-log",
            "root",
            {
              event: {
                subscribe: async (_input: unknown, options: { readonly signal: AbortSignal }) => {
                  options.signal.addEventListener("abort", () => nativeEvents.close(), {
                    once: true,
                  });
                  return { stream: nativeEvents.stream };
                },
              },
              session: {
                create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
                promptAsync: async () => ({ data: true }),
                abort: async () => ({ data: true }),
                children: async () => ({ data: [] }),
              },
            },
            { nativeEventLogger: store.logger("native") },
          ).pipe(
            Effect.provideService(IdAllocator.IdAllocatorV2, {
              ...idAllocator,
              allocate: {
                ...idAllocator.allocate,
                rawEvent: (input) =>
                  Effect.sync(() => {
                    if (input.method === "message.part.delta") deltaAllocations++;
                  }).pipe(Effect.andThen(idAllocator.allocate.rawEvent(input))),
              },
            }),
          );
          yield* harness.startTurn();
          const received = yield* harness.runtime.events.pipe(
            Stream.filter((event) => event.type === "message.updated"),
            Stream.map((event) => event.message),
            Stream.filter((message) => message.role === "assistant"),
            Stream.takeUntil((message) => !message.streaming),
            Stream.runCollect,
            Effect.forkScoped,
          );
          const part = { id: "part", messageID: "assistant", sessionID: "root", type: "text" };
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.part.updated",
              properties: { sessionID: "root", part: { ...part, text: "" } },
            }),
          );
          for (const delta of ["One", " two", " three"]) {
            yield* Effect.promise(() =>
              nativeEvents.push({
                type: "message.part.delta",
                properties: {
                  sessionID: "root",
                  messageID: "assistant",
                  partID: "part",
                  field: "text",
                  delta,
                },
              }),
            );
          }
          yield* Effect.promise(() =>
            nativeEvents.push({
              type: "message.part.updated",
              properties: {
                sessionID: "root",
                part: { ...part, text: "One two three", time: { start: 1, end: 2 } },
              },
            }),
          );
          return { threadId: harness.threadId, messages: yield* Fiber.join(received) };
        }),
      );

      assert.deepEqual(
        messages.map(({ text, streaming }) => [text, streaming]),
        [
          ["One", true],
          ["One two", true],
          ["One two three", true],
          ["One two three", false],
        ],
      );
      const log = yield* fs.readFileString(path.join(directory, `provider-native.${threadId}.log`));
      const records = log
        .trim()
        .split("\n")
        .map(
          (line) => decodeNativeProtocolLog(line.replace(/^\[[^\]]+\] NTIVE: /u, "")).event.payload,
        );
      assert.deepEqual(
        {
          deltaAllocations,
          deltaRecords: records.filter(({ method }) => method === "message.part.delta").length,
          notifications: records
            .filter(({ messageKind }) => messageKind === "notification")
            .map(({ method }) => method),
          subscription: records
            .filter(({ method }) => method === "event.subscribe")
            .map(({ messageKind }) => messageKind),
        },
        {
          deltaAllocations: 0,
          deltaRecords: 0,
          notifications: ["message.part.updated", "message.part.updated"],
          subscription: ["request", "response"],
        },
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
      ),
      Effect.scoped,
    ),
  );

  it.effect("adopts the handed-over provider thread identity on session create", () =>
    Effect.gen(function* () {
      let createCount = 0;
      const createInputs: Array<unknown> = [];
      const fakeClient = {
        event: {
          subscribe: async (_input?: unknown, options?: { readonly signal?: AbortSignal }) => ({
            stream: {
              [Symbol.asyncIterator]: () => ({
                next: () =>
                  new Promise<IteratorResult<never>>((resolve) => {
                    const done = () => resolve({ done: true, value: undefined });
                    if (options?.signal?.aborted) return done();
                    options?.signal?.addEventListener("abort", done, { once: true });
                  }),
              }),
            },
          }),
        },
        session: {
          create: async (input: unknown) => {
            createCount += 1;
            createInputs.push(input);
            return { data: { id: `ses_native_${createCount}`, time: { created: 1, updated: 1 } } };
          },
        },
      } as unknown as OpencodeClient;
      const unused = (operation: string) => () => Effect.die(`${operation} is not used`);
      const runtime: OpenCodeRuntime.OpenCodeRuntime["Service"] = {
        startOpenCodeServerProcess: unused("startOpenCodeServerProcess"),
        connectToOpenCodeServer: () =>
          Effect.succeed({
            url: "test://opencode",
            version: "test",
            exitCode: null,
            external: true,
          }),
        runOpenCodeCommand: unused("runOpenCodeCommand"),
        createOpenCodeSdkClient: () => fakeClient,
        loadOpenCodeInventory: unused("loadOpenCodeInventory"),
        loadOpenCodeSkills: unused("loadOpenCodeSkills"),
      };
      const instanceId = ProviderInstanceId.make("opencode");
      const threadId = ThreadId.make("thread-opencode-adopt");
      const modelSelection = { instanceId, model: "default" };
      const adapter = yield* makeOpenCodeAdapterV2({
        instanceId,
        settings: OPENCODE_TEST_SETTINGS,
        environment: {},
      }).pipe(Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, runtime));
      const session = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-opencode-adopt"),
        modelSelection,
        runtimePolicy: runtimePolicy("full-access"),
      });
      const now = yield* DateTime.now;
      const placeholder: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("thread:provider:opencode:native-thread:pending:run:adopt:1"),
        driver: OPENCODE_PROVIDER,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "not_loaded",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const adopted = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: runtimePolicy("full-access"),
        existingProviderThread: placeholder,
      });
      assert.equal(adopted.id, placeholder.id);
      assert.equal(adopted.nativeThreadRef?.nativeId, "ses_native_1");
      const minted = yield* session.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy: runtimePolicy("full-access"),
      });
      assert.notEqual(minted.id, placeholder.id);
      assert.equal(minted.nativeThreadRef?.nativeId, "ses_native_2");
      for (const input of createInputs) {
        assert.notProperty(input, "title");
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, TestProviderHost.layer()).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it("maps runtime modes to safe OpenCode permission rules", () => {
    const approvalRequired = openCodePermissionRules(runtimePolicy("approval-required"));
    assert.equal(permissionAction(approvalRequired, "read"), "allow");
    assert.equal(permissionAction(approvalRequired, "edit"), "ask");
    assert.equal(permissionAction(approvalRequired, "bash"), "ask");
    assert.equal(permissionAction(approvalRequired, "doom_loop"), "ask");
    assert.equal(permissionAction(approvalRequired, "unknown_plugin_tool"), "ask");
    assert.equal(permissionAction(approvalRequired, "question"), "allow");

    const autoAcceptEdits = openCodePermissionRules(runtimePolicy("auto-accept-edits"));
    assert.equal(permissionAction(autoAcceptEdits, "edit"), "allow");
    assert.equal(permissionAction(autoAcceptEdits, "bash"), "ask");

    const fullAccess = openCodePermissionRules(runtimePolicy("full-access"));
    assert.equal(permissionAction(fullAccess, "bash"), "allow");
    assert.equal(permissionAction(fullAccess, "edit"), "allow");

    const granularApproval = openCodePermissionRules(
      runtimePolicy("full-access", {
        approvalPolicy: { granular: { request_permissions: true } },
      }),
    );
    assert.equal(permissionAction(granularApproval, "bash"), "ask");
    assert.equal(permissionAction(granularApproval, "read"), "allow");

    const approvalRequiredWorkspaceWrite = openCodePermissionRules(
      runtimePolicy("approval-required", {
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: ["/tmp/opencode-workspace"],
          networkAccess: false,
        },
      }),
    );
    assert.equal(permissionAction(approvalRequiredWorkspaceWrite, "edit"), "ask");

    // A multi-folder thread reaches its other folders, and edits there still ask.
    const multiFolder = openCodePermissionRules(
      runtimePolicy("approval-required", {
        workspace: { folders: [], extraRoots: ["/repos/api/", "/repos/api?", "/repos/a*"] },
      }),
    );
    // A root with a glob character would also match its siblings, so it keeps asking.
    assert.deepEqual(
      multiFolder
        .filter((rule) => rule.permission === "external_directory" && rule.action === "allow")
        .map((rule) => rule.pattern),
      ["/repos/api/*"],
    );
    assert.deepInclude(multiFolder, {
      permission: "external_directory",
      pattern: "/repos/api/*",
      action: "allow",
    });
    assert.equal(permissionAction(multiFolder, "edit"), "ask");
    assert.notDeepInclude(approvalRequired, {
      permission: "external_directory",
      pattern: "/repos/api/*",
      action: "allow",
    });
  });

  it("enforces non-interactive sandbox policy through OpenCode permissions", () => {
    const readOnly = openCodePermissionRules(
      runtimePolicy("full-access", {
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          access: { type: "fullAccess" },
          networkAccess: false,
        },
      }),
    );
    assert.equal(permissionAction(readOnly, "read"), "allow");
    assert.equal(permissionAction(readOnly, "edit"), "deny");
    assert.equal(permissionAction(readOnly, "bash"), "deny");
    assert.equal(permissionAction(readOnly, "webfetch"), "deny");
    assert.equal(permissionAction(readOnly, "doom_loop"), "deny");
    assert.equal(permissionAction(readOnly, "unknown_plugin_tool"), "deny");
    assert.equal(permissionAction(readOnly, "external_directory"), "allow");

    const workspaceWrite = openCodePermissionRules(
      runtimePolicy("auto-accept-edits", {
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: ["/tmp/opencode-workspace"],
          networkAccess: true,
        },
      }),
    );
    assert.equal(permissionAction(workspaceWrite, "edit"), "allow");
    assert.equal(permissionAction(workspaceWrite, "bash"), "deny");
    assert.equal(permissionAction(workspaceWrite, "webfetch"), "allow");
    assert.deepInclude(workspaceWrite, {
      permission: "external_directory",
      pattern: "/tmp/opencode-workspace/*",
      action: "allow",
    });
  });

  it("preserves OpenCode's recursion guard on task-created child sessions", () => {
    const childRules = openCodeChildPermissionRules(
      openCodePermissionRules(runtimePolicy("full-access")),
      [{ permission: "task", pattern: "*", action: "deny" }],
    );

    assert.equal(permissionAction(childRules, "read"), "allow");
    assert.equal(permissionAction(childRules, "bash"), "allow");
    assert.equal(permissionAction(childRules, "task"), "deny");

    const approvalRequiredPolicy = runtimePolicy("approval-required");
    const parentRules = openCodePermissionRules(approvalRequiredPolicy);
    const childApprovalRules = openCodeChildPermissionRules(
      openCodePermissionRules(approvalRequiredPolicy),
      [
        ...parentRules.filter((rule) => rule.action === "deny"),
        { permission: "task", pattern: "*", action: "deny" },
      ],
    );
    assert.equal(permissionAction(childApprovalRules, "bash"), "ask");
    assert.equal(permissionAction(childApprovalRules, "task"), "deny");

    const fullAccessChildRules = openCodeChildPermissionRules(
      openCodePermissionRules(runtimePolicy("full-access")),
      [{ permission: "task", pattern: "*", action: "deny" }],
    );
    const reappliedRules = openCodeChildPermissionRules(
      openCodePermissionRules(approvalRequiredPolicy),
      fullAccessChildRules,
      openCodePermissionRules(runtimePolicy("full-access")),
    );
    assert.equal(permissionAction(reappliedRules, "bash"), "ask");
    assert.equal(permissionAction(reappliedRules, "task"), "deny");
  });

  it("keeps a child's own rules from loosening the parent's policy", () => {
    const supervised = openCodePermissionRules(runtimePolicy("approval-required"));
    const readOnly = openCodePermissionRules(
      runtimePolicy("approval-required", {
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      }),
    );
    // OpenCode adds project-configured allows (experimental.primary_tools) to a new child.
    const childAllows = [
      { permission: "bash", pattern: "*", action: "allow" as const },
      { permission: "edit", pattern: "*", action: "allow" as const },
      { permission: "*", pattern: "*", action: "allow" as const },
    ];
    const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };

    const supervisedChild = openCodeChildPermissionRules(supervised, [...childAllows, taskDeny]);
    assert.equal(permissionAction(supervisedChild, "bash"), "ask");
    assert.equal(permissionAction(supervisedChild, "edit"), "ask");
    assert.equal(permissionAction(supervisedChild, "unknown_plugin_tool"), "ask");
    assert.equal(permissionAction(supervisedChild, "task"), "deny");

    const readOnlyChild = openCodeChildPermissionRules(readOnly, [...childAllows, taskDeny]);
    assert.equal(permissionAction(readOnlyChild, "bash"), "deny");
    assert.equal(permissionAction(readOnlyChild, "edit"), "deny");
    assert.equal(permissionAction(readOnlyChild, "task"), "deny");
  });

  it("replaces a resumed child's earlier parent rules when the mode changes after a restart", () => {
    const fullAccess = openCodePermissionRules(runtimePolicy("full-access"));
    const supervised = openCodePermissionRules(runtimePolicy("approval-required"));
    const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };

    // Read back after a restart, so the parent rules written into the child are unknown.
    const lowered = openCodeChildPermissionRules(
      supervised,
      openCodeChildPermissionRules(fullAccess, [taskDeny]),
    );
    assert.equal(permissionAction(lowered, "bash"), "ask");
    assert.equal(permissionAction(lowered, "edit"), "ask");
    assert.equal(permissionAction(lowered, "external_directory"), "ask");
    assert.equal(permissionAction(lowered, "task"), "deny");

    const raised = openCodeChildPermissionRules(
      fullAccess,
      openCodeChildPermissionRules(supervised, [taskDeny]),
    );
    assert.equal(permissionAction(raised, "read"), "allow");
    assert.equal(permissionAction(raised, "bash"), "allow");
    assert.equal(permissionAction(raised, "edit"), "allow");
    assert.equal(permissionAction(raised, "task"), "deny");
  });

  it("keeps a child written without the marker within the parent's policy", () => {
    const fullAccess = openCodePermissionRules(runtimePolicy("full-access"));
    const supervised = openCodePermissionRules(runtimePolicy("approval-required"));
    const taskDeny = { permission: "task", pattern: "*", action: "deny" as const };
    const persisted = [...fullAccess, taskDeny];

    for (const previousParentRules of [[], fullAccess]) {
      const resumed = openCodeChildPermissionRules(supervised, persisted, previousParentRules);
      assert.equal(permissionAction(resumed, "bash"), "ask");
      assert.equal(permissionAction(resumed, "external_directory"), "ask");
      assert.equal(permissionAction(resumed, "task"), "deny");
    }
  });

  it("uses the next native user message as the exclusive fork and revert boundary", () => {
    const first = providerTurn({ id: "turn:first", ordinal: 1, nativeId: "msg-user-1" });
    const synthetic = providerTurn({ id: "turn:synthetic", ordinal: 2, nativeId: null });
    const third = providerTurn({ id: "turn:third", ordinal: 3, nativeId: "msg-user-3" });

    assert.equal(
      openCodeBoundaryAfterProviderTurn([third, first, synthetic], first.id),
      "msg-user-3",
    );
    assert.isUndefined(openCodeBoundaryAfterProviderTurn([first, synthetic, third], third.id));
  });
});

it.effect.each([false, true])(
  "OpenCode rewind forks history and validates the retained boundary, invalid=%s",
  (invalid) =>
    Effect.gen(function* () {
      const events = asyncEventStream();
      const nativeSessionId = "rewind-source";
      const forkId = "rewind-fork";
      const calls: string[] = [];
      const removed = {
        info: { id: "first-user", sessionID: nativeSessionId, role: "user", time: { created: 1 } },
        parts: [],
      };
      const harness = yield* makeOpenCodeRuntimeHarness("rewind-fork", nativeSessionId, {
        event: {
          subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
            options.signal?.addEventListener("abort", () => events.close(), { once: true });
            return { stream: events.stream };
          },
        },
        session: {
          create: async () => ({ data: { id: nativeSessionId, time: { created: 1, updated: 1 } } }),
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: { id: sessionID, time: { created: 1, updated: 2 } },
          }),
          messages: async ({ sessionID }: { sessionID: string }) => ({
            data: sessionID === nativeSessionId || invalid ? [removed] : [],
          }),
          fork: async ({ sessionID, messageID }: { sessionID: string; messageID: string }) => {
            assert.equal(sessionID, nativeSessionId);
            assert.equal(messageID, "first-user");
            calls.push("fork");
            return { data: { id: forkId, time: { created: 1, updated: 2 } } };
          },
          update: async () => {
            calls.push("permissions");
            return { data: {} };
          },
          revert: async () => {
            throw new Error("Native revert would change workspace files");
          },
        },
      });
      const effect = harness.runtime.rollbackThread({
        providerThread: harness.providerThread,
        target: {
          type: "thread_start",
          checkpointId: CheckpointId.make("rewind-checkpoint"),
          appRunOrdinal: 0,
        },
        providerThreadTurns: [],
      });
      if (invalid) {
        const error = yield* effect.pipe(Effect.flip);
        assert.equal(error._tag, "ProviderAdapterRollbackThreadError");
        assert.deepEqual(calls, ["fork"]);
      } else {
        const result = yield* effect;
        assert.equal(result.providerThread.nativeThreadRef?.nativeId, forkId);
        assert.equal(result.messages.length, 0);
        assert.deepEqual(calls, ["fork", "permissions"]);
      }
    }).pipe(
      Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)),
      Effect.scoped,
    ),
);

it.effect("rewinding a native fork to its start keeps the inherited conversation", () =>
  Effect.gen(function* () {
    const history = [
      nativeUser("parent", "remember this"),
      nativeAssistant("reply", [{ type: "text", text: "remembered" }]),
      nativeUser("child", "edit this"),
    ];
    let retained = history;
    const events = asyncEventStream();
    const harness = yield* makeOpenCodeRuntimeHarness("rewind-fork-start", "parent", {
      event: {
        subscribe: async (_input: unknown, options: { signal?: AbortSignal }) => {
          options.signal?.addEventListener("abort", () => events.close(), { once: true });
          return { stream: events.stream };
        },
      },
      session: {
        create: async () => ({ data: { id: "parent", time: { created: 1, updated: 1 } } }),
        get: async ({ sessionID }: { sessionID: string }) => ({
          data: { id: sessionID, time: { created: 1, updated: 2 } },
        }),
        messages: async ({ sessionID }: { sessionID: string }) => ({
          data: sessionID === "rewound" ? retained : history,
        }),
        fork: async ({ messageID }: { messageID?: string }) => {
          if (messageID === undefined) {
            return { data: { id: "fork", time: { created: 1, updated: 1 } } };
          }
          retained = history.slice(
            0,
            history.findIndex(({ info }) => info.id === messageID),
          );
          return { data: { id: "rewound", time: { created: 1, updated: 1 } } };
        },
        update: async () => ({ data: {} }),
        revert: async () => {
          throw new Error("Native revert would change workspace files");
        },
      },
    });
    const providerThread = yield* harness.runtime.forkThread({
      sourceProviderThread: harness.providerThread,
      targetThreadId: ThreadId.make("thread-opencode-rewind-fork-start-child"),
    });
    const dropped = {
      ...providerTurn({ id: "dropped-turn", ordinal: 1, nativeId: "never-sent" }),
      providerThreadId: providerThread.id,
      promptDropped: true as const,
    };
    const rewind = (...turns: ReadonlyArray<OrchestrationV2ProviderTurn>) =>
      harness.runtime.rollbackThread({
        providerThread,
        target: {
          type: "thread_start",
          checkpointId: CheckpointId.make("child-start"),
          appRunOrdinal: 0,
        },
        providerThreadTurns: turns.map((turn) => ({
          ...turn,
          providerThreadId: providerThread.id,
        })),
      });
    const result = yield* rewind(
      dropped,
      providerTurn({ id: "child-turn", ordinal: 2, nativeId: "child" }),
    );
    assert.deepEqual(
      result.messages.map((message) => message.text),
      ["remember this", "remembered"],
    );
    assert.equal(
      (yield* rewind(providerTurn({ id: "child-turn", ordinal: 1, nativeId: null })).pipe(
        Effect.flip,
      ))._tag,
      "ProviderAdapterRollbackThreadError",
    );
    assert.equal(
      (yield* rewind(dropped)).providerThread.nativeThreadRef?.nativeId,
      providerThread.nativeThreadRef?.nativeId,
    );
  }).pipe(Effect.provide(Layer.merge(IdAllocator.layer, McpProviderSessions.layer)), Effect.scoped),
);

it.live.each([true, false])("opens an authenticated OpenCode session (external=%s)", (external) =>
  Effect.gen(function* () {
    const password = external ? "settings-password" : "environment-password";
    const requests: string[] = [];
    let eventConnected!: () => void;
    const eventRequest = new Promise<void>((resolve) => {
      eventConnected = resolve;
    });
    const server = yield* Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<ReturnType<typeof NodeHttp.createServer>>((resolve) => {
            const server = NodeHttp.createServer((request, response) => {
              if (
                request.headers.authorization !==
                `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
              ) {
                response.writeHead(401).end("Unauthorized");
                return;
              }
              const url = new URL(request.url!, "http://localhost");
              requests.push(url.pathname);
              if (url.pathname === "/event") {
                response.writeHead(200, { "Content-Type": "text/event-stream" });
                response.write(": connected\n\n");
                eventConnected();
                return;
              }
              response.writeHead(200, { "Content-Type": "application/json" });
              response.end(
                JSON.stringify(
                  url.pathname.endsWith("/children")
                    ? []
                    : url.pathname === "/session"
                      ? { id: "native-auth", time: { created: 1, updated: 1 } }
                      : { healthy: true, version: "1.14.19" },
                ),
              );
            });
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ),
    );
    const address = server.address();
    assert.isNotNull(address);
    if (!address || typeof address === "string") return;
    const url = `http://127.0.0.1:${address.port}`;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    let managedStarts = 0;
    const runtimeLayer = OpenCodeRuntime.layer.pipe(
      Layer.provide(
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            assert.isTrue(ChildProcess.isStandardCommand(command));
            if (!ChildProcess.isStandardCommand(command)) return Effect.die("Unexpected pipeline");
            assert.include(command.args, "serve");
            assert.equal(command.options.env?.OPENCODE_SERVER_PASSWORD, password);
            managedStarts += 1;
            return spawner.spawn(
              ChildProcess.make(
                process.execPath,
                [
                  "-e",
                  `console.log("server listening on " + process.argv[1]); setInterval(() => {}, 1000)`,
                  url,
                ],
                command.options,
              ),
            );
          }),
        ),
      ),
      Layer.provide(OpenCodeServerLedger.layerTest),
      Layer.provideMerge(NodeServices.layer),
    );
    const instanceId = ProviderInstanceId.make("opencode-auth");
    const adapter = yield* makeOpenCodeAdapterV2({
      instanceId,
      settings: yield* decodeOpenCodeSettings({
        serverUrl: external ? url : "",
        ...(external ? { serverPassword: password } : {}),
      }),
      environment: { OPENCODE_SERVER_PASSWORD: "environment-password" },
    }).pipe(Effect.provide(runtimeLayer));
    const session = yield* adapter.openSession({
      threadId: ThreadId.make("thread-opencode-auth"),
      providerSessionId: ProviderSessionId.make("session-opencode-auth"),
      modelSelection: { instanceId, model: "anthropic/claude-sonnet", options: [] },
      runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
    });
    yield* session.ensureThread({
      threadId: ThreadId.make("thread-opencode-auth"),
      modelSelection: { instanceId, model: "anthropic/claude-sonnet", options: [] },
      runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
    });
    assert.include(requests, "/session");
    yield* Effect.promise(() => eventRequest);
    assert.include(requests, "/event");
    assert.include(requests, "/global/health");
    assert.equal(managedStarts, external ? 0 : 1);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(TestProviderHost.layer(), IdAllocator.layer, McpProviderSessions.layer).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
