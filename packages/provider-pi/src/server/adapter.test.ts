import {
  PI_T3_PREPARED_COMPACTION_COMMAND,
  PI_T3_COMPACTION_POINT_COMMAND,
  PI_T3_COMPACTION_POINT_STATUS,
} from "./mcpExtensionSource.ts";
import * as Duration from "effect/Duration";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointId,
  ChatAttachmentId,
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type ChatAttachment,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  OrchestrationV2UserInputQuestion,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { handoffBudget } from "@t3tools/provider-core/server/handoffBudget";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { toolOutputImages, compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import {
  makePiAdapterV2,
  makePiSuggestionReplyCollector,
  PiAdapterV2Driver,
  PI_PROVIDER,
  PiProviderCapabilitiesV2,
  type PiAdapterV2Options,
} from "./adapter.ts";
import { makePiRpcConnection, PiRpcTimeoutError, type PiRpcRecord } from "./rpc.ts";
import { loadMcpBridge } from "./mcpBridge.testkit.ts";
import { buildPiRpcLaunch, materializePiT3McpExtension } from "./mcpInjection.ts";
import { turnItemOutputText } from "../../../client-runtime/src/work-log/itemDetail.ts";
import { omoTodoSnapshot } from "../../../provider-omo/src/server/todo.ts";
import { OmoLifecycle, omoTaskEvent } from "../../../provider-omo/src/server/runtime.ts";
import { omoDagEvent } from "../../../provider-omo/src/server/dag.ts";
import { applyOmoRuntimePolicy } from "../../../provider-omo/src/server/permissions.ts";
import { applyOmpSelectionOptions } from "../../../provider-omp/src/server/fastMode.ts";
import {
  OMP_NATIVE_STATUS_PREFIX,
  readOmpNativeStatus,
} from "../../../provider-omp/src/server/nativeStatus.ts";
import { applyOmpRuntimePolicy, ompPlanRuntime } from "../../../provider-omp/src/server/plan.ts";
import { OmpSubagents } from "../../../provider-omp/src/server/subagents.ts";

const layerTest = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const decodeUserInputQuestions = Schema.decodeUnknownSync(
  Schema.Array(OrchestrationV2UserInputQuestion),
);

const decodeJsonLine = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonLine = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const PI_INSTANCE_ID = ProviderInstanceId.make("pi");
const THREAD_ID = ThreadId.make("thread-pi-test");
const SESSION_ID = ProviderSessionId.make("provider-session-pi-test");
const FAKE_SESSION_FILE = "/fake/.pi/agent/sessions/--workspace--/0001_abc.jsonl";
/** Deliberately outside the valid pid range so a group-kill can never land. */
const FAKE_PID = 999_999_999;

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000);

const sessionMessage = (
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  seconds: number,
) => ({
  type: "message",
  id,
  parentId,
  timestamp: DateTime.formatIso(at(seconds)),
  message: { role, content: [] },
});

const TURN_ONE_ENTRIES = [
  sessionMessage("u1", null, "user", 10),
  sessionMessage("a1", "u1", "assistant", 20),
  sessionMessage("steer1", "a1", "user", 30),
  sessionMessage("a1b", "steer1", "assistant", 40),
];
const UNCAPTURED_TURN_TREE = {
  entries: [
    ...TURN_ONE_ENTRIES,
    sessionMessage("u2", "a1b", "user", 110),
    sessionMessage("a2", "u2", "assistant", 120),
    sessionMessage("steer2", "a2", "user", 130),
    sessionMessage("a2b", "steer2", "assistant", 140),
  ],
  leafId: "a2b",
};

function uncapturedTurns(
  providerThreadId: ProviderThreadId,
  window = { startedAt: 150, completedAt: 200 },
): ReadonlyArray<OrchestrationV2ProviderTurn> {
  const turn = (
    ordinal: number,
    nativeTurnRef: OrchestrationV2ProviderTurn["nativeTurnRef"],
    status: OrchestrationV2ProviderTurn["status"],
    startedAt: number,
    completedAt: number,
  ): OrchestrationV2ProviderTurn => ({
    id: ProviderTurnId.make(`turn-${ordinal}`),
    providerThreadId,
    nodeId: NodeId.make(`node-${ordinal}`),
    runAttemptId: null,
    nativeTurnRef,
    ordinal,
    status,
    startedAt: at(startedAt),
    completedAt: at(completedAt),
  });
  return [
    turn(1, { driver: PI_PROVIDER, nativeId: "u1", strength: "strong" }, "completed", 0, 50),
    turn(
      2,
      { driver: PI_PROVIDER, nativeId: "synthetic-2", strength: "weak" },
      "cancelled",
      window.startedAt,
      window.completedAt,
    ),
  ];
}

const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: null,
});

const ompRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
  driver: ProviderDriverKind.make("omp"),
  label: "Oh My Pi",
  connect: makePiRpcConnection,
  materializeExtension: materializePiT3McpExtension,
  buildLaunch: buildPiRpcLaunch,
  applyRuntimePolicy: applyOmpRuntimePolicy,
  plan: ompPlanRuntime,
  applySelectionOptions: applyOmpSelectionOptions,
  syntheticSessionApprovalCache: false,
  nativeStatus: {
    keyPrefix: OMP_NATIVE_STATUS_PREFIX,
    read: readOmpNativeStatus,
  },
};

const modelSelection = (model: string): ModelSelection => ({
  instanceId: PI_INSTANCE_ID,
  model,
});

interface FakePi {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly emit: (record: PiRpcRecord, chunkBytes?: number) => Effect.Effect<void>;
  readonly takeRequest: (type: string) => Effect.Effect<PiRpcRecord>;
  readonly queueEntries: (data: unknown) => void;
  readonly setSessionEntries: (
    entries: ReadonlyArray<ReturnType<typeof sessionMessage>>,
    forkFile: string,
  ) => void;
  readonly queueMessages: (data: unknown) => void;
  readonly vetoNextSwitch: () => void;
  readonly queueState: (data: Record<string, unknown>) => void;
  readonly setStreaming: (streaming: boolean) => void;
  readonly setCompacting: (compacting: boolean) => void;
  readonly deferNextState: () => void;
  readonly resolveDeferredState: (data: unknown) => Effect.Effect<void>;
  readonly failNextState: () => void;
  readonly failNextThinking: () => void;
  readonly deferNextLifecycle: (
    type: "switch_session" | "new_session" | "fork" | "prompt" | "abort" | "extension_request",
  ) => void;
  readonly deferNextModelSelection: () => void;
  readonly queueModels: (models: ReadonlyArray<unknown>) => void;
  readonly vetoNextNewSession: () => void;
  readonly allRequests: () => ReadonlyArray<PiRpcRecord>;
  readonly setTodoSnapshot: (value: unknown) => void;
  readonly setNativeSubagents: (value: unknown) => void;
  readonly promptThinkingLevels: ReadonlyArray<string>;
  readonly promptModels: ReadonlyArray<string>;
  readonly changeNatively: (change: {
    readonly model?: string;
    readonly thinking?: string;
  }) => void;
  readonly promptServiceTiers: ReadonlyArray<string | null>;
  readonly reloadExtensions: (newSessionFile?: string) => void;
  readonly omitPromptDisposition: () => void;
  readonly queueStats: (data: unknown) => void;
  /** Pi before 0.84.4 answers clear_queue as an unknown command. */
  readonly setClearQueue: (
    result:
      | { readonly steering: ReadonlyArray<string>; readonly followUp: ReadonlyArray<string> }
      | "unknown_command",
  ) => void;
  readonly closeStdout: Effect.Effect<void>;
  readonly setPlanMode: (enabled: boolean) => void;
  readonly setFastModeState: (state: {
    readonly enabled?: boolean;
    readonly supported?: boolean;
  }) => void;
  readonly setFastModeRefusal: (message: string | undefined) => void;
  readonly setNativeStatus: (state: {
    readonly extendedContextEnabled?: boolean;
    readonly advisorEnabled?: boolean;
    readonly advisors?: ReadonlyArray<unknown>;
  }) => void;
  readonly lastSpawn: () => {
    readonly args: ReadonlyArray<string>;
    readonly env: NonNullable<ChildProcess.CommandOptions["env"]>;
  };
}

/** Pi omits `model` when none is selected and `sessionName` until one is set. */
const recordedIdleState = (sessionFile: string) => ({
  thinkingLevel: "high",
  isStreaming: false,
  isCompacting: false,
  steeringMode: "one-at-a-time",
  followUpMode: "one-at-a-time",
  sessionFile,
  sessionId: "00000000-0000-4000-8000-000000000002",
  autoCompactionEnabled: true,
  messageCount: 0,
  pendingMessageCount: 0,
});

/** Pi 1.4.0 rejects every prompt while compaction runs, including steers. */
const PI_COMPACTING_PROMPT_ERROR =
  "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.";

const makeFakePiWithResponses = Effect.fnUntraced(function* (
  override?: (request: PiRpcRecord, response: PiRpcRecord) => Effect.Effect<PiRpcRecord>,
) {
  const stdout = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const requests = yield* Queue.unbounded<PiRpcRecord>();
  const entriesQueue: Array<unknown> = [];
  let sessionEntries: ReadonlyArray<ReturnType<typeof sessionMessage>> | undefined;
  let forkFile: string | undefined;
  const messagesQueue: Array<unknown> = [];
  const stateQueue: Array<Record<string, unknown>> = [];
  const statsQueue: Array<unknown> = [];
  const allRequests: Array<PiRpcRecord> = [];
  let deferState = false;
  let deferredStateRequest: PiRpcRecord | undefined;
  let failState = false;
  let failThinking = false;
  let vetoSwitch = false;
  let vetoNewSession = false;
  let deferredLifecycle: string | undefined;
  let sessionFile = FAKE_SESSION_FILE;
  let sessionGeneration = 0;
  let models: ReadonlyArray<unknown> = [];
  let isStreaming: boolean | null = null;
  let isCompacting = false;
  let clearQueue: Parameters<FakePi["setClearQueue"]>[0] = { steering: [], followUp: [] };
  let stdinBuffer = "";
  let thinkingLevel = "high";
  const promptThinkingLevels: Array<string> = [];
  const promptModels: Array<string> = [];
  const promptServiceTiers: Array<string | null> = [];
  let serviceTier: string | null = null;
  let promptDisposition = true;
  const serviceTierCommand = "/t3-service-tier";
  const extensionCommand = (message: unknown) =>
    [
      serviceTierCommand,
      `/${PI_T3_PREPARED_COMPACTION_COMMAND}`,
      `/${PI_T3_COMPACTION_POINT_COMMAND}`,
    ].some((command) => String(message).startsWith(command));
  let currentModel = "default";
  let todoSnapshot: unknown;
  let nativeSubagents: unknown;
  let permissionPreset = "ask";
  let planModeEnabled = false;
  let fastModeEnabled = false;
  let fastModeActive = false;
  let fastModeSupported = true;
  let fastModeRefusal: string | undefined;
  let extendedContextEnabled = false;
  let advisorEnabled = false;
  let advisors: ReadonlyArray<unknown> = [];

  const emit = (record: PiRpcRecord, chunkBytes?: number) =>
    Effect.gen(function* () {
      const bytes = new TextEncoder().encode(`${encodeJsonLine(record)}\n`);
      const size = chunkBytes ?? bytes.byteLength;
      for (let offset = 0; offset < bytes.byteLength; offset += size) {
        yield* Queue.offer(stdout, bytes.subarray(offset, offset + size));
      }
    });

  const respondTo = (record: PiRpcRecord): PiRpcRecord | null => {
    if (
      typeof record["id"] !== "string" &&
      !(record["type"] === "prompt" && (isStreaming !== null || isCompacting))
    )
      return null;
    const base = {
      type: "response",
      id: record["id"],
      command: String(record["type"]),
      success: true,
    };
    switch (record["type"]) {
      case "get_state":
        if (failState) {
          failState = false;
          return { ...base, success: false, error: "state unavailable" };
        }
        return {
          ...base,
          data: {
            ...recordedIdleState(sessionFile),
            thinkingLevel,
            ...(currentModel === "default"
              ? {}
              : {
                  model: {
                    provider: currentModel.slice(0, currentModel.indexOf("/")),
                    id: currentModel.slice(currentModel.indexOf("/") + 1),
                  },
                }),
            isStreaming: isStreaming ?? false,
            permissionPreset,
            permissionPresetSource: "client",
            permissionPresetStatus: "applied",
            effectivePermissionPreset: permissionPreset,
            planModeEnabled,
            fastModeEnabled,
            fastModeActive,
            fastModeSupported,
            extendedContextEnabled,
            advisorEnabled,
            advisors,
            ...stateQueue.shift(),
          },
        };
      case "set_fast_mode": {
        if (fastModeRefusal !== undefined || (record["enabled"] === true && !fastModeSupported)) {
          return {
            ...base,
            success: false,
            error: fastModeRefusal ?? "Fast mode is unavailable for the current model.",
          };
        }
        fastModeEnabled = record["enabled"] === true;
        fastModeActive = fastModeEnabled;
        return { ...base, data: { enabled: fastModeEnabled, active: fastModeActive } };
      }
      case "set_model":
        thinkingLevel = "low";
        currentModel = `${String(record["provider"])}/${String(record["modelId"])}`;
        return base;
      case "set_permission_preset":
        permissionPreset = String(record.permissionPreset);
        return {
          ...base,
          data: {
            permissionPreset,
            permissionPresetSource: "client",
            permissionPresetStatus: "applied",
          },
        };
      case "set_thinking_level":
        if (failThinking) {
          failThinking = false;
          return { ...base, success: false, error: "thinking unavailable" };
        }
        thinkingLevel = String(record["level"]);
        return base;
      case "prompt":
        if (record["message"] === "/plan on" || record["message"] === "/plan off") {
          planModeEnabled = record["message"] === "/plan on";
          return { ...base, data: { agentInvoked: false } };
        }
        if (String(record["message"]).startsWith(serviceTierCommand)) {
          serviceTier = String(record["message"]).slice(serviceTierCommand.length).trim() || null;
          return promptDisposition ? { ...base, data: { disposition: "handled" } } : base;
        }
        if (extensionCommand(record["message"])) {
          return { ...base, data: { disposition: "handled" } };
        }
        if (isCompacting) {
          return { ...base, success: false, error: PI_COMPACTING_PROMPT_ERROR };
        }
        if (isStreaming && record["streamingBehavior"] === undefined) {
          return {
            ...base,
            success: false,
            error:
              "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
          };
        }
        return promptDisposition && isStreaming
          ? { ...base, data: { disposition: "queued" } }
          : base;
      case "get_available_models":
        return { ...base, data: { models } };
      case "new_session": {
        const cancelled = vetoNewSession;
        vetoNewSession = false;
        if (!cancelled) sessionFile = `/fake/new-${++sessionGeneration}.jsonl`;
        return { ...base, data: { cancelled } };
      }
      case "switch_session": {
        const cancelled = vetoSwitch;
        vetoSwitch = false;
        return { ...base, data: { cancelled } };
      }
      case "get_entries":
        return {
          ...base,
          data: entriesQueue.shift() ?? {
            entries: sessionEntries ?? [],
            leafId: sessionEntries?.at(-1)?.id ?? null,
          },
        };
      case "extension_request":
        return record.name === "cox.omo.todo"
          ? { ...base, data: todoSnapshot }
          : record.name === "cox.omo.tasks" || record.name === "cox.omp.tasks"
            ? { ...base, data: nativeSubagents }
            : base;
      case "get_messages":
        return { ...base, data: messagesQueue.shift() ?? { messages: [] } };
      case "get_session_stats":
        return { ...base, data: statsQueue.shift() ?? {} };
      case "fork":
        if (sessionEntries !== undefined && forkFile !== undefined) {
          const index = sessionEntries.findIndex((entry) => entry.id === record["entryId"]);
          if (index === -1)
            return { ...base, success: false, error: "Invalid entry ID for forking" };
          sessionEntries = sessionEntries.slice(0, index);
          sessionFile = forkFile;
        }
        return { ...base, data: { text: "Hello pi", cancelled: false } };
      case "clear_queue":
        return clearQueue === "unknown_command"
          ? { ...base, success: false, error: "Unknown command: clear_queue" }
          : { ...base, data: clearQueue };
      default:
        return base;
    }
  };

  const handleStdinChunk = (chunk: Uint8Array) =>
    Effect.gen(function* () {
      stdinBuffer += new TextDecoder().decode(chunk);
      while (true) {
        const newline = stdinBuffer.indexOf("\n");
        if (newline === -1) return;
        const line = stdinBuffer.slice(0, newline);
        stdinBuffer = stdinBuffer.slice(newline + 1);
        if (line.length === 0) continue;
        const record = decodeJsonLine(line) as PiRpcRecord;
        if (record["type"] === "prompt" && !extensionCommand(record["message"])) {
          promptThinkingLevels.push(thinkingLevel);
          promptModels.push(currentModel);
          promptServiceTiers.push(serviceTier);
        }
        allRequests.push(record);
        yield* Queue.offer(requests, record);
        if (record["type"] === "get_state" && deferState) {
          deferState = false;
          deferredStateRequest = record;
          continue;
        }
        if (record["type"] === deferredLifecycle) {
          deferredLifecycle = undefined;
          continue;
        }
        const response = respondTo(record);
        if (response !== null)
          yield* emit(override === undefined ? response : yield* override(record, response));
      }
    });

  let lastSpawn: ReturnType<FakePi["lastSpawn"]> = {
    args: [],
    env: {},
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (ChildProcess.isStandardCommand(command)) {
        lastSpawn = {
          args: command.args.map(String),
          env: command.options.env ?? {},
        };
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(FAKE_PID),
        exitCode: Effect.never,
        isRunning: Effect.succeed(true),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach(handleStdinChunk),
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

  const takeRequest = (type: string): Effect.Effect<PiRpcRecord> =>
    Effect.gen(function* () {
      while (true) {
        const record = yield* Queue.take(requests);
        if (record["type"] === type) return record;
      }
    });

  return {
    spawner,
    failNextThinking: () => {
      failThinking = true;
    },
    promptThinkingLevels,
    promptModels,
    changeNatively: (change) => {
      currentModel = change.model ?? currentModel;
      thinkingLevel = change.thinking ?? thinkingLevel;
    },
    promptServiceTiers,
    reloadExtensions: (newSessionFile) => {
      if (newSessionFile !== undefined) sessionFile = newSessionFile;
      serviceTier = null;
    },
    omitPromptDisposition: () => {
      promptDisposition = false;
    },
    emit,
    takeRequest,
    queueEntries: (data) => entriesQueue.push(data),
    setSessionEntries: (entries, file) => {
      sessionEntries = entries;
      forkFile = file;
    },
    queueMessages: (data) => messagesQueue.push(data),
    deferNextState: () => {
      deferState = true;
    },
    resolveDeferredState: (data) =>
      Effect.gen(function* () {
        const record = deferredStateRequest;
        assert.isDefined(record);
        deferredStateRequest = undefined;
        yield* emit({
          type: "response",
          id: record!["id"],
          command: "get_state",
          success: true,
          data,
        });
      }),
    failNextState: () => {
      failState = true;
    },
    deferNextLifecycle: (type) => {
      deferredLifecycle = type;
    },
    deferNextModelSelection: () => {
      deferredLifecycle = "set_model";
    },
    queueModels: (value) => {
      models = value;
    },
    vetoNextNewSession: () => {
      vetoNewSession = true;
    },
    allRequests: () => allRequests,
    setTodoSnapshot: (value) => {
      todoSnapshot = value;
    },
    setNativeSubagents: (value) => {
      nativeSubagents = value;
    },
    vetoNextSwitch: () => {
      vetoSwitch = true;
    },
    queueState: (data) => stateQueue.push(data),
    setStreaming: (streaming) => {
      isStreaming = streaming;
    },
    setCompacting: (compacting) => {
      isCompacting = compacting;
    },
    queueStats: (data) => statsQueue.push(data),
    setClearQueue: (result) => {
      clearQueue = result;
    },
    closeStdout: Queue.end(stdout),
    setPlanMode: (enabled) => {
      planModeEnabled = enabled;
    },
    setFastModeState: (state) => {
      if (state.enabled !== undefined) {
        fastModeEnabled = state.enabled;
        fastModeActive = state.enabled;
      }
      if (state.supported !== undefined) fastModeSupported = state.supported;
    },
    setFastModeRefusal: (message) => {
      fastModeRefusal = message;
    },
    setNativeStatus: (state) => {
      if (state.extendedContextEnabled !== undefined)
        extendedContextEnabled = state.extendedContextEnabled;
      if (state.advisorEnabled !== undefined) advisorEnabled = state.advisorEnabled;
      if (state.advisors !== undefined) advisors = state.advisors;
    },
    lastSpawn: () => lastSpawn,
  } satisfies FakePi;
});

const makeFakePi: Effect.Effect<FakePi> = makeFakePiWithResponses();

const makeAdapter = Effect.fnUntraced(function* (
  fake: FakePi,
  launchArgs = "",
  forkFake?: FakePi,
  continuationRequests?: PiAdapterV2Options["continuationRequests"],
  nativeRuntime?: PiAdapterV2Options["runtime"],
  piVersion?: PiAdapterV2Options["piVersion"],
) {
  const spawner =
    forkFake === undefined
      ? fake.spawner
      : ChildProcessSpawner.make((command) =>
          ChildProcess.isStandardCommand(command) && command.args.includes("--fork")
            ? forkFake.spawner.spawn(command)
            : fake.spawner.spawn(command),
        );
  if (continuationRequests !== undefined) {
    return yield* PiAdapterV2Driver.create({
      instanceId: PI_INSTANCE_ID,
      displayName: undefined,
      enabled: true,
      environment: [],
      config: { enabled: true, binaryPath: "pi", launchArgs, customModels: [] },
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
        ...continuationRequests,
        take: Effect.never,
      }),
    );
  }
  return yield* makePiAdapterV2({
    instanceId: PI_INSTANCE_ID,
    settings: { enabled: true, binaryPath: "pi", launchArgs, customModels: [] },
    environment: {},
    ...(nativeRuntime === undefined ? {} : { runtime: nativeRuntime }),
    ...(piVersion === undefined ? {} : { piVersion }),
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
});

const openRuntime = Effect.fnUntraced(function* (
  fake: FakePi,
  model = "default",
  threadId = THREAD_ID,
  providerSessionId = SESSION_ID,
  forkFake?: FakePi,
  continuationRequests?: PiAdapterV2Options["continuationRequests"],
  nativeRuntime?: PiAdapterV2Options["runtime"],
  backgroundCompaction: Effect.Effect<boolean> = Effect.succeed(false),
  piVersion?: PiAdapterV2Options["piVersion"],
) {
  const adapter = yield* makeAdapter(
    fake,
    "",
    forkFake,
    continuationRequests,
    nativeRuntime,
    piVersion,
  );
  const runtime = yield* adapter.openSession({
    backgroundCompaction,
    threadId,
    providerSessionId,
    modelSelection: modelSelection(model),
    runtimePolicy,
  });
  const emitted = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const observed: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
  yield* runtime.events.pipe(
    Stream.runForEach((event) => {
      observed.push(event);
      return Queue.offer(emitted, event);
    }),
    Effect.forkScoped,
  );
  const takeEvent = (predicate: (event: ProviderAdapter.ProviderAdapterV2Event) => boolean) =>
    Effect.gen(function* () {
      while (true) {
        const event = yield* Queue.take(emitted);
        if (predicate(event)) return event;
      }
    });
  return { runtime, takeEvent, observed };
});

const makeAppThread = Effect.fnUntraced(function* (model: string, threadId = THREAD_ID) {
  const now = yield* DateTime.now;
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: "project:fixture:pi" as OrchestrationV2AppThread["projectId"],
    title: "Pi test thread",
    providerInstanceId: PI_INSTANCE_ID,
    modelSelection: modelSelection(model),
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  } satisfies OrchestrationV2AppThread;
});

const startTurn = Effect.fnUntraced(function* (
  runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  providerThread: OrchestrationV2ProviderThread,
  model = "default",
  attachments: ReadonlyArray<ChatAttachment> = [],
  text = "Hello pi",
  selection?: ModelSelection,
  runOrdinal = 1,
  threadId = THREAD_ID,
  continuation = false,
  policy = runtimePolicy,
) {
  const appThread = yield* makeAppThread(model, threadId);
  const runId = RunId.make(`run:${threadId}:${runOrdinal}`);
  yield* runtime.startTurn({
    appThread,
    threadId,
    runId,
    runOrdinal,
    providerTurnOrdinal: runOrdinal,
    attemptId: RunAttemptId.make(`run-attempt:${runId}:1`),
    rootNodeId: NodeId.make(`node:${runId}:root`),
    providerThread,
    message: {
      messageId: `message:${threadId}:${runOrdinal}` as never,
      text,
      attachments,
      createdBy: continuation ? "agent" : "user",
      creationSource: continuation ? "provider" : "web",
    },
    modelSelection: selection ?? modelSelection(model),
    runtimePolicy: policy,
  });
});

describe("PiAdapterV2", () => {
  it.effect("records usage across all assistant messages in a Pi turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      for (const usage of [
        { input: 10, cacheRead: 0, cacheWrite: 41825, output: 130 },
        { input: 8, cacheRead: 41825, cacheWrite: 173, output: 46 },
      ]) {
        yield* fake.emit({
          type: "message_end",
          message: { role: "assistant", content: [], usage },
        });
      }
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert(completed.type === "provider_turn.updated");
      assert.deepInclude(completed.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 83841,
        cachedInputTokens: 41825,
        cacheCreationTokens: 41998,
        outputTokens: 176,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { name: "Pi", runtime: undefined },
    { name: "Oh My Pi", runtime: ompRuntime },
  ])("accumulates per-turn assistant cost and model ids for $name", ({ runtime: nativeRuntime }) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        nativeRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      const second = {
        id: "assistant-2",
        role: "assistant",
        content: [],
        provider: "openrouter",
        model: "openrouter/openai/gpt-4o",
        upstreamModel: " openrouter/openai/gpt-4o-2024-11-20 ",
        usage: {
          input: 5,
          cacheRead: 6,
          cacheWrite: 7,
          output: 8,
          cost: { total: 0.034 },
        },
      };
      yield* fake.emit({
        type: "message_end",
        message: {
          id: "assistant-1",
          role: "assistant",
          content: [],
          provider: " anthropic ",
          model: " claude-sonnet-4 ",
          responseModel: " claude-sonnet-4-20250514 ",
          usage: {
            input: 10,
            cacheRead: 20,
            cacheWrite: 30,
            output: 40,
            cost: { total: 0.012 },
          },
        },
      });
      yield* fake.emit({ type: "message_end", message: second });
      yield* fake.emit({ type: "message_end", message: second });
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "toolResult",
          usage: { input: 100, output: 100, cost: { total: 5 } },
        },
      });
      yield* fake.emit({
        type: "message_end",
        message: { role: "user", usage: { input: 100, output: 100, cost: { total: 5 } } },
      });
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "custom",
          customType: "local",
          content: "ready",
          usage: { input: 100, output: 100, cost: { total: 5 } },
        },
      });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert(completed.type === "provider_turn.updated");
      assert.deepInclude(completed.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 78,
        cachedInputTokens: 26,
        cacheCreationTokens: 37,
        outputTokens: 48,
        models: ["anthropic/claude-sonnet-4-20250514", "openrouter/openai/gpt-4o-2024-11-20"],
        hasSubagents: false,
      });
      assert.closeTo(completed.providerTurn.turnTokenUsage?.costUsd ?? NaN, 0.046, 1e-12);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { name: "missing", cost: undefined },
    { name: "zero", cost: { total: 0 } },
  ])("omits turn cost when an assistant message reports a $name cost", ({ cost }) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      for (const [index, messageCost] of [{ total: 0.02 }, cost].entries()) {
        yield* fake.emit({
          type: "message_end",
          message: {
            id: `assistant-${index}`,
            role: "assistant",
            content: [],
            provider: "anthropic",
            model: "claude-sonnet-4",
            usage: {
              input: 10,
              cacheRead: 2,
              cacheWrite: 1,
              output: 5,
              ...(messageCost === undefined ? {} : { cost: messageCost }),
            },
          },
        });
      }
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert(completed.type === "provider_turn.updated");
      const usage = completed.providerTurn.turnTokenUsage;
      assert.isDefined(usage);
      assert.equal(usage.usageStatus, "complete");
      assert.equal(usage.inputTokens, 26);
      assert.equal(usage.outputTokens, 10);
      assert.isUndefined(usage.costUsd);
      assert.deepEqual(usage.models, ["anthropic/claude-sonnet-4"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("counts two assistant messages with the same timestamp and different usage", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      for (const [index, usage] of [
        { input: 3, output: 4, cost: { total: 0.01 } },
        { input: 5, output: 6, cost: { total: 0.02 } },
      ].entries()) {
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: `part ${index}` }],
            provider: "anthropic",
            model: "claude-sonnet-4",
            timestamp: 0,
            usage,
          },
        });
      }
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert(completed.type === "provider_turn.updated");
      assert.deepInclude(completed.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 8,
        outputTokens: 10,
        models: ["anthropic/claude-sonnet-4"],
        hasSubagents: false,
      });
      assert.closeTo(completed.providerTurn.turnTokenUsage?.costUsd ?? NaN, 0.03, 1e-12);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("streams partial turn usage from completed messages and the current snapshot", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.queueState({
        sessionFile: FAKE_SESSION_FILE,
        model: { provider: "anthropic", id: "large", contextWindow: 1_000_000 },
      });
      fake.queueStats({ contextUsage: { tokens: 40, contextWindow: 1_000_000 } });
      const { runtime, takeEvent, observed } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({
        type: "message_start",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4",
          responseModel: "claude-sonnet-4-20250514",
        },
      });
      const firstUpdate = {
        type: "message_update",
        usage: {
          input: 10,
          cacheRead: 5,
          cacheWrite: 2,
          output: 4,
          totalTokens: 21,
          cost: { total: 0.01 },
        },
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "A" },
      };
      yield* fake.emit(firstUpdate);
      const liveFirst = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" &&
          event.providerTurn.status === "running" &&
          event.providerTurn.tokenUsage?.usedTokens === 21,
      );
      assert(liveFirst.type === "provider_turn.updated");
      assert.equal(liveFirst.providerTurn.tokenUsage?.maxTokens, 1_000_000);
      assert.deepInclude(liveFirst.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "partial",
        inputTokens: 17,
        cachedInputTokens: 5,
        cacheCreationTokens: 2,
        outputTokens: 4,
        models: ["anthropic/claude-sonnet-4-20250514"],
        hasSubagents: false,
      });
      assert.closeTo(liveFirst.providerTurn.turnTokenUsage?.costUsd ?? NaN, 0.01, 1e-12);
      yield* fake.emit(firstUpdate);
      yield* fake.emit({
        type: "message_end",
        message: {
          id: "assistant-1",
          role: "assistant",
          content: [{ type: "text", text: "A" }],
          usage: firstUpdate.usage,
        },
      });
      yield* fake.emit({
        type: "message_start",
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-5",
          upstreamModel: "gpt-5-2026-01-01",
        },
      });
      yield* fake.emit({
        type: "message_update",
        usage: {
          input: 6,
          cacheRead: 8,
          cacheWrite: 1,
          output: 25,
          totalTokens: 40,
          cost: { total: 0.02 },
        },
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "B" },
      });
      const liveSecond = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" &&
          event.providerTurn.status === "running" &&
          event.providerTurn.tokenUsage?.usedTokens === 40,
      );
      assert(liveSecond.type === "provider_turn.updated");
      assert.deepInclude(liveSecond.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "partial",
        inputTokens: 32,
        cachedInputTokens: 13,
        cacheCreationTokens: 3,
        outputTokens: 29,
        models: ["anthropic/claude-sonnet-4-20250514", "openai/gpt-5-2026-01-01"],
        hasSubagents: false,
      });
      assert.closeTo(liveSecond.providerTurn.turnTokenUsage?.costUsd ?? NaN, 0.03, 1e-12);
      yield* fake.emit({
        type: "message_end",
        message: {
          id: "assistant-2",
          role: "assistant",
          content: [{ type: "text", text: "B" }],
          usage: {
            input: 6,
            cacheRead: 8,
            cacheWrite: 1,
            output: 25,
            totalTokens: 40,
            cost: { total: 0.02 },
          },
        },
      });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert(completed.type === "provider_turn.updated");
      assert.equal(completed.providerTurn.tokenUsage?.usedTokens, 40);
      assert.equal(completed.providerTurn.tokenUsage?.maxTokens, 1_000_000);
      assert.deepInclude(completed.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 32,
        cachedInputTokens: 13,
        cacheCreationTokens: 3,
        outputTokens: 29,
        models: ["anthropic/claude-sonnet-4-20250514", "openai/gpt-5-2026-01-01"],
        hasSubagents: false,
      });
      assert.closeTo(completed.providerTurn.turnTokenUsage?.costUsd ?? NaN, 0.03, 1e-12);
      assert.equal(
        observed.filter(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.tokenUsage?.usedTokens === 21,
        ).length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "reports context usage after each finished message while the turn is still running",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        fake.queueState({
          sessionFile: FAKE_SESSION_FILE,
          model: { provider: "openai", id: "large", contextWindow: 400_000 },
        });
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread, "default", [], "Hello pi");
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* fake.emit({
          type: "message_update",
          usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, totalTokens: 0 },
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
        });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "toolUse",
            usage: { input: 1_800, cacheRead: 0, cacheWrite: 0, output: 8, totalTokens: 1_808 },
          },
        });
        const first = yield* takeEvent(
          (event) =>
            event.type === "provider_turn.updated" &&
            (event.providerTurn.tokenUsage !== undefined ||
              event.providerTurn.status === "completed"),
        );
        assert(first.type === "provider_turn.updated");
        assert.equal(first.providerTurn.status, "running");
        assert.deepInclude(first.providerTurn.tokenUsage, {
          usedTokens: 1_808,
          maxTokens: 400_000,
        });
        yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
        yield* fake.emit({ type: "agent_settled" });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "publishes a streamed block's running node once and each message before its turn item",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent, observed } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread, "default", [], "Hello pi");
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        const update = (type: string, contentIndex: number, extra: Record<string, string>) => ({
          type: "message_update",
          assistantMessageEvent: { type, contentIndex, ...extra },
        });
        const flushAfter = Effect.fn("PiTest.flushAfter")(function* (
          key: string,
          record: Record<string, unknown>,
        ) {
          yield* fake.emit(record);
          yield* fake.emit({
            type: "extension_ui_request",
            method: "setStatus",
            statusKey: key,
            statusText: key,
          });
          yield* takeEvent(
            (event) =>
              event.type === "provider_session.updated" &&
              (event.providerSession.extensionStatuses ?? []).some((s) => s.key === key),
          );
          yield* TestClock.adjust(Duration.millis(60));
        });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* flushAfter("a", update("thinking_delta", 0, { delta: "Let me " }));
        yield* flushAfter("b", update("thinking_delta", 0, { delta: "think" }));
        yield* fake.emit(update("thinking_end", 0, { thinking: "Let me think" }));
        yield* flushAfter("c", update("text_delta", 1, { delta: "Hel" }));
        yield* flushAfter("d", update("text_delta", 1, { delta: "lo" }));
        yield* fake.emit(update("text_end", 1, { content: "Hello" }));
        yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");

        assert.deepEqual(
          observed.flatMap((event) => {
            if (event.type === "message.updated") return [`message: ${event.message.text}`];
            if (event.type === "node.updated") {
              return event.node.kind === "reasoning" || event.node.kind === "assistant_message"
                ? [`${event.node.kind} node ${event.node.status}`]
                : [];
            }
            return event.type === "turn_item.updated" &&
              (event.turnItem.type === "reasoning" || event.turnItem.type === "assistant_message")
              ? [`${event.turnItem.type} item: ${event.turnItem.text}`]
              : [];
          }),
          [
            "reasoning node running",
            "reasoning item: Let me ",
            "reasoning item: Let me think",
            "reasoning node completed",
            "reasoning item: Let me think",
            "assistant_message node running",
            "message: Hel",
            "assistant_message item: Hel",
            "message: Hello",
            "assistant_message item: Hello",
            "assistant_message node completed",
            "message: Hello",
            "assistant_message item: Hello",
          ],
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("fails a subagent whose launch the provider refuses", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const providerError =
        '403 {"type":"error","error":{"type":"permission_error","message":"Key limit exceeded (total limit)."}}';
      const call = {
        toolCallId: "tool_subagent_refused",
        toolName: "subagent",
        args: { agent: "main-reviewer", async: false, task: "Reply with the word ready." },
      };
      const member = {
        index: 0,
        agent: "main-reviewer",
        task: "Reply with the word ready.",
        model: "openrouter/anthropic/claude-opus-5.5:high",
      };
      yield* fake.emit({
        type: "tool_execution_update",
        ...call,
        partialResult: {
          content: [{ type: "text", text: "(running...)" }],
          details: { mode: "single", context: "fresh", results: [{ ...member, exitCode: 0 }] },
        },
      });
      const running = yield* takeEvent(
        (event) => event.type === "subagent.updated" && event.subagent.status === "running",
      );
      yield* fake.emit({
        type: "tool_execution_update",
        ...call,
        partialResult: {
          content: [{ type: "text", text: providerError }],
          details: {
            mode: "single",
            context: "fresh",
            results: [{ ...member, exitCode: 1, error: providerError }],
          },
        },
      });
      const toolError = `Run fan-out: 1/64 used, 63 remaining\n${providerError}`;
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        isError: true,
        durationMs: 871,
        result: { content: [{ type: "text", text: toolError }], details: {} },
      });
      const failed = yield* takeEvent(
        (event) => event.type === "subagent.updated" && event.subagent.status !== "running",
      );
      assert.isTrue(
        running.type === "subagent.updated" &&
          failed.type === "subagent.updated" &&
          failed.subagent.id === running.subagent.id &&
          failed.subagent.title === "main-reviewer" &&
          failed.subagent.status === "failed" &&
          failed.subagent.result === toolError &&
          failed.subagent.completedAt !== null,
      );
      const failedItem = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "subagent" &&
          event.turnItem.status !== "running",
      );
      assert.isTrue(
        failedItem.type === "turn_item.updated" &&
          failedItem.turnItem.type === "subagent" &&
          failedItem.turnItem.status === "failed" &&
          failedItem.turnItem.result === toolError,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects unsupported Plan mode before opening a session or starting a turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const adapter = yield* makeAdapter(fake);
      const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...runtimePolicy,
        interactionMode: "plan",
      });
      const error = yield* adapter
        .openSession({
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy: planPolicy,
        })
        .pipe(Effect.flip);
      assert.match(error.message, /does not support dedicated Plan mode/);
      assert.isEmpty(fake.allRequests());

      const { runtime } = yield* openRuntime(fake);
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const turnError = yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Plan request",
        undefined,
        1,
        THREAD_ID,
        false,
        planPolicy,
      ).pipe(Effect.flip);
      assert.include(turnError.cause, { detail: "Pi does not support dedicated Plan mode" });
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "prompt"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects Plan mode for OMO and unsupported OMP runtimes", () =>
    Effect.gen(function* () {
      const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...runtimePolicy,
        interactionMode: "plan",
      });
      const omoFake = yield* makeFakePi;
      const omoAdapter = yield* makeAdapter(omoFake, "", undefined, undefined, {
        driver: ProviderDriverKind.make("omo"),
        label: "OMO",
        connect: makePiRpcConnection,
        materializeExtension: materializePiT3McpExtension,
        buildLaunch: buildPiRpcLaunch,
        applyRuntimePolicy: applyOmoRuntimePolicy,
      });
      const omoError = yield* omoAdapter
        .openSession({
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy: planPolicy,
        })
        .pipe(Effect.flip);
      assert.match(omoError.message, /does not support dedicated Plan mode/);
      assert.isEmpty(omoFake.allRequests());

      const ompFake = yield* makeFakePi;
      const ompAdapter = yield* makeAdapter(ompFake, "", undefined, undefined, {
        ...ompRuntime,
        plan: { ...ompPlanRuntime, supported: () => Effect.succeed(false) },
      });
      const ompError = yield* ompAdapter
        .openSession({
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy: planPolicy,
        })
        .pipe(Effect.flip);
      assert.match(ompError.message, /does not support dedicated Plan mode/);
      assert.isFalse(ompFake.allRequests().some((request) => request["type"] === "prompt"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("toggles OMP plan mode, emits draft plans, and completes approved plans", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped();
      const sessionFile = path.join(dir, "session.jsonl");
      yield* fs.writeFileString(sessionFile, "{}\n");
      fake.reloadExtensions(sessionFile);
      const planDir = path.join(dir, "session", "local");
      yield* fs.makeDirectory(planDir, { recursive: true });
      const planFile = path.join(planDir, "PLAN.md");
      yield* fs.writeFileString(planFile, "# Ship it\n\nDo the thing");
      const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...runtimePolicy,
        interactionMode: "plan",
      });
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy: planPolicy,
      });
      const planOnRequests = () =>
        fake.allRequests().filter((request) => request["message"] === "/plan on").length;
      assert.equal(planOnRequests(), 1);
      const takePromptMessage = (message: string) =>
        Effect.gen(function* () {
          while (true) {
            const request = yield* fake.takeRequest("prompt");
            if (request["message"] === message) return request;
          }
        });
      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Plan it",
        undefined,
        1,
        THREAD_ID,
        false,
        planPolicy,
      );
      yield* takePromptMessage("Plan it");
      assert.equal(planOnRequests(), 1);
      yield* fake.emit({
        type: "extension_ui_request",
        id: "plan-1",
        method: "select",
        approval: true,
        title: 'Approve plan "Ship it" and start implementation?\n\n# Ship it',
        options: ["Approve and execute", "Refine plan"],
        planFilePath: planFile,
      });
      const plan = yield* takeEvent(
        (event) => event.type === "plan.updated" && event.plan.kind === "proposed_plan",
      );
      assert.isTrue(plan.type === "plan.updated" && plan.plan.kind === "proposed_plan");
      if (plan.type !== "plan.updated" || plan.plan.kind !== "proposed_plan") return;
      assert.equal(plan.plan.status, "draft");
      assert.equal(plan.plan.markdown, "# Ship it\n\nDo the thing");
      const planItem = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "proposed_plan" &&
          event.turnItem.planId === plan.plan.id,
      );
      assert.isTrue(
        planItem.type === "turn_item.updated" && planItem.turnItem.type === "proposed_plan",
      );
      const pending = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
      );
      if (pending.type !== "runtime_request.updated") return;
      const approvalQuestion = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
      );
      assert.isTrue(
        approvalQuestion.type === "turn_item.updated" &&
          approvalQuestion.turnItem.type === "user_input_request",
      );
      if (
        approvalQuestion.type !== "turn_item.updated" ||
        approvalQuestion.turnItem.type !== "user_input_request"
      )
        return;
      assert.equal(approvalQuestion.turnItem.questions[0]?.kind, "plan_approval");
      assert.deepEqual(
        approvalQuestion.turnItem.questions[0]?.options.map((option) => [
          option.label,
          option.value,
        ]),
        [
          ["Approve and execute", "plan-approval-approve"],
          ["Refine plan", "Refine plan"],
        ],
      );
      yield* runtime.respondToRuntimeRequest({
        requestId: pending.runtimeRequest.id,
        answers: { "plan-1": "plan-approval-approve" },
      });
      const uiResponse = yield* fake.takeRequest("extension_ui_response");
      assert.equal(uiResponse["value"], "Approve and execute");
      const completed = yield* takeEvent(
        (event) =>
          event.type === "plan.updated" &&
          event.plan.kind === "proposed_plan" &&
          event.plan.status === "completed",
      );
      assert.isTrue(completed.type === "plan.updated");
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      fake.setPlanMode(false);
      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "After approval",
        undefined,
        2,
        THREAD_ID,
        false,
        planPolicy,
      );
      yield* takePromptMessage("After approval");
      assert.equal(planOnRequests(), 2);
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Back to build",
        undefined,
        3,
        THREAD_ID,
        false,
        runtimePolicy,
      );
      yield* takePromptMessage("Back to build");
      const planOffRequests = () =>
        fake.allRequests().filter((request) => request["message"] === "/plan off").length;
      assert.equal(planOffRequests(), 1);
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Plan again",
        undefined,
        4,
        THREAD_ID,
        false,
        planPolicy,
      );
      yield* takePromptMessage("Plan again");
      assert.equal(planOnRequests(), 3);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("fails a Plan turn when OMP is busy with plan mode off", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.setStreaming(true);
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...runtimePolicy,
        interactionMode: "plan",
      });
      const turnError = yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Plan while busy",
        undefined,
        1,
        THREAD_ID,
        false,
        planPolicy,
      ).pipe(Effect.flip);
      assert.include(turnError.cause, {
        detail:
          "Oh My Pi is busy, so Cox could not verify or switch its plan mode. Wait for the current work to finish and try again.",
      });
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "prompt"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "falls back for escaped plans, refines, supersedes, and ignores cancelled responses",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          undefined,
          ompRuntime,
        );
        const thread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, thread, "default", [], "Plan it");
        yield* fake.takeRequest("prompt");
        yield* fake.emit({
          type: "extension_ui_request",
          id: "plan-a",
          method: "select",
          approval: true,
          title: 'Approve plan "First" and start implementation?\n\n# First preview',
          options: ["Approve and execute", "Refine plan"],
          planFilePath: "/outside/PLAN.md",
        });
        const first = yield* takeEvent(
          (event) => event.type === "plan.updated" && event.plan.kind === "proposed_plan",
        );
        assert.isTrue(first.type === "plan.updated" && first.plan.kind === "proposed_plan");
        if (first.type !== "plan.updated" || first.plan.kind !== "proposed_plan") return;
        assert.equal(first.plan.markdown, "# First preview");
        assert.equal(first.plan.status, "draft");
        const firstPending = yield* takeEvent(
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
        );
        if (firstPending.type !== "runtime_request.updated") return;
        yield* runtime.respondToRuntimeRequest({
          requestId: firstPending.runtimeRequest.id,
          answers: { "plan-a": "Refine plan" },
        });
        const firstResponse = yield* fake.takeRequest("extension_ui_response");
        assert.equal(firstResponse["value"], "Refine plan");

        yield* fake.emit({
          type: "extension_ui_request",
          id: "plan-b",
          method: "select",
          approval: true,
          title: 'Approve plan "Second" and start implementation?\n\n# Second preview',
          options: ["Approve and execute", "Refine plan"],
          planFilePath: "/outside/PLAN.md",
        });
        const superseded = yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "proposed_plan" &&
            event.plan.status === "superseded",
        );
        assert.isTrue(
          superseded.type === "plan.updated" && superseded.plan.kind === "proposed_plan",
        );
        if (superseded.type !== "plan.updated" || superseded.plan.kind !== "proposed_plan") return;
        assert.equal(superseded.plan.id, first.plan.id);
        const second = yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "proposed_plan" &&
            event.plan.status === "draft",
        );
        assert.isTrue(second.type === "plan.updated" && second.plan.kind === "proposed_plan");
        if (second.type !== "plan.updated" || second.plan.kind !== "proposed_plan") return;
        assert.equal(second.plan.markdown, "# Second preview");
        const secondPending = yield* takeEvent(
          (event) =>
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.status === "pending" &&
            event.runtimeRequest.nativeRequestRef?.nativeId === "plan-b",
        );
        if (secondPending.type !== "runtime_request.updated") return;
        const responseCount = () =>
          fake.allRequests().filter((request) => request["type"] === "extension_ui_response")
            .length;
        const before = responseCount();
        yield* fake.emit({
          type: "extension_ui_request",
          method: "cancel",
          targetId: "plan-b",
        });
        yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "proposed_plan" &&
            event.plan.status === "superseded" &&
            event.plan.id === second.plan.id,
        );
        const cancelled = yield* takeEvent(
          (event) =>
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.id === secondPending.runtimeRequest.id &&
            event.runtimeRequest.status === "cancelled",
        );
        assert.isTrue(cancelled.type === "runtime_request.updated");
        yield* runtime.respondToRuntimeRequest({
          requestId: secondPending.runtimeRequest.id,
          answers: { "plan-b": "Refine plan" },
        });
        assert.equal(responseCount(), before);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("forwards custom plan refine text as a follow-up after Refine plan", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, thread, "default", [], "Plan it");
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "plan-custom",
        method: "select",
        approval: true,
        title: 'Approve plan "Custom" and start implementation?\n\n# Custom',
        options: ["Approve and execute", "Refine plan"],
        planFilePath: "/outside/PLAN.md",
      });
      const pending = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" &&
          event.runtimeRequest.status === "pending" &&
          event.runtimeRequest.nativeRequestRef?.nativeId === "plan-custom",
      );
      if (pending.type !== "runtime_request.updated") return;
      yield* runtime.respondToRuntimeRequest({
        requestId: pending.runtimeRequest.id,
        answers: { "plan-custom": "Make it shorter" },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.equal(response["value"], "Refine plan");
      const followUp = yield* fake.takeRequest("follow_up");
      assert.equal(followUp["message"], "Make it shorter");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("surfaces OMP native session status and clears it when all off", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const planPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        ...runtimePolicy,
        interactionMode: "plan",
      });
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy: planPolicy,
      });
      assert.deepEqual(
        runtime.providerSession.extensionStatuses?.map((status) => [status.key, status.text]),
        [["omp-native:plan", "Plan mode"]],
      );
      const fastSelection: ModelSelection = {
        ...modelSelection("default"),
        options: [{ id: "fastMode", value: true }],
      };
      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Status turn",
        fastSelection,
        1,
        THREAD_ID,
        false,
        planPolicy,
      );
      assert.deepEqual(
        runtime.providerSession.extensionStatuses?.map((status) => [status.key, status.text]),
        [
          ["omp-native:plan", "Plan mode"],
          ["omp-native:fast", "Fast active"],
        ],
      );
      fake.setNativeStatus({
        extendedContextEnabled: true,
        advisorEnabled: true,
        advisors: [
          { name: "reviewer", status: "error", model: { provider: "openai", id: "gpt-5" } },
        ],
      });
      yield* fake.emit({ type: "agent_settled" });
      const enriched = yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" &&
          (event.providerSession.extensionStatuses?.length ?? 0) >= 4,
      );
      assert.isTrue(enriched.type === "provider_session.updated");
      assert.deepEqual(
        runtime.providerSession.extensionStatuses?.map((status) => [status.key, status.text]),
        [
          ["omp-native:plan", "Plan mode"],
          ["omp-native:fast", "Fast active"],
          ["omp-native:long-context", "Long context"],
          ["omp-native:advisor:openai%2Fgpt-5:error", "Advisor: openai/gpt-5 (error)"],
        ],
      );
      yield* takeEvent((event) => event.type === "turn.terminal");
      fake.setPlanMode(false);
      fake.setFastModeState({ enabled: false });
      fake.setNativeStatus({
        extendedContextEnabled: false,
        advisorEnabled: false,
        advisors: [],
      });
      yield* fake.emit({ type: "agent_settled" });
      const cleared = yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" &&
          (event.providerSession.extensionStatuses?.length ?? 0) === 0,
      );
      assert.isTrue(cleared.type === "provider_session.updated");
      assert.deepEqual(runtime.providerSession.extensionStatuses, []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("applies OMP Fast mode once per turn and keeps refusals non-fatal", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const noticed = yield* Deferred.make<void>();
      const runtimeWithPromptGate: NonNullable<PiAdapterV2Options["runtime"]> = {
        ...ompRuntime,
        connect: (options) =>
          Effect.gen(function* () {
            const connection = yield* makePiRpcConnection(options);
            return {
              ...connection,
              send: (record) =>
                record.type === "prompt" && record.message === "Refused fast"
                  ? Deferred.await(noticed).pipe(Effect.andThen(connection.send(record)))
                  : connection.send(record),
            };
          }),
      };
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        runtimeWithPromptGate,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const fastSelection: ModelSelection = {
        ...modelSelection("default"),
        options: [{ id: "fastMode", value: true }],
      };
      const fastRequests = () =>
        fake.allRequests().filter((request) => request["type"] === "set_fast_mode");
      const takePromptMessage = (message: string) =>
        Effect.gen(function* () {
          while (true) {
            const request = yield* fake.takeRequest("prompt");
            if (request["message"] === message) return request;
          }
        });
      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Fast turn",
        fastSelection,
        1,
        THREAD_ID,
        false,
        runtimePolicy,
      );
      yield* takePromptMessage("Fast turn");
      assert.lengthOf(fastRequests(), 1);
      assert.equal(fastRequests()[0]?.enabled, true);
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Already fast",
        fastSelection,
        2,
        THREAD_ID,
        false,
        runtimePolicy,
      );
      yield* takePromptMessage("Already fast");
      assert.lengthOf(fastRequests(), 1);
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      fake.setFastModeState({ enabled: false, supported: true });
      fake.setFastModeRefusal("Fast mode is unavailable for the current model.");
      const refusedTurn = yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Refused fast",
        fastSelection,
        3,
        THREAD_ID,
        false,
        runtimePolicy,
      ).pipe(Effect.forkScoped);
      const notice = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "system_notice" &&
          event.turnItem.message.includes("Fast mode"),
      );
      assert.isTrue(
        notice.type === "turn_item.updated" &&
          notice.turnItem.type === "system_notice" &&
          notice.turnItem.level === "warning",
      );
      assert.isFalse(
        fake
          .allRequests()
          .some((request) => request["type"] === "prompt" && request["message"] === "Refused fast"),
      );
      yield* Deferred.succeed(noticed, undefined);
      yield* Fiber.join(refusedTurn);
      yield* takePromptMessage("Refused fast");
      assert.lengthOf(fastRequests(), 2);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("fails an explicit Fast mode OFF before sending the prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.setFastModeState({ enabled: true, supported: true });
      fake.setFastModeRefusal("Fast mode cannot be disabled.");
      const fastOffSelection: ModelSelection = {
        ...modelSelection("default"),
        options: [{ id: "fastMode", value: false }],
      };
      const turnError = yield* startTurn(
        runtime,
        thread,
        "default",
        [],
        "Fast off",
        fastOffSelection,
        1,
        THREAD_ID,
        false,
        runtimePolicy,
      ).pipe(Effect.flip);
      assert.include(turnError.cause, { detail: "Fast mode cannot be disabled." });
      assert.isFalse(
        fake
          .allRequests()
          .some((request) => request["type"] === "prompt" && request["message"] === "Fast off"),
      );
      assert.lengthOf(
        fake.allRequests().filter((request) => request["type"] === "set_fast_mode"),
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("links approval requests only to projected tool calls", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, thread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "tool-parent",
        toolName: "bash",
        args: { command: "ls" },
      });
      const toolItem = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "command_execution" &&
          event.turnItem.nativeItemRef?.nativeId === "tool-parent",
      );
      assert.isTrue(toolItem.type === "turn_item.updated");
      if (toolItem.type !== "turn_item.updated") return;
      yield* fake.emit({
        type: "extension_ui_request",
        id: "approval-linked",
        method: "confirm",
        title: "Allow bash?",
        approval: true,
        toolCallId: "tool-parent",
      });
      const linked = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "approval_request" &&
          event.turnItem.requestId !== undefined &&
          event.turnItem.nativeItemRef?.nativeId === "approval-linked",
      );
      assert.isTrue(linked.type === "turn_item.updated");
      if (linked.type !== "turn_item.updated") return;
      assert.equal(linked.turnItem.parentItemId, toolItem.turnItem.id);

      yield* fake.emit({
        type: "extension_ui_request",
        id: "approval-nested",
        method: "confirm",
        title: "Allow bash?",
        approval: true,
        toolCallId: "tool-not-projected",
        parentToolCallId: "tool-parent",
      });
      const nested = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "approval_request" &&
          event.turnItem.nativeItemRef?.nativeId === "approval-nested",
      );
      assert.isTrue(nested.type === "turn_item.updated");
      if (nested.type !== "turn_item.updated") return;
      assert.equal(nested.turnItem.parentItemId, toolItem.turnItem.id);

      yield* fake.emit({
        type: "extension_ui_request",
        id: "approval-unlinked",
        method: "confirm",
        title: "Allow bash?",
        approval: true,
        toolCallId: "tool-not-started",
      });
      const unlinked = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "approval_request" &&
          event.turnItem.nativeItemRef?.nativeId === "approval-unlinked",
      );
      assert.isTrue(unlinked.type === "turn_item.updated");
      if (unlinked.type !== "turn_item.updated") return;
      assert.isNull(unlinked.turnItem.parentItemId);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not cache synthetic session approvals for OMP", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      for (const id of ["omp-approval-1", "omp-approval-2"]) {
        yield* fake.emit({
          type: "extension_ui_request",
          id,
          method: "confirm",
          title: "Allow bash?",
          approval: true,
        });
        const pending = yield* takeEvent(
          (event) =>
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.status === "pending" &&
            event.runtimeRequest.nativeRequestRef?.nativeId === id,
        );
        if (pending.type !== "runtime_request.updated") return;
        yield* runtime.respondToRuntimeRequest({
          requestId: pending.runtimeRequest.id,
          decision: "acceptForSession",
        });
        const response = yield* fake.takeRequest("extension_ui_response");
        assert.equal(response["id"], id);
        assert.equal(response["confirmed"], true);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "replaces keyed extension statuses while idle without producing conversation items",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const updates = [
          { statusKey: "watch", statusText: "\u001b[32mWatching 3 files\u001b[0m\u0007" },
          { statusKey: "lint", statusText: "Lint clean" },
          { statusKey: "watch", statusText: "Watching 4 files" },
          { statusKey: "watch", statusText: "Watching 4 files" },
          { statusKey: "watch", statusText: "\u001b[32mWatching 4 files\u001b[0m" },
          { statusKey: "lint", statusText: "" },
          { statusKey: "missing" },
          { statusKey: "watch" },
          { statusKey: "watch", statusText: "Watching 4 files" },
        ];
        for (const update of updates) {
          yield* fake.emit({ type: "extension_ui_request", method: "setStatus", ...update });
        }
        // The following dialog is an observable milestone after the preceding native notifications.
        yield* fake.emit({
          type: "extension_ui_request",
          id: "status-barrier",
          method: "input",
          title: "Continue?",
        });
        const observed: ProviderAdapter.ProviderAdapterV2Event[] = [];
        yield* takeEvent((event) => {
          observed.push(event);
          return event.type === "runtime_request.updated";
        });
        assert.deepInclude(runtime.providerSession, {
          extensionStatuses: [{ key: "watch", text: "Watching 4 files" }],
        });
        const snapshots = observed.filter((event) => event.type === "provider_session.updated");
        assert.lengthOf(snapshots, 6);
        assert.deepInclude(snapshots[0]?.providerSession, {
          extensionStatuses: [{ key: "watch", text: "Watching 3 files" }],
        });
        assert.deepInclude(snapshots[2]?.providerSession, {
          extensionStatuses: [
            { key: "watch", text: "Watching 4 files" },
            { key: "lint", text: "Lint clean" },
          ],
        });
        assert.isFalse(observed.some((event) => event.type === "message.updated"));
        assert.isFalse(
          observed.some(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type !== "user_input_request",
          ),
        );
        assert.isFalse(
          fake.allRequests().some((request) => request["type"] === "extension_ui_response"),
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("bounds native extension statuses and lets cleared keys free capacity", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake, "cox/selected");
      fake.queueState({
        model: { provider: "cox", id: "selected" },
        coxBaselineModel: { provider: "cox", id: "original" },
        coxBaselineThinking: "low",
        thinkingLevel: "high",
      });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("cox/selected"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default");
      assert.isTrue(
        fake
          .allRequests()
          .some(
            (request) =>
              request.type === "set_model" &&
              request.provider === "cox" &&
              request.modelId === "original",
          ),
      );
      assert.isTrue(
        fake
          .allRequests()
          .some((request) => request.type === "set_thinking_level" && request.level === "low"),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("prepares the selected model before restoring a native session", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      let launchedModel: string | undefined;
      let freshPreparations = 0;
      const native: NonNullable<PiAdapterV2Options["runtime"]> = {
        driver: PI_PROVIDER,
        label: "Pi",
        connect: makePiRpcConnection,
        materializeExtension: materializePiT3McpExtension,
        buildLaunch: (input) => {
          launchedModel = input.modelSelection?.model;
          return buildPiRpcLaunch(input);
        },
        prepareFreshThread: () =>
          Effect.sync(() => {
            freshPreparations++;
            return true;
          }),
        prepareThread: (connection, input) =>
          connection
            .request({
              type: "extension_request",
              name: "fixture.prepare",
              data: { model: input.modelSelection.model },
            })
            .pipe(Effect.asVoid),
      };
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        native,
      );
      assert.equal(launchedModel, "default");
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* runtime.resumeThread({
        providerThread,
        modelSelection: modelSelection("cox/selected"),
      });
      assert.equal(freshPreparations, 1, "Resuming must not prepare a fresh model profile");
      const requests = fake.allRequests();
      const prepared = requests.findIndex((request) => request.name === "fixture.prepare");
      const switched = requests.findIndex((request) => request.type === "switch_session");
      assert.isAtLeast(prepared, 0);
      assert.isAbove(switched, prepared);
      assert.deepEqual(requests[prepared]?.data, { model: "cox/selected" });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps the provider error when a stranded native process is retired", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "assistant",
          stopReason: "error",
          errorMessage: "Offline model_not_found",
          content: [],
        },
      });
      yield* fake.closeStdout;
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "failed");
      assert.include(JSON.stringify(terminal), "Offline model_not_found");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect.each(["done", "failed"] as const)(
    "settles restored OMO memory work as %s while retaining the original stream failure",
    (outcome) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        const lifecycle = new OmoLifecycle();
        const send = (event: PiRpcRecord) =>
          Effect.forEach(lifecycle.observe(event), (item) => fake.emit(item));
        yield* send({ type: "agent_start", runId: "restored-run" });
        const errorMessage = "The model service stream was interrupted before protocol completion.";
        yield* send({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: outcome === "failed" ? "error" : "stop",
            ...(outcome === "failed" ? { errorMessage } : {}),
          },
        });
        const waiting = {
          role: "root",
          state: "waiting_background",
          runId: "restored-run",
          seq: 1,
          persisted: true,
          restoring: false,
          runActive: false,
          waitingOn: {
            children: 0,
            background: [{ source: "cox-memory:114328:125", activeCount: 1 }],
            human: [],
          },
        };
        assert.deepEqual(lifecycle.observe({ type: "session_lifecycle", lifecycle: waiting }), []);
        yield* send({ type: "agent_idle" });
        yield* send({
          type: "session_lifecycle",
          lifecycle: {
            ...waiting,
            seq: 2,
            state: outcome,
            completionId: "restored-completion",
            waitingOn: { children: 0, background: [], human: [] },
          },
        });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal");
        if (terminal.type !== "turn.terminal") return;
        assert.equal(terminal.status, outcome === "failed" ? "failed" : "completed");
        assert.equal(terminal.failure?.message ?? null, outcome === "failed" ? errorMessage : null);
        assert.equal(runtime.providerSession.status, outcome === "failed" ? "error" : "ready");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect.each(["completed", "failed"] as const)(
    "settles an idle OMO turn as %s while a blocked goal still waits for the user",
    (outcome) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        const lifecycle = new OmoLifecycle();
        const send = (event: PiRpcRecord) =>
          Effect.forEach(lifecycle.observe(event), (item) => fake.emit(item));
        yield* send({ type: "agent_start", runId: "goal-run" });
        const errorMessage =
          "Connection lost: the model service stream was interrupted before protocol completion.";
        yield* send({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: outcome === "failed" ? "error" : "stop",
            ...(outcome === "failed" ? { errorMessage } : {}),
          },
        });
        const waiting = {
          role: "root",
          state: "waiting_human",
          runId: "goal-run",
          seq: 1,
          persisted: true,
          restoring: false,
          runPaused: false,
          holds: [],
          waitingOn: {
            children: 0,
            background: [],
            human: [{ kind: "goal_blocked", requestId: "goal:blocked:1" }],
          },
        };
        assert.deepEqual(lifecycle.observe({ type: "session_lifecycle", lifecycle: waiting }), []);
        yield* send({ type: "agent_idle" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal");
        if (terminal.type !== "turn.terminal") return;
        assert.equal(terminal.status, outcome);
        assert.equal(terminal.failure?.message ?? null, outcome === "failed" ? errorMessage : null);
        assert.equal(runtime.providerSession.status, outcome === "failed" ? "error" : "ready");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("settles an idle OMO turn waiting on its own monitors and adopts the later wake", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        { offer: (offer) => Queue.offer(offers, offer).pipe(Effect.asVoid) },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const lifecycle = new OmoLifecycle();
      const send = (event: PiRpcRecord) =>
        Effect.forEach(lifecycle.observe(event), (item) => fake.emit(item));
      yield* send({ type: "agent_start", runId: "producer-run" });
      yield* send({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "stop" },
      });
      yield* send({
        type: "session_lifecycle",
        lifecycle: {
          role: "root",
          state: "waiting_human",
          runId: "producer-run",
          seq: 1,
          persisted: true,
          restoring: false,
          runPaused: false,
          holds: [],
          waitingOn: {
            children: 0,
            background: [{ source: "terminal-monitors", activeCount: 1 }],
            human: [{ kind: "goal_blocked", requestId: "goal:blocked:1" }],
          },
        },
      });
      yield* send({ type: "agent_idle" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      assert.equal(runtime.providerSession.status, "ready");
      assert.deepEqual(
        runtime.providerSession.extensionStatuses?.map((status) => status.key),
        ["cox-omo-wait"],
      );
      yield* send({ type: "agent_start", runId: "monitor-wake" });
      yield* Queue.take(offers);
      assert.equal(runtime.providerSession.status, "running");
      assert.deepEqual(runtime.providerSession.extensionStatuses, []);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("does not finalize while a settle probe still sees pending delivery messages", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 7 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      assert.isFalse(observed.some((event) => event.type === "turn.terminal"));
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("finalizes an OMO turn on later done after a not-clean idle-wait settle probe", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const lifecycle = new OmoLifecycle();
      const send = (event: PiRpcRecord) =>
        Effect.forEach(lifecycle.observe(event), (item) => fake.emit(item));
      yield* send({ type: "agent_start", runId: "1c64dce8-b369-4f06-8d23-ac2a52b00c48" });
      yield* send({
        type: "message_end",
        message: { role: "assistant", content: [], stopReason: "stop" },
      });
      const waiting = {
        role: "root",
        state: "waiting_background",
        runId: "1c64dce8-b369-4f06-8d23-ac2a52b00c48",
        seq: 514,
        persisted: true,
        restoring: false,
        runActive: false,
        runPaused: false,
        holds: [],
        waitingOn: {
          children: 0,
          background: [{ source: "cox-memory:2192925:247" }, { source: "cox-memory:2192925:250" }],
          human: [],
        },
      };
      fake.queueState({ isStreaming: true, isCompacting: false, pendingMessageCount: 7 });
      assert.deepEqual(lifecycle.observe({ type: "session_lifecycle", lifecycle: waiting }), []);
      yield* send({ type: "agent_idle" });
      yield* fake.takeRequest("get_state");
      assert.isFalse(observed.some((event) => event.type === "turn.terminal"));
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* send({
        type: "session_lifecycle",
        lifecycle: {
          ...waiting,
          seq: 516,
          state: "done",
          completionId: "01a1e81e-restored:1",
          waitingOn: { children: 0, background: [], human: [] },
        },
      });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      yield* send({
        type: "session_lifecycle",
        lifecycle: {
          ...waiting,
          seq: 518,
          state: "done",
          completionId: "01a1e81e-restored:1",
          waitingOn: { children: 0, background: [], human: [] },
        },
      });
      assert.equal(observed.filter((event) => event.type === "turn.terminal").length, 1);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("accepts authoritative DAG retries at an unchanged completion timestamp", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const native: NonNullable<PiAdapterV2Options["runtime"]> = {
        driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
        label: "OMO",
        connect: makePiRpcConnection,
        buildLaunch: buildPiRpcLaunch,
        materializeExtension: materializePiT3McpExtension,
        nativeSubagents: { requestName: "cox.omo.tasks" },
      };
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        native,
      );
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const graph = {
        schemaVersion: 1 as const,
        runId: "dag-retry",
        parentSessionId: "native-parent",
        generation: 1,
        lastSeq: 4,
        name: "Retry graph",
        status: "completed" as const,
        createdAt: 1000,
        updatedAt: 2000,
        nodes: [
          { id: "one", label: "One", prompt: "Work", state: "completed" as const, attempt: 1 },
        ],
        edges: [],
        waves: [{ index: 0, nodeIds: ["one"] }],
      };
      yield* fake.emit(omoDagEvent([graph], FAKE_SESSION_FILE));
      const done = yield* takeEvent((event) => event.type === "subagent.updated");
      assert.isTrue(done.type === "subagent.updated" && done.subagent.status === "completed");
      yield* fake.emit(
        omoDagEvent(
          [
            {
              ...graph,
              generation: 2,
              lastSeq: 7,
              status: "running",
              nodes: [{ ...graph.nodes[0]!, state: "running", attempt: 2 }],
            },
          ],
          FAKE_SESSION_FILE,
        ),
      );
      const retried = yield* takeEvent((event) => event.type === "subagent.updated");
      assert.isTrue(
        retried.type === "subagent.updated" &&
          retried.subagent.status === "running" &&
          retried.subagent.workflow?.graph?.lastSeq === 7 &&
          retried.subagent.completedAt === null,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("refreshes OMO Todo immediately on restore without sending a model prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.setTodoSnapshot({
        sessionFile: FAKE_SESSION_FILE,
        generation: "restore",
        revision: 1,
        hasList: true,
        phases: [{ name: "Restored", tasks: [{ content: "Verify", status: "pending" }] }],
      });
      const native: NonNullable<PiAdapterV2Options["runtime"]> = {
        driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
        label: "OMO",
        connect: makePiRpcConnection,
        buildLaunch: buildPiRpcLaunch,
        materializeExtension: materializePiT3McpExtension,
        todo: {
          requestName: "cox.omo.todo",
          eventName: "cox.omo.todo.updated",
          toolNames: ["todo"],
          decode: omoTodoSnapshot,
        },
      };
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        native,
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const first = yield* takeEvent((event) => event.type === "plan.updated");
      if (first.type !== "plan.updated" || first.plan.kind !== "todo_list") return;
      assert.isNull(first.plan.runId);
      assert.equal(first.plan.steps[0]?.text, "Restored: Verify");
      fake.setTodoSnapshot({
        sessionFile: FAKE_SESSION_FILE,
        generation: "restore-2",
        revision: 1,
        hasList: false,
        phases: [],
      });
      yield* runtime.resumeThread({
        providerThread: thread,
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const cleared = yield* takeEvent((event) => event.type === "plan.updated");
      assert.isTrue(
        cleared.type === "plan.updated" &&
          cleared.plan.kind === "todo_list" &&
          cleared.plan.id === first.plan.id &&
          cleared.plan.steps.length === 0,
      );
      assert.isFalse(fake.allRequests().some((request) => request.type === "prompt"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect(
    "synchronizes OMO permission modes on reuse and restores without sending prompts under the old policy",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const native: NonNullable<PiAdapterV2Options["runtime"]> = {
          driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          applyRuntimePolicy: applyOmoRuntimePolicy,
        };
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          undefined,
          native,
        );
        const supervised = { ...runtimePolicy, runtimeMode: "approval-required" as const };
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy: supervised,
        });
        assert.equal(
          fake.allRequests().findLast((request) => request.type === "set_permission_preset")
            ?.permissionPreset,
          "ask",
        );
        for (const [index, mode] of [
          "full-access",
          "auto-accept-edits",
          "approval-required",
          "auto",
        ].entries()) {
          const policy = {
            ...runtimePolicy,
            runtimeMode: mode as typeof runtimePolicy.runtimeMode,
          };
          const before = fake.allRequests().length;
          yield* startTurn(
            runtime,
            providerThread,
            "default",
            [],
            "Use this mode",
            undefined,
            index + 1,
            THREAD_ID,
            false,
            policy,
          );
          yield* fake.takeRequest("prompt");
          const sent = fake.allRequests().slice(before);
          assert.equal(
            sent.find((request) => request.type === "set_permission_preset")?.permissionPreset,
            mode === "full-access"
              ? "full-access"
              : mode === "auto-accept-edits"
                ? "accept-edits"
                : "ask",
          );
          assert.isBelow(
            sent.findIndex((request) => request.type === "set_permission_preset"),
            sent.findIndex((request) => request.type === "prompt"),
          );
          yield* fake.emit({ type: "agent_settled" });
          yield* takeEvent((event) => event.type === "turn.terminal");
        }
        yield* runtime.resumeThread({
          providerThread,
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy: supervised,
        });
        assert.equal(
          fake.allRequests().findLast((request) => request.type === "set_permission_preset")
            ?.permissionPreset,
          "ask",
        );
        fake.queueState({ effectivePermissionPreset: "full-access" });
        const before = fake.allRequests().filter((request) => request.type === "prompt").length;
        const refused = yield* Effect.exit(
          startTurn(
            runtime,
            providerThread,
            "default",
            [],
            "Must not run",
            undefined,
            5,
            THREAD_ID,
            false,
            supervised,
          ),
        );
        assert.isTrue(Exit.isFailure(refused));
        assert.equal(
          fake.allRequests().filter((request) => request.type === "prompt").length,
          before,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("preserves OMP execution details and timestamps through completion", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const agents = new OmpSubagents();
      const child = { id: "native-time", agent: "worker", sessionFile: "/child-time" };
      agents.observe(
        { type: "subagent_lifecycle", payload: { ...child, status: "started" } },
        1000,
      );
      agents.observe(
        {
          type: "subagent_progress",
          payload: {
            ...child,
            progress: {
              id: child.id,
              status: "running",
              resolvedModelIdentity: "provider/worker-model",
              resolvedThinkingLevel: "high",
              stage: "Checking files",
              recentTools: [{ tool: "read", intent: "Inspect sources" }],
              tokens: 120,
              recentOutput: ["Checked the sources."],
            },
          },
        },
        1500,
      );
      agents.observe(
        { type: "subagent_lifecycle", payload: { ...child, status: "completed" } },
        2000,
      );
      fake.setNativeSubagents(agents.snapshot(FAKE_SESSION_FILE));
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          driver: ProviderDriverKind.make("omp"),
          label: "Oh My Pi",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          nativeSubagents: { requestName: "cox.omp.tasks" },
        },
      );
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const event = yield* takeEvent((event) => event.type === "subagent.updated");
      if (event.type !== "subagent.updated")
        return yield* Effect.die("Expected the actual OMP subagent projection");
      if (event.subagent.startedAt === null || event.subagent.completedAt === null)
        return yield* Effect.die("Expected both native OMP lifecycle timestamps");
      assert.equal(DateTime.toEpochMillis(event.subagent.startedAt), 1000);
      assert.equal(DateTime.toEpochMillis(event.subagent.updatedAt), 2000);
      assert.equal(DateTime.toEpochMillis(event.subagent.completedAt), 2000);
      assert.equal(event.subagent.status, "completed");
      assert.equal(event.subagent.model, "provider/worker-model");
      assert.deepEqual(event.subagent.modelSelection?.options, [{ id: "thinking", value: "high" }]);
      assert.equal(event.subagent.execution?.thinkingLevel, "high");
      assert.equal(event.subagent.execution?.usage?.workTokens, 120);
      assert.equal(
        event.subagent.execution?.recentActivity?.[0]?.summary,
        "read · Inspect sources",
      );
      assert.equal(event.subagent.progress, "Checking files");
      assert.equal(event.subagent.result, "Checked the sources.");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "projects scoped OMO native tasks once, restores completed tasks, and preserves their run while updating outside a turn",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const nativeRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
          driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          nativeSubagents: { requestName: "cox.omo.tasks" },
        };
        const tasks = (
          status = "running",
          updated = "2026-11-12T09:00:01Z",
          sessionFile = FAKE_SESSION_FILE,
        ) =>
          omoTaskEvent(
            {
              parent_session_id: "parent",
              tasks: [
                {
                  task_id: "st_atlas",
                  agent_type: "atlas",
                  task_summary: "检查任务调度",
                  description: "Inspect atlas",
                  status,
                  model: "requested",
                  effective_model: { display: "actual-atlas" },
                  created_at: "2026-11-12T09:00:00Z",
                  updated_at: updated,
                  final_response: status === "completed" ? "atlas result" : undefined,
                  live_progress: { last_assistant_line: "atlas progress" },
                },
                {
                  task_id: "st_explore",
                  agent_type: "explore",
                  description: "Inspect explore",
                  status: "completed",
                  model: "actual-explore",
                  final_response: "explore result",
                  created_at: "2026-11-12T09:00:00Z",
                  updated_at: "2026-11-12T09:00:01Z",
                },
                {
                  task_id: "st_oracle",
                  agent_type: "oracle",
                  description: "Inspect oracle",
                  status: "error",
                  model: "actual-oracle",
                  error_message: "native oracle error",
                  created_at: "2026-11-12T09:00:00Z",
                  updated_at: "2026-11-12T09:00:01Z",
                },
              ],
            },
            sessionFile,
          )!;
        const { runtime, takeEvent, observed } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          undefined,
          nativeRuntime,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        const first = tasks();
        yield* fake.emit(first);
        yield* takeEvent(
          (event) =>
            event.type === "subagent.updated" && event.subagent.title === "Inspect oracle · oracle",
        );
        yield* fake.emit(first);
        yield* fake.emit(tasks("completed", "2026-11-12T09:00:02Z", "/other-session.jsonl"));
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "barrier",
          toolName: "marker",
          result: {},
        });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "dynamic_tool" &&
            event.turnItem.toolName === "marker",
        );
        const initial = observed
          .filter((event) => event.type === "subagent.updated")
          .map((event) => event.subagent);
        assert.lengthOf(initial, 3);
        assert.equal(new Set(initial.map((task) => task.id)).size, 3);
        assert.equal(initial[0]?.model, "actual-atlas");
        assert.equal(initial[0]?.title, "检查任务调度 · atlas");
        assert.equal(initial[0]?.prompt, "Inspect atlas");
        assert.equal(initial[0]?.progress, "atlas progress");
        assert.equal(initial[2]?.status, "failed");
        assert.equal(initial[2]?.result, "native oracle error");
        assert.isTrue(
          initial.every(
            (task) =>
              task.driver === "omo" &&
              task.childThreadId === null &&
              task.origin === "provider_native",
          ),
        );
        fake.setNativeSubagents(first);
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        yield* fake.emit(tasks("completed", "2026-11-12T09:00:03Z"));
        const completed = yield* takeEvent(
          (event) =>
            event.type === "subagent.updated" &&
            event.subagent.title === "检查任务调度 · atlas" &&
            event.subagent.status === "completed",
        );
        if (completed.type !== "subagent.updated") return;
        assert.equal(completed.subagent.id, initial[0]?.id);
        assert.equal(completed.subagent.runId, initial[0]?.runId);
        assert.equal(completed.subagent.result, "atlas result");
        assert.equal(
          DateTime.formatIso(completed.subagent.completedAt!),
          "2026-11-12T09:00:03.000Z",
        );
        const completedItem = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "subagent" &&
            event.turnItem.title === "检查任务调度 · atlas" &&
            event.turnItem.status === "completed",
        );
        assert.isTrue(
          completedItem.type === "turn_item.updated" &&
            completedItem.turnItem.type === "subagent" &&
            completedItem.turnItem.progress === undefined,
        );
        yield* fake.emit(tasks("running", "2026-11-12T09:00:02Z"));
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "barrier-late",
          toolName: "marker",
          result: {},
        });
        fake.setNativeSubagents(tasks("completed", "2026-11-12T09:00:03Z"));
        const other = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
          existingProviderThread: providerThread,
        });
        yield* takeEvent(
          (event) =>
            event.type === "subagent.updated" && event.subagent.title === "Inspect oracle · oracle",
        );
        const restored = observed
          .filter((event) => event.type === "subagent.updated")
          .slice(-3)
          .map((event) => event.subagent);
        assert.equal(other.id, providerThread.id);
        assert.equal(restored[0]?.title, "检查任务调度 · atlas");
        assert.deepEqual(
          restored.map((task) => task.id),
          initial.map((task) => task.id),
        );
        assert.isTrue(
          restored.every((task) => task.status === "completed" || task.status === "failed"),
        );
        assert.isFalse(fake.allRequests().some((request) => request.name === "delegate_task"));
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect("persists only measured numeric OMO timing on the owning terminal provider turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const nativeRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
        driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
        label: "OMO",
        connect: makePiRpcConnection,
        buildLaunch: buildPiRpcLaunch,
        materializeExtension: materializePiT3McpExtension,
        modelTimingEventName: "cox.omo.model_timing",
      };
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        nativeRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      const emit = (data: unknown) =>
        fake.emit({ type: "extension_event", name: "cox.omo.model_timing", data });
      yield* emit({ kind: "first_token", firstTokenMs: 1 });
      yield* emit({ kind: "response", payload: "should never be persisted" });
      yield* emit({ kind: "first_token", firstTokenMs: -4 });
      yield* emit({ kind: "first_token", firstTokenMs: 40 });
      yield* emit({ kind: "response" });
      yield* emit({ kind: "first_token", firstTokenMs: 2 });
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      if (completed.type !== "provider_turn.updated") throw new Error("Expected provider turn");
      assert.deepEqual(completed.providerTurn.modelTiming, {
        source: "omo_provider_hooks",
        observedModelRoundtrips: 2,
        firstTokenMs: 40,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
  it.effect(
    "projects OMO Todo snapshots with stable plan identity, restores open work and clears removed tasks",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const todoRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
          driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          capabilities: {
            ...PiProviderCapabilitiesV2,
            planning: {
              ...PiProviderCapabilitiesV2.planning,
              emitsTodoList: true,
              emitsPlanUpdated: true,
            },
          },
          todo: {
            requestName: "cox.omo.todo",
            eventName: "cox.omo.todo.updated",
            toolNames: ["todo", "todowrite"],
            decode: omoTodoSnapshot,
          },
        };
        const todo = (
          revision: number,
          status = "in_progress",
          content = "Implement",
          sessionFile = FAKE_SESSION_FILE,
        ) => ({
          sessionFile,
          generation: "generation-1",
          hasList: true,
          revision,
          phases: [{ name: "Build", tasks: [{ content, status }] }],
        });
        const { runtime, takeEvent, observed } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          undefined,
          todoRuntime,
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        fake.setTodoSnapshot(todo(0));
        yield* startTurn(runtime, providerThread);
        const initial = yield* takeEvent((event) => event.type === "plan.updated");
        assert.isTrue(initial.type === "plan.updated" && initial.plan.kind === "todo_list");
        if (initial.type !== "plan.updated" || initial.plan.kind !== "todo_list") return;
        assert.equal(initial.driver, "omo");
        assert.equal(runtime.providerSession.capabilities.planning.emitsTodoList, true);
        assert.deepEqual(
          initial.plan.steps.map(({ text, status }) => ({ text, status })),
          [{ text: "Build: Implement", status: "running" }],
        );
        const initialPlanId = initial.plan.id;
        const stepId = initial.plan.steps[0]!.id;
        const publish = (data: unknown) =>
          fake.emit({ type: "extension_event", name: "cox.omo.todo.updated", data });
        yield* publish(todo(1, "completed"));
        const done = yield* takeEvent((event) => event.type === "plan.updated");
        assert.isTrue(done.type === "plan.updated" && done.plan.status === "completed");
        if (done.type !== "plan.updated" || done.plan.kind !== "todo_list") return;
        assert.equal(done.plan.id, initialPlanId);
        assert.equal(done.plan.steps[0]?.id, stepId);
        yield* publish(todo(1, "completed"));
        yield* publish(todo(0));
        yield* publish(todo(4, "in_progress", "Child todo", "/fake/child.jsonl"));
        yield* publish({ ...todo(5), phases: [{ name: "Bad", tasks: [null] }] });
        yield* publish(todo(2, "pending", "Verify"));
        yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "todo_list" &&
            event.plan.steps[0]?.text === "Build: Verify",
        );
        assert.lengthOf(
          observed.filter((event) => event.type === "plan.updated"),
          3,
        );
        fake.setTodoSnapshot(todo(2, "pending", "Verify"));
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        yield* startTurn(runtime, providerThread, "default", [], "Continue", undefined, 2);
        const restored = yield* takeEvent(
          (event) => event.type === "plan.updated" && event.plan.runId !== initial.plan.runId,
        );
        assert.isTrue(restored.type === "plan.updated" && restored.plan.kind === "todo_list");
        if (restored.type !== "plan.updated" || restored.plan.kind !== "todo_list") return;
        assert.notEqual(restored.plan.id, initialPlanId);
        assert.equal(restored.plan.steps[0]?.text, "Build: Verify");
        const cleared = { ...todo(3), phases: [] };
        fake.setTodoSnapshot(cleared);
        yield* fake.emit({
          type: "tool_execution_end",
          toolName: "todo",
          toolCallId: "clear-todos",
          result: { content: [], details: { phases: [] } },
          isError: false,
        });
        const empty = yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "todo_list" &&
            event.plan.steps.length === 0,
        );
        assert.isTrue(empty.type === "plan.updated" && empty.plan.id === restored.plan.id);
        const lastRevision = { ...todo(0), generation: "reloaded-extension" };
        yield* publish(lastRevision);
        yield* takeEvent(
          (event) =>
            event.type === "plan.updated" &&
            event.plan.kind === "todo_list" &&
            event.plan.steps[0]?.text === "Build: Implement",
        );
        yield* publish(todo(99, "pending", "Retired generation"));
        fake.setTodoSnapshot({ ...lastRevision, revision: 1, phases: [] });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        assert.lengthOf(
          observed.filter((event) => event.type === "plan.updated"),
          7,
        );
        const finalPlan = observed.filter((event) => event.type === "plan.updated").at(-1);
        assert.isTrue(
          finalPlan?.type === "plan.updated" &&
            finalPlan.plan.kind === "todo_list" &&
            finalPlan.plan.steps.length === 0,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not enable or request OMO Todo snapshots on an ordinary Pi runtime", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.emit({
        type: "extension_event",
        name: "cox.omo.todo.updated",
        data: {
          sessionFile: FAKE_SESSION_FILE,
          generation: "g",
          hasList: true,
          revision: 0,
          phases: [],
        },
      });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isFalse(observed.some((event) => event.type === "plan.updated"));
      assert.isFalse(fake.allRequests().some((request) => request.name === "cox.omo.todo"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "replaces keyed extension statuses while idle without producing conversation items",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const updates = [
          { statusKey: "watch", statusText: "\u001b[32mWatching 3 files\u001b[0m\u0007" },
          { statusKey: "lint", statusText: "Lint clean" },
          { statusKey: "watch", statusText: "Watching 4 files" },
          { statusKey: "watch", statusText: "Watching 4 files" },
          { statusKey: "watch", statusText: "\u001b[32mWatching 4 files\u001b[0m" },
          { statusKey: "lint", statusText: "" },
          { statusKey: "missing" },
          { statusKey: "watch" },
          { statusKey: "watch", statusText: "Watching 4 files" },
        ];
        for (const update of updates) {
          yield* fake.emit({ type: "extension_ui_request", method: "setStatus", ...update });
        }
        yield* fake.emit({
          type: "extension_ui_request",
          id: "status-barrier",
          method: "input",
          title: "Continue?",
        });
        const observed: ProviderAdapter.ProviderAdapterV2Event[] = [];
        yield* takeEvent((event) => {
          observed.push(event);
          return event.type === "runtime_request.updated";
        });
        assert.deepInclude(runtime.providerSession, {
          extensionStatuses: [{ key: "watch", text: "Watching 4 files" }],
        });
        const snapshots = observed.filter((event) => event.type === "provider_session.updated");
        assert.lengthOf(snapshots, 6);
        assert.deepInclude(snapshots[0]?.providerSession, {
          extensionStatuses: [{ key: "watch", text: "Watching 3 files" }],
        });
        assert.deepInclude(snapshots[2]?.providerSession, {
          extensionStatuses: [
            { key: "watch", text: "Watching 4 files" },
            { key: "lint", text: "Lint clean" },
          ],
        });
        assert.isFalse(observed.some((event) => event.type === "message.updated"));
        assert.isFalse(
          observed.some(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type !== "user_input_request",
          ),
        );
        assert.isFalse(
          fake.allRequests().some((request) => request["type"] === "extension_ui_response"),
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("bounds native extension statuses and lets cleared keys free capacity", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      for (let index = 0; index < 35; index++) {
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: `key-${index}`,
          statusText: index === 1 ? "w".repeat(20000) : "Watching",
        });
      }
      for (const update of [
        { statusKey: "" },
        { statusKey: "x".repeat(257) },
        { statusKey: "malformed", statusText: null },
      ]) {
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusText: "Invalid",
          ...update,
        });
      }
      yield* fake.emit({ type: "extension_ui_request", method: "setStatus", statusKey: "key-0" });
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setStatus",
        statusKey: "replacement",
        statusText: "New status",
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "status-barrier",
        method: "input",
        title: "Continue?",
      });
      yield* takeEvent((event) => event.type === "runtime_request.updated");
      const statuses = runtime.providerSession.extensionStatuses ?? [];
      assert.lengthOf(statuses, 32);
      assert.equal(statuses[0]?.key, "key-1");
      assert.equal(statuses[0]?.text.length, 4096);
      assert.deepEqual(statuses.at(-1), { key: "replacement", text: "New status" });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("publishes extension status while native work awaits adoption", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        { offer: (offer) => Queue.offer(offers, offer).pipe(Effect.asVoid) },
      );
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({ type: "agent_start" });
      yield* Queue.take(offers);
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setStatus",
        statusKey: "watch",
        statusText: "Native wake",
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "status-barrier",
        method: "input",
        title: "Continue?",
      });
      yield* takeEvent((event) => event.type === "runtime_request.updated");
      assert.deepEqual(runtime.providerSession.extensionStatuses, [
        { key: "watch", text: "Native wake" },
      ]);
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "keeps extension status through turn settlement and clears it on native session replacement",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: "watch",
          statusText: "Watching",
        });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        assert.deepInclude(runtime.providerSession, {
          status: "ready",
          extensionStatuses: [{ key: "watch", text: "Watching" }],
        });
        yield* startTurn(
          runtime,
          providerThread,
          "anthropic/other-model",
          [],
          "Hello again",
          undefined,
          2,
        );
        assert.deepEqual(runtime.providerSession.extensionStatuses, [
          { key: "watch", text: "Watching" },
        ]);
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        assert.deepInclude(runtime.providerSession, { extensionStatuses: [] });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["model error", "rejected prompt", "failed compact"] as const)(
    "keeps extension status through a reusable %s and the next turn",
    (failure) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: "watch",
          statusText: "Watching 3 files",
        });
        const command = failure === "failed compact" ? "compact" : "prompt";
        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          command === "compact" ? "/compact" : "Hello pi",
        );
        yield* fake.takeRequest(command);
        if (failure === "model error") {
          yield* fake.emit({
            type: "message_end",
            message: { role: "assistant", stopReason: "error", errorMessage: "Rate limited" },
          });
          yield* fake.emit({ type: "agent_settled" });
        } else {
          yield* fake.emit({
            type: "response",
            command,
            success: false,
            error: "Request rejected",
          });
        }
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "failed");
        assert.deepInclude(runtime.providerSession, {
          status: "error",
          extensionStatuses: [{ key: "watch", text: "Watching 3 files" }],
        });

        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: "watch",
          statusText: "Watching 4 files",
        });
        yield* fake.emit({
          type: "extension_ui_request",
          id: "failed-turn-status-barrier",
          method: "input",
          title: "Continue?",
        });
        yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.deepInclude(runtime.providerSession, {
          status: "error",
          extensionStatuses: [{ key: "watch", text: "Watching 4 files" }],
        });

        yield* startTurn(runtime, providerThread, "default", [], "Hello again", undefined, 2);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_settled" });
        const nextTerminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(nextTerminal.type === "turn.terminal" && nextTerminal.status === "completed");
        assert.deepInclude(runtime.providerSession, {
          id: SESSION_ID,
          status: "ready",
          extensionStatuses: [{ key: "watch", text: "Watching 4 files" }],
        });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("preserves extension statuses when a native session switch is vetoed", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setStatus",
        statusKey: "watch",
        statusText: "Watching",
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "status-barrier",
        method: "input",
        title: "Continue?",
      });
      yield* takeEvent((event) => event.type === "runtime_request.updated");
      fake.vetoNextSwitch();
      const exit = yield* runtime.resumeThread({ providerThread }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(exit));
      assert.deepEqual(runtime.providerSession.extensionStatuses, [
        { key: "watch", text: "Watching" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["success", "cancelled", "error"] as const)(
    "handles native status publications during session switch hooks, outcome=%s",
    (outcome) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        for (const key of ["watch", "lint"])
          yield* fake.emit({
            type: "extension_ui_request",
            method: "setStatus",
            statusKey: key,
            statusText: key === "lint" ? "Lint clean" : "Watching",
          });
        fake.deferNextLifecycle("switch_session");
        const switching = yield* runtime
          .resumeThread({ providerThread })
          .pipe(Effect.exit, Effect.forkScoped);
        const request = yield* fake.takeRequest("switch_session");
        yield* fake.emit({ type: "extension_ui_request", method: "setStatus", statusKey: "watch" });
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: "startup",
          statusText: "Fresh status",
        });
        yield* fake.emit({
          type: "extension_ui_request",
          id: "switch-hook",
          method: "input",
          title: "Continue?",
        });
        yield* takeEvent((event) => event.type === "runtime_request.updated");
        yield* fake.emit({
          type: "response",
          id: request["id"],
          command: "switch_session",
          success: outcome !== "error",
          data: { cancelled: outcome === "cancelled" },
          ...(outcome === "error" ? { error: "Session replacement failed" } : {}),
        });
        const exit = yield* Fiber.join(switching);
        assert.equal(Exit.isFailure(exit), outcome !== "success");
        if (outcome === "error") {
          const reuse = yield* runtime.resumeThread({ providerThread }).pipe(Effect.exit);
          assert.isTrue(Exit.isSuccess(reuse));
          assert.deepEqual(runtime.providerSession.extensionStatuses, []);
          return;
        }
        assert.deepEqual(runtime.providerSession.extensionStatuses, [
          ...(outcome === "cancelled" ? [{ key: "lint", text: "Lint clean" }] : []),
          { key: "startup", text: "Fresh status" },
        ]);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["stop", "transport death"] as const)(
    "clears extension statuses on %s",
    (retirement) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        const turnStarted = yield* takeEvent((event) => event.type === "provider_turn.updated");
        assert.equal(turnStarted.type, "provider_turn.updated");
        if (turnStarted.type !== "provider_turn.updated") return;
        yield* fake.emit({
          type: "extension_ui_request",
          method: "setStatus",
          statusKey: "watch",
          statusText: "Watching",
        });
        yield* fake.emit({
          type: "extension_ui_request",
          id: "status-barrier",
          method: "input",
          title: "Continue?",
        });
        yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.deepInclude(runtime.providerSession, {
          extensionStatuses: [{ key: "watch", text: "Watching" }],
        });
        if (retirement === "stop") {
          yield* runtime.interruptTurn({
            providerThread,
            providerTurnId: turnStarted.providerTurn.id,
            requestRuntimeRestart: true,
          });
        } else yield* fake.closeStdout;
        yield* takeEvent(
          (event) =>
            event.type === "provider_session.updated" &&
            event.providerSession.status === (retirement === "stop" ? "stopped" : "error"),
        );
        assert.deepInclude(runtime.providerSession, { extensionStatuses: [] });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  // Session release interrupts open tool calls, such as a worktree handoff's, only with this flag.
  // Idle release waits 2 minutes, not 30, only for runtimes that restore their session file.
  it.effect("declares that its tool calls end with its process and its session resumes", () =>
    Effect.gen(function* () {
      const { runtime } = yield* openRuntime(yield* makeFakePi);
      assert.isTrue(runtime.backgroundTasksEndWithProcess);
      assert.isTrue(runtime.canResumeAfterRestart);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps native image bytes and the saved path in the prompt", () =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const fileSystem = yield* FileSystem.FileSystem;
      const attachment: ChatAttachment = {
        id: ChatAttachmentId.make("image"),
        type: "image",
        name: "image.png",
        mimeType: "image/png",
        sizeBytes: 3,
      };
      const path = host.resolveAttachmentPath(attachment)!;
      yield* fileSystem.writeFile(path, new Uint8Array([1, 2, 3]));
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [attachment]);
      const prompt = yield* fake.takeRequest("prompt");
      assert.include(String(prompt["message"]), path);
      assert.deepEqual(prompt["images"], [{ type: "image", data: "AQID", mimeType: "image/png" }]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("sends an image with the media type its bytes have, not the declared one", () =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const fileSystem = yield* FileSystem.FileSystem;
      const attachment: ChatAttachment = {
        id: ChatAttachmentId.make("mislabelled"),
        type: "image",
        name: "screenshot.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 8,
      };
      const path = host.resolveAttachmentPath(attachment)!;
      yield* fileSystem.writeFile(
        path,
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [attachment]);
      const prompt = yield* fake.takeRequest("prompt");
      assert.deepEqual(prompt["images"], [
        { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("lists unavailable attachments alongside resolvable files in the native prompt", () =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake).pipe(
        Effect.provideService(ProviderHost.ProviderHost, {
          ...host,
          resolveAttachmentPath: (attachment) =>
            attachment.id === "available" ? host.resolveAttachmentPath(attachment) : null,
        }),
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const attachments: ReadonlyArray<ChatAttachment> = [
        {
          id: ChatAttachmentId.make("available"),
          type: "file",
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 1,
        },
        {
          id: ChatAttachmentId.make("missing-file"),
          type: "file",
          name: "missing.txt",
          mimeType: "text/plain",
          sizeBytes: 1,
        },
        {
          id: ChatAttachmentId.make("missing-image"),
          type: "image",
          name: "missing.png",
          mimeType: "image/png",
          sizeBytes: 1,
        },
        {
          id: ChatAttachmentId.make("missing-future"),
          type: "future",
          name: "future.bin",
          mimeType: "application/octet-stream",
          sizeBytes: 1,
        },
      ];
      yield* startTurn(runtime, providerThread, "default", attachments);
      const prompt = yield* fake.takeRequest("prompt");
      assert.isString(prompt["message"]);
      const message = String(prompt["message"]);
      assert.include(message, host.resolveAttachmentPath(attachments[0]!)!);
      for (const attachment of attachments.slice(1)) {
        assert.include(message, attachment.name);
        assert.include(message, attachment.id);
      }
      assert.equal((message.match(/unavailable/g) ?? []).length, 3);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "completes a resumed user turn before native wake events arrive, Pi streaming=%s",
    (streaming) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        fake.setStreaming(streaming);
        yield* runtime.resumeThread({ providerThread });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Resumed prompt completed" }],
            stopReason: "stop",
          },
        });
        fake.queueState({ isStreaming: false });
        yield* fake.emit({ type: "agent_settled" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "serializes rollback fork hooks with native wake ownership, wake=%s",
    (nativeWake) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        fake.deferNextLifecycle("fork");
        const rollingBack = yield* runtime
          .rollbackThread({
            providerThread,
            target: {
              type: "thread_start",
              checkpointId: CheckpointId.make("checkpoint-start"),
              appRunOrdinal: 0,
            },
            providerThreadTurns: [
              {
                id: ProviderTurnId.make("previous-turn"),
                providerThreadId: providerThread.id,
                nodeId: NodeId.make("previous-node"),
                runAttemptId: null,
                nativeTurnRef: {
                  driver: PI_PROVIDER,
                  nativeId: "user-before-wake",
                  strength: "strong",
                },
                ordinal: 1,
                status: "completed",
                startedAt: providerThread.createdAt,
                completedAt: providerThread.createdAt,
              },
            ],
          })
          .pipe(Effect.result, Effect.forkScoped);
        const fork = yield* fake.takeRequest("fork");
        const overlappingTurn = yield* startTurn(runtime, providerThread).pipe(Effect.result);
        assert.equal(overlappingTurn._tag, "Failure");
        const overlappingRegistration = yield* runtime
          .ensureThread({
            threadId: THREAD_ID,
            modelSelection: modelSelection("default"),
            runtimePolicy,
          })
          .pipe(Effect.result);
        assert.equal(overlappingRegistration._tag, "Failure");
        yield* fake.emit({
          type: "extension_ui_request",
          id: "fork-hook-dialog",
          method: "confirm",
          title: "Restore this branch?",
        });
        const forkDialog = yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.isTrue(forkDialog.type === "runtime_request.updated");
        if (forkDialog.type !== "runtime_request.updated") return;
        assert.isNull(forkDialog.runtimeRequest.providerTurnId);
        yield* runtime.respondToRuntimeRequest({
          requestId: forkDialog.runtimeRequest.id,
          decision: "accept",
        });
        yield* fake.takeRequest("extension_ui_response");
        if (nativeWake) {
          yield* fake.emit({ type: "agent_start" });
          yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
          yield* fake.emit({
            type: "message_update",
            assistantMessageEvent: {
              type: "text_end",
              contentIndex: 0,
              content: "Discarded branch wake output",
            },
          });
          yield* fake.emit({ type: "agent_settled" });
          const retired = yield* takeEvent(
            (event) =>
              event.type === "provider_session.updated" &&
              event.providerSession.status === "stopped",
          ).pipe(Effect.as(true), Effect.raceFirst(Queue.take(offers).pipe(Effect.as(false))));
          assert.isTrue(retired, "Pi offered native work while rollback was changing its binding");
          const result = yield* Fiber.join(rollingBack);
          assert.equal(result._tag, "Failure");
          assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
          const staleTurn = yield* startTurn(
            runtime,
            providerThread,
            "default",
            [],
            "Synthetic wake",
            undefined,
            1,
            THREAD_ID,
            true,
          ).pipe(Effect.result);
          assert.equal(staleTurn._tag, "Failure");
          assert.isFalse(fake.allRequests().some((request) => request["type"] === "prompt"));
          return;
        }
        fake.queueState({ sessionFile: "/fake/rolled-back-session.jsonl" });
        yield* fake.emit({
          type: "response",
          id: fork["id"],
          command: "fork",
          success: true,
          data: { cancelled: false },
        });
        const result = yield* Fiber.join(rollingBack);
        assert.equal(result._tag, "Success");
        if (result._tag !== "Success") return;
        assert.equal(
          result.success.providerThread.nativeThreadRef?.nativeId,
          "/fake/rolled-back-session.jsonl",
        );
        yield* startTurn(runtime, result.success.providerThread);
        const prompt = yield* fake.takeRequest("prompt");
        assert.equal(prompt["message"], "Hello pi");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "retains native wake ownership and delivers a joining prompt held through compaction, aborted=%s",
    (aborted) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.takeRequest("get_state");
        yield* fake.emit({ type: "agent_start" });
        yield* Queue.take(offers);
        yield* fake.emit({ type: "agent_settled" });
        yield* fake.emit({ type: "compaction_start", reason: "manual" });
        yield* startTurn(runtime, providerThread);
        yield* fake.emit({
          type: "extension_ui_request",
          id: "native-compaction-dialog",
          method: "confirm",
          title: "Continue native work?",
        });
        const dialog = yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.isTrue(dialog.type === "runtime_request.updated");
        if (dialog.type !== "runtime_request.updated") return;
        assert.isNotNull(dialog.runtimeRequest.providerTurnId);
        yield* runtime.respondToRuntimeRequest({
          requestId: dialog.runtimeRequest.id,
          decision: "accept",
        });
        yield* fake.takeRequest("extension_ui_response");
        assert.isFalse(fake.allRequests().some((request) => request["type"] === "prompt"));
        yield* fake.emit(
          aborted
            ? { type: "compaction_end", result: null, aborted: true }
            : {
                type: "compaction_end",
                result: { summary: "Native compaction finished" },
                willRetry: true,
              },
        );
        const prompt = yield* fake.takeRequest("prompt");
        assert.equal(prompt["message"], "Hello pi");
        fake.queueState({ isStreaming: true });
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.takeRequest("get_state");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_end",
            contentIndex: 0,
            content: "Native work completed",
          },
        });
        const message = yield* takeEvent((event) => event.type === "message.updated");
        assert.isTrue(message.type === "message.updated" && message.message.runId !== null);
        yield* fake.emit({ type: "agent_settled" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
        assert.equal(
          fake.allRequests().filter((request) => request["type"] === "prompt").length,
          1,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects rollback while native wake output is awaiting ownership", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        {
          offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({ type: "agent_start" });
      yield* Queue.take(offers);
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* fake.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "text_end",
          contentIndex: 0,
          content: "Current branch wake output",
        },
      });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" && event.providerSession.status === "ready",
      );
      const rolledBack = yield* runtime
        .rollbackThread({
          providerThread,
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint-start"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [
            {
              id: ProviderTurnId.make("previous-turn"),
              providerThreadId: providerThread.id,
              nodeId: NodeId.make("previous-node"),
              runAttemptId: null,
              nativeTurnRef: {
                driver: PI_PROVIDER,
                nativeId: "user-before-wake",
                strength: "strong",
              },
              ordinal: 1,
              status: "completed",
              startedAt: providerThread.createdAt,
              completedAt: providerThread.createdAt,
            },
          ],
        })
        .pipe(Effect.result);
      assert.equal(
        rolledBack._tag,
        "Failure",
        "Rollback changed the native session while its wake was still buffered",
      );
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "fork"));
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Synthetic wake",
        undefined,
        1,
        THREAD_ID,
        true,
      );
      const message = yield* takeEvent((event) => event.type === "message.updated");
      assert.equal(
        message.type === "message.updated" && message.message.text,
        "Current branch wake output",
      );
      yield* takeEvent((event) => event.type === "turn.terminal");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("answers model-selection dialogs before a user turn claims a native wake", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        { offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid) },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({ type: "agent_start" });
      yield* Queue.take(offers);
      const requests: Array<
        Extract<ProviderAdapter.ProviderAdapterV2Event, { type: "runtime_request.updated" }>
      > = [];
      fake.deferNextModelSelection();
      const starting = yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Continue the review",
        modelSelection("xai/grok-4.6"),
      ).pipe(Effect.forkScoped);
      const modelRequest = yield* fake.takeRequest("set_model");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "model-selection-dialog",
        method: "confirm",
        title: "Use this model?",
      });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => {
        if (event.type === "runtime_request.updated") requests.push(event);
        return (
          event.type === "provider_session.updated" && event.providerSession.status === "ready"
        );
      });
      const dialog = requests[0]?.runtimeRequest;
      assert.isDefined(dialog, "Pi buffered the dialog needed to finish model selection");
      assert.equal(requests[0]?.threadId, THREAD_ID);
      assert.isNull(dialog!.providerTurnId);
      yield* runtime.respondToRuntimeRequest({ requestId: dialog!.id, decision: "accept" });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.equal(response["id"], "model-selection-dialog");
      assert.isTrue(response["confirmed"]);
      yield* fake.emit({
        type: "response",
        id: modelRequest["id"],
        command: "set_model",
        success: true,
        data: { provider: "xai", id: "grok-4.6" },
      });
      yield* Fiber.join(starting);
      const prompt = yield* fake.takeRequest("prompt");
      assert.equal(prompt["message"], "Continue the review");
      assert.equal(prompt["streamingBehavior"], "steer");
      const resolved = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.id === dialog!.id,
      );
      assert.isTrue(
        resolved.type === "runtime_request.updated" &&
          resolved.runtimeRequest.status === "resolved",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("adopts a completed native wake without sending a synthetic prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        {
          offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({ type: "agent_start" });
      const offer = yield* Queue.take(offers).pipe(
        Effect.raceFirst(
          takeEvent(
            (event) =>
              event.type === "provider_session.updated" && event.providerSession.status === "error",
          ).pipe(
            Effect.andThen(Effect.sync(() => assert.fail("Pi killed a routable native wake"))),
          ),
        ),
      );
      assert.equal(offer.threadId, THREAD_ID);
      assert.equal(offer.providerThreadId, providerThread.id);
      assert.equal(offer.delivery, "adapter_buffered");
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      let dispatchCommitted = false;
      yield* offer.dispatchIfCurrent!(
        Effect.sync(() => {
          dispatchCommitted = true;
        }),
      );
      assert.isTrue(dispatchCommitted);
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* fake.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: "Background review finished",
        },
      });
      yield* fake.emit({ type: "message_end", message: { role: "assistant" } });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" && event.providerSession.status === "ready",
      );
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Synthetic wake",
        undefined,
        1,
        THREAD_ID,
        true,
      );
      const message = yield* takeEvent((event) => event.type === "message.updated");
      assert.equal(
        message.type === "message.updated" && message.message.text,
        "Background review finished",
      );
      yield* takeEvent((event) => event.type === "turn.terminal");
      assert.equal(fake.allRequests().filter((request) => request["type"] === "prompt").length, 0);
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
      let dispatched = false;
      yield* offer.dispatchIfCurrent!(
        Effect.sync(() => {
          dispatched = true;
        }),
      );
      assert.isFalse(dispatched);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "a user prompt takes the wake without premature settlement, native wake settled=%s",
    (settled) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.emit({ type: "agent_start" });
        const offer = yield* Queue.take(offers);
        if (settled) {
          yield* fake.emit({ type: "agent_settled" });
          yield* takeEvent(
            (event) =>
              event.type === "provider_session.updated" && event.providerSession.status === "ready",
          );
        }
        yield* startTurn(runtime, providerThread);
        const prompt = yield* fake.takeRequest("prompt");
        assert.equal(prompt["message"], "Hello pi");
        assert.equal(prompt["streamingBehavior"], "steer");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "extension_ui_request",
          id: "owned-dialog",
          method: "confirm",
          title: "Continue?",
        });
        const dialog = yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.isTrue(dialog.type === "runtime_request.updated");
        if (dialog.type !== "runtime_request.updated") return;
        assert.isNotNull(dialog.runtimeRequest.providerTurnId);
        yield* offer.clearIfCurrent!();
        yield* runtime.respondToRuntimeRequest({
          requestId: dialog.runtimeRequest.id,
          decision: "accept",
        });
        const response = yield* fake.takeRequest("extension_ui_response");
        assert.isTrue(response["confirmed"]);
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_end",
            contentIndex: 0,
            content: "User prompt completed",
          },
        });
        yield* fake.emit({ type: "agent_settled" });
        const message = yield* takeEvent(
          (event) =>
            event.type === "message.updated" && event.message.text === "User prompt completed",
        );
        assert.isTrue(message.type === "message.updated" && message.message.runId !== null);
        yield* takeEvent((event) => event.type === "turn.terminal");
        let dispatched = false;
        yield* offer.dispatchIfCurrent!(
          Effect.sync(() => {
            dispatched = true;
          }),
        );
        assert.isFalse(dispatched);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "defers a wake's late settlement until the joined user prompt is acknowledged, aborted=%s",
    (aborted) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.emit({ type: "agent_start" });
        yield* Queue.take(offers);
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_settled", aborted });
        yield* fake.emit({
          type: "extension_ui_request",
          method: "notify",
          message: "Ordering barrier",
        });
        yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
        );
        assert.equal(runtime.providerSession.status, "running");
        fake.queueState({ isStreaming: true });
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.takeRequest("get_state");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { aborted: false, resumes: false, expected: "completed" },
    { aborted: true, resumes: false, expected: "interrupted" },
    { aborted: true, resumes: true, expected: "completed" },
  ])(
    "settles a completed wake, aborted=$aborted, resumes=$resumes",
    ({ aborted, resumes, expected }) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.emit({ type: "agent_start" });
        yield* Queue.take(offers);
        yield* fake.emit({ type: "agent_settled", aborted });
        yield* takeEvent(
          (event) =>
            event.type === "provider_session.updated" && event.providerSession.status === "ready",
        );
        yield* startTurn(runtime, providerThread, "default", [], "/hello");
        yield* fake.takeRequest("prompt");
        if (resumes) yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        if (resumes) yield* fake.emit({ type: "agent_settled", aborted: false });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === expected);
        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "Stale continuation",
          undefined,
          2,
          THREAD_ID,
          true,
        );
        yield* takeEvent((event) => event.type === "turn.terminal");
        assert.equal(
          fake.allRequests().filter((request) => request["type"] === "prompt").length,
          1,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps a pending wake on its thread and lets Stop retire its process", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        {
          offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({ type: "agent_start" });
      const offer = yield* Queue.take(offers);
      assert.isTrue(yield* runtime.hasPendingBackgroundWorkForThread!(providerThread));
      const otherThread = {
        ...providerThread,
        appThreadId: ThreadId.make("other-thread"),
        id: ProviderThreadId.make("other-provider-thread"),
      };
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(otherThread));
      const failure = yield* runtime
        .resumeThread({ providerThread: otherThread })
        .pipe(Effect.flip);
      assert.equal(failure._tag, "ProviderAdapterResumeThreadError");
      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: ProviderTurnId.make("settled-turn"),
        requestRuntimeRestart: true,
      });
      yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" && event.providerSession.status === "stopped",
      );
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
      let dispatched = false;
      yield* offer.dispatchIfCurrent!(
        Effect.sync(() => {
          dispatched = true;
        }),
      );
      assert.isFalse(dispatched);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["archive", "stop", "transport death"] as const)(
    "retiring a wake by %s cancels visible dialogs and invalidates its offer",
    (retirement) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* fake.emit({ type: "agent_start" });
        const offer = yield* Queue.take(offers);
        yield* fake.emit({
          type: "extension_ui_request",
          id: "wake-dialog",
          method: "confirm",
          title: "Continue background work?",
        });
        const dialog = yield* takeEvent((event) => event.type === "runtime_request.updated");
        assert.isTrue(dialog.type === "runtime_request.updated");
        if (dialog.type !== "runtime_request.updated") return;
        assert.isNull(dialog.runtimeRequest.providerTurnId);
        if (retirement === "archive") yield* offer.clearIfCurrent!();
        else if (retirement === "stop") {
          yield* runtime.interruptTurn({
            providerThread,
            providerTurnId: ProviderTurnId.make("settled-turn"),
            requestRuntimeRestart: true,
          });
        } else yield* fake.closeStdout;
        let requestCancelled = false;
        let nodeCancelled = false;
        let itemCancelled = false;
        yield* takeEvent((event) => {
          if (
            event.type === "runtime_request.updated" &&
            event.runtimeRequest.id === dialog.runtimeRequest.id
          )
            requestCancelled = event.runtimeRequest.status === "cancelled";
          if (event.type === "node.updated" && event.node.id === dialog.runtimeRequest.nodeId)
            nodeCancelled = event.node.status === "cancelled";
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.nodeId === dialog.runtimeRequest.nodeId
          )
            itemCancelled = event.turnItem.status === "cancelled";
          return (
            event.type === "provider_session.updated" &&
            event.providerSession.status ===
              (retirement === "transport death" ? "error" : "stopped")
          );
        });
        assert.isTrue(requestCancelled, "Retired wake left a pending runtime request");
        assert.isTrue(nodeCancelled);
        assert.isTrue(itemCancelled);
        assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
        let dispatched = false;
        yield* offer.dispatchIfCurrent!(
          Effect.sync(() => {
            dispatched = true;
          }),
        );
        assert.isFalse(dispatched);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("stops provider-initiated work that has no T3 turn owner", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });

      yield* fake.emit({ type: "agent_start" });

      const sessionError = yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" && event.providerSession.status === "error",
      );
      assert.isTrue(
        sessionError.type === "provider_session.updated" &&
          sessionError.providerSession.lastError?.includes("invisible tool execution") === true,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["session", "process"] as const)("cleans up detached work on Pi %s exit", (exit) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const scopeStopped = yield* Deferred.make<void>();
      let processReleased = false;
      const stopped: Array<{ unit: string; processReleased: boolean }> = [];
      yield* Effect.gen(function* () {
        yield* openRuntime({
          ...fake,
          spawner: ChildProcessSpawner.make((command) =>
            Effect.acquireRelease(
              fake.spawner
                .spawn(command)
                .pipe(
                  Effect.map((child) =>
                    ChildProcessSpawner.makeHandle({ ...child, exitCode: Deferred.await(exited) }),
                  ),
                ),
              () =>
                Effect.sync(() => {
                  processReleased = true;
                }),
            ),
          ),
        });
        assert.deepStrictEqual(stopped, []);
        if (exit === "process") {
          // Stdout stays open as it would for a child holding the inherited pipe.
          yield* Deferred.succeed(exited, ChildProcessSpawner.ExitCode(19));
          yield* Deferred.await(scopeStopped);
          assert.isFalse(processReleased);
        }
      }).pipe(
        Effect.scoped,
        Effect.provideService(AgentScope, {
          ...AgentScope.defaultValue(),
          wrap: ({ command, args }) =>
            Effect.succeed({ command, args, unit: "t3code-pi-test.scope" }),
          stop: (unit) =>
            Effect.sync(() => void stopped.push({ unit, processReleased })).pipe(
              Effect.andThen(Deferred.succeed(scopeStopped, undefined)),
              Effect.asVoid,
            ),
        }),
      );
      assert.deepStrictEqual(stopped, [
        { unit: "t3code-pi-test.scope", processReleased: exit === "session" },
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("ends the session as stopped when Pi exits while no turn is running", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const adapter = yield* makeAdapter(fake, "");
      const runtime = yield* adapter.openSession({
        threadId: THREAD_ID,
        providerSessionId: SESSION_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const statuses: Array<{ status: string; lastError: string | null | undefined }> = [];
      const drained = yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === "provider_session.updated")
              statuses.push({
                status: event.providerSession.status,
                lastError: event.providerSession.lastError,
              });
          }),
        ),
        Effect.exit,
        Effect.forkScoped,
      );
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.closeStdout;
      const exit = yield* Fiber.join(drained);
      assert.isTrue(Exit.isSuccess(exit));
      assert.deepEqual(statuses.at(-1), { status: "stopped", lastError: null });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("counts a running Pi for port discovery until its session closes", () =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      let running = 0;
      yield* Effect.gen(function* () {
        yield* openRuntime(yield* makeFakePi);
        assert.equal(running, 1);
      }).pipe(
        Effect.scoped,
        Effect.provideService(ProviderHost.ProviderHost, {
          ...host,
          trackAgent: () => {
            running += 1;
            return () => {
              running -= 1;
            };
          },
        }),
      );
      assert.equal(running, 0);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("gives notify and extension-error items distinct ids in each thread", () =>
    Effect.gen(function* () {
      const itemIds = new Set<string>();
      for (const threadId of [THREAD_ID, ThreadId.make("thread-pi-test-2")]) {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake, "default", threadId);
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "Hello pi",
          undefined,
          1,
          threadId,
        );
        yield* fake.takeRequest("prompt");
        yield* fake.emit({
          type: "extension_ui_request",
          id: "ui-notify",
          method: "notify",
          message: "note",
        });
        yield* fake.emit({ type: "extension_error", extensionPath: "/ext/a.ts", error: "boom" });
        for (const prefix of ["notify:", "extension-error:"]) {
          const item = yield* takeEvent(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId?.startsWith(prefix) === true,
          );
          if (item.type === "turn_item.updated") itemIds.add(item.turnItem.id);
        }
      }
      assert.equal(itemIds.size, 4);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("injects the T3 MCP extension and bearer when a session exists", () =>
    Effect.gen(function* () {
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-pi-mcp"),
        threadId: THREAD_ID,
        providerSessionId: "mcp-session-pi",
        providerInstanceId: PI_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer secret-pi-token",
        browserToolsAvailable: true,
      });
      const fake = yield* makeFakePi;
      yield* openRuntime(fake);
      const spawn = fake.lastSpawn();
      assert.isTrue(spawn.args.includes("--extension"));
      const extensions = spawn.args.flatMap((arg, index) =>
        arg === "--extension" ? [spawn.args[index + 1]] : [],
      );
      assert.isFalse(spawn.args.includes("--no-extensions"));
      assert.isTrue(extensions.some((path) => path?.endsWith("pi-t3-mcp-extension.ts")));
      assert.equal(spawn.env.T3_MCP_URL, "http://127.0.0.1:43123/mcp");
      assert.equal(spawn.env.T3_MCP_BEARER_TOKEN, "secret-pi-token");
      assert.equal(spawn.env.T3_PI_RUNTIME_MODE, "full-access");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a resume while a turn is active", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const error = yield* runtime.resumeThread({ providerThread }).pipe(Effect.flip);
      assert.equal(error._tag, "ProviderAdapterResumeThreadError");
      assert.match(String(error.cause), /while a turn is active/);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("creates a distinct native session after a failed resume", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.vetoNextSwitch();
      yield* runtime.resumeThread({ providerThread }).pipe(Effect.flip);
      const replacement = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
        existingProviderThread: { ...providerThread, nativeThreadRef: null },
      });
      assert.equal(replacement.id, providerThread.id);
      assert.notEqual(
        replacement.nativeThreadRef?.nativeId,
        providerThread.nativeThreadRef?.nativeId,
      );
      assert.equal(
        fake.allRequests().filter((request) => request.type === "new_session").length,
        1,
      );
      yield* startTurn(runtime, replacement, "default");
      yield* fake.takeRequest("prompt");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["veto", "same identity"] as const)(
    "rejects a replacement with %s",
    (invalidReplacement) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        if (invalidReplacement === "veto") fake.vetoNextNewSession();
        else fake.queueState({ sessionFile: FAKE_SESSION_FILE });
        const error = yield* runtime
          .ensureThread({
            threadId: THREAD_ID,
            modelSelection: modelSelection("default"),
            runtimePolicy,
            existingProviderThread: { ...providerThread, nativeThreadRef: null },
          })
          .pipe(Effect.flip);
        assert.equal(error._tag, "ProviderAdapterEnsureThreadError");
        assert.match(
          String(error.cause),
          invalidReplacement === "veto" ? /cancelled/ : /distinct session/,
        );
        yield* startTurn(runtime, providerThread, "default").pipe(Effect.flip);
        assert.isFalse(fake.allRequests().some((request) => request.type === "prompt"));
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("forks a resumed session recorded in another cwd into the runtime cwd", () =>
    Effect.gen(function* () {
      const host = yield* ProviderHost.ProviderHost;
      const fileSystem = yield* FileSystem.FileSystem;
      const fake = yield* makeFakePi;
      const forkFake = yield* makeFakePi;
      const forkFile = "/fake/forked-into-worktree.jsonl";
      const { runtime } = yield* openRuntime(fake, "default", THREAD_ID, SESSION_ID, forkFake);
      // A relative --session-dir makes Pi report a cwd-relative file; another cwd must not reread it.
      fake.queueState({ sessionFile: ".pi-sessions/source.jsonl" });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      assert.equal(
        providerThread.nativeThreadRef?.nativeId,
        (yield* Path.Path).resolve(host.paths.cwd, ".pi-sessions/source.jsonl"),
      );
      const dir = yield* fileSystem.makeTempDirectoryScoped();
      const sessionAt = (sessionCwd: string) =>
        Effect.gen(function* () {
          const file = `${dir}/${sessionCwd.length}.jsonl`;
          yield* fileSystem.writeFileString(
            file,
            `${JSON.stringify({ type: "session", version: 3, id: "s", cwd: sessionCwd })}\n{}\n`,
          );
          return {
            ...providerThread,
            nativeThreadRef: { driver: PI_PROVIDER, nativeId: file, strength: "strong" as const },
          };
        });
      const lastSwitch = () =>
        fake.allRequests().findLast((request) => request.type === "switch_session")?.sessionPath;

      const sameCwd = yield* sessionAt(host.paths.cwd);
      yield* runtime.resumeThread({ providerThread: sameCwd });
      assert.equal(lastSwitch(), sameCwd.nativeThreadRef?.nativeId);
      assert.isFalse(forkFake.allRequests().some((request) => request.type === "get_state"));

      const otherCwd = yield* sessionAt(`${host.paths.cwd}-original-checkout`);
      forkFake.queueState({ sessionFile: forkFile });
      fake.queueState({ sessionFile: forkFile });
      const resumed = yield* runtime.resumeThread({ providerThread: otherCwd });
      const args = forkFake.lastSpawn().args;
      assert.equal(args[args.indexOf("--fork") + 1], otherCwd.nativeThreadRef?.nativeId);
      assert.equal(lastSwitch(), forkFile);
      assert.equal(resumed.nativeThreadRef?.nativeId, forkFile);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("tracks the session file a user extension switches to during a turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      assert.equal(providerThread.nativeThreadRef?.nativeId, FAKE_SESSION_FILE);
      const childFile = "/fake/extension-child.jsonl";

      yield* startTurn(runtime, providerThread, "default", [], "/handoff", undefined, 1);
      yield* fake.takeRequest("prompt");
      fake.reloadExtensions(childFile);
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* takeEvent((event) => event.type === "turn.terminal");

      yield* startTurn(runtime, providerThread, "default", [], "prompt B", undefined, 2);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      const idle = yield* takeEvent(
        (event) =>
          event.type === "provider_thread.updated" &&
          event.providerThread.status === "idle" &&
          event.providerThread.nativeThreadRef?.nativeId === childFile,
      );
      yield* takeEvent((event) => event.type === "turn.terminal");

      assert.equal(
        idle.type === "provider_thread.updated"
          ? idle.providerThread.nativeThreadRef?.nativeId
          : undefined,
        childFile,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { change: { model: "openai/model-b", thinking: "minimal" }, setModels: 2 },
    { change: { thinking: "minimal" }, setModels: 1 },
  ])(
    "reapplies the selection after an extension changes it natively (%o)",
    ({ change, setModels }) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const selection: ModelSelection = {
          instanceId: PI_INSTANCE_ID,
          model: "anthropic/model-a",
          options: [{ id: "thinking", value: "high" }],
        };
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: selection,
          runtimePolicy,
        });
        yield* startTurn(
          runtime,
          providerThread,
          "anthropic/model-a",
          [],
          "/preset fast",
          selection,
        );
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        fake.changeNatively(change);
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");

        yield* startTurn(runtime, providerThread, "anthropic/model-a", [], "Next", selection, 2);
        yield* fake.takeRequest("prompt");
        assert.deepEqual(fake.promptModels, ["anthropic/model-a", "anthropic/model-a"]);
        assert.deepEqual(fake.promptThinkingLevels, ["high", "high"]);
        assert.equal(
          fake.allRequests().filter((request) => request["type"] === "set_model").length,
          setModels,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["abort", "runtime restart"] as const)(
    "keeps the extension's session file when its handoff turn is stopped (%s)",
    (stop) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread, "default", [], "/handoff");
        yield* fake.takeRequest("prompt");
        const running = yield* takeEvent((event) => event.type === "provider_turn.updated");
        if (running.type !== "provider_turn.updated") return yield* Effect.die("Missing turn");
        const childFile = "/fake/extension-child.jsonl";
        fake.reloadExtensions(childFile);
        fake.setStreaming(true);
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* runtime.interruptTurn({
          providerThread,
          providerTurnId: running.providerTurn.id,
          requestRuntimeRestart: stop === "runtime restart",
        });
        if (stop === "abort") {
          fake.setStreaming(false);
          yield* fake.emit({ type: "agent_settled", aborted: true });
        }
        const idle = yield* takeEvent(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "idle",
        );
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.equal(
          terminal.type === "turn.terminal" ? terminal.status : undefined,
          "interrupted",
        );
        assert.equal(
          idle.type === "provider_thread.updated"
            ? idle.providerThread.nativeThreadRef?.nativeId
            : undefined,
          childFile,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("reports resuming while Pi switches to the thread's session", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.queueState({ sessionFile: "/fake/other-session.jsonl" });
      yield* runtime.resumeThread({ providerThread });
      yield* fake.takeRequest("switch_session");
      const phases: Array<string | null> = [];
      for (let index = 0; index < 2; index += 1) {
        const event = yield* takeEvent(
          (candidate) => candidate.type === "provider_session.updated",
        );
        if (event.type === "provider_session.updated") {
          phases.push(event.providerSession.startupPhase ?? null);
        }
      }
      assert.deepEqual(phases, ["resume", null]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("retires an interrupted switch before accepting further requests", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.deferNextLifecycle("switch_session");
      const resumed = yield* runtime.resumeThread({ providerThread }).pipe(Effect.forkChild);
      yield* fake.takeRequest("switch_session");
      yield* Fiber.interrupt(resumed);
      yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" && event.providerSession.status === "error",
      );
      yield* runtime
        .ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
          existingProviderThread: { ...providerThread, nativeThreadRef: null },
        })
        .pipe(Effect.flip);
      assert.isFalse(fake.allRequests().some((request) => request.type === "new_session"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("creates a fresh native session after a resume Pi rejects", () =>
    Effect.gen(function* () {
      // Pi rejects an unreadable session file; the adapter then terminates that Pi process.
      const failing = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request.type === "switch_session"
            ? {
                ...response,
                success: false,
                error: "Session file is not a valid pi session",
              }
            : response,
        ),
      );
      const replacement = yield* makeFakePi;
      let spawnCount = 0;
      const fake = {
        ...failing,
        spawner: ChildProcessSpawner.make((command) =>
          ++spawnCount === 1 ? failing.spawner.spawn(command) : replacement.spawner.spawn(command),
        ),
      };
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      failing.queueState({ sessionFile: "/fake/other-session.jsonl" });
      yield* runtime.resumeThread({ providerThread }).pipe(Effect.flip);

      // The turn's recovery path starts the thread over in a new native session.
      const fresh = yield* runtime
        .ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
          existingProviderThread: { ...providerThread, nativeThreadRef: null },
        })
        .pipe(Effect.result);
      assert.equal(
        fresh._tag === "Failure" ? String(fresh.failure.cause) : "succeeded",
        "succeeded",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not hold prompts for a replaced Pi's unfinished compaction", () =>
    Effect.gen(function* () {
      const failing = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request.type === "switch_session"
            ? { ...response, success: false, error: "Session file is not a valid pi session" }
            : response,
        ),
      );
      const replacement = yield* makeFakePi;
      let spawnCount = 0;
      const fake = {
        ...failing,
        spawner: ChildProcessSpawner.make((command) =>
          ++spawnCount === 1 ? failing.spawner.spawn(command) : replacement.spawner.spawn(command),
        ),
      };
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* failing.emit({ type: "compaction_start", reason: "manual" });
      // The dialog proves the pump observed compaction_start.
      yield* failing.emit({
        type: "extension_ui_request",
        id: "detached-compaction-dialog",
        method: "confirm",
        title: "Continue?",
      });
      yield* takeEvent((event) => event.type === "runtime_request.updated");
      failing.queueState({ sessionFile: "/fake/other-session.jsonl" });
      yield* runtime.resumeThread({ providerThread }).pipe(Effect.flip);

      const fresh = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
        existingProviderThread: { ...providerThread, nativeThreadRef: null },
      });
      yield* startTurn(runtime, fresh);
      yield* replacement.takeRequest("prompt");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("budgets legacy native history with Pi's selected model capacity", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.queueState({
        sessionFile: FAKE_SESSION_FILE,
        model: { provider: "anthropic", id: "large", contextWindow: 1_000_000 },
      });
      fake.queueModels([{ provider: "anthropic", id: "small", contextWindow: 32_000 }]);
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const budget = (model: string) =>
        handoffBudget({
          tokenCap: 16_000,
          userText: "$handoff",
          attachments: [],
          providerThread,
          nativeContextEstimate: 307_543,
          modelContextWindow: runtime.getModelContextWindow?.(modelSelection(model)),
        });
      assert.equal(budget("default"), 64_000);
      assert.equal(budget("anthropic/large"), 64_000);
      assert.equal(runtime.getModelContextWindow?.(modelSelection("anthropic/small")), 32_000);
      assert.equal(budget("anthropic/small"), 0);
      assert.isUndefined(runtime.getModelContextWindow?.(modelSelection("anthropic/unknown")));
      assert.isUndefined(
        runtime.getModelContextWindow?.({
          instanceId: ProviderInstanceId.make("other-pi"),
          model: "anthropic/large",
        }),
      );
      fake.queueState({
        sessionFile: "/fake/replacement.jsonl",
        model: { provider: "anthropic", id: "small", contextWindow: 32_000 },
      });
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
        existingProviderThread: { ...providerThread, nativeThreadRef: null },
      });
      assert.equal(runtime.getModelContextWindow?.(modelSelection("default")), 32_000);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("adopts the run's provider thread identity even when Pi starts slowly", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const now = yield* DateTime.now;
      const placeholder: OrchestrationV2ProviderThread = {
        id: ProviderThreadId.make("thread:provider:pi:native-thread:pending:run:thread-pi-test:1"),
        driver: PI_PROVIDER,
        providerInstanceId: PI_INSTANCE_ID,
        providerSessionId: SESSION_ID,
        appThreadId: THREAD_ID,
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
      fake.deferNextState();
      const registering = yield* runtime
        .ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
          existingProviderThread: placeholder,
        })
        .pipe(Effect.forkChild);
      yield* fake.takeRequest("get_state");
      yield* TestClock.adjust(Duration.seconds(20));
      const sessionFile = (yield* Path.Path).resolve(FAKE_SESSION_FILE);
      yield* fake.resolveDeferredState(recordedIdleState(sessionFile));
      const providerThread = yield* Fiber.join(registering);
      assert.equal(providerThread.id, placeholder.id);
      assert.equal(providerThread.nativeThreadRef?.nativeId, sessionFile);
      assert.isFalse(fake.allRequests().some((request) => request.type === "new_session"));
      const updated = yield* takeEvent((event) => event.type === "provider_thread.updated");
      assert.isTrue(
        updated.type === "provider_thread.updated" && updated.providerThread.id === placeholder.id,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("selects the provider and id Pi reported when either contains a slash", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const hub = "hub=https://hub.example:8318/v1";
      fake.queueModels([{ provider: "openrouter", id: "openrouter/auto" }]);
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });

      yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "First",
        modelSelection("openrouter/openrouter/auto"),
      );
      const openRouterRequest = yield* fake.takeRequest("set_model");
      assert.deepEqual(
        { provider: openRouterRequest["provider"], modelId: openRouterRequest["modelId"] },
        { provider: "openrouter", modelId: "openrouter/auto" },
      );
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      fake.queueModels([
        { provider: "openrouter", id: "openrouter/auto" },
        { provider: hub, id: "claude-haiku-4-5" },
      ]);
      yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Second",
        modelSelection(`${hub}/claude-haiku-4-5`),
        2,
      );
      const hubRequest = yield* fake.takeRequest("set_model");
      assert.deepEqual(
        { provider: hubRequest["provider"], modelId: hubRequest["modelId"] },
        { provider: hub, modelId: "claude-haiku-4-5" },
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["anthropic/model-b", "default"])(
    "preserves explicit thinking when switching models to %s in the same runtime",
    (targetModel) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        fake.queueState({
          model: { provider: "anthropic", id: "model-b" },
          thinkingLevel: "high",
          sessionFile: FAKE_SESSION_FILE,
        });
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        const selection = (model: string): ModelSelection => ({
          instanceId: PI_INSTANCE_ID,
          model,
          options: [{ id: "thinking", value: "high" }],
        });

        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "First",
          selection("anthropic/model-a"),
        );
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");

        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "Second",
          selection(targetModel),
          2,
        );
        yield* fake.takeRequest("prompt");
        assert.deepEqual(fake.promptThinkingLevels, ["high", "high"]);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("applies the selected service tier without changing thinking", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const turn = (text: string, serviceTier: string | undefined, ordinal: number) =>
        Effect.gen(function* () {
          yield* startTurn(
            runtime,
            providerThread,
            "default",
            [],
            text,
            {
              instanceId: PI_INSTANCE_ID,
              model: "columbia-codex/gpt-6.1-sol",
              options: [
                { id: "thinking", value: "high" },
                ...(serviceTier === undefined ? [] : [{ id: "serviceTier", value: serviceTier }]),
              ],
            },
            ordinal,
          );
          while (String((yield* fake.takeRequest("prompt"))["message"]).startsWith("/")) {}
          yield* fake.emit({ type: "agent_start" });
          yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
          yield* fake.emit({ type: "agent_settled" });
          yield* takeEvent((event) => event.type === "turn.terminal");
        });

      yield* turn("Fast", "priority", 1);
      fake.reloadExtensions();
      yield* turn("Still fast", "priority", 2);
      yield* turn("Ultrafast", "ultrafast", 3);
      fake.omitPromptDisposition();
      yield* turn("Standard", "default", 4);
      yield* turn("Unset", undefined, 5);

      assert.deepEqual(fake.promptServiceTiers, ["priority", "priority", "ultrafast", null, null]);
      assert.deepEqual(fake.promptThinkingLevels, ["high", "high", "high", "high", "high"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  // Extensions such as pi-claude-code run `claude auth status` (allowed 20 s) inside set_model.
  it.effect("starts the turn when Pi answers set_model after a slow extension hook", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });

      fake.deferNextModelSelection();
      const starting = yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Hello pi",
        modelSelection("anthropic/claude-sonnet"),
      ).pipe(Effect.exit, Effect.forkChild);
      const modelRequest = yield* fake.takeRequest("set_model");
      yield* TestClock.adjust(Duration.seconds(20));
      yield* fake.emit({
        type: "response",
        id: modelRequest["id"],
        command: "set_model",
        success: true,
        data: { provider: "anthropic", id: "claude-sonnet" },
      });

      const started = yield* Fiber.join(starting);
      assert.equal(started._tag, "Success");
      assert.equal((yield* fake.takeRequest("prompt"))["message"], "Hello pi");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true, "previous"] as const)(
    "resets applied thinking when returning to Pi default (failed first restore: %s)",
    (failFirstRestore) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        fake.queueState({
          model: { provider: "xai", id: "grok-4.6" },
          thinkingLevel: "medium",
          sessionFile: FAKE_SESSION_FILE,
          sessionId: "abc",
        });
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });

        yield* startTurn(runtime, providerThread, "default", [], "Hello pi", {
          instanceId: PI_INSTANCE_ID,
          model: "anthropic/model-a",
          options: [{ id: "thinking", value: "high" }],
        });
        const modelRequest = yield* fake.takeRequest("set_model");
        assert.equal(modelRequest["provider"], "anthropic");
        assert.equal(modelRequest["modelId"], "model-a");
        const levelRequest = yield* fake.takeRequest("set_thinking_level");
        assert.equal(levelRequest["level"], "high");
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");

        if (failFirstRestore) {
          fake.failNextThinking();
          const result = yield* startTurn(
            runtime,
            providerThread,
            "default",
            [],
            "Hello pi",
            {
              instanceId: PI_INSTANCE_ID,
              model: "default",
            },
            2,
          ).pipe(Effect.exit);
          assert.equal(result._tag, "Failure");
          yield* fake.takeRequest("set_model");
          yield* fake.takeRequest("set_thinking_level");
        }

        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "Hello pi",
          {
            instanceId: PI_INSTANCE_ID,
            model: failFirstRestore === "previous" ? "anthropic/model-a" : "default",
            ...(failFirstRestore === "previous"
              ? { options: [{ id: "thinking", value: "high" }] }
              : {}),
          },
          2,
        );
        yield* fake.takeRequest("prompt");
        assert.deepEqual(fake.promptThinkingLevels, [
          "high",
          failFirstRestore === "previous" ? "high" : "medium",
        ]);
        assert.deepEqual(fake.promptModels, [
          "anthropic/model-a",
          failFirstRestore === "previous" ? "anthropic/model-a" : "xai/grok-4.6",
        ]);
        const replayModel = fake
          .allRequests()
          .findLast((request) => request["type"] === "set_model")!;
        assert.equal(
          replayModel["provider"],
          failFirstRestore === "previous" ? "anthropic" : "xai",
        );
        assert.equal(
          replayModel["modelId"],
          failFirstRestore === "previous" ? "model-a" : "grok-4.6",
        );
        const resetLevel = fake
          .allRequests()
          .findLast((request) => request["type"] === "set_thinking_level")!;
        assert.equal(resetLevel["level"], failFirstRestore === "previous" ? "high" : "medium");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { historical: false, label: "the latest turn" },
    { historical: true, label: "a historical turn" },
  ])("natively forks $label into an independent session", ({ historical }) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const forkFake = yield* makeFakePi;
      const forkFile = "/fake/forked.jsonl";
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        forkFake,
      );
      const source = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const turn = (ordinal: number): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(`turn-${ordinal}`),
        providerThreadId: source.id,
        nodeId: NodeId.make(`node-${ordinal}`),
        runAttemptId: null,
        nativeTurnRef: { driver: PI_PROVIDER, nativeId: `u${ordinal}`, strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: null,
        completedAt: null,
      });
      forkFake.queueState({ sessionFile: forkFile });
      fake.queueState({ sessionFile: forkFile });
      const target = ThreadId.make("fork-target");
      const forked = yield* runtime.forkThread({
        sourceProviderThread: source,
        sourceProviderTurns: historical ? [turn(1), turn(2)] : [turn(1)],
        providerTurnId: turn(1).id,
        targetThreadId: target,
      });
      assert.equal(forked.appThreadId, target);
      assert.equal(forked.nativeThreadRef?.nativeId, forkFile);
      assert.notEqual(forked.id, source.id);
      assert.equal(source.nativeThreadRef?.nativeId, FAKE_SESSION_FILE);
      const args = forkFake.lastSpawn().args;
      assert.equal(args[args.indexOf("--fork") + 1], FAKE_SESSION_FILE);
      assert.include(args, "--no-extensions");
      assert.include(args, "--no-tools");
      assert.notInclude(args, "--no-session");
      assert.deepEqual(
        forkFake
          .allRequests()
          .filter((request) => request.type === "fork")
          .map((request) => request.entryId),
        historical ? ["u2"] : [],
      );
      assert.isFalse(
        fake.allRequests().some((request) => request.type === "fork" || request.type === "clone"),
      );
      const adopted = { ...forked, id: ProviderThreadId.make("pending-fork-row") };
      yield* startTurn(runtime, adopted, "default", [], "Continue", undefined, 1, target);
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_settled" });
      const updated = yield* takeEvent(
        (event) =>
          event.type === "provider_thread.updated" && event.providerThread.appThreadId === target,
      );
      assert.isTrue(
        updated.type === "provider_thread.updated" && updated.providerThread.id === adopted.id,
      );
      yield* takeEvent((event) => event.type === "turn.terminal");
      yield* runtime.resumeThread({ providerThread: adopted });
      assert.equal(
        fake.allRequests().findLast((request) => request.type === "switch_session")?.sessionPath,
        forkFile,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("natively forks before a turn whose start entry was never captured", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const forkFake = yield* makeFakePi;
      const forkFile = "/fake/forked.jsonl";
      const { runtime } = yield* openRuntime(fake, "default", THREAD_ID, SESSION_ID, forkFake);
      const source = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const forkAtFirst = (turns: ReadonlyArray<OrchestrationV2ProviderTurn>) =>
        runtime.forkThread({
          sourceProviderThread: source,
          sourceProviderTurns: turns,
          providerTurnId: turns[0]!.id,
          targetThreadId: ThreadId.make("fork-target"),
        });
      const forkedEntries = () =>
        forkFake
          .allRequests()
          .filter((request) => request.type === "fork")
          .map((request) => request.entryId);

      // A later prompt cannot stand in for a cancelled turn that ended before it landed.
      forkFake.queueEntries(UNCAPTURED_TURN_TREE);
      const unresolved = yield* forkAtFirst(
        uncapturedTurns(source.id, { startedAt: 60, completedAt: 100 }),
      ).pipe(Effect.result);
      assert.deepEqual(forkedEntries(), []);
      assert.equal(unresolved._tag, "Failure");

      forkFake.queueEntries(UNCAPTURED_TURN_TREE);
      forkFake.queueState({ sessionFile: forkFile });
      fake.queueState({ sessionFile: forkFile });
      const forked = yield* forkAtFirst(
        uncapturedTurns(source.id, { startedAt: 100, completedAt: 200 }),
      );
      assert.equal(forked.nativeThreadRef?.nativeId, forkFile);
      assert.deepEqual(forkedEntries(), ["u2"]);
      assert.isFalse(fake.allRequests().some((request) => request.type === "fork"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("natively forks before a running turn whose start entry was not captured yet", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const forkFake = yield* makeFakePi;
      const forkFile = "/fake/forked.jsonl";
      const { runtime } = yield* openRuntime(fake, "default", THREAD_ID, SESSION_ID, forkFake);
      const source = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      // Turn 2 is still in flight, so it has no end to bound the session-tree search.
      const turns = uncapturedTurns(source.id, { startedAt: 100, completedAt: 200 }).map((turn) =>
        turn.ordinal === 2 ? { ...turn, status: "running" as const, completedAt: null } : turn,
      );
      forkFake.queueEntries(UNCAPTURED_TURN_TREE);
      forkFake.queueState({ sessionFile: forkFile });
      fake.queueState({ sessionFile: forkFile });

      const result = yield* runtime
        .forkThread({
          sourceProviderThread: source,
          sourceProviderTurns: turns,
          providerTurnId: turns[0]!.id,
          targetThreadId: ThreadId.make("fork-target"),
        })
        .pipe(Effect.exit);
      assert.isTrue(
        Exit.isSuccess(result),
        `forking turn 1 while turn 2 runs must locate turn 2's prompt in the session tree, got: ${
          Exit.isFailure(result) ? Cause.pretty(result.cause) : ""
        }`,
      );
      if (!Exit.isSuccess(result)) return;
      assert.equal(result.value.nativeThreadRef?.nativeId, forkFile);

      const forkedEntries = forkFake
        .allRequests()
        .filter((request) => request.type === "fork")
        .map((request) => request.entryId);
      // Pi keeps only the fork entry's ancestors, so u2 (not steer2) drops all of turn 2.
      assert.deepEqual(forkedEntries, ["u2"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("presents explicitly namespaced MCP extension tools", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      for (const type of ["tool_execution_start", "tool_execution_end"]) {
        yield* fake.emit({
          type,
          toolCallId: "weather-call",
          toolName: "mcp__weather__get_weather",
          args: { city: "Berlin" },
          result: { content: [{ type: "text", text: "Sunny" }] },
          isError: false,
        });
        const event = yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
        );
        if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Expected an MCP tool item");
        assert.equal(event.turnItem.title, "get weather");
        assert.equal(
          event.turnItem.status,
          type === "tool_execution_start" ? "running" : "completed",
        );
        assert.deepEqual(event.turnItem.toolSource, {
          key: "mcp:weather",
          name: "weather",
          kind: "integration",
        });
        assert.deepEqual(event.turnItem.input, { city: "Berlin" });
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps ended tools terminal when background progress arrives later", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      for (const isError of [false, true]) {
        const toolCallId = isError ? "failed-task" : "completed-task";
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId,
          toolName: "task",
          isError,
          result: { content: [{ type: "text", text: "dispatch settled" }] },
        });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === toolCallId,
        );
        yield* fake.emit({
          type: "tool_execution_update",
          toolCallId,
          toolName: "task",
          partialResult: { content: [{ type: "text", text: "Background task complete." }] },
        });
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: `barrier-${toolCallId}`,
          toolName: "marker",
          result: { content: [] },
        });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === `barrier-${toolCallId}`,
        );
        const latest = observed.findLast(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === toolCallId,
        );
        assert.isTrue(latest?.type === "turn_item.updated");
        if (latest?.type !== "turn_item.updated") return;
        assert.equal(latest.turnItem.status, isError ? "failed" : "completed");
        assert.isNotNull(latest.turnItem.completedAt);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("nests tools called through another tool under their caller", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const takeToolEvents = Effect.fnUntraced(function* (toolCallId: string) {
        const node = yield* takeEvent(
          (event) =>
            event.type === "node.updated" && event.node.nativeItemRef?.nativeId === toolCallId,
        );
        const item = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === toolCallId,
        );
        if (node.type !== "node.updated" || item.type !== "turn_item.updated")
          return yield* Effect.die("Expected tool node and item events");
        return { node: node.node, item: item.turnItem };
      });

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_code",
        toolName: "codemode",
        args: { code: "await read({ path: 'a.ts' })" },
      });
      const caller = yield* takeToolEvents("call_code");
      assert.equal(caller.node.parentNodeId, caller.node.rootNodeId);
      assert.isNull(caller.item.parentItemId);

      // Pi tags every phase, so an update that arrives before its start still nests.
      const phases = [
        { type: "tool_execution_update", partialResult: { content: [] }, status: "running" },
        { type: "tool_execution_start", args: { path: "a.ts" }, status: "running" },
        {
          type: "tool_execution_end",
          isError: true,
          result: { content: [{ type: "text", text: "ENOENT" }] },
          status: "failed",
        },
      ] as const;
      for (const { status, ...phase } of phases) {
        yield* fake.emit({
          ...phase,
          toolCallId: "call_code/1",
          toolName: "read",
          parentToolCallId: "call_code",
        });
        const nested = yield* takeToolEvents("call_code/1");
        assert.equal(nested.node.status, status);
        assert.equal(nested.node.parentNodeId, caller.node.id);
        assert.equal(nested.item.parentItemId, caller.item.id);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("settles nested tool calls that finish after their turn settles", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const takeToolEvents = Effect.fnUntraced(function* (toolCallId: string) {
        const node = yield* takeEvent(
          (event) =>
            event.type === "node.updated" && event.node.nativeItemRef?.nativeId === toolCallId,
        );
        const item = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === toolCallId,
        );
        if (node.type !== "node.updated" || item.type !== "turn_item.updated")
          return yield* Effect.die("Expected tool node and item events");
        return { node: node.node, item: item.turnItem };
      });

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_code",
        toolName: "codemode",
        args: { code: 'background("audit", () => tools.subagent({ prompt: "check" }))' },
      });
      const caller = yield* takeToolEvents("call_code");

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_code/1",
        toolName: "subagent",
        parentToolCallId: "call_code",
        args: { prompt: "check" },
      });
      const started = yield* takeToolEvents("call_code/1");
      assert.equal(started.item.status, "running");
      // While turn 1 is still active, an in-turn tool is not yet outlived background work.
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);

      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_code",
        toolName: "codemode",
        isError: false,
        result: { content: [{ type: "text", text: "Script completed" }] },
      });
      yield* takeToolEvents("call_code");

      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");

      const otherThread = { ...providerThread, id: ProviderThreadId.make("other-provider-thread") };
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      assert.isTrue(yield* runtime.hasPendingBackgroundWorkForThread!(providerThread));
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(otherThread));

      yield* fake.emit({
        type: "tool_execution_update",
        toolCallId: "call_code/1",
        toolName: "subagent",
        parentToolCallId: "call_code",
        partialResult: { content: [{ type: "text", text: "halfway" }] },
      });
      const updated = yield* takeToolEvents("call_code/1");
      assert.equal(updated.item.status, "running");
      assert.equal(updated.item.runId, started.item.runId);
      assert.equal(updated.item.providerTurnId, started.item.providerTurnId);

      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_code/1",
        toolName: "subagent",
        parentToolCallId: "call_code",
        isError: false,
        result: { content: [{ type: "text", text: "all good" }] },
      });
      const finished = yield* takeToolEvents("call_code/1");
      assert.equal(finished.node.status, "completed");
      assert.equal(finished.item.status, "completed");
      assert.equal(finished.item.id, started.item.id);
      assert.equal(finished.item.runId, started.item.runId);
      assert.equal(finished.item.providerTurnId, started.item.providerTurnId);
      assert.equal(finished.item.parentItemId, caller.item.id);
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
      assert.isFalse(yield* runtime.hasPendingBackgroundWorkForThread!(providerThread));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "routes late tool_execution_end to its originating turn during a buffered wake or newer turn",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const offers =
          yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          undefined,
          {
            offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
          },
        );
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        const takeToolItem = (toolCallId: string) =>
          takeEvent(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === toolCallId,
          ).pipe(
            Effect.flatMap((event) =>
              event.type === "turn_item.updated"
                ? Effect.succeed(event.turnItem)
                : Effect.die("Expected turn_item.updated"),
            ),
          );

        yield* startTurn(runtime, providerThread, "default", [], "first", undefined, 1);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "tool_execution_start",
          toolCallId: "call_code",
          toolName: "codemode",
          args: { code: "background()" },
        });
        yield* takeToolItem("call_code");
        yield* fake.emit({
          type: "tool_execution_start",
          toolCallId: "call_code/1",
          toolName: "subagent",
          parentToolCallId: "call_code",
          args: { prompt: "one" },
        });
        const firstStarted = yield* takeToolItem("call_code/1");
        yield* fake.emit({
          type: "tool_execution_start",
          toolCallId: "call_code/2",
          toolName: "subagent",
          parentToolCallId: "call_code",
          args: { prompt: "two" },
        });
        const secondStarted = yield* takeToolItem("call_code/2");
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "call_code",
          toolName: "codemode",
          isError: false,
          result: { content: [{ type: "text", text: "ok" }] },
        });
        yield* takeToolItem("call_code");
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");

        // A native wake begins buffering before the second turn adopts it.
        yield* fake.emit({ type: "agent_start" });
        const offer = yield* Queue.take(offers);
        assert.equal(offer.delivery, "adapter_buffered");

        // call_code/1 finishes while pendingWake is buffered: it must settle immediately on turn 1.
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "call_code/1",
          toolName: "subagent",
          parentToolCallId: "call_code",
          isError: false,
          result: { content: [{ type: "text", text: "done 1" }] },
        });
        const firstFinished = yield* takeToolItem("call_code/1");
        assert.equal(firstFinished.status, "completed");
        assert.equal(firstFinished.runId, firstStarted.runId);
        assert.equal(firstFinished.providerTurnId, firstStarted.providerTurnId);

        // Now turn 2 adopts the wake; call_code/2 finishing during turn 2 must still settle on turn 1.
        yield* offer.dispatchIfCurrent!(Effect.void);
        yield* startTurn(
          runtime,
          providerThread,
          "default",
          [],
          "wake",
          undefined,
          2,
          THREAD_ID,
          true,
        );
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "call_code/2",
          toolName: "subagent",
          parentToolCallId: "call_code",
          isError: false,
          result: { content: [{ type: "text", text: "done 2" }] },
        });
        const secondFinished = yield* takeToolItem("call_code/2");
        assert.equal(secondFinished.status, "completed");
        assert.equal(secondFinished.runId, secondStarted.runId);
        assert.equal(secondFinished.providerTurnId, secondStarted.providerTurnId);

        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "keeps native and MCP images available to the shared asset reader with typed results",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        const image = {
          type: "image",
          mimeType: "image/png",
          data: Buffer.alloc(64 * 1024, 0x61).toString("base64"),
        };
        const note = "Read image file [image/png]";
        const content = [{ type: "text", text: note }, image];
        const structured = { count: 2, ready: true, paths: ["one.png", "two.png"] };
        const scriptResult = { content, structuredContent: { threadId: "child-thread" } };
        const cases = [
          {
            toolName: "read",
            args: { path: "@/workspace/screens/shot.png" },
            result: { content, structuredContent: { ...image, note } },
            expected: { content },
          },
          {
            toolName: "image_generate",
            result: { content, structuredContent: structured },
            expected: { content, structuredContent: structured },
          },
          {
            toolName: "mcp__cox__preview_snapshot",
            result: {
              content,
              structuredContent: scriptResult,
              details: { server: "cox", tool: "preview_snapshot" },
            },
            expected: { content, structuredContent: { threadId: "child-thread" } },
          },
          {
            toolName: "structured_tool",
            result: { content: [], structuredContent: [false, 2, null, { ready: true }] },
            expected: { content: [], structuredContent: [false, 2, null, { ready: true }] },
          },
          {
            toolName: "mcp__custom__extension",
            result: { content, structuredContent: { content: ["domain content"], ready: true } },
            expected: { content, structuredContent: { content: ["domain content"], ready: true } },
          },
          {
            toolName: "mcp__cox__preview_snapshot",
            result: {
              content: [
                { type: "text", text: "first" },
                { type: "text", text: "second" },
              ],
              structuredContent: {
                content: [
                  { type: "text", text: "first" },
                  { type: "text", text: "second" },
                ],
              },
              details: { server: "cox", tool: "preview_snapshot" },
            },
            expected: {
              content: [
                { type: "text", text: "first" },
                { type: "text", text: "second" },
              ],
            },
          },
        ];
        for (const [index, test] of cases.entries()) {
          for (const phase of ["update", "end"] as const) {
            yield* fake.emit({
              type: `tool_execution_${phase}`,
              toolCallId: `image-${index}`,
              toolName: test.toolName,
              ...("args" in test ? { args: test.args } : {}),
              ...(phase === "end" ? { result: test.result } : { partialResult: test.result }),
              isError: false,
            });
            const event = yield* takeEvent(
              (event) =>
                event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
            );
            if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
              return yield* Effect.die("Expected an image tool item");
            assert.equal(event.turnItem.status, phase === "end" ? "completed" : "running");
            assert.deepEqual(event.turnItem.output, test.expected);
            assert.deepEqual(
              toolOutputImages(event.turnItem.output),
              test.expected.content.some((block) => block.type === "image")
                ? [{ mimeType: "image/png", data: image.data }]
                : [],
            );
            if (index === 0) {
              assert.equal(turnItemOutputText(event.turnItem), note);
              assert.equal(event.turnItem.viewedImagePath, "/workspace/screens/shot.png");
            }
            if (index === 5) assert.equal(turnItemOutputText(event.turnItem), "first\nsecond");
            if (index === 2) {
              assert.deepEqual(compactDynamicToolOutput(event.turnItem.output), {
                threadId: "child-thread",
              });
              assert.equal(JSON.stringify(event.turnItem.output).split(image.data).length - 1, 1);
            }
          }
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "keeps large tool text readable, drops identical read mirrors, and bounds structured values",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        const text = "hello\nworld\n" + "🙂".repeat(40_000);
        const content = [{ type: "text", text }];
        const cases = [
          { content, structuredContent: text },
          { content, structuredContent: { oversized: "x".repeat(128 * 1024) } },
          { content, structuredContent: Array.from({ length: 10_000 }, () => 1) },
          {
            content,
            structuredContent: Array.from({ length: 40 }).reduce<unknown>(
              (nested) => ({ nested }),
              null,
            ),
          },
        ];
        for (const [index, result] of cases.entries()) {
          yield* fake.emit({
            type: "tool_execution_end",
            toolCallId: `structured-${index}`,
            toolName: "read",
            result,
            isError: true,
          });
          const event = yield* takeEvent(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
          );
          if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
            return yield* Effect.die("Expected a tool item");
          assert.equal(event.turnItem.status, "failed");
          assert.notProperty(event.turnItem.output, "structuredContent");
          const displayed = turnItemOutputText(event.turnItem);
          if (index === 0) {
            assert.equal(event.turnItem.output, text);
            assert.equal(displayed, text);
          } else {
            assert.equal(
              displayed,
              text + "\nStructured output omitted because it exceeds the stored result limit.",
            );
            assert.deepEqual(Object.keys(event.turnItem.output as object), ["content"]);
          }
        }
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "distinct-metadata",
          toolName: "read",
          result: { content, structuredContent: { path: "read.ts", ready: true } },
        });
        const event = yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
        );
        if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
          return yield* Effect.die("Expected a tool item");
        assert.deepEqual(event.turnItem.output, {
          content,
          structuredContent: { path: "read.ts", ready: true },
        });
        assert.equal(turnItemOutputText(event.turnItem), text);
        const note = "Read image file [image/png]";
        const image = { type: "image", data: "AAAA", mimeType: "image/png" };
        const imageContent = [{ type: "text", text: note }, image];
        for (const structuredContent of [
          { ...image, note, width: 1200 },
          { ...image, note: "A distinct note" },
          { ...image, note, data: "AQID" },
        ]) {
          yield* fake.emit({
            type: "tool_execution_end",
            toolCallId: "distinct-image-metadata",
            toolName: "read",
            result: { content: imageContent, structuredContent },
          });
          const event = yield* takeEvent(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
          );
          if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
            return yield* Effect.die("Expected a read image tool item");
          assert.deepEqual(event.turnItem.output, { content: imageContent, structuredContent });
          assert.equal(turnItemOutputText(event.turnItem), note);
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "delivers realistic MCP screenshots through the bridge, JSONL transport, and adapter",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        for (const size of [3.25 * 1024 * 1024, 10 * 1024 * 1024]) {
          const pixels = Buffer.alloc(size, 0x61);
          const data = pixels.toString("base64");
          const content = [
            { type: "text", text: "Screenshot captured" },
            { type: "image", data, mimeType: "image/png" },
          ];
          const metadata = { screenshot: { width: 1200, height: 800 }, ready: true };
          const bridge = yield* Effect.promise(() =>
            loadMcpBridge({ modern: true, result: { content, structuredContent: metadata } }),
          );
          const tool = bridge.tools.find((tool) => tool.name === "mcp__cox__preview_snapshot")!;
          const result = yield* Effect.promise(() => tool.execute("screenshot", {}));
          assert.deepEqual(result.structuredContent, { content, structuredContent: metadata });
          yield* fake.emit(
            {
              type: "tool_execution_end",
              toolCallId: "screenshot",
              toolName: tool.name,
              result,
              isError: false,
            },
            64 * 1024,
          );
          yield* fake.emit({
            type: "tool_execution_end",
            toolCallId: "after-screenshot",
            toolName: "marker",
            result: { content: [{ type: "text", text: "after" }] },
          });
          const event = yield* takeEvent(
            (event) => event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool",
          );
          if (event.type !== "turn_item.updated" || event.turnItem.type !== "dynamic_tool")
            return yield* Effect.die("Expected a screenshot tool item");
          assert.equal(event.turnItem.toolName, tool.name);
          assert.equal(event.turnItem.status, "completed");
          assert.deepEqual(event.turnItem.output, { content, structuredContent: metadata });
          assert.equal(
            turnItemOutputText(event.turnItem),
            "Screenshot captured\n" + JSON.stringify(metadata, null, 2),
          );
          const image = toolOutputImages(event.turnItem.output)[0];
          assert.equal(image?.mimeType, "image/png");
          assert.deepEqual(Buffer.from(image!.data!, "base64"), pixels);
          yield* takeEvent(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.toolName === "marker",
          );
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("observes official subagent results without inventing child threads", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({
        type: "tool_execution_update",
        toolCallId: "call_sub",
        toolName: "subagent",
        partialResult: {
          content: [{ type: "text", text: "(running...)" }],
          details: {
            mode: "single",
            results: [
              {
                agent: "scout",
                task: "map the repo",
                exitCode: 0,
                stderr: "",
                sessionFile: "/ignored/custom-extension-session.jsonl",
                messages: [
                  { role: "assistant", content: [{ type: "text", text: "scanning files" }] },
                ],
              },
            ],
          },
        },
      });
      const running = yield* takeEvent(
        (event) => event.type === "subagent.updated" && event.subagent.status === "running",
      );
      assert.isTrue(
        running.type === "subagent.updated" &&
          running.subagent.title === "scout" &&
          running.subagent.prompt === "map the repo" &&
          running.subagent.progress === "scanning files" &&
          running.subagent.childThreadId === null,
      );

      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_sub",
        toolName: "subagent",
        isError: false,
        result: {
          content: [{ type: "text", text: "done" }],
          details: {
            mode: "single",
            results: [
              {
                agent: "scout",
                description: "Map the repository",
                task: "map the repo",
                exitCode: 0,
                stopReason: "stop",
                stderr: "",
                messages: [
                  { role: "assistant", content: [{ type: "text", text: "repo has one file" }] },
                ],
              },
            ],
          },
        },
      });
      const doneCard = yield* takeEvent(
        (event) => event.type === "subagent.updated" && event.subagent.status === "completed",
      );
      assert.isTrue(
        doneCard.type === "subagent.updated" &&
          doneCard.subagent.title === "scout · Map the repository" &&
          doneCard.subagent.result === "repo has one file" &&
          doneCard.subagent.childThreadId === null,
      );
      const subagentItem = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "subagent" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        subagentItem.type === "turn_item.updated" &&
          subagentItem.turnItem.type === "subagent" &&
          subagentItem.turnItem.childThreadId === null,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps Cox native Pi child work alive after its coordinator fails", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const nativeRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
        driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
        label: "OMO",
        connect: makePiRpcConnection,
        buildLaunch: buildPiRpcLaunch,
        materializeExtension: materializePiT3McpExtension,
        nativeSubagents: { requestName: "cox.omo.tasks" },
      };
      const tasks = (status: "running" | "completed", updatedAt: string) =>
        omoTaskEvent(
          {
            parent_session_id: "main",
            tasks: [
              {
                task_id: "st_scout",
                agent_type: "scout",
                description: "Inspect fixtures",
                status,
                updated_at: updatedAt,
              },
            ],
          },
          FAKE_SESSION_FILE,
        )!;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        nativeRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit(tasks("running", "2026-11-12T09:00:00Z"));
      const running = yield* takeEvent((event) => event.type === "subagent.updated");
      assert.isTrue(running.type === "subagent.updated" && running.subagent.status === "running");
      yield* fake.emit({
        type: "message_end",
        message: { role: "assistant", stopReason: "error", errorMessage: "Rate limited" },
      });
      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(
        terminal.type === "turn.terminal" &&
          terminal.status === "failed" &&
          terminal.childTurnsContinue === true,
      );
      yield* fake.emit(tasks("completed", "2026-11-12T09:00:01Z"));
      const completed = yield* takeEvent((event) => event.type === "subagent.updated");
      assert.isTrue(
        completed.type === "subagent.updated" && completed.subagent.status === "completed",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const settleAsyncRunAfterTurn = Effect.fnUntraced(function* (
    fake: FakePi,
    continuationRequests?: PiAdapterV2Options["continuationRequests"],
  ) {
    const { runtime, takeEvent } = yield* openRuntime(
      fake,
      "default",
      THREAD_ID,
      SESSION_ID,
      undefined,
      continuationRequests,
    );
    const providerThread = yield* runtime.ensureThread({
      threadId: THREAD_ID,
      modelSelection: modelSelection("default"),
      runtimePolicy,
    });
    yield* startTurn(runtime, providerThread);
    yield* fake.takeRequest("prompt");
    yield* fake.emit({ type: "agent_start" });
    const emitSnapshot = (state: string) =>
      fake.emit({
        type: "extension_ui_request",
        id: `widget-${state}`,
        method: "setWidget",
        widgetKey: "subagent-async",
        widgetLines: [
          `PI_SUBAGENT_ASYNC_JSON:${JSON.stringify({
            kind: "pi-subagents.async-status-snapshot",
            version: 1,
            generatedAt: 2_000,
            runs: [
              {
                id: "run-1",
                kind: "single",
                state,
                children: [{ id: "step-1", kind: "step", state, agent: "delegate" }],
              },
            ],
          })}`,
        ],
      });
    yield* emitSnapshot("running");
    yield* fake.emit({
      type: "tool_execution_end",
      toolCallId: "call_async",
      toolName: "subagent",
      isError: false,
      result: {
        content: [{ type: "text", text: "Async run started: run-1" }],
        details: { asyncId: "run-1", results: [] },
      },
    });
    const started = yield* takeEvent((event) => event.type === "background_work.updated");
    assert.isTrue(started.type === "background_work.updated" && started.pending);
    yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
    yield* fake.emit({ type: "agent_settled" });
    yield* takeEvent((event) => event.type === "turn.terminal");
    yield* emitSnapshot("complete");
    return { runtime, takeEvent };
  });

  it.effect("keeps an idle session's settled async run pending until Pi's completion wake", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const offers =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const { runtime, takeEvent } = yield* settleAsyncRunAfterTurn(fake, {
        offer: (request) => Queue.offer(offers, request).pipe(Effect.asVoid),
      });
      // pi-subagents delivers the result to an idle parent as a wake shortly after it settles.
      yield* fake.emit({ type: "agent_start" });
      const offer = yield* Queue.take(offers);
      const next = yield* takeEvent(
        (event) =>
          event.type === "background_work.updated" ||
          (event.type === "provider_session.updated" && event.providerSession.status === "running"),
      );
      assert.equal(next.type, "provider_session.updated", "released before the wake started");
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      yield* offer.dispatchIfCurrent!(Effect.void);
      const released = yield* takeEvent((event) => event.type === "background_work.updated");
      assert.isTrue(released.type === "background_work.updated" && !released.pending);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("releases a settled async run when Pi never wakes the idle session", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* settleAsyncRunAfterTurn(fake);
      // Pi events are handled in order, so this status shows the snapshot was handled.
      yield* fake.emit({
        type: "extension_ui_request",
        id: "status-barrier",
        method: "setStatus",
        statusKey: "barrier",
        statusText: "done",
      });
      yield* takeEvent(
        (event) =>
          event.type === "provider_session.updated" &&
          (event.providerSession.extensionStatuses ?? []).some(
            (status) => status.key === "barrier",
          ),
      );
      assert.isTrue(yield* runtime.hasPendingBackgroundWork!);
      yield* TestClock.adjust(Duration.seconds(5));
      const released = yield* takeEvent((event) => event.type === "background_work.updated");
      assert.isTrue(released.type === "background_work.updated" && !released.pending);
      assert.isFalse(yield* runtime.hasPendingBackgroundWork!);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("persists edit patches and write content on file change items", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const patch = "--- @a.ts\n+++ @a.ts\n@@ -1 +1 @@\n-old\n+new\n";
      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_edit",
        toolName: "edit",
        args: { path: "@a.ts", edits: [{ oldText: "old", newText: "new" }] },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_edit",
        toolName: "edit",
        isError: false,
        result: {
          content: [{ type: "text", text: "Successfully replaced 1 block(s) in @a.ts." }],
          details: { diff: "-1 old\n+1 new", patch, firstChangedLine: 1 },
        },
      });
      const edit = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        edit.type === "turn_item.updated" &&
          edit.turnItem.type === "file_change" &&
          edit.turnItem.fileName === "a.ts" &&
          edit.turnItem.diffStr === "--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      );

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_write",
        toolName: "write",
        args: { path: "@@b.ts", content: "export {};\n" },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_write",
        toolName: "write",
        isError: false,
        result: { content: [{ type: "text", text: "Successfully wrote to @@b.ts" }] },
      });
      const write = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        write.type === "turn_item.updated" &&
          write.turnItem.type === "file_change" &&
          write.turnItem.fileName === "@b.ts" &&
          write.turnItem.newStr === "export {};\n",
      );

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "call_edit_failed",
        toolName: "edit",
        args: { path: "c.ts", edits: [{ oldText: "missing", newText: "new" }] },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "call_edit_failed",
        toolName: "edit",
        isError: true,
        result: { content: [{ type: "text", text: "Could not find the text in c.ts." }] },
      });
      const failedEdit = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "failed",
      );
      assert.isTrue(
        failedEdit.type === "turn_item.updated" &&
          failedEdit.turnItem.type === "file_change" &&
          failedEdit.turnItem.diffStr === "Could not find the text in c.ts.",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("shows literal and matched file paths reported by Pi 1.11 tools", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        undefined,
        undefined,
        Effect.succeed("1.11.0"),
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const variantPatch = "--- existing file.ts\n+++ existing file.ts\n@@ -1 +1 @@\n-old\n+new\n";
      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "edit-variant",
        toolName: "edit",
        args: { path: "existing\u00a0file.ts", edits: [{ oldText: "old", newText: "new" }] },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "edit-variant",
        toolName: "edit",
        isError: false,
        result: {
          content: [
            { type: "text", text: "Successfully replaced 1 block(s) in existing file.ts." },
          ],
          details: { diff: "-1 old\n+1 new", patch: variantPatch, firstChangedLine: 1 },
        },
      });
      const variant = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        variant.type === "turn_item.updated" &&
          variant.turnItem.type === "file_change" &&
          variant.turnItem.fileName === "existing file.ts" &&
          variant.turnItem.diffStr === variantPatch,
      );

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "write-literal",
        toolName: "write",
        args: { path: "@@b.ts", content: "export {};\n" },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "write-literal",
        toolName: "write",
        isError: false,
        result: { content: [{ type: "text", text: "Successfully wrote to @@b.ts" }] },
      });
      const write = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        write.type === "turn_item.updated" &&
          write.turnItem.type === "file_change" &&
          write.turnItem.fileName === "@@b.ts" &&
          write.turnItem.newStr === "export {};\n",
      );

      const literalPatch = "--- @a.ts\n+++ @a.ts\n@@ -1 +1 @@\n-old\n+new\n";
      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "edit-literal",
        toolName: "edit",
        args: { path: "@a.ts", edits: [{ oldText: "old", newText: "new" }] },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "edit-literal",
        toolName: "edit",
        isError: false,
        result: {
          content: [{ type: "text", text: "Successfully replaced 1 block(s) in @a.ts." }],
          details: { diff: "-1 old\n+1 new", patch: literalPatch, firstChangedLine: 1 },
        },
      });
      const literal = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "file_change" &&
          event.turnItem.status === "completed",
      );
      assert.isTrue(
        literal.type === "turn_item.updated" &&
          literal.turnItem.type === "file_change" &&
          literal.turnItem.fileName === "@a.ts" &&
          literal.turnItem.diffStr === literalPatch,
      );

      const image = {
        type: "image",
        mimeType: "image/png",
        data: Buffer.alloc(64, 0x61).toString("base64"),
      };
      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "read-variant",
        toolName: "read",
        args: { path: "existing\u00a0shot.png" },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "read-variant",
        toolName: "read",
        isError: false,
        result: {
          content: [{ type: "text", text: "Read image file existing shot.png [image/png]" }, image],
        },
      });
      const read = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed" &&
          event.turnItem.toolName === "read",
      );
      assert.isTrue(
        read.type === "turn_item.updated" &&
          read.turnItem.type === "dynamic_tool" &&
          read.turnItem.viewedImagePath === "existing shot.png",
      );

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "read-plain-text",
        toolName: "read",
        args: { path: "README.md" },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "read-plain-text",
        toolName: "read",
        isError: false,
        result: {
          content: [{ type: "text", text: "Read image file other.png [image/png]\n# Project" }],
        },
      });
      const plainText = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed" &&
          event.turnItem.toolName === "read",
      );
      assert.isTrue(
        plainText.type === "turn_item.updated" &&
          plainText.turnItem.type === "dynamic_tool" &&
          plainText.turnItem.viewedImagePath === undefined,
      );

      yield* fake.emit({
        type: "tool_execution_start",
        toolCallId: "read-plain-image-extension",
        toolName: "read",
        args: { path: "requested.png" },
      });
      yield* fake.emit({
        type: "tool_execution_end",
        toolCallId: "read-plain-image-extension",
        toolName: "read",
        isError: false,
        result: {
          content: [{ type: "text", text: "Read image file other.png [image/png]\nnot an image" }],
        },
      });
      const plainImageExtension = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed" &&
          event.turnItem.toolName === "read",
      );
      assert.isTrue(
        plainImageExtension.type === "turn_item.updated" &&
          plainImageExtension.turnItem.type === "dynamic_tool" &&
          plainImageExtension.turnItem.viewedImagePath === "requested.png",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])("follows an extension rewind with summarize=%s", (summarize) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const root = { type: "model_change", id: "root", parentId: null };
      const user = (id: string, parentId: string) => ({
        type: "message",
        id,
        parentId,
        message: { role: "user", content: [{ type: "text", text: id }] },
      });
      const reply = (id: string, parentId: string) => ({
        type: "message",
        id,
        parentId,
        message: { role: "assistant", content: [] },
      });
      fake.queueEntries({ entries: [root], leafId: "root" });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const settle = Effect.fnUntraced(function* (
        text: string,
        runOrdinal: number,
        ...listings: ReadonlyArray<unknown>
      ) {
        yield* startTurn(runtime, providerThread, "default", [], text, undefined, runOrdinal);
        yield* fake.takeRequest("prompt");
        for (const listing of listings) fake.queueEntries(listing);
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        if (!text.startsWith("/")) {
          yield* fake.emit({ type: "agent_start" });
          yield* fake.emit({ type: "agent_settled" });
        }
        const turn = yield* takeEvent(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        const thread = yield* takeEvent(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "idle",
        );
        yield* takeEvent((event) => event.type === "turn.terminal");
        return {
          turnRef:
            turn.type === "provider_turn.updated" ? turn.providerTurn.nativeTurnRef : undefined,
          head:
            thread.type === "provider_thread.updated"
              ? thread.providerThread.nativeConversationHeadRef?.nativeId
              : undefined,
          retained:
            thread.type === "provider_thread.updated" ? thread.retainedNativeTurnIds : undefined,
        };
      });

      yield* settle("prompt A", 1, {
        entries: [user("uA", "root"), reply("aA", "uA")],
        leafId: "aA",
      });
      const promptB = yield* settle("prompt B", 2, {
        entries: [user("uB", "aA"), reply("aB", "uB")],
        leafId: "aB",
      });
      assert.equal(promptB.turnRef?.nativeId, "uB");
      assert.isUndefined(promptB.retained);

      const rewoundLeaf = summarize ? "summary" : "aA";
      const summary = summarize ? [{ type: "branch_summary", id: "summary", parentId: "aA" }] : [];
      const rewind = yield* settle(
        "/rewind",
        3,
        { entries: summary, leafId: rewoundLeaf },
        {
          entries: [
            root,
            user("uA", "root"),
            reply("aA", "uA"),
            user("uB", "aA"),
            reply("aB", "uB"),
            ...summary,
          ],
          leafId: rewoundLeaf,
        },
      );
      assert.deepEqual(rewind.retained, ["uA"]);
      assert.equal(rewind.head, rewoundLeaf);
      if (summarize) {
        assert.equal(rewind.turnRef?.strength, "weak");
      } else {
        assert.isNull(rewind.turnRef);
      }

      const promptC = yield* settle("prompt C", 4, {
        entries: [
          ...(summarize ? [] : [user("uB", "aA"), reply("aB", "uB")]),
          user("uC", rewoundLeaf),
          reply("aC", "uC"),
        ],
        leafId: "aC",
      });
      assert.deepEqual(promptC.turnRef, {
        driver: PI_PROVIDER,
        nativeId: "uC",
        strength: "strong",
      });
      assert.isUndefined(promptC.retained);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("reports cached input as a share of input in live and completed token usage", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.queueState({
        sessionFile: FAKE_SESSION_FILE,
        model: { provider: "anthropic", id: "large", contextWindow: 1_000_000 },
      });
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      // Pi's message usage counts uncached input, cache reads and cache writes separately.
      const usage = { input: 6, cacheRead: 40_101, cacheWrite: 10_561, output: 123 };
      // Session stats total every message in the session, not this turn.
      fake.queueStats({
        tokens: {
          input: 1_206,
          cacheRead: 90_202,
          cacheWrite: 60_622,
          output: 250,
          total: 152_280,
        },
        contextUsage: { tokens: 50_791, contextWindow: 1_000_000 },
      });
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* fake.emit({
        type: "message_update",
        usage: { ...usage, totalTokens: 50_791 },
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "ok" },
      });
      const live = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.tokenUsage !== undefined,
      );
      assert.deepInclude(
        live.type === "provider_turn.updated" ? live.providerTurn.tokenUsage : undefined,
        { inputTokens: 50_668, cachedInputTokens: 40_101 },
      );
      yield* fake.emit({ type: "agent_settled" });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert.deepInclude(
        completed.type === "provider_turn.updated" ? completed.providerTurn.tokenUsage : undefined,
        { inputTokens: 50_668, cachedInputTokens: 40_101 },
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["turn window", "full tree"] as const)(
    "finishes a turn whose %s has a parentId cycle",
    (cycleIn) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const root = { type: "model_change", id: "root", parentId: null };
        const cycle = [
          { type: "message", id: "x", parentId: "y", message: { role: "user", content: [] } },
          { type: "message", id: "y", parentId: "x", message: { role: "assistant", content: [] } },
        ];
        fake.queueEntries({ entries: [root], leafId: "root" });
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread, "default", [], "prompt", undefined, 1);
        yield* fake.takeRequest("prompt");
        if (cycleIn === "turn window") {
          fake.queueEntries({ entries: cycle, leafId: "x" });
        } else {
          fake.queueEntries({ entries: [], leafId: "x" });
          fake.queueEntries({ entries: [root, ...cycle], leafId: "x" });
        }
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        const thread = yield* takeEvent(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "idle",
        );
        assert.isUndefined(
          thread.type === "provider_thread.updated" ? thread.retainedNativeTurnIds : null,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["missing parent", "invalid parent", "duplicate id"] as const)(
    "does not reconcile malformed session entries: %s",
    (malformed) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const root = { type: "model_change", id: "root", parentId: null };
        fake.queueEntries({ entries: [root], leafId: "root" });
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        const entry = {
          type: "message",
          id: "x",
          message: { role: "user", content: [] },
          ...(malformed === "missing parent"
            ? {}
            : { parentId: malformed === "invalid parent" ? 42 : null }),
        };
        fake.queueEntries({ entries: [], leafId: "x" });
        fake.queueEntries({
          entries: [
            root,
            entry,
            ...(malformed === "duplicate id" ? [{ ...entry, parentId: "root" }] : []),
          ],
          leafId: "x",
        });
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        yield* takeEvent(
          (event) =>
            event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
        );
        const thread = yield* takeEvent(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "idle",
        );
        assert.isUndefined(
          thread.type === "provider_thread.updated" ? thread.retainedNativeTurnIds : null,
        );
        yield* takeEvent((event) => event.type === "turn.terminal");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([false, true])(
    "does not publish a whitespace-only text block (completes after a stream flush: %s)",
    (outlivesFlush) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_start", contentIndex: 0 },
        });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "\n\n" },
        });
        if (outlivesFlush) yield* TestClock.adjust(Duration.millis(120));
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "\n\n" },
        });
        yield* fake.emit({ type: "message_end", message: { role: "assistant" } });
        yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Answer" },
        });
        yield* fake.emit({ type: "message_end", message: { role: "assistant" } });
        yield* fake.emit({ type: "agent_settled" });
        const message = yield* takeEvent((event) => event.type === "message.updated");
        assert.equal(message.type === "message.updated" && message.message.text, "Answer");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not reconcile a replacement session tree as a native rewind", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.queueEntries({
        entries: [{ type: "model_change", id: "old-leaf", parentId: null }],
        leafId: "old-leaf",
      });
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const finish = Effect.fnUntraced(function* () {
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        const update = yield* takeEvent(
          (event) =>
            event.type === "provider_thread.updated" && event.providerThread.status === "idle",
        );
        yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isUndefined(
          update.type === "provider_thread.updated" ? update.retainedNativeTurnIds : null,
        );
      });
      fake.queueEntries({ entries: [] });
      yield* finish();
      fake.queueEntries({
        entries: [
          {
            type: "message",
            id: "new-user",
            parentId: null,
            message: { role: "user", content: [] },
          },
        ],
        leafId: "new-user",
      });
      yield* finish();
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rolls back past turns that left nothing in the session tree", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const turn = (ordinal: number, entryId: string | null): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(`turn-${ordinal}`),
        providerThreadId: providerThread.id,
        nodeId: NodeId.make(`node-${ordinal}`),
        runAttemptId: null,
        nativeTurnRef:
          entryId === null ? null : { driver: PI_PROVIDER, nativeId: entryId, strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: null,
        completedAt: null,
      });
      const rollBackToFirst = (turns: ReadonlyArray<OrchestrationV2ProviderTurn>) =>
        runtime.rollbackThread({
          providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint-1"),
            appRunOrdinal: 1,
            providerTurn: turns[0]!,
          },
          providerThreadTurns: turns,
        });
      const forkedEntries = () =>
        fake
          .allRequests()
          .filter((request) => request.type === "fork")
          .map((request) => request.entryId);

      yield* rollBackToFirst([turn(1, "u1"), turn(2, null)]);
      assert.deepEqual(forkedEntries(), []);
      yield* rollBackToFirst([turn(1, "u1"), turn(2, null), turn(3, "u3")]);
      assert.deepEqual(forkedEntries(), ["u3"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    "captured handoff",
    "command-only handoff",
    "legacy uncaptured boundary",
    "adopted prompt",
    "retry after creating a recovery fork",
    "label before the discarded prompt",
    "conflicting prior fork",
    "captured boundary on a sibling branch",
    "dangling checkpoint parent",
    "different branch attached after recovery",
  ] as const)("restores a legacy checkpoint after a %s", (scenario) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const original = `${dir}/z-original.jsonl`;
      const switched = `${dir}/current.jsonl`;
      const priorFork = `${dir}/fork.jsonl`;
      const retained = TURN_ONE_ENTRIES;
      const labelled = scenario === "label before the discarded prompt";
      const retry = labelled || scenario === "retry after creating a recovery fork";
      const conflicting = scenario === "conflicting prior fork";
      const sibling = scenario === "captured boundary on a sibling branch";
      const changedBranch = scenario === "different branch attached after recovery";
      const handoff = sessionMessage(
        "u3",
        sibling || scenario === "dangling checkpoint parent" ? "a1b" : null,
        "user",
        180,
      );
      type Entry = { readonly id: string; readonly parentId: string | null; readonly type: string };
      const sessions = new Map<string, ReadonlyArray<Entry>>();
      const write = (file: string, entries: ReadonlyArray<Entry>) =>
        fs
          .writeFileString(
            file,
            [{ type: "session", version: 3 }, ...entries]
              .map((entry) => encodeJsonLine(entry))
              .join("\n") + "\n",
          )
          .pipe(Effect.tap(() => Effect.sync(() => sessions.set(file, entries))));
      const extra = sessionMessage("other", "a1b", "assistant", 45);
      const discarded = sessionMessage("discarded", labelled ? "label" : "a1b", "user", 160);
      const label = { type: "label", id: "label", parentId: "a1b", targetId: "a1", label: "keep" };
      yield* write(
        original,
        changedBranch
          ? [...retained, extra, discarded]
          : retry
            ? [...retained, ...(labelled ? [label] : []), discarded]
            : retained,
      );
      yield* write(
        switched,
        sibling
          ? [...retained, handoff, sessionMessage("sibling", null, "assistant", 28)]
          : scenario === "dangling checkpoint parent"
            ? [...retained.slice(1), handoff]
            : [handoff],
      );
      if (conflicting) yield* write(priorFork, [...retained, extra]);

      let liveFile = switched;
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.gen(function* () {
          const entries = sessions.get(liveFile) ?? [];
          switch (request.type) {
            case "get_state":
              return { ...response, data: recordedIdleState(liveFile) };
            case "get_entries":
              return {
                ...response,
                data: {
                  entries,
                  leafId:
                    changedBranch && liveFile === original ? "other" : (entries.at(-1)?.id ?? null),
                },
              };
            case "switch_session": {
              const file = request.sessionPath;
              if (typeof file !== "string" || !sessions.has(file))
                throw new Error("Pi switch requested an unknown fixture session");
              liveFile = file;
              return response;
            }
            case "fork": {
              let parentId = entries.find(({ id }) => id === request.entryId)?.parentId;
              assert.isDefined(parentId);
              const path: Array<Entry> = [];
              while (parentId !== null) {
                const entry = entries.find(({ id }) => id === parentId);
                assert.isDefined(entry);
                path.unshift(entry);
                parentId = entry.parentId;
              }
              // Like Pi, drop labels from the path and re-add them with new ids at the leaf.
              const branch: Array<Entry> = [];
              for (const entry of path.filter(({ type }) => type !== "label"))
                branch.push({ ...entry, parentId: branch.at(-1)?.id ?? null });
              for (const entry of path.filter(({ type }) => type === "label"))
                branch.push({
                  ...entry,
                  id: `${entry.id}-copy`,
                  parentId: branch.at(-1)?.id ?? null,
                });
              yield* write(priorFork, branch).pipe(Effect.orDie);
              liveFile = priorFork;
              return response;
            }
            default:
              return response;
          }
        }),
      );
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const [first, next] = uncapturedTurns(providerThread.id);
      assert.isDefined(first);
      assert.isDefined(next);
      const target = { ...first, startedAt: at(scenario === "adopted prompt" ? 20 : 0) };
      const boundary: OrchestrationV2ProviderTurn = {
        ...next,
        nativeTurnRef:
          scenario === "command-only handoff"
            ? null
            : scenario === "legacy uncaptured boundary"
              ? next.nativeTurnRef
              : { driver: PI_PROVIDER, strength: "strong", nativeId: "u3" },
        ...(scenario === "legacy uncaptured boundary"
          ? {}
          : {
              nativeThreadRef: { driver: PI_PROVIDER, strength: "strong", nativeId: switched },
            }),
      };
      const rewind = runtime.rollbackThread({
        providerThread: { ...providerThread, createdAt: at(0) },
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("legacy-checkpoint"),
          appRunOrdinal: target.ordinal,
          providerTurn: target,
        },
        providerThreadTurns: [target, boundary],
      });
      const requests = () =>
        fake.allRequests().flatMap((request) => {
          if (request.type === "switch_session")
            return [{ type: request.type, value: request.sessionPath }];
          if (request.type === "fork") return [{ type: request.type, value: request.entryId }];
          return [];
        });
      if (conflicting || changedBranch) {
        assert.equal((yield* rewind.pipe(Effect.result))._tag, "Failure");
        assert.deepEqual(
          requests(),
          changedBranch ? [{ type: "switch_session", value: original }] : [],
        );
        return;
      }
      const expected = retry || sibling ? priorFork : original;
      const assertRestored = ({ providerThread: restored }: Effect.Success<typeof rewind>) => {
        assert.equal(restored.nativeThreadRef?.nativeId, expected);
        assert.equal(restored.nativeConversationHeadRef?.nativeId, labelled ? "label-copy" : "a1b");
        assert.equal(liveFile, expected);
        assert.deepEqual(
          sessions.get(liveFile)?.filter(({ type }) => type !== "label"),
          retained,
        );
      };
      const expectedRequests = [
        ...(sibling ? [] : [{ type: "switch_session", value: original }]),
        ...(retry || sibling ? [{ type: "fork", value: sibling ? "u3" : "discarded" }] : []),
      ];
      assertRestored(yield* rewind);
      assert.deepEqual(requests(), expectedRequests);
      if (retry) {
        assertRestored(yield* rewind);
        assert.deepEqual(requests(), expectedRequests);
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rolls back past a turn whose start entry was never captured", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const rollBackToFirst = (turns: ReadonlyArray<OrchestrationV2ProviderTurn>) =>
        runtime.rollbackThread({
          providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint-1"),
            appRunOrdinal: 1,
            providerTurn: turns[0]!,
          },
          providerThreadTurns: turns,
        });
      const forkedEntries = () =>
        fake
          .allRequests()
          .filter((request) => request.type === "fork")
          .map((request) => request.entryId);

      fake.queueEntries(UNCAPTURED_TURN_TREE);
      const unresolved = yield* rollBackToFirst(
        uncapturedTurns(providerThread.id, { startedAt: 60, completedAt: 100 }),
      ).pipe(Effect.result);
      assert.deepEqual(forkedEntries(), []);
      assert.equal(unresolved._tag, "Failure");

      fake.queueEntries({ entries: TURN_ONE_ENTRIES, leafId: "a1b" });
      const missing = yield* rollBackToFirst(uncapturedTurns(providerThread.id)).pipe(
        Effect.result,
      );
      assert.deepEqual(forkedEntries(), []);
      assert.equal(missing._tag, "Failure");

      // An adopted wake precedes its T3 turn, but follows turn 1 and its steer.
      fake.queueEntries(UNCAPTURED_TURN_TREE);
      yield* rollBackToFirst(uncapturedTurns(providerThread.id));
      assert.deepEqual(forkedEntries(), ["u2"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("preserves inherited history when rolling back an uncaptured first turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const rollBackToStart = (startedAt: number) =>
        runtime.rollbackThread({
          providerThread: { ...providerThread, createdAt: at(50) },
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint-start"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [
            {
              ...uncapturedTurns(providerThread.id)[1]!,
              ordinal: 1,
              startedAt: at(startedAt),
            },
          ],
        });
      const forkedEntries = () =>
        fake
          .allRequests()
          .filter((request) => request.type === "fork")
          .map((request) => request.entryId);

      const entries = {
        entries: [
          ...TURN_ONE_ENTRIES,
          sessionMessage("u2", "a1b", "user", 100),
          sessionMessage("a2", "u2", "assistant", 120),
          sessionMessage("u3", "a2", "user", 160),
          sessionMessage("a3", "u3", "assistant", 180),
        ],
        leafId: "a3",
      };

      // The adopted wake precedes T3's first turn; its steer must be discarded with it.
      fake.queueEntries(entries);
      yield* rollBackToStart(150);
      assert.deepEqual(forkedEntries(), ["u2"]);

      fake.queueEntries(entries);
      yield* rollBackToStart(100);
      assert.deepEqual(forkedEntries(), ["u2", "u2"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    {
      checkpoint: "strong",
      ordinal: 2,
      handoff: "command",
      returnedPrompt: false,
      discarded: true,
    },
    { checkpoint: "strong", ordinal: 2, handoff: "prompt", returnedPrompt: true, discarded: true },
    {
      checkpoint: "command",
      ordinal: 2,
      handoff: "prompt",
      returnedPrompt: false,
      discarded: false,
    },
    { checkpoint: "weak", ordinal: 2, handoff: "prompt", returnedPrompt: false, discarded: false },
    {
      checkpoint: "command",
      ordinal: 1,
      handoff: "prompt",
      returnedPrompt: false,
      discarded: false,
    },
    { checkpoint: "weak", ordinal: 1, handoff: "prompt", returnedPrompt: true, discarded: true },
  ] as const)("restores the Pi checkpoint after a session round trip %j", (scenario) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const ref = (nativeId: string, strength: "strong" | "weak" = "strong") => ({
        driver: PI_PROVIDER,
        nativeId,
        strength,
      });
      const sessionFile = providerThread.nativeThreadRef!.nativeId!;
      const forkFile = "/fake/rewound.jsonl";
      const turn = (
        ordinal: number,
        nativeTurnRef: OrchestrationV2ProviderTurn["nativeTurnRef"],
        file = sessionFile,
      ): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(`turn-${ordinal}`),
        providerThreadId: providerThread.id,
        nodeId: NodeId.make(`node-${ordinal}`),
        runAttemptId: null,
        nativeTurnRef,
        nativeThreadRef: ref(file),
        ordinal,
        status: "completed",
        startedAt: at(ordinal * 50 - 50),
        completedAt: at(ordinal * 50),
      });
      const target = turn(
        scenario.ordinal,
        scenario.checkpoint === "strong"
          ? ref("u2")
          : scenario.checkpoint === "weak"
            ? ref("uncaptured", "weak")
            : null,
      );
      const retained =
        scenario.ordinal === 1 || scenario.checkpoint === "command"
          ? TURN_ONE_ENTRIES
          : [
              ...TURN_ONE_ENTRIES,
              sessionMessage("u2", "a1b", "user", 60),
              sessionMessage("a2", "u2", "assistant", 80),
            ];
      const retainedHead = retained.at(-1)!.id;
      const entries = [
        ...retained,
        ...(scenario.discarded
          ? [
              sessionMessage("discarded", retainedHead, "user", 110),
              sessionMessage("discarded-answer", "discarded", "assistant", 120),
            ]
          : []),
        ...(scenario.returnedPrompt ? [sessionMessage("u5", "discarded-answer", "user", 210)] : []),
      ];
      fake.setSessionEntries(entries, forkFile);
      const restored = yield* runtime.rollbackThread({
        providerThread,
        target: {
          type: "provider_turn",
          checkpointId: CheckpointId.make("checkpoint-1"),
          appRunOrdinal: target.ordinal,
          providerTurn: target,
        },
        providerThreadTurns: [
          ...(target.ordinal === 2 ? [turn(1, ref("u1"))] : []),
          target,
          turn(
            target.ordinal + 1,
            scenario.handoff === "prompt" ? ref("away") : null,
            "/fake/other.jsonl",
          ),
          turn(target.ordinal + 2, null, "/fake/clone.jsonl"),
          turn(target.ordinal + 3, null),
          ...(scenario.returnedPrompt ? [turn(target.ordinal + 4, ref("u5"))] : []),
        ],
      });
      const requests = fake.allRequests();
      assert.isFalse(requests.some((request) => request.type === "switch_session"));
      assert.deepEqual(
        requests.filter((request) => request.type === "fork").map((request) => request.entryId),
        scenario.discarded ? ["discarded"] : [],
      );
      assert.equal(
        restored.providerThread.nativeThreadRef?.nativeId,
        scenario.discarded ? forkFile : sessionFile,
      );
      assert.equal(restored.providerThread.nativeConversationHeadRef?.nativeId, retainedHead);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rolls back a persisted thread on a fresh runtime after its session was released", () =>
    Effect.gen(function* () {
      const providerThread = yield* Effect.scoped(
        Effect.gen(function* () {
          const previousFake = yield* makeFakePi;
          const { runtime: previousRuntime } = yield* openRuntime(previousFake);
          return yield* previousRuntime.ensureThread({
            threadId: THREAD_ID,
            modelSelection: modelSelection("default"),
            runtimePolicy,
          });
        }),
      );
      const sessionFile = providerThread.nativeThreadRef?.nativeId;
      assert.isDefined(sessionFile);
      assert.isNotNull(sessionFile);
      const turn = (ordinal: number, entryId: string): OrchestrationV2ProviderTurn => ({
        id: ProviderTurnId.make(`turn-${ordinal}`),
        providerThreadId: providerThread.id,
        nodeId: NodeId.make(`node-${ordinal}`),
        runAttemptId: null,
        nativeTurnRef: { driver: PI_PROVIDER, nativeId: entryId, strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: null,
        completedAt: null,
      });
      const turns = [turn(1, "u1"), turn(2, "u2")];

      const fake = yield* makeFakePi;
      const adapter = yield* makeAdapter(fake);
      const runtime = yield* adapter.openSession({
        threadId: THREAD_ID,
        providerSessionId: SESSION_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
        initialNativeThreadId: sessionFile,
      });
      const emitted = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) => Queue.offer(emitted, event)),
        Effect.forkScoped,
      );
      fake.queueState({ sessionFile });
      fake.queueState({ sessionFile: "/fake/rolled-back-session.jsonl" });
      const result = yield* runtime
        .rollbackThread({
          providerThread,
          target: {
            type: "provider_turn",
            checkpointId: CheckpointId.make("checkpoint-1"),
            appRunOrdinal: 1,
            providerTurn: turns[0]!,
          },
          providerThreadTurns: turns,
        })
        .pipe(Effect.result);

      assert.equal(
        result._tag,
        "Success",
        `rollback on a fresh Pi runtime failed: ${result._tag === "Failure" ? String(result.failure.cause) : ""}`,
      );
      const requests = fake.allRequests();
      const switchIndex = requests.findIndex(
        (request) => request.type === "switch_session" && request.sessionPath === sessionFile,
      );
      const forkIndex = requests.findIndex((request) => request.type === "fork");
      assert.isAtLeast(switchIndex, 0, "fresh runtime never switched to the persisted session");
      assert.isAbove(forkIndex, switchIndex, "fork ran before switching to the persisted session");
      assert.equal(requests[forkIndex]?.entryId, "u2");
      assert.isFalse(requests.some((request) => request.type === "prompt"));
      let firstThreadUpdate:
        | Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { readonly type: "provider_thread.updated" }
          >
        | undefined;
      while (firstThreadUpdate === undefined) {
        const event = yield* Queue.take(emitted);
        if (event.type === "provider_thread.updated") firstThreadUpdate = event;
      }
      assert.equal(
        firstThreadUpdate.providerThread.nativeThreadRef?.nativeId,
        "/fake/rolled-back-session.jsonl",
      );
      if (result._tag !== "Success") return;
      assert.equal(
        result.success.providerThread.nativeThreadRef?.nativeId,
        "/fake/rolled-back-session.jsonl",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("settles a command-only prompt from its deferred ack and idle probe", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "/command-only");
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-cmd",
        method: "notify",
        message: "Command finished\nwith details",
        notifyType: "info",
      });
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      const notice = yield* takeEvent(
        (event) =>
          (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") ||
          event.type === "turn.terminal",
      );
      assert.isTrue(
        notice.type === "turn_item.updated" &&
          notice.turnItem.type === "system_notice" &&
          notice.turnItem.status === "completed" &&
          notice.turnItem.message === "Command finished\nwith details",
      );
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("settles ordinary input handled by an extension and accepts the next prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.deferNextLifecycle("prompt");
      yield* startTurn(runtime, providerThread, "default", [], "Handled by an extension");
      yield* fake.takeRequest("prompt");
      fake.deferNextState();
      yield* fake.emit({
        type: "response",
        command: "prompt",
        success: true,
        data: { disposition: "handled" },
      });

      yield* fake.takeRequest("get_state").pipe(
        Effect.timeoutOrElse({
          duration: "2 seconds",
          orElse: () => Effect.sync(() => assert.fail("Handled prompt did not request idle state")),
        }),
      );
      assert.equal(runtime.providerSession.status, "running");
      yield* fake.resolveDeferredState({
        isStreaming: false,
        isCompacting: false,
        pendingMessageCount: 0,
      });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");

      yield* startTurn(runtime, providerThread, "default", [], "Next prompt", undefined, 2);
      const nextPrompt = yield* fake.takeRequest("prompt");
      assert.equal(nextPrompt["message"], "Next prompt");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("shows a displayable extension custom message sent during a turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "Run");
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      // Pi's live record for pi.sendMessage({ display: true }) carries no id.
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "custom",
          customType: "probe-in-turn",
          content: "Turn summary",
          display: true,
          timestamp: 1796974417674,
        },
      });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      const next = yield* takeEvent(
        (event) =>
          (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") ||
          event.type === "turn.terminal",
      );
      assert.isTrue(
        next.type === "turn_item.updated" &&
          next.turnItem.type === "system_notice" &&
          next.turnItem.message.includes("Turn summary") &&
          next.turnItem.level === "info",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("shows an extension notify that resolves after the turn settles", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "First");
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const firstTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: false });
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((event) => event.type === "turn.terminal");

      // An agent_end handler that awaited IO before notifying.
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-late",
        method: "notify",
        message: "Late notice",
        notifyType: "warning",
      });

      // Pi events are handled in order, so the notice must arrive before this status.
      yield* fake.emit({
        type: "extension_ui_request",
        id: "status-barrier",
        method: "setStatus",
        statusKey: "barrier",
        statusText: "done",
      });
      const next = yield* takeEvent(
        (event) =>
          (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") ||
          (event.type === "provider_session.updated" &&
            (event.providerSession.extensionStatuses ?? []).some(
              (status) => status.key === "barrier",
            )),
      );
      assert.isTrue(
        next.type === "turn_item.updated" &&
          next.turnItem.type === "system_notice" &&
          next.turnItem.message === "Late notice",
      );
      // It belongs to the turn that emitted it.
      assert.isTrue(
        next.type === "turn_item.updated" && next.turnItem.providerTurnId === firstTurnId,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("leaves /compacted as an ordinary prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "/compacted please");
      const prompt = yield* fake.takeRequest("prompt");
      assert.equal(prompt["message"], "/compacted please");
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "compact"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("fails a compact that never started", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "/compact");
      yield* fake.takeRequest("compact");
      yield* fake.emit({
        type: "response",
        command: "compact",
        success: false,
        error: "Nothing to compact (session too small)",
      });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(
        terminal.type === "turn.terminal" &&
          terminal.status === "failed" &&
          terminal.failure.message === "Nothing to compact (session too small)",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("restarts Pi when Stop interrupts a user compact", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "/compact");
      yield* fake.takeRequest("compact");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      yield* runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId! });
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "abort"));
      yield* fake.closeStdout;
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "interrupted");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("steers /compact as RPC compact instead of a prompt", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      yield* fake.emit({ type: "agent_start" });
      yield* runtime.steerTurn({
        threadId: THREAD_ID,
        runId: RunId.make("run:thread-pi-test:1"),
        providerThread,
        providerTurnId: providerTurnId!,
        message: {
          messageId: "message:thread-pi-test:steer-compact" as never,
          text: "/compact keep the tests",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      const compact = yield* fake.takeRequest("compact");
      assert.equal(compact["customInstructions"], "keep the tests");
      assert.isUndefined(compact["streamingBehavior"]);
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        result: { summary: "smaller", tokensBefore: 10_000, estimatedTokensAfter: 2_000 },
        aborted: false,
        willRetry: false,
      });
      yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "compaction" &&
          event.turnItem.status === "completed",
      );
      yield* fake.emit({ type: "response", command: "compact", success: true });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { toolName: "bash", exitCode: 0, legacy: false },
    { toolName: "powershell", exitCode: 2, legacy: false },
    { toolName: "bash", exitCode: 1, legacy: true },
    { toolName: "powershell", exitCode: 0, legacy: true },
  ])(
    "normalizes $toolName command results, exit=$exitCode legacy=$legacy",
    ({ toolName, exitCode, legacy }) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({
          type: "tool_execution_start",
          toolCallId: "shell-call",
          toolName,
          args: { command: "echo hello" },
        });
        const running = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "command_execution",
        );
        assert.isTrue(
          running.type === "turn_item.updated" &&
            running.turnItem.type === "command_execution" &&
            running.turnItem.status === "running" &&
            running.turnItem.input === "echo hello",
        );
        // Pi resends the whole output so far every 100 ms; each snapshot item is a stored row.
        // Past its limit Pi sends only the tail, with the running total in details.truncation.
        for (const [text, totalBytes] of [
          ["hel", undefined],
          ["hello", undefined],
          ["lo\n\u00e9!", 9],
        ] as const) {
          yield* fake.emit({
            type: "tool_execution_update",
            toolCallId: "shell-call",
            toolName,
            partialResult: {
              content: [{ type: "text", text }],
              ...(totalBytes === undefined ? {} : { details: { truncation: { totalBytes } } }),
            },
          });
        }
        yield* fake.emit({
          type: "tool_execution_end",
          toolCallId: "shell-call",
          toolName,
          isError: exitCode !== 0,
          result: {
            content: [{ type: "text", text: "hello" }],
            details: { exitCode: legacy ? exitCode : 99 },
            ...(legacy ? {} : { structuredContent: { exit_code: exitCode } }),
          },
        });
        const chunks: Array<string> = [];
        let completed: ProviderAdapter.ProviderAdapterV2Event;
        while (true) {
          completed = yield* takeEvent(
            (event) =>
              event.type === "command_output.delta" ||
              (event.type === "turn_item.updated" && event.turnItem.type === "command_execution"),
          );
          if (completed.type !== "command_output.delta") break;
          chunks.push(completed.chunk);
        }
        assert.deepStrictEqual(chunks, ["hel", "lo", "\n\u00e9!"]);
        assert.isTrue(
          completed.type === "turn_item.updated" &&
            completed.turnItem.type === "command_execution" &&
            completed.turnItem.title === toolName &&
            completed.turnItem.input === "echo hello" &&
            completed.turnItem.output === "hello" &&
            completed.turnItem.exitCode === exitCode &&
            completed.turnItem.status === (exitCode === 0 ? "completed" : "failed"),
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("emits session-start dialogs before a turn exists", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-trust",
        method: "confirm",
        title: "Run project extensions?",
        message: "This project has .pi/extensions.",
      });
      const pending = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
      );
      const requestId =
        pending.type === "runtime_request.updated" ? pending.runtimeRequest.id : undefined;
      yield* runtime.respondToRuntimeRequest({ requestId: requestId!, decision: "accept" });
      const uiResponse = yield* fake.takeRequest("extension_ui_response");
      assert.equal(uiResponse["id"], "ui-trust");
      assert.equal(uiResponse["confirmed"], true);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("cancels startup dialogs when Pi exits before a turn exists", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "startup",
        method: "confirm",
        title: "Trust project?",
      });
      const pending = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
      );
      if (pending.type !== "runtime_request.updated") return;
      yield* fake.closeStdout;
      const cancelled = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" &&
          event.runtimeRequest.id === pending.runtimeRequest.id &&
          event.runtimeRequest.status === "cancelled",
      );
      assert.isTrue(cancelled.type === "runtime_request.updated");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each(["accept", "acceptForSession", "decline", "cancel"] as const)(
    "preserves native session approval decision %s without caching confirmations",
    (decision) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        for (const id of ["native-first", "native-again"]) {
          yield* fake.emit({
            type: "extension_ui_request",
            id,
            method: "confirm",
            title: "Allow tool: example",
            nativeSessionApproval: true,
          });
          const pending = yield* takeEvent(
            (event) =>
              event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
          );
          if (pending.type !== "runtime_request.updated") throw new Error("Missing approval");
          assert.equal(pending.runtimeRequest.kind, "command");
          yield* runtime.respondToRuntimeRequest({
            requestId: pending.runtimeRequest.id,
            decision,
          });
          const response = yield* fake.takeRequest("extension_ui_response");
          assert.equal(response["decision"], decision);
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("remembers session approvals only for identical confirmation content", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-trust",
        method: "confirm",
        title: "Run project extensions?",
        message: "This project has .pi/extensions.",
      });
      const pending = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
      );
      const requestId =
        pending.type === "runtime_request.updated" ? pending.runtimeRequest.id : undefined;
      yield* runtime.respondToRuntimeRequest({
        requestId: requestId!,
        decision: "acceptForSession",
      });
      const uiResponse = yield* fake.takeRequest("extension_ui_response");
      assert.equal(uiResponse["id"], "ui-trust");
      assert.equal(uiResponse["confirmed"], true);
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-trust-again",
        method: "confirm",
        title: "Run project extensions?",
        message: "This project has .pi/extensions.",
      });
      assert.equal((yield* fake.takeRequest("extension_ui_response"))["id"], "ui-trust-again");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-other",
        method: "confirm",
        title: "Run project extensions?",
        message: "A different project.",
      });
      const other = yield* takeEvent(
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
      );
      assert.isTrue(
        other.type === "runtime_request.updated" &&
          other.runtimeRequest.nativeRequestRef?.nativeId === "ui-other",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    ["select", "empty", ""],
    ["select", "whitespace-only", " \t "],
    ["input", "empty", ""],
    ["input", "whitespace-only", " \t "],
    ["editor", "empty", ""],
    ["editor", "whitespace-only", " \t "],
  ] as const)("answers a %s dialog with an %s title and completes the turn", ([method, , title]) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const id = "ui-blank-title";
      const answer = "stable";
      yield* fake.emit({
        type: "extension_ui_request",
        id,
        method,
        title,
        ...(method === "select" ? { options: ["next", answer] } : {}),
        ...(method === "input" ? { placeholder: "Enter a tag" } : {}),
      });
      const event = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request") {
        return assert.fail("expected a user input request");
      }
      const [question] = decodeUserInputQuestions(event.turnItem.questions);
      assert.equal(question?.header, "Question");
      assert.equal(question?.question, method === "input" ? "Enter a tag" : "Question");
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { [id]: answer },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.deepEqual(response, { type: "extension_ui_response", id, value: answer });
      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("sends private OMO replies and closes cards when the host settles them", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          driver: ProviderDriverKind.make("omo"),
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const answer = runtime.answerSecretRequest;
      if (answer === undefined) return assert.fail("expected a private input responder");
      const frames = new Set<unknown>();
      const deadlineAtMs = DateTime.toEpochMillis(yield* DateTime.now) + 1_000;
      const cases = [
        { id: "private-a", value: "  synthetic-秘密  ", outcome: "answered", status: "saved" },
        { id: "private-b", value: undefined, outcome: "cancelled", status: "declined" },
      ] as const;
      for (const entry of cases) {
        yield* fake.emit({
          type: "extension_ui_request",
          method: "input",
          secret: true,
          id: entry.id,
          title: "Private fixture",
          timeout: 1_000,
          deadlineAtMs,
        });
        const card = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "secret_request" &&
            event.turnItem.secretStatus === "pending",
        );
        if (card.type !== "turn_item.updated" || card.turnItem.type !== "secret_request")
          return assert.fail("expected a private card");
        const input = { threadId: THREAD_ID, turnItemId: card.turnItem.id, value: entry.value };
        yield* answer(input);
        const frame = yield* fake.takeRequest("extension_ui_response");
        assert.equal(frame.secret, true);
        assert.equal(frame.uiRequestId, entry.id);
        assert.isString(frame.id);
        assert.isString(frame.answerId);
        assert.isTrue(String(frame.answerId).length > 0);
        assert.notEqual(frame.id, entry.id);
        frames.add(frame.id);
        frames.add(frame.answerId);
        if (entry.value === undefined) {
          assert.equal(frame.cancelled, true);
          assert.notProperty(frame, "value");
        } else {
          assert.equal(frame.value, entry.value);
          assert.notProperty(frame, "cancelled");
        }
        yield* fake.emit({ type: "secret_input_settled", id: entry.id, outcome: entry.outcome });
        const settled = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "secret_request" &&
            event.turnItem.secretStatus !== "pending",
        );
        if (settled.type !== "turn_item.updated" || settled.turnItem.type !== "secret_request")
          return assert.fail("expected a settled private card");
        assert.equal(settled.turnItem.id, card.turnItem.id);
        assert.equal(settled.turnItem.secretStatus, entry.status);
        const stale = yield* answer(input).pipe(Effect.result);
        assert.equal(stale._tag, "Failure");
      }
      assert.equal(frames.size, 4);
      assert.notInclude(JSON.stringify(observed), "synthetic-秘密");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("emits a valid empty select option and returns its original value", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-select",
        method: "select",
        title: "Pick a tag",
        options: ["stable", ""],
      });
      const event = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request") {
        return assert.fail("expected a user input request");
      }
      const questions = decodeUserInputQuestions(event.turnItem.questions);
      assert.equal(questions[0]?.question, "Pick a tag");
      assert.notEqual(questions[0]?.header, "Pick a tag");
      assert.deepEqual(
        questions[0]?.options.map((option) => [option.label, option.value]),
        [
          ["stable", "stable"],
          ["Empty value", ""],
        ],
      );
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { "ui-select": "" },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.equal(response["value"], "");
      assert.isUndefined(response["cancelled"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("asks an input dialog's title when its placeholder is blank", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const title = "Which database?\n1. Postgres\n2. Type something.\nType your answer:";
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-input",
        method: "input",
        title,
        placeholder: "",
      });
      const event = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request") {
        return assert.fail("expected a user input request");
      }
      assert.equal(decodeUserInputQuestions(event.turnItem.questions)[0]?.question, title);
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { "ui-input": "SQLite" },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.equal(response["value"], "SQLite");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps the complete editor prefill editable and returns exact edited text", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const prefill = `  fix(server): retain full editor content\n\n${"detail\n".repeat(500)}  `;
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-editor",
        method: "editor",
        title: "Commit message",
        prefill,
      });
      const event = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request")
        return;
      assert.equal(event.turnItem.questions[0]?.initialAnswer, prefill);
      assert.deepEqual(event.turnItem.questions[0]?.options, []);
      assert.equal(event.turnItem.questions[0]?.question, "Commit message");
      const edited = "  fix(server): edited commit message\n\n";
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { "ui-editor": edited },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.equal(response["value"], edited);
      assert.isUndefined(response["cancelled"]);
      yield* fake.emit({
        type: "extension_ui_request",
        id: "ui-editor-cleared",
        method: "editor",
        title: "Commit message",
        prefill,
      });
      const cleared = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "user_input_request" &&
          event.turnItem.questions.some((question) => question.id === "ui-editor-cleared"),
      );
      if (cleared.type !== "turn_item.updated" || cleared.turnItem.type !== "user_input_request")
        return;
      yield* runtime.respondToRuntimeRequest({
        requestId: cleared.turnItem.requestId,
        answers: { "ui-editor-cleared": "" },
      });
      const emptyResponse = yield* fake.takeRequest("extension_ui_response");
      assert.equal(emptyResponse["value"], "");
      assert.isUndefined(emptyResponse["cancelled"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("raises bridge edit confirmations as file-change approvals", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      for (const [id, title, requestKind] of [
        ["ui-edit", "Allow edit?", "file-change"],
        ["ui-bash", "Allow bash?", "command"],
        ["ui-ext", "Deploy to staging?", "command"],
      ] as const) {
        yield* fake.emit({ type: "extension_ui_request", id, method: "confirm", title });
        const item = yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" && event.turnItem.type === "approval_request",
        );
        assert.isTrue(
          item.type === "turn_item.updated" &&
            item.turnItem.type === "approval_request" &&
            item.turnItem.requestKind === requestKind,
          `${title} should be ${requestKind}`,
        );
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("maps native OMO question choices and custom answers to the RPC answer shape", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "omo-question",
        method: "question",
        waitForAnswer: true,
        questions: [
          {
            id: "single",
            header: "Pick",
            question: "One?",
            multiSelect: false,
            options: [{ label: "A", description: "first" }],
          },
          {
            id: "multi",
            header: "Choose",
            question: "Many?",
            multiSelect: true,
            options: [{ label: "B", description: "second" }, { label: "C" }],
          },
        ],
      });
      const event = yield* takeEvent(
        (value) =>
          value.type === "turn_item.updated" && value.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request")
        return assert.fail("expected question input");
      const questions = decodeUserInputQuestions(event.turnItem.questions);
      assert.lengthOf(questions, 2);
      assert.deepEqual(
        questions.map((question) => question.options),
        [
          [{ label: "A", description: "first", value: "A" }],
          [
            { label: "B", description: "second", value: "B" },
            { label: "C", description: "C", value: "C" },
          ],
        ],
      );
      assert.isTrue(questions[1]?.multiSelect);
      assert.isTrue(questions.every((question) => question.allowCustomAnswer));
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { single: "A", multi: ["B", "custom", "C"] },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.deepEqual(response, {
        type: "extension_ui_response",
        id: "omo-question",
        answers: { single: { selected: ["A"] }, multi: { selected: ["B", "C"], text: "custom" } },
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("carries OMP question defaults and custom-answer rules through answers", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "omp-form-1",
        method: "question",
        waitForAnswer: true,
        questions: [
          {
            id: "choice",
            header: "Choice",
            question: "Pick one",
            multiSelect: false,
            allowCustomAnswer: false,
            initialSelections: ["B"],
            required: false,
            ompFormField: "card",
            options: [{ label: "A" }, { label: "B" }],
          },
          {
            id: "notes",
            header: "Notes",
            question: "Notes",
            multiSelect: false,
            allowCustomAnswer: true,
            initialAnswer: "keep",
            ompFormField: "text",
            options: [],
          },
          {
            id: "multi",
            header: "Many",
            question: "Pick many",
            multiSelect: true,
            allowCustomAnswer: true,
            initialSelections: ["A"],
            ompFormField: "choice",
            options: [{ label: "A" }, { label: "B" }],
          },
        ],
      });
      const event = yield* takeEvent(
        (value) =>
          value.type === "turn_item.updated" && value.turnItem.type === "user_input_request",
      );
      if (event.type !== "turn_item.updated" || event.turnItem.type !== "user_input_request")
        return assert.fail("expected question input");
      const questions = decodeUserInputQuestions(event.turnItem.questions);
      assert.deepEqual(
        questions.map((question) => question.ompFormField),
        ["card", "text", "choice"],
      );
      assert.deepEqual(
        questions.map((question) => ({
          id: question.id,
          allowCustomAnswer: question.allowCustomAnswer,
          initialAnswer: question.initialAnswer,
          initialSelections: question.initialSelections,
          required: question.required,
          multiSelect: question.multiSelect,
        })),
        [
          {
            id: "choice",
            allowCustomAnswer: false,
            initialAnswer: undefined,
            initialSelections: ["B"],
            required: false,
            multiSelect: undefined,
          },
          {
            id: "notes",
            allowCustomAnswer: true,
            initialAnswer: "keep",
            initialSelections: undefined,
            required: undefined,
            multiSelect: undefined,
          },
          {
            id: "multi",
            allowCustomAnswer: true,
            initialAnswer: undefined,
            initialSelections: ["A"],
            required: undefined,
            multiSelect: true,
          },
        ],
      );
      yield* runtime.respondToRuntimeRequest({
        requestId: event.turnItem.requestId,
        answers: { choice: "B", notes: "", multi: ["A", "custom"] },
      });
      const response = yield* fake.takeRequest("extension_ui_response");
      assert.deepEqual(response, {
        type: "extension_ui_response",
        id: "omp-form-1",
        answers: {
          choice: { selected: ["B"] },
          notes: { selected: [], text: "" },
          multi: { selected: ["A"], text: "custom" },
        },
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("distinguishes OMP form expiry from cancelling an ordinary question", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      for (const id of ["form", "ordinary"]) {
        yield* fake.emit({
          type: "extension_ui_request",
          method: "question",
          id,
          timeout: 1_000,
          questions: [
            {
              id: "notes",
              header: "Notes",
              question: "Notes?",
              ...(id === "form" ? { ompFormField: "text", initialAnswer: "Keep" } : {}),
            },
          ],
        });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "user_input_request" &&
            event.turnItem.status === "waiting",
        );
        yield* TestClock.adjust(Duration.seconds(1));
        assert.deepEqual(yield* fake.takeRequest("extension_ui_response"), {
          type: "extension_ui_response",
          id,
          cancelled: true,
          ...(id === "form" ? { timedOut: true } : {}),
        });
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps nonblocking OMO questions answerable after turn settlement", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "extension_ui_request",
        id: "omo-async",
        method: "question",
        waitForAnswer: false,
        timeout: 5000,
        questions: [
          {
            id: "choice",
            header: "Pick",
            question: "Pick one",
            multiSelect: false,
            options: [{ label: "Yes" }],
          },
        ],
      });
      const request = yield* takeEvent(
        (value) =>
          value.type === "runtime_request.updated" && value.runtimeRequest.status === "pending",
      );
      if (request.type !== "runtime_request.updated")
        return assert.fail("expected pending question");
      yield* fake.emit({ type: "agent_settled" });
      yield* takeEvent((value) => value.type === "turn.terminal");
      assert.equal(runtime.providerSession.status, "ready");
      yield* runtime.respondToRuntimeRequest({
        requestId: request.runtimeRequest.id,
        answers: { choice: "Yes" },
      });
      assert.deepEqual(yield* fake.takeRequest("extension_ui_response"), {
        type: "extension_ui_response",
        id: "omo-async",
        answers: { choice: { selected: ["Yes"] } },
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("upserts and removes native extension widgets", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setWidget",
        widgetKey: "plan",
        widgetLines: ["First"],
        widgetPlacement: "aboveEditor",
        widgetActions: [{ label: "Run", command: "/run" }],
      });
      yield* takeEvent(
        (value) =>
          value.type === "provider_session.updated" &&
          value.providerSession.extensionWidgets?.length === 1,
      );
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setWidget",
        widgetKey: "plan",
        widgetLines: ["Updated"],
      });
      yield* takeEvent(
        (value) =>
          value.type === "provider_session.updated" &&
          value.providerSession.extensionWidgets?.[0]?.lines[0] === "Updated",
      );
      assert.deepEqual(runtime.providerSession.extensionWidgets, [
        { key: "plan", lines: ["Updated"] },
      ]);
      yield* fake.emit({
        type: "extension_ui_request",
        method: "setWidget",
        widgetKey: "plan",
        widgetLines: [],
      });
      yield* takeEvent(
        (value) =>
          value.type === "provider_session.updated" &&
          value.providerSession.extensionWidgets?.length === 0,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("publishes OMO browser state and exposes its stop hook", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          browserStateEventName: "omo.browser.state",
          stopBrowserRequestName: "cox.omo.browser-stop",
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* fake.emit({
        type: "extension_event",
        name: "omo.browser.state",
        data: {
          engine: "playwright",
          status: "open",
          url: "https://example.com",
          title: "Example",
        },
      });
      yield* takeEvent(
        (value) =>
          value.type === "provider_session.updated" &&
          value.providerSession.omoBrowserState?.status === "open",
      );
      const stopOmoBrowser = runtime.stopOmoBrowser;
      assert.isDefined(stopOmoBrowser);
      assert.deepEqual(yield* stopOmoBrowser({ providerThread }), { stopped: true });
      assert.isTrue(runtime.providerSession.omoBrowserState?.stopped);
      const stopRequest = fake
        .allRequests()
        .find((request) => request.name === "cox.omo.browser-stop");
      assert.deepEqual(stopRequest?.data, {
        nativeThreadId: providerThread.nativeThreadRef?.nativeId,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("preserves redispatch capability from the OMO subagent console", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request.type === "extension_request" && request.name === "cox.omo.subagent-console"
            ? { ...response, data: { canSend: true, canStop: true, canRedispatch: true } }
            : response,
        ),
      );
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          driver: "omo" as NonNullable<PiAdapterV2Options["runtime"]>["driver"],
          label: "OMO",
          connect: makePiRpcConnection,
          buildLaunch: buildPiRpcLaunch,
          materializeExtension: materializePiT3McpExtension,
          nativeSubagents: {
            requestName: "cox.omo.tasks",
            consoleRequestName: "cox.omo.subagent-console",
          },
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const omoSubagentConsole = runtime.omoSubagentConsole;
      assert.isDefined(omoSubagentConsole);
      const result = yield* omoSubagentConsole({
        providerThread,
        nativeTaskId: "task-1",
        requestedAt: at(5),
        action: "redispatch",
      });
      assert.isTrue(result?.canRedispatch);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("reads a thread snapshot from pi's active branch", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.queueMessages({
        messages: [
          {
            role: "user",
            content: "hello pi",
            timestamp: 1700000000000,
          },
          {
            role: "assistant",
            content: [{ type: "text", text: "hello back" }],
            timestamp: 1700000001000,
          },
          { role: "toolResult", content: [] },
        ],
      });
      const snapshot = yield* runtime.readThreadSnapshot({ providerThread });
      assert.equal(snapshot.messages.length, 2);
      assert.equal(snapshot.messages[0]!.role, "user");
      assert.equal(snapshot.messages[0]!.text, "hello pi");
      assert.equal(snapshot.messages[1]!.role, "assistant");
      assert.equal(snapshot.messages[1]!.text, "hello back");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps snapshot message identities distinct across native sessions", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      const first = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const messages = {
        messages: [{ role: "user", content: "same text", timestamp: 1700000000000 }],
      };
      fake.queueMessages(messages);
      const a = yield* runtime.readThreadSnapshot({ providerThread: first });
      fake.queueState({ sessionFile: "/fake/another-session.jsonl" });
      const second = yield* runtime.ensureThread({
        threadId: ThreadId.make("second-thread"),
        modelSelection: modelSelection("default"),
        runtimePolicy,
        existingProviderThread: {
          ...first,
          nativeThreadRef: {
            driver: PI_PROVIDER,
            nativeId: "/fake/another-session.jsonl",
            strength: "strong",
          },
        },
      });
      fake.queueMessages(messages);
      const b = yield* runtime.readThreadSnapshot({ providerThread: second });
      assert.notEqual(a.messages[0]!.id, b.messages[0]!.id);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a nonpersistent session UUID instead of treating it as a resumable path", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(fake);
      fake.queueState({ sessionFile: undefined });
      const result = yield* runtime
        .ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps a settled turn's late prompt rejection off the next turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "/my-command");
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_settled" });
      const firstTerminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(firstTerminal.type === "turn.terminal" && firstTerminal.status === "completed");

      yield* startTurn(runtime, providerThread, "default", [], "Second turn", undefined, 2);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({
        type: "response",
        command: "prompt",
        success: false,
        error: "late command rejection",
      });
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_settled" });
      const secondTerminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(
        secondTerminal.type === "turn.terminal" && secondTerminal.status === "completed",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("shows compaction progress and completes the same activity row", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "compaction_start", reason: "threshold" });

      const runningNode = yield* takeEvent(
        (event) => event.type === "node.updated" && event.node.kind === "system",
      );
      const runningItem = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      assert.isTrue(
        runningNode.type === "node.updated" &&
          runningNode.node.status === "running" &&
          runningItem.type === "turn_item.updated" &&
          runningItem.turnItem.type === "compaction" &&
          runningItem.turnItem.status === "running" &&
          runningItem.turnItem.title === "Compacting context...",
      );

      yield* fake.emit({
        type: "compaction_end",
        reason: "threshold",
        result: { summary: "smaller", tokensBefore: 200_000, estimatedTokensAfter: 3_400 },
        aborted: false,
        willRetry: false,
      });
      const completedNode = yield* takeEvent(
        (event) => event.type === "node.updated" && event.node.kind === "system",
      );
      const completedItem = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      assert.isTrue(
        runningNode.type === "node.updated" &&
          completedNode.type === "node.updated" &&
          runningItem.type === "turn_item.updated" &&
          runningItem.turnItem.type === "compaction" &&
          completedItem.type === "turn_item.updated" &&
          completedItem.turnItem.type === "compaction" &&
          completedNode.node.id === runningNode.node.id &&
          completedNode.node.status === "completed" &&
          completedItem.turnItem.id === runningItem.turnItem.id &&
          completedItem.turnItem.ordinal === runningItem.turnItem.ordinal &&
          completedItem.turnItem.startedAt === runningItem.turnItem.startedAt &&
          completedItem.turnItem.status === "completed" &&
          completedItem.turnItem.title === "Context compacted" &&
          completedItem.turnItem.beforeTokenCount === 200_000 &&
          completedItem.turnItem.afterTokenCount === 3_400,
      );

      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("uses the OMP runtime title and token counts only for completed compactions", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const titles: Array<unknown> = [];
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          ...ompRuntime,
          compactionTitle: (event) => {
            const title = event["coxCompactionTitle"];
            titles.push(title);
            return typeof title === "string" ? title : undefined;
          },
        },
      );
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, thread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const title = "Context compacted · Shake";
      yield* fake.emit({ type: "compaction_start", reason: "idle" });
      yield* fake.emit({
        type: "compaction_end",
        coxCompactionTitle: title,
        result: { tokensBefore: 244_186, estimatedTokensAfter: 195_359 },
      });
      const completed = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "compaction" &&
          event.turnItem.status !== "running",
      );
      assert.isTrue(
        completed.type === "turn_item.updated" &&
          completed.turnItem.type === "compaction" &&
          completed.turnItem.status === "completed" &&
          completed.turnItem.title === title &&
          completed.turnItem.beforeTokenCount === 244_186 &&
          completed.turnItem.afterTokenCount === 195_359,
      );
      for (const aborted of [true, false]) {
        yield* fake.emit({ type: "compaction_end", result: null, aborted });
        const item = yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        );
        assert.isTrue(
          item.type === "turn_item.updated" &&
            item.turnItem.type === "compaction" &&
            item.turnItem.status === (aborted ? "cancelled" : "failed"),
        );
      }
      assert.deepEqual(titles, [title]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps explicit and fallback Pi compaction failures when the result is null", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const thread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, thread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      for (const errorMessage of ["Summary rejected", undefined]) {
        yield* fake.emit({ type: "compaction_end", result: null, aborted: false, errorMessage });
        const failed = yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        );
        assert.isTrue(
          failed.type === "turn_item.updated" &&
            failed.turnItem.type === "compaction" &&
            failed.turnItem.status === "failed" &&
            failed.turnItem.title === "Context compaction failed" &&
            failed.turnItem.summary === (errorMessage ?? "Pi context compaction failed."),
        );
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("uses distinct compaction IDs for first turns in separate threads", () =>
    Effect.gen(function* () {
      const firstFake = yield* makeFakePi;
      const { runtime: firstRuntime, takeEvent: takeFirstEvent } = yield* openRuntime(firstFake);
      const firstProviderThread = yield* firstRuntime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(firstRuntime, firstProviderThread);
      yield* firstFake.takeRequest("prompt");
      yield* firstFake.emit({ type: "agent_start" });
      yield* firstFake.emit({ type: "compaction_start", reason: "threshold" });
      const first = yield* takeFirstEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      const secondThreadId = ThreadId.make("thread-pi-test-second");
      const secondFake = yield* makeFakePi;
      const { runtime: secondRuntime, takeEvent: takeSecondEvent } = yield* openRuntime(
        secondFake,
        "default",
        secondThreadId,
        ProviderSessionId.make("provider-session-pi-test-second"),
      );
      const secondProviderThread = yield* secondRuntime.ensureThread({
        threadId: secondThreadId,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(
        secondRuntime,
        secondProviderThread,
        "default",
        [],
        "Hello from another thread",
        undefined,
        1,
        secondThreadId,
      );
      yield* secondFake.takeRequest("prompt");
      yield* secondFake.emit({ type: "agent_start" });
      yield* secondFake.emit({ type: "compaction_start", reason: "threshold" });
      const second = yield* takeSecondEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      assert.isTrue(
        first.type === "turn_item.updated" &&
          first.turnItem.type === "compaction" &&
          second.type === "turn_item.updated" &&
          second.turnItem.type === "compaction" &&
          first.turnItem.ordinal === second.turnItem.ordinal &&
          first.turnItem.id !== second.turnItem.id,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("shows aborted compactions as stopped", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      const running = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        aborted: true,
        willRetry: false,
      });
      const stopped = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      assert.isTrue(
        running.type === "turn_item.updated" &&
          running.turnItem.type === "compaction" &&
          stopped.type === "turn_item.updated" &&
          stopped.turnItem.type === "compaction" &&
          stopped.turnItem.id === running.turnItem.id &&
          stopped.turnItem.status === "cancelled" &&
          stopped.turnItem.title === "Context compaction stopped",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "compacts a copy of the live session in another Pi and hands the result to the live one",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const dir = yield* fileSystem.makeTempDirectoryScoped();
        const sessionFile = `${dir}/live.jsonl`;
        // Pi is mid-append: the torn last line must stay out of the copy and the live file.
        const live = [
          JSON.stringify({ type: "session", version: 3, id: "s", cwd: dir }),
          JSON.stringify(sessionMessage("u1", null, "user", 1)),
          JSON.stringify(sessionMessage("a1", "u1", "assistant", 2)),
          '{"type":"message","id":"a2","parentId":"a1","mess',
        ].join("\n");
        yield* fileSystem.writeFileString(sessionFile, live);
        let rejectHandOff = false;
        const fake = yield* makeFakePiWithResponses((request, response) =>
          Effect.succeed(
            rejectHandOff &&
              String(request["message"]).startsWith(`/${PI_T3_PREPARED_COMPACTION_COMMAND} `)
              ? { ...response, data: { disposition: "ignored" } }
              : // Reporting is best effort: a failure must not fail the turn.
                request["message"] === `/${PI_T3_COMPACTION_POINT_COMMAND}`
                ? { ...response, success: false, error: "busy" }
                : response,
          ),
        );
        const compactionUsage = { input: 90_000, output: 2_000, cost: { total: 0.4 } };
        let compactGate: Deferred.Deferred<void> | undefined;
        const forkFake = yield* makeFakePiWithResponses((request, response) =>
          (request["type"] === "compact" && compactGate !== undefined
            ? Deferred.await(compactGate)
            : Effect.void
          ).pipe(
            Effect.as(
              request["type"] === "compact"
                ? {
                    ...response,
                    data: {
                      summary: "Earlier work",
                      firstKeptEntryId: "a1",
                      tokensBefore: 120_000,
                      estimatedTokensAfter: 30_000,
                      usage: compactionUsage,
                      details: { readFiles: ["a.ts"], modifiedFiles: [] },
                    },
                  }
                : request["type"] === "set_model" && request["provider"] === "extension"
                  ? { ...response, success: false, error: "Model not found: extension/model-x" }
                  : response,
            ),
          ),
        );
        const { runtime: plain } = yield* openRuntime(yield* makeFakePi);
        const enabled = yield* Ref.make(true);
        const { runtime, takeEvent } = yield* openRuntime(
          fake,
          "default",
          THREAD_ID,
          SESSION_ID,
          forkFake,
          undefined,
          undefined,
          Ref.get(enabled),
        );
        const model = { provider: "openai", id: "model-a", contextWindow: 200_000 };
        fake.queueState({ sessionFile, model });
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        fake.queueState({ sessionFile, model, thinkingLevel: "medium" });
        fake.queueState({ sessionFile, model });
        const off = yield* plain.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip);
        assert.deepInclude(off, { detail: "Background compaction is off" });

        const prepared = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        });
        assert(prepared !== null);
        assert.isTrue(prepared.isInstalled?.());
        assert.deepInclude(prepared, {
          nativeThreadId: sessionFile,
          sourceNativeThreadId: sessionFile,
          cutPoint: "a1",
          afterTokenCount: 30_000,
        });
        const copyArgs = forkFake.lastSpawn().args;
        assert.notEqual(copyArgs[copyArgs.indexOf("--fork") + 1], sessionFile);
        assert.isTrue(copyArgs.includes("--session-dir") && copyArgs.includes("--no-extensions"));
        assert.deepEqual(
          forkFake.allRequests().map((request) => request["type"]),
          ["set_model", "set_thinking_level", "compact"],
        );
        assert.equal(forkFake.allRequests()[1]?.["level"], "medium");
        assert.equal(yield* fileSystem.readFileString(sessionFile), live);
        const handed = fake
          .allRequests()
          .map((request) => String(request["message"]))
          .filter((message) => message.startsWith(`/${PI_T3_PREPARED_COMPACTION_COMMAND}`));
        assert.deepEqual(
          JSON.parse(Buffer.from(handed[0]!.split(" ")[1]!, "base64").toString("utf8")),
          {
            sessionFile,
            model: "openai/model-a",
            leafId: "a1",
            summary: "Earlier work",
            firstKeptEntryId: "a1",
            tokensBefore: 120_000,
            estimatedTokensAfter: 30_000,
            usage: compactionUsage,
            details: { readFiles: ["a.ts"], modifiedFiles: [] },
          },
        );

        yield* runtime.discardPreparedCompaction!(prepared);
        assert.equal(
          fake.allRequests().at(-1)?.["message"],
          `/${PI_T3_PREPARED_COMPACTION_COMMAND}`,
        );

        // Pi's compaction point reaches the scheduler only, never stored usage.
        assert.isUndefined(yield* runtime.compactionThreshold!(sessionFile));
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        const reportPoint = (point: { model: string; tokens: number; cleared?: boolean }) =>
          fake.emit({
            type: "extension_ui_request",
            method: "setStatus",
            statusKey: PI_T3_COMPACTION_POINT_STATUS,
            statusText: JSON.stringify(point),
          });
        const reportUsage = (totalTokens: number) =>
          Effect.gen(function* () {
            yield* fake.emit({
              type: "message_end",
              message: { role: "assistant", content: [], usage: { input: 1, totalTokens } },
            });
            return yield* takeEvent(
              (event) =>
                event.type === "provider_turn.updated" &&
                event.providerTurn.tokenUsage?.usedTokens === totalTokens,
            );
          });
        yield* reportPoint({ model: "openai/model-a", tokens: 200_000 - 16_384 });
        // Providers behind some proxies stream zero usage and report it on the finished message.
        yield* fake.emit({ type: "message_update", usage: { totalTokens: 0 } });
        const usage = yield* reportUsage(150_000);
        assert.isTrue(
          usage.type === "provider_turn.updated" &&
            usage.providerTurn.status === "running" &&
            usage.providerTurn.tokenUsage?.autoCompactThreshold === undefined,
        );
        assert.equal(yield* runtime.compactionThreshold!(sessionFile), 200_000 - 16_384);
        assert.isUndefined(yield* runtime.compactionThreshold!(`${dir}/other.jsonl`));
        // The extension reports its compaction point only once T3 asks, before each turn.
        assert.isTrue(
          fake
            .allRequests()
            .some((request) => request["message"] === `/${PI_T3_COMPACTION_POINT_COMMAND}`),
        );

        // A model an extension registers: the copy runs without extensions, so it is tried once.
        fake.queueState({ sessionFile, model });
        fake.queueState({ sessionFile, model });
        const installed = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        });
        yield* reportPoint({ model: "extension/model-x", tokens: 32_000 - 16_384, cleared: true });
        yield* reportUsage(12_000);
        assert(installed !== null);
        assert.isFalse(installed.isInstalled?.());
        assert.equal(yield* runtime.compactionThreshold!(sessionFile), 32_000 - 16_384);
        const extensionModel = { provider: "extension", id: "model-x", contextWindow: 32_000 };
        fake.queueState({ sessionFile, model: extensionModel });
        yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip);
        assert.isUndefined(yield* runtime.compactionThreshold!(sessionFile));
        fake.queueState({ sessionFile, model: extensionModel });
        yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip);
        assert.equal(
          forkFake
            .allRequests()
            .filter(
              (request) => request["provider"] === "extension" && request["type"] === "set_model",
            ).length,
          1,
        );
        yield* reportPoint({ model: "openai/model-a", tokens: 200_000 - 16_384 });
        yield* reportUsage(13_000);
        assert.equal(yield* runtime.compactionThreshold!(sessionFile), 200_000 - 16_384);

        // A native /model while the copy compacted: its summary never reaches the live Pi.
        const handOffs = () =>
          fake
            .allRequests()
            .filter((request) =>
              String(request["message"]).startsWith(`/${PI_T3_PREPARED_COMPACTION_COMMAND} `),
            ).length;
        const handedBefore = handOffs();
        fake.queueState({ sessionFile, model });
        fake.queueState({ sessionFile, model: { ...model, id: "model-b" } });
        const moved = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip);
        assert.deepInclude(moved, {
          detail: "Pi changed session or model while the copy compacted",
        });
        assert.equal(handOffs(), handedBefore);

        // A hand-off that does not finish clears whatever the live Pi may already hold.
        rejectHandOff = true;
        fake.queueState({ sessionFile, model });
        fake.queueState({ sessionFile, model });
        yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip);
        assert.equal(
          fake.allRequests().at(-1)?.["message"],
          `/${PI_T3_PREPARED_COMPACTION_COMMAND}`,
        );

        // Mid-compaction the summary may still be unread, so a clear waits for compaction_end,
        // which clears even a failed compaction's summary the scheduler no longer tracks.
        rejectHandOff = false;
        fake.queueState({ sessionFile, model });
        fake.queueState({ sessionFile, model });
        yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        });
        yield* fake.emit({ type: "compaction_start", reason: "threshold" });
        yield* takeEvent(
          (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
        );
        const sentBefore = fake.allRequests().length;
        yield* runtime.discardPreparedCompaction!(prepared);
        assert.equal(fake.allRequests().length, sentBefore);
        yield* fake.emit({ type: "compaction_end", reason: "threshold", aborted: true });
        while (true) {
          const sent = yield* fake.takeRequest("prompt");
          if (
            sent["message"] === `/${PI_T3_PREPARED_COMPACTION_COMMAND}` &&
            fake.allRequests().indexOf(sent) >= sentBefore
          )
            break;
        }

        // Pi compacting by itself while the copy compacts makes the copy stale; it is not handed over.
        compactGate = yield* Deferred.make<void>();
        fake.queueState({ sessionFile, model });
        fake.queueState({ sessionFile, model });
        const handedBeforeStale = handOffs();
        const compactsBefore = forkFake.allRequests().length;
        const stale = yield* runtime.prepareCompaction!({
          providerThread,
          modelSelection: modelSelection("default"),
        }).pipe(Effect.flip, Effect.forkChild);
        while (true) {
          const sent = yield* forkFake.takeRequest("compact");
          if (forkFake.allRequests().indexOf(sent) >= compactsBefore) break;
        }
        yield* fake.emit({ type: "compaction_start", reason: "threshold" });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "compaction" &&
            event.turnItem.status === "running",
        );
        yield* fake.emit({ type: "compaction_end", reason: "threshold", aborted: true });
        yield* takeEvent(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "compaction" &&
            event.turnItem.status === "cancelled",
        );
        yield* Deferred.succeed(compactGate, undefined);
        assert.deepInclude(yield* Fiber.join(stale), {
          detail: "Pi compacted by itself since the copy was taken",
        });
        assert.equal(handOffs(), handedBeforeStale);

        yield* Ref.set(enabled, false);
        assert.isUndefined(yield* runtime.compactionThreshold!(sessionFile));
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps the turn open and updates one retry row through final failure", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");

      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_end", messages: [], willRetry: true });
      yield* fake.emit({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 3,
        delayMs: 3_000,
        errorMessage: "529 overloaded",
      });
      const firstRetry = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      assert.isTrue(
        firstRetry.type === "turn_item.updated" &&
          firstRetry.turnItem.type === "error" &&
          firstRetry.turnItem.status === "running" &&
          firstRetry.turnItem.title === "Provider retry" &&
          firstRetry.turnItem.failure.retryable === true &&
          firstRetry.turnItem.retry?.attempt === 1 &&
          firstRetry.turnItem.retry.maxAttempts === 3 &&
          firstRetry.turnItem.retry.retryDelayMs === 3_000,
      );

      yield* fake.emit({
        type: "auto_retry_start",
        attempt: 3,
        maxAttempts: 3,
        delayMs: 12_000,
        errorMessage: "529 still overloaded",
      });
      const lastRetry = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      assert.isTrue(
        firstRetry.type === "turn_item.updated" &&
          firstRetry.turnItem.type === "error" &&
          lastRetry.type === "turn_item.updated" &&
          lastRetry.turnItem.type === "error" &&
          lastRetry.turnItem.id === firstRetry.turnItem.id &&
          lastRetry.turnItem.startedAt === firstRetry.turnItem.startedAt &&
          lastRetry.turnItem.retry?.attempt === 3,
      );

      yield* fake.emit({
        type: "auto_retry_end",
        success: false,
        attempt: 3,
        finalError: "529 overloaded",
      });
      const failedRetry = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.status === "failed",
      );
      assert.isTrue(
        firstRetry.type === "turn_item.updated" &&
          firstRetry.turnItem.type === "error" &&
          failedRetry.type === "turn_item.updated" &&
          failedRetry.turnItem.type === "error" &&
          failedRetry.turnItem.id === firstRetry.turnItem.id &&
          failedRetry.turnItem.title === "Provider error" &&
          failedRetry.turnItem.failure.retryable === false &&
          failedRetry.turnItem.retry?.attempt === 3 &&
          failedRetry.turnItem.retry.maxAttempts === 3,
      );
      yield* fake.emit({ type: "agent_settled" });

      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "failed");
      assert.isTrue(
        firstRetry.type === "turn_item.updated" &&
          firstRetry.turnItem.type === "error" &&
          terminal.type === "turn.terminal" &&
          terminal.status === "failed" &&
          terminal.failure.message.includes("overloaded") &&
          terminal.retry?.attempt === 3 &&
          terminal.retry.maxAttempts === 3 &&
          terminal.retryStartedAt === firstRetry.turnItem.startedAt,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("preserves exhausted retry failure through non-retrying compaction", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({
        type: "auto_retry_start",
        attempt: 5,
        maxAttempts: 5,
        delayMs: 48_000,
        errorMessage: "socket timed out",
      });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      yield* fake.emit({
        type: "auto_retry_end",
        success: false,
        attempt: 5,
        finalError: "socket timed out",
      });
      yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "error" &&
          event.turnItem.status === "failed",
      );
      yield* fake.emit({ type: "compaction_start", reason: "threshold" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );
      yield* fake.emit({
        type: "compaction_end",
        reason: "threshold",
        result: { summary: "smaller", tokensBefore: 200_000, estimatedTokensAfter: 3_400 },
        aborted: false,
        willRetry: false,
      });
      yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "compaction" &&
          event.turnItem.status === "completed",
      );
      yield* fake.emit({ type: "agent_settled" });

      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(
        terminal.type === "turn.terminal" &&
          terminal.status === "failed" &&
          terminal.failure.message === "socket timed out" &&
          terminal.retry?.attempt === 5 &&
          terminal.retry.maxAttempts === 5,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("marks retry progress recovered when Pi succeeds", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "temporary network failure",
        },
      });
      yield* fake.emit({
        type: "auto_retry_start",
        attempt: 1,
        maxAttempts: 5,
        delayMs: 3_000,
        errorMessage: "temporary network failure",
      });
      const running = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      // Streamed tool input settles the retry; Pi sends auto_retry_end only after the message ends.
      yield* fake.emit({
        type: "message_update",
        assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, delta: "{" },
      });
      const recovered = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      assert.isTrue(
        running.type === "turn_item.updated" &&
          running.turnItem.type === "error" &&
          recovered.type === "turn_item.updated" &&
          recovered.turnItem.type === "error" &&
          recovered.turnItem.id === running.turnItem.id &&
          recovered.turnItem.status === "completed" &&
          recovered.turnItem.title === "Provider recovered",
      );
      yield* fake.emit({ type: "auto_retry_end", success: true, attempt: 1 });

      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "clears an intermediate assistant error when a continuation completes the turn, while reporting a later unrecovered error",
    () =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage:
              '{"type":"error","error":{"type":"stream_error","code":"cox_model_service_incomplete_stream","message":"The model service stream ended without its terminal event."}}',
          },
        });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "message_start",
          message: { role: "assistant", content: [] },
        });
        yield* fake.emit({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_delta",
            contentIndex: 0,
            delta: "Completed after goal continuation.",
          },
        });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Completed after goal continuation." }],
            stopReason: "stop",
          },
        });
        yield* fake.emit({ type: "agent_settled" });

        const errors: Array<string> = [];
        const firstTerminal = yield* takeEvent((event) => {
          if (event.type === "turn_item.updated" && event.turnItem.type === "error") {
            errors.push(event.turnItem.failure.message);
          }
          return event.type === "turn.terminal";
        });
        assert.deepEqual(errors, []);
        assert.isTrue(
          firstTerminal.type === "turn.terminal" && firstTerminal.status === "completed",
        );

        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: "stale intermediate error",
          },
        });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "toolUse",
          },
        });
        yield* fake.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [],
            stopReason: "error",
            errorMessage: "final unrecovered error",
          },
        });
        yield* fake.emit({ type: "agent_settled" });

        const secondTerminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(
          secondTerminal.type === "turn.terminal" &&
            secondTerminal.status === "failed" &&
            secondTerminal.failure.message === "final unrecovered error",
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not show an empty text block that outlives the stream flush", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const text = (event: Record<string, unknown>) =>
        fake.emit({ type: "message_update", assistantMessageEvent: event });
      // Gemini sends an empty text part on tool-use steps; it stays open past one flush.
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* text({ type: "text_start", contentIndex: 0 });
      yield* text({ type: "text_delta", contentIndex: 0, delta: "" });
      yield* fake.emit({ type: "tool_execution_start", toolCallId: "read-call", toolName: "read" });
      yield* takeEvent((event) => event.type === "turn_item.updated");
      yield* TestClock.adjust("120 millis");
      yield* text({ type: "text_end", contentIndex: 0, content: "" });
      yield* fake.emit({ type: "message_end", message: { role: "assistant" } });
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* text({ type: "text_end", contentIndex: 0, content: "Answer" });
      yield* fake.emit({ type: "message_end", message: { role: "assistant" } });
      yield* fake.emit({ type: "agent_settled" });
      const texts: Array<string> = [];
      while (true) {
        const event = yield* takeEvent(
          (event) => event.type === "message.updated" || event.type === "turn.terminal",
        );
        if (event.type !== "message.updated") break;
        texts.push(event.message.text);
      }
      assert.deepEqual(texts, ["Answer"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    {
      pi: "clears its native queue",
      clearQueue: { steering: ["Use the other file", ""], followUp: ["Then summarize"] },
      notices: [
        "Stop cleared 3 queued messages Pi had not read:\n\nUse the other file\n\nThen summarize",
      ],
    },
    { pi: "predates clear_queue", clearQueue: "unknown_command", notices: [] },
  ] as const)("Stop aborts and retires Pi when it $pi", ({ clearQueue, notices }) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.setClearQueue(clearQueue);
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const runningTurn = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        runningTurn.type === "provider_turn.updated" ? runningTurn.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);

      yield* runtime.interruptTurn({
        providerThread,
        providerTurnId: providerTurnId!,
        requestRuntimeRestart: true,
      });
      yield* fake.takeRequest("abort");
      assert.deepEqual(
        fake
          .allRequests()
          .map((request) => request["type"])
          .filter((type) => type === "clear_queue" || type === "abort"),
        ["clear_queue", "abort"],
      );
      const emitted: Array<string> = [];
      yield* takeEvent((event) => {
        if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice")
          emitted.push(event.turnItem.message);
        return (
          event.type === "provider_session.updated" && event.providerSession.status === "stopped"
        );
      });
      assert.deepEqual<ReadonlyArray<string>>(emitted, notices);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("stops active retry progress when the turn is interrupted", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      const runningTurn = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        runningTurn.type === "provider_turn.updated" ? runningTurn.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);

      yield* fake.emit({
        type: "auto_retry_start",
        attempt: 2,
        maxAttempts: 5,
        delayMs: 6_000,
        errorMessage: "temporary network failure",
      });
      const retrying = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      yield* runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId! });
      yield* fake.takeRequest("abort");
      yield* fake.emit({ type: "agent_settled" });

      const stopped = yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "error",
      );
      assert.isTrue(
        retrying.type === "turn_item.updated" &&
          retrying.turnItem.type === "error" &&
          stopped.type === "turn_item.updated" &&
          stopped.turnItem.type === "error" &&
          stopped.turnItem.id === retrying.turnItem.id &&
          stopped.turnItem.status === "interrupted" &&
          stopped.turnItem.title === "Provider retry stopped",
      );
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "interrupted");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps extension-started compaction and recovery in the settled turn", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });

      fake.queueState({ isStreaming: false, isCompacting: true, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      fake.queueState({ isStreaming: true, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        result: { summary: "smaller", tokensBefore: 10_000, estimatedTokensAfter: 2_000 },
        aborted: false,
        willRetry: false,
      });
      yield* fake.emit({ type: "agent_start" });
      yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "compaction" &&
          event.turnItem.status === "completed",
      );
      yield* fake.takeRequest("get_state");

      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("delivers a turn-start prompt sent during detached compaction once it ends", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      const first = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(first.type === "turn.terminal" && first.status === "completed");

      fake.setCompacting(true);
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      // The dialog proves the pump observed compaction_start before the prompt.
      yield* fake.emit({
        type: "extension_ui_request",
        id: "detached-compaction-dialog",
        method: "confirm",
        title: "Continue?",
      });
      yield* takeEvent((event) => event.type === "runtime_request.updated");
      yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "Sent during compaction",
        undefined,
        2,
      );
      // Writes go out in order, so this round trip flushes any prompt sent before it.
      yield* runtime.readThreadSnapshot({ providerThread });
      fake.setCompacting(false);
      const compactionEnded = fake.allRequests().length;
      assert.isFalse(
        fake
          .allRequests()
          .some(
            (request) =>
              request["type"] === "prompt" && request["message"] === "Sent during compaction",
          ),
      );
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        result: { summary: "smaller", tokensBefore: 10_000, estimatedTokensAfter: 2_000 },
        aborted: false,
        willRetry: false,
      });
      const delivered = yield* fake.takeRequest("prompt");
      assert.equal(delivered["message"], "Sent during compaction");
      yield* fake.emit({ type: "agent_start" });
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.equal(
        fake
          .allRequests()
          .slice(compactionEnded)
          .filter(
            (request) =>
              request["type"] === "prompt" && request["message"] === "Sent during compaction",
          ).length,
        1,
      );
      assert.isTrue(
        terminal.type === "turn.terminal" && terminal.status === "completed",
        `turn ended ${terminal.type === "turn.terminal" ? terminal.status : terminal.type}`,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { error: PI_COMPACTING_PROMPT_ERROR, retried: true },
    { error: "Model unavailable", retried: false },
  ])(
    "retries a prompt Pi rejected because compaction started first, retried=$retried",
    ({ error, retried }) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "response", command: "prompt", success: true });
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        yield* fake.takeRequest("get_state");
        yield* takeEvent((event) => event.type === "turn.terminal");

        yield* startTurn(runtime, providerThread, "default", [], "Raced compaction", undefined, 2);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "compaction_start", reason: "manual" });
        yield* fake.emit({
          type: "response",
          command: "prompt",
          success: false,
          error,
        });
        if (!retried) {
          const failed = yield* takeEvent((event) => event.type === "turn.terminal");
          assert.isTrue(
            failed.type === "turn.terminal" &&
              failed.status === "failed" &&
              failed.failure.message === error,
          );
          return;
        }
        const compactionEnded = fake.allRequests().length;
        yield* fake.emit({ type: "compaction_end", result: null, aborted: true });
        const retriedPrompt = yield* fake.takeRequest("prompt");
        assert.equal(retriedPrompt["message"], "Raced compaction");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(
          terminal.type === "turn.terminal" && terminal.status === "completed",
          `turn ended ${terminal.type === "turn.terminal" ? terminal.status : terminal.type}`,
        );
        assert.equal(
          fake
            .allRequests()
            .slice(compactionEnded)
            .filter((request) => request["type"] === "prompt").length,
          1,
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([{ restart: false }, { restart: true }])(
    "restarts Pi when Stop interrupts a prompt held for detached compaction, restart=$restart",
    ({ restart }) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi;
        const { runtime, takeEvent } = yield* openRuntime(fake);
        const providerThread = yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: modelSelection("default"),
          runtimePolicy,
        });
        yield* startTurn(runtime, providerThread);
        yield* fake.takeRequest("prompt");
        yield* fake.emit({ type: "agent_start" });
        yield* fake.emit({ type: "agent_settled" });
        yield* fake.takeRequest("get_state");
        yield* takeEvent((event) => event.type === "turn.terminal");

        fake.setCompacting(true);
        yield* fake.emit({ type: "compaction_start", reason: "manual" });
        // The dialog proves the pump observed compaction_start before the prompt.
        yield* fake.emit({
          type: "extension_ui_request",
          id: "held-prompt-dialog",
          method: "confirm",
          title: "Continue?",
        });
        yield* takeEvent((event) => event.type === "runtime_request.updated");
        yield* startTurn(runtime, providerThread, "default", [], "Held prompt", undefined, 2);
        // Writes go out in order, so this round trip flushes any prompt sent before it.
        yield* runtime.readThreadSnapshot({ providerThread });
        assert.isFalse(
          fake
            .allRequests()
            .some(
              (request) => request["type"] === "prompt" && request["message"] === "Held prompt",
            ),
        );
        const running = yield* takeEvent(
          (event) =>
            event.type === "provider_turn.updated" &&
            event.providerTurn.status === "running" &&
            event.providerTurn.ordinal === 2,
        );
        const providerTurnId =
          running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
        assert.isDefined(providerTurnId);

        const interruptedAt = fake.allRequests().length;
        if (restart) {
          fake.deferNextLifecycle("abort");
          const stop = yield* Effect.forkChild(
            runtime.interruptTurn({
              providerThread,
              providerTurnId: providerTurnId!,
              requestRuntimeRestart: true,
            }),
          );
          const abort = yield* fake.takeRequest("abort");
          // The abort ends compaction before Pi exits; the stopped turn's prompt stays held.
          fake.setCompacting(false);
          yield* fake.emit({
            type: "compaction_end",
            reason: "manual",
            result: null,
            aborted: true,
          });
          yield* fake.emit({
            type: "extension_ui_request",
            id: "after-compaction-dialog",
            method: "confirm",
            title: "Continue?",
          });
          yield* takeEvent((event) => event.type === "runtime_request.updated");
          yield* fake.emit({ type: "response", id: abort["id"], command: "abort", success: true });
          yield* Fiber.join(stop);
        } else {
          yield* runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId! });
          assert.isFalse(fake.allRequests().some((request) => request["type"] === "abort"));
        }
        yield* fake.closeStdout;
        const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
        assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "interrupted");
        assert.isFalse(
          fake
            .allRequests()
            .slice(interruptedAt)
            .some((request) => request["type"] === "prompt"),
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("delivers a steer sent during in-turn compaction once it ends", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      yield* fake.emit({ type: "agent_start" });
      fake.queueState({ isStreaming: false, isCompacting: true, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      fake.setCompacting(true);
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      yield* runtime.steerTurn({
        threadId: THREAD_ID,
        runId: RunId.make("run:thread-pi-test:1"),
        providerThread,
        providerTurnId: providerTurnId!,
        message: {
          messageId: "message:thread-pi-test:steer-during-compaction" as never,
          text: "Steer during compaction",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      fake.setCompacting(false);
      const compactionEnded = fake.allRequests().length;
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        result: { summary: "smaller", tokensBefore: 10_000, estimatedTokensAfter: 2_000 },
        aborted: false,
        willRetry: false,
      });
      const delivered = yield* fake.takeRequest("prompt");
      assert.equal(delivered["message"], "Steer during compaction");
      yield* fake.emit({ type: "agent_start" });
      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.equal(
        fake
          .allRequests()
          .slice(compactionEnded)
          .filter(
            (request) =>
              request["type"] === "prompt" && request["message"] === "Steer during compaction",
          ).length,
        1,
      );
      assert.isTrue(
        terminal.type === "turn.terminal" && terminal.status === "completed",
        `turn ended ${terminal.type === "turn.terminal" ? terminal.status : terminal.type}`,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps working after a settle probe fails before detached compaction", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      yield* fake.emit({ type: "agent_start" });

      fake.failNextState();
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({
        type: "compaction_end",
        reason: "manual",
        result: { summary: "smaller", tokensBefore: 10_000, estimatedTokensAfter: 2_000 },
        aborted: false,
        willRetry: false,
      });
      yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "compaction" &&
          event.turnItem.status === "completed",
      );
      yield* fake.takeRequest("get_state");
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("restarts Pi when Stop interrupts detached compaction", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      assert.equal(running.type, "provider_turn.updated");
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      yield* fake.emit({ type: "agent_start" });

      fake.queueState({ isStreaming: false, isCompacting: true, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      yield* fake.emit({ type: "compaction_start", reason: "manual" });
      yield* takeEvent(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "compaction",
      );

      yield* runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId! });
      assert.isFalse(fake.allRequests().some((request) => request["type"] === "abort"));
      yield* fake.closeStdout;
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "interrupted");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.each([
    { outcome: "Pi reads it", status: "completed" },
    { outcome: "Stop clears it unread", status: "cancelled" },
  ] as const)("reports a queued steer unread until $outcome", ({ status }) =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      fake.setClearQueue({ steering: ["Steer behind a command"], followUp: [] });
      fake.setStreaming(false);
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      fake.setStreaming(true);
      yield* fake.emit({ type: "agent_start" });

      const messageId = "message:thread-pi-test:queued-steer" as never;
      yield* runtime.steerTurn({
        threadId: THREAD_ID,
        runId: RunId.make("run:thread-pi-test:1"),
        providerThread,
        providerTurnId: providerTurnId!,
        message: {
          messageId,
          text: "Steer behind a command",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      const queued = yield* takeEvent((event) => event.type === "steer.updated");
      assert.deepInclude(queued, { messageId, status: "pending" });

      if (status === "completed") {
        yield* fake.emit({ type: "message_start", message: { role: "user" } });
      } else {
        yield* runtime.interruptTurn({ providerThread, providerTurnId: providerTurnId! });
        yield* fake.takeRequest("abort");
        fake.setStreaming(false);
        yield* fake.emit({ type: "agent_settled", aborted: true });
      }
      const settled = yield* takeEvent((event) => event.type === "steer.updated");
      assert.deepInclude(settled, { messageId, status });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("ignores an idle snapshot made stale by a steer", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(fake);
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      assert.equal(running.type, "provider_turn.updated");
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      yield* fake.emit({ type: "agent_start" });

      fake.deferNextState();
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      yield* runtime.steerTurn({
        threadId: THREAD_ID,
        runId: RunId.make("run:thread-pi-test:1"),
        providerThread,
        providerTurnId: providerTurnId!,
        message: {
          messageId: "message:thread-pi-test:late-steer" as never,
          text: "Continue after settlement",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      yield* fake.takeRequest("prompt");
      yield* fake.resolveDeferredState({
        isStreaming: false,
        isCompacting: false,
        pendingMessageCount: 0,
      });

      yield* fake.emit({ type: "agent_start" });
      yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
      yield* fake.emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Recovered" },
      });
      yield* fake.emit({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Recovered" }],
          stopReason: "stop",
        },
      });
      const assistantItem = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.streaming === false,
      );
      assert.isTrue(
        assistantItem.type === "turn_item.updated" &&
          assistantItem.turnItem.type === "assistant_message" &&
          assistantItem.turnItem.text === "Recovered",
      );

      fake.queueState({ isStreaming: false, isCompacting: false, pendingMessageCount: 0 });
      yield* fake.emit({ type: "agent_settled" });
      yield* fake.takeRequest("get_state");
      const terminal = yield* takeEvent((event) => event.type === "turn.terminal");
      assert.isTrue(terminal.type === "turn.terminal" && terminal.status === "completed");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a turn start during a model handoff and allows it after", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          ...ompRuntime,
          nativeHandoff: { requestName: "cox.omp.handoff" },
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.deferNextLifecycle("extension_request");
      const nativeHandoff = runtime.nativeHandoff;
      assert.isDefined(nativeHandoff);
      const pending = yield* nativeHandoff({ providerThread }).pipe(Effect.forkScoped);
      const handoffRequest = yield* fake.takeRequest("extension_request");
      const rejected = yield* startTurn(
        runtime,
        providerThread,
        "default",
        [],
        "During handoff",
      ).pipe(Effect.flip);
      assert.include(rejected.cause, {
        detail: "Oh My Pi is generating a handoff; try again when it finishes.",
      });
      yield* fake.emit({
        type: "response",
        id: handoffRequest["id"],
        command: "extension_request",
        success: true,
        data: { savedPath: "/tmp/handoff.json" },
      });
      assert.deepEqual(yield* Fiber.join(pending), { savedPath: "/tmp/handoff.json" });
      yield* startTurn(runtime, providerThread, "default", [], "After handoff");
      const prompt = yield* fake.takeRequest("prompt");
      assert.equal(prompt["message"], "After handoff");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects a model handoff while a turn is active", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          ...ompRuntime,
          nativeHandoff: { requestName: "cox.omp.handoff" },
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread, "default", [], "Run a turn");
      const nativeHandoff = runtime.nativeHandoff;
      assert.isDefined(nativeHandoff);
      const error = yield* nativeHandoff({ providerThread }).pipe(Effect.flip);
      assert.match(error.message, /Cannot generate a handoff while a turn is active/);
      assert.isFalse(
        fake
          .allRequests()
          .some(
            (request) =>
              request["type"] === "extension_request" && request["name"] === "cox.omp.handoff",
          ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("allows a turn start while a local handoff is in flight", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        {
          ...ompRuntime,
          nativeHandoff: { requestName: "cox.omp.handoff" },
        },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      fake.deferNextLifecycle("extension_request");
      const nativeHandoff = runtime.nativeHandoff;
      assert.isDefined(nativeHandoff);
      const pending = yield* nativeHandoff({ providerThread, local: true }).pipe(Effect.forkScoped);
      const handoffRequest = yield* fake.takeRequest("extension_request");
      yield* startTurn(runtime, providerThread, "default", [], "Turn during local handoff");
      const prompt = yield* fake.takeRequest("prompt");
      assert.equal(prompt["message"], "Turn during local handoff");
      yield* fake.emit({
        type: "response",
        id: handoffRequest["id"],
        command: "extension_request",
        success: true,
        data: { savedPath: "/tmp/local-handoff.json" },
      });
      assert.deepEqual(yield* Fiber.join(pending), { savedPath: "/tmp/local-handoff.json" });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("Oh My Pi assistant reply entry refs", () => {
  const ompHistoryRuntime: NonNullable<PiAdapterV2Options["runtime"]> = {
    ...ompRuntime,
    capabilities: {
      ...PiProviderCapabilitiesV2,
      threads: { ...PiProviderCapabilitiesV2.threads, canUseOmoHistory: true },
    },
  };

  const streamAssistantReply = Effect.fnUntraced(function* (fake: FakePi, text: string) {
    yield* fake.emit({ type: "agent_start" });
    yield* fake.emit({ type: "message_start", message: { role: "assistant" } });
    yield* fake.emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    yield* fake.emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: text },
    });
    yield* fake.emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_end", contentIndex: 0, content: text },
    });
    yield* fake.emit({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" },
    });
  });

  it.effect("attaches a native assistant entry to an Oh My Pi reply without entry_appended", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompHistoryRuntime,
      );
      fake.queueEntries({ entries: [], leafId: null });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      fake.queueEntries({
        entries: [
          sessionMessage("u1", null, "user", 10),
          {
            ...sessionMessage("a1", "u1", "assistant", 20),
            message: { role: "assistant", content: [{ type: "text", text: "Hello there" }] },
          },
        ],
        leafId: "a1",
      });
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* streamAssistantReply(fake, "Hello there");
      yield* fake.emit({ type: "agent_settled" });
      const attached = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.nativeItemRef?.fingerprint === "omo-session-entry",
      );
      assert.isTrue(
        attached.type === "turn_item.updated" && attached.turnItem.type === "assistant_message",
      );
      if (attached.type !== "turn_item.updated" || attached.turnItem.type !== "assistant_message")
        return;
      assert.equal(attached.turnItem.nativeItemRef?.nativeId, "a1");
      assert.equal(attached.turnItem.nativeItemRef?.fingerprint, "omo-session-entry");
      assert.isTrue(attached.turnItem.status === "completed" && !attached.turnItem.streaming);
      const turn = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert.isTrue(turn.type === "provider_turn.updated");
      assert.equal(
        observed.filter(
          (event) =>
            event.type === "message.updated" &&
            event.message.role === "assistant" &&
            event.message.text === "Hello there",
        ).length,
        1,
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("matches reused reply text only against the fresh active-branch entry", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompHistoryRuntime,
      );
      fake.queueEntries({
        entries: [
          sessionMessage("u0", null, "user", 10),
          {
            ...sessionMessage("a0", "u0", "assistant", 20),
            message: { role: "assistant", content: [{ type: "text", text: "Same reply" }] },
          },
        ],
        leafId: "a0",
      });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      fake.queueEntries({
        entries: [
          sessionMessage("u1", "a0", "user", 30),
          {
            ...sessionMessage("a1", "u1", "assistant", 40),
            message: { role: "assistant", content: [{ type: "text", text: "Same reply" }] },
          },
        ],
        leafId: "a1",
      });
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* streamAssistantReply(fake, "Same reply");
      yield* fake.emit({ type: "agent_settled" });
      const attached = yield* takeEvent(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "assistant_message" &&
          event.turnItem.nativeItemRef?.fingerprint === "omo-session-entry",
      );
      assert.isTrue(
        attached.type === "turn_item.updated" && attached.turnItem.type === "assistant_message",
      );
      if (attached.type !== "turn_item.updated" || attached.turnItem.type !== "assistant_message")
        return;
      assert.equal(attached.turnItem.nativeItemRef?.nativeId, "a1");
      const turn = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert.isTrue(turn.type === "provider_turn.updated");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not attach a stale reply when the fresh turn has no assistant entry", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi;
      const { runtime, takeEvent, observed } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompHistoryRuntime,
      );
      fake.queueEntries({
        entries: [
          sessionMessage("u0", null, "user", 10),
          {
            ...sessionMessage("a0", "u0", "assistant", 20),
            message: { role: "assistant", content: [{ type: "text", text: "Same reply" }] },
          },
        ],
        leafId: "a0",
      });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      fake.queueEntries({
        entries: [sessionMessage("u1", "a0", "user", 30)],
        leafId: "u1",
      });
      yield* fake.emit({ type: "response", command: "prompt", success: true });
      yield* streamAssistantReply(fake, "Same reply");
      yield* fake.emit({ type: "agent_settled" });
      const turn = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "completed",
      );
      assert.isTrue(turn.type === "provider_turn.updated");
      assert.isFalse(
        observed.some(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.nativeItemRef?.fingerprint === "omo-session-entry",
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("Oh My Pi session controls", () => {
  const controlResult = {
    goal: null,
    queue: { steering: [], followUp: [], liveSteered: 0 },
    cacheWarming: "off" as const,
    autoRetry: true,
    retrying: false,
    goalSupported: true,
  };
  const historyCapabilities = {
    ...PiProviderCapabilitiesV2,
    threads: { ...PiProviderCapabilitiesV2.threads, canUseOmoHistory: true },
  };

  it.effect("exposes typed controls only for Oh My Pi and validates thread ownership", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request["type"] === "extension_request" && request["name"] === "cox.omp.control"
            ? { ...response, data: controlResult }
            : response,
        ),
      );
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const ompControl = runtime.ompControl;
      assert.isDefined(ompControl);
      const inspected = yield* ompControl!({ providerThread, action: { type: "inspect" } });
      assert.deepEqual(inspected, controlResult);
      const requests = fake
        .allRequests()
        .filter(
          (request) =>
            request["type"] === "extension_request" && request["name"] === "cox.omp.control",
        );
      assert.lengthOf(requests, 1);
      assert.deepEqual(requests[0]?.["data"], {
        nativeThreadId: FAKE_SESSION_FILE,
        action: { type: "inspect" },
      });
      const foreign = yield* ompControl!({
        providerThread: { ...providerThread, appThreadId: ThreadId.make("other-thread") },
        action: { type: "inspect" },
      }).pipe(Effect.flip);
      assert.match(foreign.detail, /does not own the requested thread/);
      assert.lengthOf(
        fake
          .allRequests()
          .filter(
            (request) =>
              request["type"] === "extension_request" && request["name"] === "cox.omp.control",
          ),
        1,
      );
      const pi = yield* openRuntime(yield* makeFakePi);
      assert.isUndefined(pi.runtime.ompControl);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("rejects malformed Oh My Pi control responses", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request["type"] === "extension_request" && request["name"] === "cox.omp.control"
            ? { ...response, data: { goal: "invalid" } }
            : response,
        ),
      );
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const ompControl = runtime.ompControl;
      assert.isDefined(ompControl);
      const error = yield* ompControl!({ providerThread, action: { type: "inspect" } }).pipe(
        Effect.flip,
      );
      assert.match(error.detail, /Invalid Oh My Pi control response/);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("cancels a matching unread steer when Oh My Pi removes a steering entry", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request["type"] === "extension_request" && request["name"] === "cox.omp.control"
            ? { ...response, data: controlResult }
            : response,
        ),
      );
      fake.setStreaming(false);
      const { runtime, takeEvent, observed } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      yield* startTurn(runtime, providerThread);
      yield* fake.takeRequest("prompt");
      const running = yield* takeEvent(
        (event) =>
          event.type === "provider_turn.updated" && event.providerTurn.status === "running",
      );
      const providerTurnId =
        running.type === "provider_turn.updated" ? running.providerTurn.id : undefined;
      assert.isDefined(providerTurnId);
      fake.setStreaming(true);
      yield* fake.emit({ type: "agent_start" });
      const messageId = "message:thread-pi-test:omp-remove-steer" as never;
      yield* runtime.steerTurn({
        threadId: THREAD_ID,
        runId: RunId.make("run:thread-pi-test:1"),
        providerThread,
        providerTurnId: providerTurnId!,
        message: {
          messageId,
          text: "Remove me",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });
      const queued = yield* takeEvent(
        (event) => event.type === "steer.updated" && event.status === "pending",
      );
      assert.deepInclude(queued, { messageId, status: "pending" });
      const ompControl = runtime.ompControl;
      assert.isDefined(ompControl);
      yield* ompControl!({
        providerThread,
        action: { type: "remove", queue: "steering", message: "Remove me" },
      });
      const removed = yield* takeEvent(
        (event) => event.type === "steer.updated" && event.status === "cancelled",
      );
      assert.deepInclude(removed, { messageId, status: "cancelled" });
      assert.isFalse(
        observed.some(
          (event) =>
            event.type === "steer.updated" &&
            event.messageId === messageId &&
            event.status === "completed",
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("blocks Oh My Pi controls while history is changing", () =>
    Effect.gen(function* () {
      let holdEntries = false;
      const entriesStarted = yield* Deferred.make<void>();
      const entriesGate = yield* Deferred.make<void>();
      const fake = yield* makeFakePiWithResponses((request, response) => {
        if (request["type"] === "get_entries" && holdEntries)
          return Effect.gen(function* () {
            yield* Deferred.succeed(entriesStarted, undefined);
            yield* Deferred.await(entriesGate);
            return response;
          });
        if (request["type"] === "extension_request" && request["name"] === "cox.omp.control")
          return Effect.succeed({ ...response, data: controlResult });
        return Effect.succeed(response);
      });
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        { ...ompRuntime, capabilities: historyCapabilities },
      );
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const ompControl = runtime.ompControl;
      assert.isDefined(ompControl);
      const omoHistory = runtime.omoHistory;
      assert.isDefined(omoHistory);
      holdEntries = true;
      const changing = yield* omoHistory!({
        providerThread,
        action: { type: "inspect" },
        throughRunOrdinal: 0,
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(entriesStarted);
      const blocked = yield* ompControl!({ providerThread, action: { type: "inspect" } }).pipe(
        Effect.flip,
      );
      assert.match(blocked.detail, /while the session is changing/);
      yield* Deferred.succeed(entriesGate, undefined);
      holdEntries = false;
      const inspected = yield* Fiber.join(changing);
      assert.isTrue(
        inspected.result.type === "history" && inspected.result.outcome === "inspected",
      );
      const allowed = yield* ompControl!({ providerThread, action: { type: "inspect" } });
      assert.deepEqual(allowed, controlResult);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("blocks Oh My Pi controls during registration and rollback", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePiWithResponses((request, response) =>
        Effect.succeed(
          request["type"] === "extension_request" && request["name"] === "cox.omp.control"
            ? { ...response, data: controlResult }
            : response,
        ),
      );
      const { runtime } = yield* openRuntime(
        fake,
        "default",
        THREAD_ID,
        SESSION_ID,
        undefined,
        undefined,
        ompRuntime,
      );
      let providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const ompControl = runtime.ompControl;
      assert.isDefined(ompControl);
      fake.deferNextLifecycle("switch_session");
      const resuming = yield* runtime.resumeThread({ providerThread }).pipe(Effect.forkScoped);
      const switchRequest = yield* fake.takeRequest("switch_session");
      const duringRegistration = yield* ompControl!({
        providerThread,
        action: { type: "inspect" },
      }).pipe(Effect.flip);
      assert.match(duringRegistration.detail, /while the session is changing/);
      yield* fake.emit({
        type: "response",
        id: switchRequest["id"],
        command: "switch_session",
        success: true,
        data: { cancelled: false },
      });
      yield* Fiber.join(resuming);
      fake.deferNextLifecycle("fork");
      const rollingBack = yield* runtime
        .rollbackThread({
          providerThread: { ...providerThread, createdAt: at(0) },
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("checkpoint-omp-control"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [
            {
              id: ProviderTurnId.make("previous-turn"),
              providerThreadId: providerThread.id,
              nodeId: NodeId.make("previous-node"),
              runAttemptId: null,
              nativeTurnRef: {
                driver: ProviderDriverKind.make("omp"),
                nativeId: "user-before-control",
                strength: "strong",
              },
              ordinal: 1,
              status: "completed",
              startedAt: providerThread.createdAt,
              completedAt: providerThread.createdAt,
            },
          ],
        })
        .pipe(Effect.result, Effect.forkScoped);
      const forkRequest = yield* fake.takeRequest("fork");
      const duringRollback = yield* ompControl!({
        providerThread,
        action: { type: "inspect" },
      }).pipe(Effect.flip);
      assert.match(duringRollback.detail, /while the session is changing/);
      assert.isFalse(
        fake
          .allRequests()
          .some(
            (request) =>
              request["type"] === "extension_request" && request["name"] === "cox.omp.control",
          ),
      );
      fake.queueState({ sessionFile: "/fake/rolled-back-session.jsonl" });
      yield* fake.emit({
        type: "response",
        id: forkRequest["id"],
        command: "fork",
        success: true,
        data: { cancelled: false },
      });
      const rolledBack = yield* Fiber.join(rollingBack);
      assert.equal(rolledBack._tag, "Success");
      if (rolledBack._tag !== "Success") return;
      providerThread = rolledBack.success.providerThread;
      const afterRollback = yield* ompControl!({ providerThread, action: { type: "inspect" } });
      assert.deepEqual(afterRollback, controlResult);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("offers an Oh My Pi continuation as a tracked turn after history continue", () =>
    Effect.gen(function* () {
      const continuations =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const continueStarted = yield* Deferred.make<void>();
      const continueGate = yield* Deferred.make<void>();
      const entries = [
        {
          type: "message",
          id: "u1",
          parentId: null,
          timestamp: "2026-01-01T00:00:10.000Z",
          message: { role: "user", content: [{ type: "text", text: "Question" }] },
        },
        {
          type: "message",
          id: "a1",
          parentId: "u1",
          timestamp: "2026-01-01T00:00:20.000Z",
          message: { role: "assistant", content: [{ type: "text", text: "Answer" }] },
        },
      ];
      const fake = yield* makeFakePiWithResponses((request, response) => {
        if (request["type"] === "get_entries")
          return Effect.succeed({ ...response, data: { entries, leafId: "a1" } });
        if (request["type"] === "continue_from_leaf")
          return Effect.gen(function* () {
            yield* Deferred.succeed(continueStarted, undefined);
            yield* Deferred.await(continueGate);
            return response;
          });
        if (request["type"] === "extension_request" && request["name"] === "cox.omp.control")
          return Effect.succeed({ ...response, data: controlResult });
        return Effect.succeed(response);
      });
      const adapter = yield* makePiAdapterV2({
        instanceId: PI_INSTANCE_ID,
        settings: { enabled: true, binaryPath: "pi", launchArgs: "", customModels: [] },
        environment: {},
        runtime: {
          ...ompRuntime,
          capabilities: historyCapabilities,
          connect: (options) =>
            makePiRpcConnection(options).pipe(
              Effect.map((connection) => ({ ...connection, canContinueOmoHistory: true })),
            ),
        },
        continuationRequests: {
          offer: (request) => Queue.offer(continuations, request).pipe(Effect.asVoid),
        },
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fake.spawner));
      const runtime = yield* adapter.openSession({
        threadId: THREAD_ID,
        providerSessionId: SESSION_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId: THREAD_ID,
        modelSelection: modelSelection("default"),
        runtimePolicy,
      });
      const omoHistory = runtime.omoHistory;
      assert.isDefined(omoHistory);
      const continuing = yield* omoHistory!({
        providerThread,
        action: { type: "continue", expectedLeafId: "a1" },
        throughRunOrdinal: 0,
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(continueStarted);
      yield* fake.emit({ type: "agent_start" });
      yield* Deferred.succeed(continueGate, undefined);
      const outcome = yield* Fiber.join(continuing);
      assert.isTrue(outcome.result.type === "history" && outcome.result.outcome === "continued");
      const wake = yield* Queue.take(continuations);
      assert.equal(wake.threadId, THREAD_ID);
      assert.equal(wake.providerThreadId, providerThread.id);
      assert.equal(wake.driver, ProviderDriverKind.make("omp"));
      assert.equal(wake.delivery, "adapter_buffered");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("Pi prompt suggestion reply", () => {
  const update = (assistantMessageEvent: Record<string, unknown>) => ({
    type: "message_update",
    assistantMessageEvent,
  });
  const end = (text: string) => ({
    type: "message_end",
    message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] },
  });

  it("keeps an extension footer out of the streamed reply", () => {
    const footer =
      "\n\n\x1b[38;2;136;136;136m✻ Turn took 4s (Total time 141h 29m 39s · 147 turns)\x1b[0m";
    const collector = makePiSuggestionReplyCollector();
    for (const event of [
      { type: "message_start", message: { role: "assistant" } },
      update({ type: "text_start", contentIndex: 0 }),
      update({ type: "text_delta", contentIndex: 0, delta: "  add tests " }),
      update({ type: "text_delta", contentIndex: 0, delta: "for subtract" }),
      update({ type: "text_end", contentIndex: 0, content: "  add tests for subtract" }),
      end(`  add tests for subtract${footer}`),
    ]) {
      collector.observe(event);
    }
    assert.equal(collector.reply(), "  add tests for subtract");
  });

  it("falls back to the final message and refuses decorated text", () => {
    const collector = makePiSuggestionReplyCollector();
    collector.observe(end("add tests for subtract\n"));
    assert.equal(collector.reply(), "add tests for subtract\n");
    collector.observe(end("\x1b[2madd tests\x1b[0m"));
    assert.isUndefined(collector.reply());
  });
});

describe("PiRpc framing", () => {
  it.effect("reassembles split records and reports a discarded oversized record", () => {
    const discarded: Array<{ readonly recordLength: unknown; readonly maxRecordLength: unknown }> =
      [];
    const capture = Logger.make<unknown, void>(({ logLevel, message }) => {
      if (logLevel !== "Warn" || !Array.isArray(message)) return;
      const [text, details] = message;
      if (
        text !== "Dropping oversized pi stdout record." ||
        !details ||
        typeof details !== "object"
      )
        return;
      if ("recordLength" in details && "maxRecordLength" in details) {
        discarded.push({
          recordLength: details.recordLength,
          maxRecordLength: details.maxRecordLength,
        });
      }
    });
    return Effect.gen(function* () {
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(FAKE_PID),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.fromQueue(stdout),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const connection = yield* makePiRpcConnection({
        command: "pi",
        args: ["--mode", "rpc"],
        cwd: undefined,
        env: {},
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      const push = (text: string) =>
        Queue.offer(stdout, new TextEncoder().encode(text)).pipe(Effect.asVoid);
      yield* push('{"type":"agent_');
      yield* push('start"}\r\n{"type":"agent_settled"}\nnot json\n{"type":"queue_update"}\n');

      yield* push('{"type":"must_not_emit","text":"');
      const chunk = new TextEncoder().encode("x".repeat(8 * 1024 * 1024));
      for (let index = 0; index < 32; index++) yield* Queue.offer(stdout, chunk);
      yield* push('"}\n{"type":"after_oversized"}\n');

      const first = yield* Queue.take(connection.events);
      assert.equal(first["type"], "agent_start");
      const second = yield* Queue.take(connection.events);
      assert.equal(second["type"], "agent_settled");
      const third = yield* Queue.take(connection.events);
      assert.equal(third["type"], "queue_update");
      assert.equal((yield* Queue.take(connection.events))["type"], "after_oversized");
      assert.lengthOf(discarded, 1);
      const diagnostic = discarded[0];
      assert.isTrue(
        typeof diagnostic?.recordLength === "number" &&
          typeof diagnostic.maxRecordLength === "number" &&
          diagnostic.recordLength > diagnostic.maxRecordLength,
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(NodeServices.layer, Logger.layer([capture], { mergeWithExisting: false })),
      ),
    );
  });

  it.effect("fails the pending request when its response is oversized instead of timing out", () =>
    Effect.gen(function* () {
      const stdout = yield* Queue.unbounded<Uint8Array>();
      const requested = yield* Deferred.make<void>();
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(FAKE_PID),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach(() => Deferred.succeed(requested, undefined)),
            stdout: Stream.fromQueue(stdout),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const connection = yield* makePiRpcConnection({
        command: "pi",
        args: ["--mode", "rpc"],
        cwd: undefined,
        env: {},
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      const listing = yield* connection
        .request({ type: "get_entries" }, 15_000)
        .pipe(Effect.exit, Effect.forkScoped);
      yield* Deferred.await(requested);
      const push = (text: string) =>
        Queue.offer(stdout, new TextEncoder().encode(text)).pipe(Effect.asVoid);
      yield* push(
        '{"id":"t3-0","type":"response","command":"get_entries","success":true,"data":{"entries":[{"text":"',
      );
      const chunk = new TextEncoder().encode("x".repeat(8 * 1024 * 1024));
      for (let i = 0; i < 32; i++) yield* Queue.offer(stdout, chunk);
      yield* push('"}]}}\n{"type":"after_oversized"}\n');
      assert.equal((yield* Queue.take(connection.events))["type"], "after_oversized");

      yield* TestClock.adjust(Duration.millis(15_000));
      const exit = yield* Fiber.join(listing);
      assert.isTrue(Exit.isFailure(exit));
      const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
      assert.notInstanceOf(error, PiRpcTimeoutError);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("PiRpc early process exit", () => {
  const makeHandle = (options: {
    readonly exitCode: Effect.Effect<ChildProcessSpawner.ExitCode>;
    readonly stderr: Stream.Stream<Uint8Array>;
  }) =>
    ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(FAKE_PID),
      exitCode: options.exitCode,
      isRunning: Effect.succeed(true),
      kill: () => Effect.void,
      unref: Effect.succeed(Effect.void),
      stdin: Sink.drain,
      stdout: Stream.empty,
      stderr: options.stderr,
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
    });

  it.effect("reports a nonzero exit code instead of an unexplained stdout close", () =>
    Effect.gen(function* () {
      const secret = "API_KEY=super-secret\n";
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
            stderr: Stream.fromIterable([new TextEncoder().encode(secret)]),
          }),
        ),
      );
      const connection = yield* makePiRpcConnection({
        command: "pi",
        args: ["--mode", "rpc"],
        cwd: undefined,
        env: {},
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      const error = yield* Queue.take(connection.events).pipe(Effect.flip);
      assert.equal(error._tag, "PiRpcError");
      assert.equal(error.operation, "read");
      assert.equal(error.detail, "pi process exited with code 1");
      assert.isFalse((error.detail ?? "").includes("API_KEY"));
      assert.isFalse((error.detail ?? "").includes("super-secret"));
      assert.isFalse(error.message.includes("API_KEY"));
      assert.isFalse(error.message.includes("super-secret"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
