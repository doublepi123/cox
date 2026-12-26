import { vi } from "vite-plus/test";
import { historyResponseItems } from "@t3tools/provider-core/server/handoffBudget";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  type ChatAttachment,
  EventId,
  MessageId,
  ModelServiceId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CommandPolicyCapabilityUnsupportedError } from "../CommandPolicy.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAppendSystemPromptFileError,
  ClaudeBackgroundWorkBlocksQueryReplacementError,
  ClaudeProviderCapabilitiesV2,
} from "../Adapters/ClaudeAdapterV2.ts";
import {
  CodexProviderCapabilitiesV2,
  canReuseCodexContextUsage,
} from "../Adapters/CodexAdapterV2.ts";
import { AcpProviderCapabilitiesV2 } from "@t3tools/provider-acp/server/adapter";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as LegacyV1ThreadImporter from "../legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as ProjectionMaintenance from "../ProjectionMaintenance.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { modelServiceReadableId } from "@t3tools/shared/modelServices";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  GROK_MODEL_SELECTION,
} from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as EffectAcpErrors from "effect-acp/errors";
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const threadId = ThreadId.make("thread:provider-switch");
const projectId = ProjectId.make("project:provider-switch");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const GROK_DRIVER = ProviderDriverKind.make("acp");

interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly text: string;
  readonly modelSelection: ModelSelection;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly nativeThreadId?: string | null;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
}

function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

function makeTestAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly modelSelection: ModelSelection;
  readonly responseByRunOrdinal: Readonly<Record<number, string>>;
  readonly responseByThreadId?: Readonly<Record<string, Readonly<Record<number, string>>>>;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly injectedHistory?: Ref.Ref<ReadonlyArray<unknown>>;
  readonly failStartOnce?: Ref.Ref<boolean>;
  readonly refuseStarts?: Ref.Ref<number>;
  readonly refusalCause?: unknown;
  readonly failInjectionOnce?: Ref.Ref<boolean>;
  readonly nativeThreadGeneration?: Ref.Ref<number>;
  readonly failResume?: boolean;
  readonly failResumeOnce?: Ref.Ref<boolean>;
  readonly initialContextUsage?: OrchestrationV2ProviderThread["contextUsage"];
  readonly getModelContextWindow?: (selection: ModelSelection) => number | undefined;
  readonly canReuseContextUsage?: ProviderAdapter.ProviderAdapterV2SessionRuntime["canReuseContextUsage"];
  readonly tokenUsageByRunOrdinal?: Readonly<
    Record<number, Omit<OrchestrationV2ProviderTurnTokenUsage, "updatedAt">>
  >;
  readonly failure?: ReturnType<typeof makeProviderFailure>;
  readonly rejectedNativeThreads?: Ref.Ref<ReadonlySet<string>>;
  readonly failedRunOrdinals?: ReadonlySet<number>;
  readonly promptDroppedRunOrdinals?: ReadonlySet<number>;
  readonly nativeTurnKept?: (nativeTurnId: string) => boolean;
  readonly interruptedRunOrdinals?: ReadonlySet<number>;
  readonly cancelledRunOrdinals?: ReadonlySet<number>;
  readonly holdRunOrdinal?: number;
  readonly pendingBackgroundWork?: Ref.Ref<boolean>;
  readonly subagentOnlyBackgroundWork?: boolean;
  readonly loseNativeResumeOnce?: Ref.Ref<boolean>;
  readonly failReplacement?: Ref.Ref<boolean>;
  readonly loseNativeSessionOnce?: Ref.Ref<boolean>;
  readonly lostNativeSessionCause?: unknown;
  readonly holdFirstTurn?: Deferred.Deferred<void>;
  readonly interruptHeldTurn?: Deferred.Deferred<void>;
  readonly beforeResume?: Effect.Effect<void>;
  readonly releaseFirstTurn?: Deferred.Deferred<void>;
  readonly backgroundWork?: Ref.Ref<boolean>;
  readonly backgroundProbeFails?: Ref.Ref<boolean>;
  readonly unloadThread?: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["unloadThread"]
  >;
  readonly closedSessions?: Ref.Ref<ReadonlyArray<string>>;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        if (input.closedSessions !== undefined) {
          const closedSessions = input.closedSessions;
          yield* Effect.addFinalizer(() =>
            Ref.update(closedSessions, (ids) => [...ids, sessionInput.providerSessionId]),
          );
        }
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: input.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          ...(input.unloadThread === undefined ? {} : { unloadThread: input.unloadThread }),
          events: Stream.fromPubSub(events),
          ...(input.nativeTurnKept === undefined
            ? {}
            : {
                nativeTurnKept: ({ nativeTurnId }) =>
                  Effect.succeed(input.nativeTurnKept!(nativeTurnId)),
              }),
          ...(input.pendingBackgroundWork === undefined
            ? {}
            : {
                hasPendingBackgroundWorkForThread: (_thread, options) =>
                  input.subagentOnlyBackgroundWork && options?.includeSubagents !== true
                    ? Effect.succeed(false)
                    : Ref.get(input.pendingBackgroundWork!),
              }),
          ...(input.getModelContextWindow === undefined
            ? {}
            : { getModelContextWindow: input.getModelContextWindow }),
          ...(input.canReuseContextUsage === undefined
            ? {}
            : { canReuseContextUsage: input.canReuseContextUsage }),
          ...(input.nativeTurnKept === undefined
            ? {}
            : {
                nativeTurnKept: ({ nativeTurnId }) =>
                  Effect.succeed(input.nativeTurnKept!(nativeTurnId)),
              }),
          ...(input.backgroundWork === undefined
            ? {}
            : {
                // Like Claude: native subagents are visible only to the session-wide
                // probe, never to the per-thread roster probe.
                hasPendingBackgroundWork:
                  input.backgroundProbeFails === undefined
                    ? Ref.get(input.backgroundWork)
                    : Ref.get(input.backgroundProbeFails).pipe(
                        Effect.flatMap((fails) =>
                          fails
                            ? Effect.die("Background probe failed")
                            : Ref.get(input.backgroundWork!),
                        ),
                      ),
                hasPendingBackgroundWorkForThread: () => Effect.succeed(false),
              }),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              if (
                threadInput.forceNewNativeThread &&
                input.failReplacement !== undefined &&
                (yield* Ref.getAndSet(input.failReplacement, false))
              ) {
                return yield* unimplemented(input.driver, "replacement initialize timed out");
              }
              const createdAt = yield* DateTime.now;
              const generation =
                input.nativeThreadGeneration === undefined
                  ? ""
                  : `:${yield* Ref.getAndUpdate(input.nativeThreadGeneration, (value) => value + 1)}`;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}${generation}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver: input.driver,
                  nativeId: nativeThreadId,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                contextUsage: input.initialContextUsage ?? null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) =>
            Effect.gen(function* () {
              if (input.beforeResume) yield* input.beforeResume;
              if (
                input.loseNativeResumeOnce !== undefined &&
                (yield* Ref.getAndSet(input.loseNativeResumeOnce, false))
              ) {
                return yield* new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: input.driver,
                  detail: "session load failed",
                  cause: EffectAcpErrors.AcpRequestError.fromProtocolError(
                    { code: -32603, message: "Session not found" },
                    { method: "session/load" },
                  ),
                });
              }
              if (
                input.failResume ||
                (input.failResumeOnce !== undefined &&
                  (yield* Ref.getAndSet(input.failResumeOnce, false)))
              )
                return yield* unimplemented(input.driver, "simulated native resume failure");
              return providerThread;
            }),
          ...(input.injectedHistory === undefined
            ? {}
            : {
                injectHistory: (history: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
                  Ref.update(input.injectedHistory!, (current) => [
                    ...current,
                    ...historyResponseItems(history.messages, history.context),
                  ]).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        if (
                          input.failInjectionOnce !== undefined &&
                          (yield* Ref.getAndSet(input.failInjectionOnce, false))
                        )
                          return yield* unimplemented(
                            input.driver,
                            "lost injection acknowledgement",
                          );
                        return true;
                      }),
                    ),
                  ),
              }),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              if (
                input.failStartOnce !== undefined &&
                (yield* Ref.getAndSet(input.failStartOnce, false))
              )
                return yield* unimplemented(input.driver, "turn start failed after injection");
              if (
                input.loseNativeSessionOnce !== undefined &&
                (yield* Ref.getAndSet(input.loseNativeSessionOnce, false))
              )
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause:
                    input.lostNativeSessionCause ??
                    EffectAcpErrors.AcpRequestError.fromProtocolError(
                      {
                        code: -32603,
                        message: `Session not found: ${turnInput.providerThread.nativeThreadRef?.nativeId}`,
                      },
                      { method: "session/load" },
                    ),
                });
              if (
                input.refuseStarts !== undefined &&
                (yield* Ref.getAndUpdate(input.refuseStarts, (left) => Math.max(0, left - 1))) > 0
              )
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause:
                    input.refusalCause ?? new ClaudeBackgroundWorkBlocksQueryReplacementError(),
                });
              if (turnInput.onPromptOffer) yield* turnInput.onPromptOffer;
              yield* Effect.yieldNow;
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  text: turnInput.message.text,
                  modelSelection: turnInput.modelSelection,
                  attachments: turnInput.message.attachments,
                  nativeThreadId: turnInput.providerThread.nativeThreadRef?.nativeId ?? null,
                  providerTurnOrdinal: turnInput.providerTurnOrdinal,
                  ...(turnInput.nativeThreadHasTurns === undefined
                    ? {}
                    : { nativeThreadHasTurns: turnInput.nativeThreadHasTurns }),
                },
              ]);
              if (
                turnInput.runOrdinal === (input.holdRunOrdinal ?? 1) &&
                input.holdFirstTurn !== undefined
              ) {
                yield* Deferred.succeed(input.holdFirstTurn, undefined);
                if (input.releaseFirstTurn === undefined) return;
                yield* Deferred.await(input.releaseFirstTurn);
              }
              const eventTime = yield* DateTime.now;
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              const nativeThreadId = turnInput.providerThread.nativeThreadRef?.nativeId ?? "";
              if (
                input.rejectedNativeThreads &&
                input.failedRunOrdinals?.has(turnInput.runOrdinal)
              ) {
                yield* Ref.update(
                  input.rejectedNativeThreads,
                  (ids) => new Set([...ids, nativeThreadId]),
                );
              }
              const rejectedHistory =
                input.rejectedNativeThreads !== undefined &&
                (yield* Ref.get(input.rejectedNativeThreads)).has(nativeThreadId);
              const terminalStatus =
                input.failedRunOrdinals?.has(turnInput.runOrdinal) || rejectedHistory
                  ? "failed"
                  : input.interruptedRunOrdinals?.has(turnInput.runOrdinal)
                    ? "interrupted"
                    : input.cancelledRunOrdinals?.has(turnInput.runOrdinal)
                      ? "cancelled"
                      : "completed";
              const response =
                input.responseByThreadId?.[turnInput.threadId]?.[turnInput.runOrdinal] ??
                input.responseByRunOrdinal[turnInput.runOrdinal] ??
                `${input.driver} response for run ${turnInput.runOrdinal}`;
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: terminalStatus,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    ...(input.promptDroppedRunOrdinals?.has(turnInput.runOrdinal)
                      ? { promptDropped: true as const }
                      : {}),
                  },
                },
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: turnInput.rootNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: terminalStatus,
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId: MessageId.make(
                      `message:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    text: rejectedHistory ? "" : response,
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  ...(terminalStatus === "failed"
                    ? {
                        status: terminalStatus,
                        failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                        failure:
                          input.failure ??
                          makeProviderFailure({
                            message: "Simulated provider failure.",
                            code: "simulated_failure",
                            class: "provider_error",
                          }),
                      }
                    : { status: terminalStatus, failure: null }),
                  threadDisposition: "reusable",
                  ...(input.promptDroppedRunOrdinals?.has(turnInput.runOrdinal)
                    ? { promptDropped: true as const }
                    : {}),
                },
              ];
              const reportedUsage = input.tokenUsageByRunOrdinal?.[turnInput.runOrdinal];
              const turnEvent = providerEvents[0];
              if (reportedUsage && turnEvent?.type === "provider_turn.updated") {
                yield* PubSub.publish(events, {
                  ...turnEvent,
                  providerTurn: {
                    ...turnEvent.providerTurn,
                    status: "running",
                    completedAt: null,
                    tokenUsage: { ...reportedUsage, updatedAt: DateTime.formatIso(eventTime) },
                  },
                });
              }
              for (const event of providerEvents) {
                yield* PubSub.publish(events, event);
              }
            }),
          steerTurn: () => Effect.void,
          interruptTurn: () =>
            input.interruptHeldTurn
              ? Deferred.succeed(input.interruptHeldTurn, undefined).pipe(Effect.asVoid)
              : Effect.void,
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unimplemented(input.driver, "readThreadSnapshot unused in provider switch test"),
          rollbackThread: () =>
            unimplemented(input.driver, "rollbackThread unused in provider switch test"),
          forkThread: () =>
            unimplemented(input.driver, "forkThread unused in provider switch test"),
        };
        return runtime;
      }),
  };
}

const waitForIdle = Effect.fn("ProviderSwitchTest.waitForIdle")(function* (
  targetThreadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const isIdle = (projection: OrchestrationV2ThreadProjection) =>
    projection.runs.every(
      (run) => !["queued", "starting", "running", "waiting"].includes(run.status),
    );
  const afterSequence = yield* eventSink.latestSequence();
  const current = yield* orchestrator.getThreadProjection(targetThreadId);
  if (isIdle(current)) {
    return current;
  }
  // Projections commit with their events, so each later event is the only time to re-read.
  const [idle] = yield* eventSink.stream({ afterSequence }).pipe(
    Stream.mapEffect(() => orchestrator.getThreadProjection(targetThreadId)),
    Stream.filter(isIdle),
    Stream.take(1),
    Stream.runCollect,
  );
  if (idle === undefined) {
    return yield* Effect.die(
      new Error("Provider switch test event stream ended before the thread went idle"),
    );
  }
  return idle;
});

// Same tag as the adapter's unexported error raised when Claude never answers setMcpServers.
class ClaudeMcpRegistrationTimeoutError extends Schema.TaggedError<ClaudeMcpRegistrationTimeoutError>()(
  "ClaudeMcpRegistrationTimeoutError",
  {},
) {}

describe("orchestration v2 provider switching", () => {
  it.effect("resends every stopped request that a closed session was carrying", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("stopped-requests-session-closed");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      let sessionOpen = true;
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "Morning summary.", 2: "", 3: "", 4: "Recovered." },
          capturedTurns,
          interruptedRunOrdinals: new Set([2, 3]),
          nativeTurnKept: (nativeTurnId) =>
            (!nativeTurnId.endsWith(":2") && !nativeTurnId.endsWith(":3")) ||
            (sessionOpen && nativeTurnId.endsWith(":2")),
        }),
      ]);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const testThreadId = ThreadId.make("thread:stopped-requests-session-closed");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:stopped-requests-session-closed:create"),
          threadId: testThreadId,
          projectId,
          title: "Stopped requests, session closed",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        let step = 0;
        const send = (text: string) =>
          Effect.gen(function* () {
            step += 1;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:stopped-requests-session-closed:msg-${step}`),
              threadId: testThreadId,
              messageId: MessageId.make(`message:stopped-requests-session-closed:${step}`),
              text,
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* waitForIdle(testThreadId);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(testThreadId);
          });

        yield* send("Morning task");
        yield* send("First stopped question");
        const afterRun3 = yield* send("Second stopped question");
        assert.notInclude((yield* Ref.get(capturedTurns)).at(-1)!.text, "First stopped question");

        sessionOpen = false;
        const afterRun4 = yield* send("Resume");
        const resumedText = (yield* Ref.get(capturedTurns)).at(-1)!.text;
        assert.include(resumedText, "First stopped question");
        assert.include(resumedText, "Second stopped question");
        for (const ordinal of [2, 3]) {
          const stoppedRun = afterRun3.runs.find((run) => run.ordinal === ordinal)!;
          assert.equal(stoppedRun.status, "interrupted");
          const stoppedTurn = afterRun4.providerTurns.find(
            (turn) => turn.runAttemptId === stoppedRun.activeAttemptId,
          );
          assert.equal(stoppedTurn?.promptDropped, true);
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "stopped-requests-session-closed",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live.each([
    "compact-native",
    "compact-legacy",
    "large-current-input",
    "screenshot-fallback",
    "screenshot-reported-capacity-native",
    "screenshot-option-change-retry-native",
    "screenshot-exhausted-target-native",
    "screenshot-exhausted-target-fallback",
    "screenshot-exhausted-target-estimate-native",
    "screenshot-exhausted-target-oversized-native",
    "screenshot-exhausted-target-tight-native",
    "screenshot-exhausted-target-background-native",
    "screenshot-exhausted-target-subagent-native",
    "prior-images-reasoning-change-replacement-small-native",
    "imported-prior-images-fallback",
    "prior-images-telemetry-native",
    "prior-images-unsent-native",
    "prior-images-legacy-replacement-native",
    "delivery-write-failure",
  ] as const)("preserves handoffs through %s", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`handoff-${scenario}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const reasoningScenario = scenario.includes("reasoning-change");
        const turnUsageScenario = reasoningScenario || scenario.includes("turn-usage");
        const modelScenario =
          scenario.includes("model") || scenario.includes("option-change") || reasoningScenario;
        const failStartOnce = yield* Ref.make(false);
        const failResumeOnce = yield* Ref.make(false);
        const generation = yield* Ref.make(0);
        const pendingBackgroundWork = yield* Ref.make(false);
        const priorImages = scenario.includes("prior-images");
        const exhaustedTarget = scenario.includes("exhausted-target");
        const replaceNative = scenario.includes("replacement");
        const capacityScenario = modelScenario || scenario.includes("reported-capacity");
        const returning =
          scenario === "large-current-input" ||
          scenario.includes("-change-") ||
          priorImages ||
          exhaustedTarget;
        const targetSelection: ModelSelection = !modelScenario
          ? CLAUDE_MODEL_SELECTION
          : {
              ...CLAUDE_MODEL_SELECTION,
              ...(reasoningScenario
                ? { options: [{ id: "reasoningEffort", value: "low" }] }
                : scenario.includes("option-change")
                  ? { options: [{ id: "contextWindow", value: "1m" }] }
                  : { model: `${CLAUDE_MODEL_SELECTION.model}-large` }),
            };
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Original partial work" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: scenario.includes("target-estimate")
              ? { 2: "x".repeat(10_000) }
              : {},
            capturedTurns,
            ...(scenario.includes("retry") || scenario.includes("unsent") ? { failStartOnce } : {}),
            ...(replaceNative ? { failResumeOnce, nativeThreadGeneration: generation } : {}),
            ...(exhaustedTarget ? { nativeThreadGeneration: generation } : {}),
            ...(scenario.includes("target-background") || scenario.includes("target-subagent")
              ? {
                  pendingBackgroundWork,
                  subagentOnlyBackgroundWork: scenario.includes("target-subagent"),
                }
              : {}),
            ...(scenario.includes("reported-capacity")
              ? { initialContextUsage: { usedTokens: 999_999, maxTokens: 1_000_000 } }
              : {}),
            ...(turnUsageScenario
              ? {
                  canReuseContextUsage: canReuseCodexContextUsage,
                  tokenUsageByRunOrdinal: {
                    2: {
                      usedTokens: replaceNative ? 30_000 : 37_321,
                      maxTokens: replaceNative
                        ? scenario.includes("small")
                          ? 32_000
                          : 64_000
                        : 258_400,
                    },
                  },
                }
              : modelScenario
                ? {
                    getModelContextWindow: (selection: ModelSelection) =>
                      selection.model.endsWith("-large") ||
                      selection.options?.some(
                        (option) => option.id === "contextWindow" && option.value === "1m",
                      )
                        ? 1_000_000
                        : 32_000,
                  }
                : scenario === "large-current-input" || priorImages || exhaustedTarget
                  ? {
                      getModelContextWindow: () =>
                        scenario.includes("target-tight") ? 18_241 : 32_000,
                    }
                  : {}),
            ...(scenario.endsWith("-native") || scenario === "large-current-input"
              ? { injectedHistory }
              : {}),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const screenshot: ChatAttachment = {
            type: "image",
            id: "screenshot",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 100_000,
          };
          const screenshots = Array.from(
            {
              length:
                scenario.includes("eight") || capacityScenario
                  ? 8
                  : scenario.includes("pair")
                    ? 2
                    : 1,
            },
            (_, index) => ({ ...screenshot, id: `screenshot-${index}` }),
          );
          const targetOrdinal = returning ? 4 : 2;
          const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`regression:${ordinal}`),
              threadId,
              messageId: MessageId.make(`regression:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments:
                turnUsageScenario && ordinal === 2
                  ? Array.from({ length: 8 }, (_, index) => ({
                      ...screenshot,
                      id: `prior-${index}`,
                    }))
                  : turnUsageScenario && ordinal >= targetOrdinal
                    ? [screenshot, { ...screenshot, id: "current-2" }]
                    : scenario.startsWith("screenshot") &&
                        ordinal >= targetOrdinal &&
                        (!exhaustedTarget || ordinal === targetOrdinal)
                      ? screenshots
                      : priorImages && ordinal === (scenario.startsWith("imported") ? 1 : 2)
                        ? [screenshot]
                        : [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
          const wait = (ordinal: number) =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
              Effect.andThen(worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("regression:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Handoff regression",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
          yield* wait(1);
          const write = eventSink.write;
          const spy =
            scenario === "delivery-write-failure"
              ? vi.spyOn(eventSink, "write").mockImplementation((input) =>
                  input.events.some(
                    (event) =>
                      event.type === "context-handoff.updated" &&
                      event.payload.delivery?.status === "inline",
                  )
                    ? Effect.fail(
                        new EventSink.EventSinkWriteError({
                          eventCount: input.events.length,
                          cause: "bookkeeping unavailable",
                        }),
                      )
                    : write(input),
                )
              : undefined;
          yield* Effect.addFinalizer(() => Effect.sync(() => spy?.mockRestore()));
          const current = scenario.startsWith("compact")
            ? "/compact"
            : scenario.includes("target-oversized")
              ? "x".repeat(40_000)
              : capacityScenario && !turnUsageScenario
                ? "x".repeat(70_000)
                : scenario === "large-current-input"
                  ? "x".repeat(9_000)
                  : "Continue work";
          if (returning) {
            if (scenario.includes("unsent")) yield* Ref.set(failStartOnce, true);
            yield* dispatch(
              2,
              turnUsageScenario
                ? "x".repeat(27_460)
                : scenario.includes("target-estimate")
                  ? "x".repeat(12_000)
                  : "Establish target",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(2);
            if (exhaustedTarget) {
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                "completed",
              );
            }
            if (exhaustedTarget && !scenario.includes("target-estimate")) {
              const target = (yield* orchestrator.getThreadProjection(
                threadId,
              )).providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("exhausted-target-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: { ...target, contextUsage: { usedTokens: 30_000, maxTokens: 32_000 } },
                  },
                ],
              });
            }
            if (modelScenario && !turnUsageScenario) {
              const target = (yield* orchestrator.getThreadProjection(
                threadId,
              )).providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("old-model-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: {
                      ...target,
                      contextUsage: {
                        usedTokens: 30_000,
                        maxTokens: 32_000,
                        autoCompactThreshold: 31_000,
                      },
                    },
                  },
                ],
              });
            }
            if (scenario.includes("legacy-replacement")) {
              const existing = yield* orchestrator.getThreadProjection(threadId);
              yield* eventSink.write({
                events: existing.attempts.map(
                  ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                    id: EventId.make(`legacy-attempt:${index}`),
                    type: "run-attempt.updated" as const,
                    threadId,
                    occurredAt: existing.thread.createdAt,
                    payload: legacy,
                  }),
                ),
              });
            }
            if (scenario.includes("telemetry")) {
              const target = (yield* orchestrator.getThreadProjection(
                threadId,
              )).providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("compacted-context-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: { ...target, contextUsage: { usedTokens: 100, maxTokens: 32_000 } },
                  },
                ],
              });
            }
            yield* dispatch(
              3,
              priorImages && !replaceNative
                ? "New source constraint " + "q".repeat(9_000)
                : "New source constraint",
              CODEX_MODEL_SELECTION,
            );
            yield* wait(3);
          }
          if (replaceNative) {
            // Switching back to Codex already released Claude's session.
            yield* Ref.set(failResumeOnce, true);
          }
          if (scenario.includes("retry")) yield* Ref.set(failStartOnce, true);
          if (scenario.includes("target-background") || scenario.includes("target-subagent"))
            yield* Ref.set(pendingBackgroundWork, true);
          yield* dispatch(targetOrdinal, current, targetSelection);
          yield* wait(targetOrdinal);
          if (scenario.includes("retry")) {
            const failed = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(failed.runs.at(-1)?.status, "failed");
            const failedUsage = failed.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!.contextUsage;
            if (reasoningScenario || scenario.includes("turn-usage")) {
              assert.deepEqual(failedUsage, { usedTokens: 37_321, maxTokens: 258_400 });
            } else {
              assert.deepEqual(failedUsage, { usedTokens: 30_000, maxTokens: 1_000_000 });
            }
            if (reasoningScenario) {
              const target = failed.providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* orchestrator.dispatch({
                type: "provider-session.detach",
                commandId: CommandId.make("detach-before-reasoning-retry"),
                threadId,
                providerSessionId: target.providerSessionId!,
              });
              yield* worker.drain();
            }
            yield* dispatch(targetOrdinal + 1, current, targetSelection);
            yield* wait(targetOrdinal + 1);
          }
          if (reasoningScenario && replaceNative) {
            const replaced = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(
              replaced.runs.at(-1)?.status,
              scenario.includes("small") ? "failed" : "completed",
            );
            const target = replaced.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            assert.isNull(target.contextUsage);
            assert.equal(yield* Ref.get(generation), 2);
            assert.equal(
              (yield* Ref.get(capturedTurns)).at(-1)!.driver,
              scenario.includes("small") ? CODEX_DRIVER : CLAUDE_DRIVER,
            );
            return;
          }
          if (replaceNative) {
            if (scenario.includes("legacy-replacement")) {
              const recovered = yield* orchestrator.getThreadProjection(threadId);
              const handoff = recovered.contextHandoffs.at(-1)!;
              const { history: _history, ...legacyHandoff } = handoff;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make("legacy-replacement-handoff"),
                    type: "context-handoff.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: {
                      ...legacyHandoff,
                      delivery: {
                        nativeThreadId: handoff.delivery!.nativeThreadId,
                        status: handoff.delivery!.status,
                        itemIds: [],
                      },
                    },
                  },
                ],
              });
            }
            yield* dispatch(
              targetOrdinal + 1,
              "Continue after native replacement",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(targetOrdinal + 1);
            yield* dispatch(
              targetOrdinal + 2,
              "Another source constraint " + "q".repeat(9_000),
              CODEX_MODEL_SELECTION,
            );
            yield* wait(targetOrdinal + 2);
            yield* dispatch(targetOrdinal + 3, current, CLAUDE_MODEL_SELECTION);
            yield* wait(targetOrdinal + 3);
          }
          const projection = yield* orchestrator.getThreadProjection(threadId);
          if (
            scenario.includes("target-oversized") ||
            scenario.includes("target-tight") ||
            scenario.includes("target-background") ||
            scenario.includes("target-subagent")
          ) {
            assert.equal(projection.runs.at(-1)?.status, "failed");
            assert.equal(yield* Ref.get(generation), 1);
            assert.equal(projection.messages.at(-1)!.text, current);
            assert.deepEqual(projection.messages.at(-1)!.attachments, screenshots);
            if (scenario.includes("target-background") || scenario.includes("target-subagent")) {
              assert.isTrue(yield* Ref.get(pendingBackgroundWork));
              const failure = projection.turnItems.findLast((item) => item.type === "error");
              assert.equal(
                failure?.type === "error" ? failure.failure.message : null,
                "The target provider still has background work running. Wait for it to finish or stop it before retrying the handoff.",
              );
            }
            return;
          }
          // A session that cannot take injected history has nothing native to compact yet.
          assert.equal(
            projection.runs.at(-1)?.status,
            scenario === "compact-legacy" ? "failed" : "completed",
          );
          if (exhaustedTarget) {
            assert.equal(yield* Ref.get(generation), 2);
            const turns = (yield* Ref.get(capturedTurns)).filter(
              (turn) => turn.driver === CLAUDE_DRIVER,
            );
            assert.notEqual(turns[0]!.nativeThreadId, turns[1]!.nativeThreadId);
            const latestRun = projection.runs.at(-1)!;
            assert.equal(
              projection.attempts.find((attempt) => attempt.id === latestRun.activeAttemptId)!
                .nativeThreadId,
              turns[1]!.nativeThreadId,
            );
            const context = scenario.endsWith("-native")
              ? yield* encodeJson(yield* Ref.get(injectedHistory))
              : turns[1]!.text;
            assert.include(context, "Original request with constraints");
            assert.include(context, "Original partial work");
            assert.include(context, "New source constraint");
            assert.include(turns[1]!.text, current);
            assert.deepEqual(turns[1]!.attachments, screenshots);
            const historyBeforeFollowup = yield* Ref.get(injectedHistory);
            yield* dispatch(5, "Continue after automatic recovery", CLAUDE_MODEL_SELECTION);
            yield* wait(5);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "completed",
            );
            assert.equal(yield* Ref.get(generation), 2);
            assert.equal(
              (yield* Ref.get(capturedTurns)).at(-1)!.text,
              "Continue after automatic recovery",
            );
            assert.deepEqual(yield* Ref.get(injectedHistory), historyBeforeFollowup);
            if (scenario.includes("target-estimate")) {
              yield* dispatch(6, "Another source turn", CODEX_MODEL_SELECTION);
              yield* wait(6);
              yield* dispatch(7, "Return after recovery", CLAUDE_MODEL_SELECTION);
              yield* wait(7);
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                "completed",
              );
              assert.equal(yield* Ref.get(generation), 2);
            }
            return;
          }
          if (priorImages) {
            const handoff = projection.contextHandoffs.at(-1)!;
            const context = scenario.endsWith("-native")
              ? yield* encodeJson(yield* Ref.get(injectedHistory))
              : (yield* Ref.get(capturedTurns)).at(-1)!.text;
            const shouldFit =
              turnUsageScenario ||
              scenario.startsWith("imported") ||
              scenario.includes("telemetry") ||
              scenario.includes("unsent") ||
              replaceNative;
            const sourceText =
              `${replaceNative ? "Another" : "New"} source constraint ` + "q".repeat(9_000);
            const sourceItem = projection.turnItems.find(
              (item) => item.type === "user_message" && item.text === sourceText,
            )!;
            assert.isDefined(sourceItem);
            if (shouldFit) {
              assert.include(context, sourceText);
              assert.include(
                projection.contextHandoffs
                  .filter(
                    (record) =>
                      record.targetRunId ===
                      (scenario.includes("retry")
                        ? projection.runs.find((run) => run.ordinal === targetOrdinal)!.id
                        : projection.runs.at(-1)!.id),
                  )
                  .flatMap((record) => record.delivery?.itemIds ?? []),
                sourceItem.id,
              );
            } else {
              assert.notInclude(context, "q".repeat(9_000));
              assert.isAbove(handoff.delivery!.omittedItemIds!.length, 0);
            }
            const latestRun = projection.runs.at(-1)!;
            const latestAttempt = projection.attempts.find(
              (attempt) => attempt.id === latestRun.activeAttemptId,
            )!;
            const target = projection.providerThreads.find(
              (thread) => thread.id === latestAttempt.providerThreadId,
            )!;
            assert.equal(latestAttempt.nativeThreadId, target.nativeThreadRef!.nativeId);
            if (turnUsageScenario) {
              if (replaceNative) assert.isNull(target.contextUsage);
              else
                assert.deepEqual(target.contextUsage, { usedTokens: 37_321, maxTokens: 258_400 });
              assert.lengthOf((yield* Ref.get(capturedTurns)).at(-1)!.attachments, 2);
            }
            if (replaceNative) assert.equal(yield* Ref.get(generation), 2);
            return;
          }
          const handoff = projection.contextHandoffs.at(-1)!;
          if (scenario.startsWith("screenshot")) {
            assert.deepEqual((yield* Ref.get(capturedTurns)).at(-1)!.attachments, screenshots);
          }
          if (scenario === "compact-legacy") {
            const { history: _history, ...legacyHandoff } = handoff;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("legacy-handoff-shape"),
                  type: "context-handoff.updated",
                  threadId,
                  runId: handoff.targetRunId,
                  occurredAt: yield* DateTime.now,
                  payload: legacyHandoff,
                },
              ],
            });
            assert.isUndefined(handoff.delivery);
            yield* dispatch(3, "Continue after compact", CLAUDE_MODEL_SELECTION);
            yield* wait(3);
            assert.include(
              (yield* Ref.get(capturedTurns)).at(-1)!.text,
              "Original request with constraints",
            );
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.at(-1)?.delivery
                ?.status,
              "inline",
            );
          } else if (
            scenario === "delivery-write-failure" ||
            (scenario.startsWith("screenshot") && scenario.endsWith("fallback"))
          ) {
            assert.equal(
              handoff.delivery?.status,
              scenario.startsWith("screenshot") ? "inline" : "pending",
            );
            assert.include(
              (yield* Ref.get(capturedTurns)).at(-1)!.text,
              "Original request with constraints",
            );
          } else {
            assert.equal(handoff.delivery?.status, "injected");
            assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, current);
            assert.include(
              yield* encodeJson(yield* Ref.get(injectedHistory)),
              "Original request with constraints",
            );
          }
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `handoff-${scenario}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
    ),
  );
  it.live.each([
    "turn-start",
    "injection",
    "large-missed-request",
    "exhausted-target-retry",
  ] as const)(
    "recovers %s failure without duplicating history in the same native thread",
    (failure) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace(`handoff-retry-${failure}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const failOnce = yield* Ref.make(true);
          const generation = yield* Ref.make(0);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: { 1: "Original partial work" },
              capturedTurns,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              injectedHistory,
              nativeThreadGeneration: generation,
              getModelContextWindow: () => 32_000,
              ...(failure !== "injection"
                ? { failStartOnce: failOnce }
                : { failInjectionOnce: failOnce }),
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`retry:${ordinal}`),
                threadId,
                messageId: MessageId.make(`retry:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text,
                attachments: [],
                modelSelection: selection,
                dispatchMode: { type: "start_immediately" },
              });
            const wait = (ordinal: number, status: "failed" | "completed") =>
              orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
                Effect.andThen(worker.drain()),
                Effect.andThen(
                  Effect.gen(function* () {
                    assert.equal(
                      (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                      status,
                    );
                  }),
                ),
              );
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("retry:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Handoff retry",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
            yield* wait(1, "completed");
            yield* dispatch(
              2,
              failure === "large-missed-request" ? "x".repeat(7_000) : "First target request",
              CLAUDE_MODEL_SELECTION,
            );
            yield* wait(2, "failed");
            const failed = yield* orchestrator.getThreadProjection(threadId);
            const failedHandoff = failed.contextHandoffs.at(-1)!;
            assert.equal(
              failedHandoff.delivery?.status,
              failure !== "injection" ? "injected" : "pending",
            );
            const historyBeforeRetry = (yield* Ref.get(injectedHistory)).length;
            if (failure === "exhausted-target-retry") {
              const target = failed.providerThreads.find(
                (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
              )!;
              yield* (yield* EventSink.EventSinkV2).write({
                events: [
                  {
                    id: EventId.make("exhausted-retry-usage"),
                    type: "provider-thread.updated",
                    threadId,
                    occurredAt: yield* DateTime.now,
                    payload: { ...target, contextUsage: { usedTokens: 30_000, maxTokens: 32_000 } },
                  },
                ],
              });
            }
            const retryText =
              failure === "large-missed-request" ? "y".repeat(10_000) : "Retry target request";
            yield* dispatch(3, retryText, CLAUDE_MODEL_SELECTION);
            yield* wait(3, "completed");
            const retried = yield* orchestrator.getThreadProjection(threadId);
            const lastTurn = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.equal(lastTurn.text, retryText);
            if (failure !== "injection" && failure !== "exhausted-target-retry") {
              const delta = yield* encodeJson(
                (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
              );
              if (failure === "large-missed-request") {
                assert.include(delta, "omitted 1 item.");
                const missedRequest = retried.turnItems.find(
                  (item) => item.type === "user_message" && item.text === "x".repeat(7_000),
                )!;
                const delivery = retried.contextHandoffs.at(-1)!.delivery!;
                assert.include(delivery.omittedItemIds ?? [], missedRequest.id);
                assert.notInclude(delivery.itemIds, missedRequest.id);
              } else assert.include(delta, "First target request");
              assert.notInclude(delta, "Original request with constraints");
              assert.notInclude(delta, "Original partial work");
              assert.equal(yield* Ref.get(generation), 1);
            } else {
              assert.equal(yield* Ref.get(generation), 2);
              assert.notEqual(
                retried.contextHandoffs.at(-1)?.delivery?.nativeThreadId,
                failedHandoff.delivery?.nativeThreadId,
              );
              const newHistory = yield* encodeJson(
                (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
              );
              assert.include(newHistory, "Original request with constraints");
              assert.include(newHistory, "Original partial work");
              assert.notInclude(newHistory, "Retry target request");
            }
            const beforeFollowup = yield* Ref.get(injectedHistory);
            const followup = "z".repeat(6_000);
            yield* dispatch(4, followup, CLAUDE_MODEL_SELECTION);
            yield* wait(4, "completed");
            assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, followup);
            assert.deepEqual(yield* Ref.get(injectedHistory), beforeFollowup);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.length,
              retried.contextHandoffs.length,
            );
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `handoff-retry-${failure}`,
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "readOnly" },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each(["subscription_sharing_unsupported_capability", "simulated_failure"])(
    "rebuilds Codex history only for sharing capability failures (%s)",
    (code) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("codex-sharing-history-recovery");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const generation = yield* Ref.make(0);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: { 1: "Partial work before the subagent error" },
              capturedTurns,
              injectedHistory,
              nativeThreadGeneration: generation,
              failedRunOrdinals: new Set([1]),
              failure: makeProviderFailure({
                class: "provider_error",
                code,
                message: "Codex used a feature that ChatGPT sharing does not support.",
              }),
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("sharing-recovery:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Sharing history recovery",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            for (const ordinal of [1, 2, 3]) {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`sharing-recovery:${ordinal}`),
                threadId,
                messageId: MessageId.make(`sharing-recovery:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text: ordinal === 1 ? "Original mobile interaction task" : `Continue ${ordinal}`,
                attachments: [],
                modelSelection: CODEX_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
              );
              yield* worker.drain();
            }
            const projection = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(
              projection.runs.map((run) => run.status),
              ["failed", "completed", "completed"],
            );
            const recovered = code === "subscription_sharing_unsupported_capability";
            assert.equal(yield* Ref.get(generation), recovered ? 2 : 1);
            assert.lengthOf(projection.providerThreads, 1);
            const turns = yield* Ref.get(capturedTurns);
            assert.equal(turns[1]?.nativeThreadId !== turns[0]?.nativeThreadId, recovered);
            assert.equal(turns[2]?.nativeThreadId, turns[1]?.nativeThreadId);
            const history = yield* encodeJson(yield* Ref.get(injectedHistory));
            if (recovered) {
              assert.include(history, "Original mobile interaction task");
              assert.include(history, "Partial work before the subagent error");
              assert.equal(projection.contextHandoffs.at(-1)?.strategy, "full_thread_summary");
            } else {
              assert.isEmpty(projection.contextHandoffs);
            }
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "codex-sharing-history-recovery",
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "readOnly" },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each(["native", "legacy"] as const)(
    "starts a replacement native thread as new after the resume fallback with %s attempts",
    (attempts) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("resume-fallback-native-turns");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const failResumeOnce = yield* Ref.make(false);
          const generation = yield* Ref.make(0);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              failResumeOnce,
              nativeThreadGeneration: generation,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const runToCompletion = Effect.fn("runToCompletion")(function* (ordinal: number) {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`resume-fallback:${ordinal}`),
                threadId,
                messageId: MessageId.make(`resume-fallback:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text: `Request ${ordinal}`,
                attachments: [],
                modelSelection: CLAUDE_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
              );
              yield* worker.drain();
              assert.equal(
                (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                "completed",
              );
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("resume-fallback:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Resume fallback",
              modelSelection: CLAUDE_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* runToCompletion(1);
            const providerThread = (yield* orchestrator.getThreadProjection(
              threadId,
            )).providerThreads.at(0);
            if (providerThread === undefined || providerThread.providerSessionId === null) {
              return yield* Effect.die("Expected a provider session after the first turn.");
            }
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("resume-fallback:detach"),
              threadId,
              providerSessionId: providerThread.providerSessionId,
            });
            yield* worker.drain();
            if (attempts === "legacy") {
              const existing = yield* orchestrator.getThreadProjection(threadId);
              yield* (yield* EventSink.EventSinkV2).write({
                events: existing.attempts.map(
                  ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                    id: EventId.make(`resume-fallback-legacy-attempt:${index}`),
                    type: "run-attempt.updated" as const,
                    threadId,
                    occurredAt: existing.thread.createdAt,
                    payload: legacy,
                  }),
                ),
              });
            }
            yield* Ref.set(failResumeOnce, true);
            yield* runToCompletion(2);
            yield* runToCompletion(3);

            const turns = yield* Ref.get(capturedTurns);
            assert.equal(turns.length, 3);
            assert.equal(yield* Ref.get(generation), 2);
            assert.notEqual(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
            assert.isAbove(turns[1]?.providerTurnOrdinal ?? 0, 1);
            assert.isFalse(turns[1]?.nativeThreadHasTurns);
            assert.equal(turns[2]?.nativeThreadId, turns[1]?.nativeThreadId);
            assert.isTrue(turns[2]?.nativeThreadHasTurns);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "resume-fallback-native-turns",
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "readOnly" },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each(["an older handoff", "a missed request"] as const)(
    "keeps the latest turn when a resume fallback also delivers %s",
    (older) =>
      Effect.scoped(
        Effect.gen(function* () {
          // A run that fails before its provider turn starts is retried as a missed request.
          const missed = older === "a missed request";
          const name = `resume-fallback-handoff-order${missed ? "-missed" : ""}`;
          const cwd = yield* checkpointWorkspace(name);
          const failStartOnce = yield* Ref.make(false);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
          const oldResult = `old result ${"o".repeat(2_500)}`;
          const latestResult = `latest result ${"l".repeat(2_500)}`;
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: { 1: oldResult, 3: latestResult },
              capturedTurns,
              injectedHistory,
              failResume: true,
              ...(missed ? { failStartOnce } : { failedRunOrdinals: new Set([2]) }),
              nativeThreadGeneration: yield* Ref.make(0),
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const runAfterDetach = Effect.fn("runAfterDetach")(function* (
              ordinal: number,
              text: string,
            ) {
              const providerSessionId = (yield* orchestrator.getThreadProjection(threadId))
                .providerThreads[0]?.providerSessionId;
              if (providerSessionId != null) {
                yield* orchestrator.dispatch({
                  type: "provider-session.detach",
                  commandId: CommandId.make(`handoff-order:detach:${ordinal}`),
                  threadId,
                  providerSessionId,
                });
                yield* worker.drain();
              }
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`handoff-order:${ordinal}`),
                threadId,
                messageId: MessageId.make(`handoff-order:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text,
                attachments: [],
                modelSelection: CLAUDE_MODEL_SELECTION,
                dispatchMode: { type: "start_immediately" },
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" || event.payload.status === "failed"),
                ),
                Stream.runHead,
              );
              yield* worker.drain();
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("handoff-order:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Resume fallback handoff order",
              modelSelection: CLAUDE_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* runAfterDetach(1, `Original brief ${"b".repeat(9_000)}`);
            yield* Ref.set(failStartOnce, missed);
            yield* runAfterDetach(2, missed ? `Request 2 ${"r".repeat(6_000)}` : "Request 2");
            yield* runAfterDetach(3, "Request 3");
            const historyBeforeRun4 = (yield* Ref.get(injectedHistory)).length;
            yield* runAfterDetach(4, "Request 4");

            const projection = yield* orchestrator.getThreadProjection(threadId);
            assert.deepEqual(
              projection.runs.map((run) => run.status),
              ["completed", "failed", "completed", "completed"],
            );
            const run4NativeThreadId = (yield* Ref.get(capturedTurns)).at(-1)?.nativeThreadId;
            assert.equal(
              projection.contextHandoffs.find(
                (handoff) => handoff.targetRunId === projection.runs[1]?.id,
              )?.delivery?.nativeThreadId,
              run4NativeThreadId,
            );
            const run4History = yield* encodeJson(
              (yield* Ref.get(injectedHistory)).slice(historyBeforeRun4),
            );
            assert.include(run4History, "Original brief");
            assert.include(run4History, latestResult);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name,
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "readOnly" },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each([
    { run3: "completed", answered: true },
    { run3: "interrupted", answered: false },
  ] as const)(
    "keeps a handed-off voice note owed across a resume fallback after run 3 %s",
    ({ run3, answered }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace(`voice-note-resume-fallback-${run3}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const failResumeOnce = yield* Ref.make(false);
          const generation = yield* Ref.make(0);
          const recording: ChatAttachment = {
            type: "file",
            id: "voice-note-12345678-1234-1234-1234-123456789abc",
            name: "recording.wav",
            mimeType: "audio/wav",
            sizeBytes: 1,
          };
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              failedRunOrdinals: new Set([1]),
              failure: makeProviderFailure({
                message: "Usage limit reached",
                class: "usage_limit",
                code: "usage_limit",
              }),
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              interruptedRunOrdinals: run3 === "interrupted" ? new Set([2, 3]) : new Set([2]),
              promptDroppedRunOrdinals: new Set([2]),
              failResumeOnce,
              nativeThreadGeneration: generation,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const testThreadId = ThreadId.make(`thread:voice-note-resume-fallback-${run3}`);
            const send = Effect.fn("send")(function* (
              ordinal: number,
              text: string,
              modelSelection: ModelSelection,
              attachments: ReadonlyArray<ChatAttachment>,
            ) {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`voice-note-fallback:${ordinal}`),
                threadId: testThreadId,
                messageId: MessageId.make(`voice-note-fallback:${ordinal}`),
                createdBy: "user",
                creationSource: "web",
                text,
                attachments: [...attachments],
                modelSelection,
                dispatchMode: { type: "start_immediately" },
              });
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.payload.ordinal === ordinal &&
                    (event.payload.status === "completed" ||
                      event.payload.status === "failed" ||
                      event.payload.status === "interrupted" ||
                      event.payload.status === "cancelled"),
                ),
                Stream.runHead,
              );
              yield* worker.drain();
            });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("voice-note-fallback:create"),
              threadId: testThreadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Voice note resume fallback",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* send(1, "", CODEX_MODEL_SELECTION, [recording]);
            yield* orchestrator.dispatch({
              type: "provider.switch",
              commandId: CommandId.make("voice-note-fallback:switch"),
              threadId: testThreadId,
              modelSelection: CLAUDE_MODEL_SELECTION,
            });
            yield* worker.drain();
            yield* send(2, "continue", CLAUDE_MODEL_SELECTION, []);
            yield* send(3, "retry", CLAUDE_MODEL_SELECTION, []);
            const claudeSessionId = (yield* orchestrator.getThreadProjection(
              testThreadId,
            )).providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )?.providerSessionId;
            if (claudeSessionId != null) {
              yield* orchestrator.dispatch({
                type: "provider-session.detach",
                commandId: CommandId.make("voice-note-fallback:detach"),
                threadId: testThreadId,
                providerSessionId: claudeSessionId,
              });
              yield* worker.drain();
            }
            yield* Ref.set(failResumeOnce, true);
            yield* send(4, "unrelated question", CLAUDE_MODEL_SELECTION, []);

            const projection = yield* orchestrator.getThreadProjection(testThreadId);
            assert.deepEqual(
              projection.runs.map((run) => run.status),
              ["failed", "interrupted", answered ? "completed" : "interrupted", "completed"],
            );
            const turns = yield* Ref.get(capturedTurns);
            assert.equal(turns.length, 4);
            assert.deepEqual(
              turns.map((turn) => turn.driver),
              [CODEX_DRIVER, CLAUDE_DRIVER, CLAUDE_DRIVER, CLAUDE_DRIVER],
            );
            assert.deepEqual(
              turns.slice(0, 3).map((turn) => turn.attachments.map((item) => item.name)),
              [["recording.wav"], ["recording.wav"], ["recording.wav"]],
            );
            assert.notEqual(turns[3]?.nativeThreadId, turns[2]?.nativeThreadId);
            assert.deepEqual(
              turns[3]?.attachments.map((item) => item.name),
              answered ? [] : ["recording.wav"],
            );
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `voice-note-resume-fallback-${run3}`,
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: { type: "readOnly" },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live.each([
    ["background work", new ClaudeBackgroundWorkBlocksQueryReplacementError()],
    ["an unreadable append file", new ClaudeAppendSystemPromptFileError({ path: "missing.md" })],
    [
      "an MCP registration timeout",
      new ClaudeAgentSdkQueryRunnerError({
        method: "setMcpServers",
        cause: new ClaudeMcpRegistrationTimeoutError(),
      }),
    ],
    // ACP rejects a model it cannot select before sending the prompt.
    [
      "an ACP start that rejected the model",
      new ProviderAdapter.ProviderAdapterTurnStartError({
        driver: ProviderDriverKind.make("grok"),
        threadId: ThreadId.make("thread:acp-refused-start"),
        providerThreadId: ProviderThreadId.make("provider-thread:acp-refused-start"),
        runId: RunId.make("run:acp-refused-start"),
        refusedBeforePrompt: true,
      }),
    ],
  ] as const)("keeps the native session after turns refused for %s", ([, refusalCause]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("refused-start-keeps-native");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const refuseStarts = yield* Ref.make(0);
        const generation = yield* Ref.make(0);
        const missedImages: ReadonlyArray<ChatAttachment> = [2, 3].map((ordinal) => ({
          type: "image",
          id: `refused-start-image-${ordinal}`,
          name: "capture.png",
          mimeType: "image/png",
          sizeBytes: 128,
        }));
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            refuseStarts,
            refusalCause,
            nativeThreadGeneration: generation,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const run = Effect.fn("run")(function* (ordinal: number) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`refused-start:${ordinal}`),
              threadId,
              messageId: MessageId.make(`refused-start:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text: `Request ${ordinal}`,
              attachments: ordinal === 2 || ordinal === 3 ? [missedImages[ordinal - 2]!] : [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            return (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status;
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("refused-start:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Refused start",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          assert.equal(yield* run(1), "completed");
          yield* Ref.set(refuseStarts, 2);
          assert.equal(yield* run(2), "failed");
          assert.equal(yield* run(3), "failed");
          assert.equal(yield* run(4), "completed");
          assert.equal(yield* run(5), "completed");

          const turns = yield* Ref.get(capturedTurns);
          assert.equal(turns.length, 3);
          assert.equal(yield* Ref.get(generation), 1);
          assert.equal(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
          assert.include(turns[1]?.text, "Request 2");
          assert.include(turns[1]?.text, "Request 3");
          assert.deepEqual(turns[1]?.attachments, missedImages);
          assert.deepEqual(turns[2]?.attachments, []);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "refused-start-keeps-native",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              registry,
            ),
          ),
        );
      }),
    ),
  );

  it.live.each(
    (
      [
        ["failed", false, false, false],
        ["failed", true, true, true],
        ["interrupted", false, true, false],
        ["interrupted", true, false, true],
        ["cancelled", false, false, false],
        ["cancelled", true, true, false],
      ] as const
    ).map(
      ([status, queued, returning, native]) =>
        [
          `${status} context ${queued ? "through the queue" : "immediately"} to ${returning ? "a returning" : "a new"} provider via ${native ? "native history" : "text"}`,
          { status, queued, returning, native },
        ] as const,
    ),
  )("hands off %s", ([, { status, queued, returning, native }]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`handoff-${status}-${queued}-${returning}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const sourceOrdinal = returning ? 2 : 1;
        const sourceSelection = returning ? CLAUDE_MODEL_SELECTION : CODEX_MODEL_SELECTION;
        const targetSelection = returning ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
        const originalPrompt = "Keep the release marker violet and preserve the existing API.";
        const partialResponse = "I checked the API and found the release configuration.";
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters(
          (
            [
              [CODEX_MODEL_SELECTION, CODEX_DRIVER, CodexProviderCapabilitiesV2],
              [CLAUDE_MODEL_SELECTION, CLAUDE_DRIVER, ClaudeProviderCapabilitiesV2],
            ] as const
          ).map(([modelSelection, driver, capabilities]) =>
            makeTestAdapter({
              instanceId: modelSelection.instanceId,
              driver,
              capabilities,
              modelSelection,
              responseByRunOrdinal: { [sourceOrdinal]: partialResponse },
              capturedTurns,
              ...(native && modelSelection.instanceId === targetSelection.instanceId
                ? { injectedHistory }
                : {}),
              ...(modelSelection.instanceId === sourceSelection.instanceId
                ? {
                    failedRunOrdinals: new Set(status === "failed" ? [sourceOrdinal] : []),
                    interruptedRunOrdinals: new Set(
                      status === "interrupted" ? [sourceOrdinal] : [],
                    ),
                    cancelledRunOrdinals: new Set(status === "cancelled" ? [sourceOrdinal] : []),
                    holdRunOrdinal: sourceOrdinal,
                    holdFirstTurn: started,
                    releaseFirstTurn: release,
                  }
                : {}),
            }),
          ),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const waitForRun = (
            ordinal: number,
            expectedStatus: "completed" | "failed" | "interrupted" | "cancelled",
          ) =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.threadId === threadId &&
                  event.payload.ordinal === ordinal &&
                  event.payload.status === expectedStatus,
              ),
              Stream.runHead,
              Effect.andThen(worker.drain()),
            );
          const dispatch = (
            key: string,
            text: string,
            modelSelection: ModelSelection,
            queue = false,
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:handoff:${key}`),
              threadId,
              messageId: MessageId.make(`message:handoff:${key}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: queue ? "queue_after_active" : "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("command:handoff:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Interrupted provider handoff",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          if (returning) {
            yield* dispatch("initial", "Earlier successful request.", CODEX_MODEL_SELECTION);
            yield* waitForRun(1, "completed");
          }
          yield* dispatch("source", originalPrompt, sourceSelection);
          yield* Deferred.await(started);
          if (queued) {
            yield* dispatch("target", "Continue", targetSelection, true);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "queued",
            );
          }
          yield* Deferred.succeed(release, undefined);
          yield* waitForRun(sourceOrdinal, status);
          if (!queued) {
            yield* dispatch("target", "Continue", targetSelection);
          }
          yield* waitForRun(sourceOrdinal + 1, "completed");
          const projection = yield* orchestrator.getThreadProjection(threadId);
          const targetRun = projection.runs.at(-1)!;
          const handoff = projection.contextHandoffs.find(
            (candidate) => candidate.id === targetRun.contextHandoffId,
          );
          assert.isDefined(handoff);
          assert.equal(
            handoff?.strategy,
            returning ? "delta_since_target_last_seen" : "full_thread_summary",
          );
          assert.deepEqual(handoff?.coveredRunOrdinals, {
            from: sourceOrdinal,
            to: sourceOrdinal,
          });
          const delivered = (yield* Ref.get(capturedTurns)).at(-1)!;
          const history = yield* Ref.get(injectedHistory);
          const deliveredHistory = native ? yield* encodeJson(history) : delivered.text;
          assert.include(deliveredHistory, originalPrompt);
          assert.include(deliveredHistory, partialResponse);
          assert.include(deliveredHistory, `run-status=${status}`);
          if (native) {
            assert.equal(delivered.text, "Continue");
            assert.notInclude(deliveredHistory, '"text":"Continue"');
            assert.include(deliveredHistory, '"role":"assistant"');
            assert.include(deliveredHistory, '"role":"user"');
            assert.equal(handoff?.delivery?.status, "injected");
          } else {
            assert.include(delivered.text, "User message:\nContinue");
            assert.equal(handoff?.delivery?.status, "inline");
          }
          assert.notInclude(deliveredHistory, "Earlier successful request.");
          yield* dispatch("back", "Finish the remaining work", sourceSelection);
          yield* waitForRun(sourceOrdinal + 2, "completed");
          const back = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.notInclude(back.text, originalPrompt);
          assert.notInclude(back.text, partialResponse);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `handoff-${status}-${queued}-${returning}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
    ),
  );

  it.live("checks the queued provider's capability while the current provider stays running", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const scenario of [
          { activeSupportsQueue: false, selectedSupportsQueue: true },
          { activeSupportsQueue: true, selectedSupportsQueue: false },
        ]) {
          const key = `active-${scenario.activeSupportsQueue}-selected-${scenario.selectedSupportsQueue}`;
          const cwd = yield* checkpointWorkspace(`queued-capability-${key}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const started = yield* Deferred.make<void>();
          const scenarioThreadId = ThreadId.make(`thread:queued-capability:${key}`);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: {
                ...CodexProviderCapabilitiesV2,
                turns: {
                  ...CodexProviderCapabilitiesV2.turns,
                  supportsQueuedMessages: scenario.activeSupportsQueue,
                },
              },
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              holdFirstTurn: started,
            }),
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: {
                ...ClaudeProviderCapabilitiesV2,
                turns: {
                  ...ClaudeProviderCapabilitiesV2.turns,
                  supportsQueuedMessages: scenario.selectedSupportsQueue,
                },
              },
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:create:${key}`),
              threadId: scenarioThreadId,
              projectId: ProjectId.make(`project:queued-capability:${key}`),
              title: "Queued capability",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:first:${key}`),
              threadId: scenarioThreadId,
              messageId: MessageId.make(`message:queued-capability:first:${key}`),
              text: "Current Codex turn",
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* Deferred.await(started);
            yield* worker.drain();
            const queue = orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-capability:claude:${key}`),
              threadId: scenarioThreadId,
              messageId: MessageId.make(`message:queued-capability:claude:${key}`),
              text: "Queued Claude turn",
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "queue_after_active" },
            });
            if (scenario.selectedSupportsQueue) {
              yield* queue;
            } else {
              const error = yield* queue.pipe(Effect.flip);
              assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
              assert.instanceOf(error.cause, CommandPolicyCapabilityUnsupportedError);
              assert.equal(error.cause.capability, "queued_messages");
            }
            const projection = yield* orchestrator.getThreadProjection(scenarioThreadId);
            assert.deepEqual(
              projection.runs.map((run) => run.status),
              scenario.selectedSupportsQueue ? ["running", "queued"] : ["running"],
            );
            assert.deepEqual(projection.thread.modelSelection, CODEX_MODEL_SELECTION);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `queued-capability-${key}`,
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }
      }),
    ),
  );

  it.live("hands completed Grok steering context to earlier queued Codex and later Claude", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-steer-provider-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "Codex queued response" },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 3: "Claude queued response" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: GROK_MODEL_SELECTION.instanceId,
            driver: GROK_DRIVER,
            capabilities: AcpProviderCapabilitiesV2,
            modelSelection: GROK_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Grok steered response" },
            capturedTurns,
          }),
        ]);
        const queuedThreadId = ThreadId.make("thread:queued-steer-provider-switch");
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const dispatch = (
            key: string,
            modelSelection: ModelSelection,
            dispatchMode: Extract<
              OrchestrationV2Command,
              { readonly type: "message.dispatch" }
            >["dispatchMode"],
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-steer-provider-switch:${key}`),
              threadId: queuedThreadId,
              messageId: MessageId.make(`message:queued-steer-provider-switch:${key}`),
              text: `Prompt ${key}`,
              attachments: [],
              modelSelection,
              dispatchMode,
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-steer-provider-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-steer-provider-switch"),
            title: "Queued steer provider switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch("first", CODEX_MODEL_SELECTION, { type: "start_immediately" });
          yield* Deferred.await(started);
          yield* worker.drain();
          yield* dispatch("codex-queued", CODEX_MODEL_SELECTION, { type: "queue_after_active" });
          yield* dispatch("claude-queued", CLAUDE_MODEL_SELECTION, { type: "queue_after_active" });
          const beforeSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            beforeSteer.runs.map((run) => run.status),
            ["running", "queued", "queued"],
          );
          assert.equal(beforeSteer.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          assert.lengthOf(beforeSteer.contextHandoffs, 0);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-steer-provider-switch:first-turn-running"),
                type: "provider-turn.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                driver: CODEX_DRIVER,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: ProviderTurnId.make("provider-turn:queued-steer-provider-switch:first"),
                  providerThreadId: beforeSteer.runs[0]!.providerThreadId!,
                  nodeId: beforeSteer.runs[0]!.rootNodeId!,
                  runAttemptId: beforeSteer.runs[0]!.activeAttemptId!,
                  nativeTurnRef: null,
                  ordinal: 1,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              },
            ],
          });
          const queuedClaudeCompleted = yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === beforeSteer.runs[2]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
            Effect.forkScoped,
          );
          yield* dispatch("grok-steer", GROK_MODEL_SELECTION, {
            type: "steer_active",
            targetRunId: beforeSteer.runs[0]!.id,
          });
          const afterSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(afterSteer.thread.modelSelection, GROK_MODEL_SELECTION);
          const interruptedTurn = afterSteer.providerTurns.find(
            (turn) => turn.runAttemptId === beforeSteer.runs[0]?.activeAttemptId,
          )!;
          const interruptedAttempt = afterSteer.attempts.find(
            (attempt) => attempt.id === beforeSteer.runs[0]?.activeAttemptId,
          )!;
          const interruptedAt = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-steer-provider-switch:first-turn-interrupted"),
                type: "provider-turn.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                driver: CODEX_DRIVER,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: interruptedAt,
                payload: {
                  ...interruptedTurn,
                  status: "interrupted",
                  completedAt: interruptedAt,
                },
              },
              {
                id: EventId.make("event:queued-steer-provider-switch:first-attempt-interrupted"),
                type: "run-attempt.updated",
                threadId: queuedThreadId,
                runId: beforeSteer.runs[0]!.id,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: interruptedAt,
                payload: {
                  ...interruptedAttempt,
                  status: "interrupted",
                  completedAt: interruptedAt,
                },
              },
            ],
          });
          yield* worker.drain();
          yield* Fiber.join(queuedClaudeCompleted);
          return yield* orchestrator.getThreadProjection(queuedThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-steer-provider-switch",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [GROK_MODEL_SELECTION.instanceId, "completed"],
            [CODEX_MODEL_SELECTION.instanceId, "completed"],
            [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
          ],
        );
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          turns.map((turn) => turn.driver),
          [CODEX_DRIVER, GROK_DRIVER, CODEX_DRIVER, CLAUDE_DRIVER],
        );
        assert.include(turns[2]?.text ?? "", "Grok steered response");
        assert.include(turns[3]?.text ?? "", "Grok steered response");
        assert.include(turns[3]?.text ?? "", "Codex queued response");
        assert.deepEqual(
          projection.contextHandoffs.map((handoff) => handoff.targetRunId),
          [projection.runs[0]?.id, projection.runs[1]?.id, projection.runs[2]?.id],
        );
      }),
    ),
  );

  // regression: #44279 a portable fork's first /compact reached a fresh native session without the fork's history.
  it.live(
    "compacts a portable fork's first turn only after its session has the inherited history",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("fork-first-compact");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "The release marker is violet." },
            capturedTurns,
          }),
          // No injectHistory, like Antigravity: the history can only reach the session in a prompt.
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const sourceThreadId = ThreadId.make("thread:fork-first-compact:source");
        const forkThreadId = ThreadId.make("thread:fork-first-compact:fork");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (
            threadId: ThreadId,
            name: string,
            text: string,
            modelSelection: ModelSelection,
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fork-first-compact:${name}`),
              threadId,
              messageId: MessageId.make(`message:fork-first-compact:${name}`),
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
          const settle = (threadId: ThreadId) =>
            worker.drain().pipe(
              Effect.andThen(waitForIdle(threadId)),
              Effect.tap(() => worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:fork-first-compact:create"),
            threadId: sourceThreadId,
            projectId,
            title: "Fork first compact",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* send(sourceThreadId, "source", "Prompt source", CODEX_MODEL_SELECTION);
          const source = yield* settle(sourceThreadId);
          yield* orchestrator.dispatch({
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:fork-first-compact:fork"),
            sourceThreadId,
            targetThreadId: forkThreadId,
            sourcePoint: { type: "run", runId: source.runs[0]!.id },
            title: "Fork",
          });
          yield* send(forkThreadId, "compact", "/compact", CLAUDE_MODEL_SELECTION);
          const compacted = yield* settle(forkThreadId);
          const forkTurns = () =>
            Ref.get(capturedTurns).pipe(
              Effect.map((turns) => turns.filter((turn) => turn.threadId === forkThreadId)),
            );
          // Compacting the fork's empty native session would summarize nothing.
          assert.isEmpty(yield* forkTurns());
          assert.equal(compacted.runs.at(-1)?.status, "failed");
          // Shown as a failed compaction, like a provider's own, not as a thread error.
          assert.isTrue(
            compacted.turnItems.some(
              (item) => item.type === "compaction" && item.status === "failed",
            ),
          );
          assert.isFalse(compacted.turnItems.some((item) => item.type === "error"));

          yield* send(forkThreadId, "next", "Continue", CLAUDE_MODEL_SELECTION);
          yield* settle(forkThreadId);
          const [next] = yield* forkTurns();
          assert.include(next!.text, "Prompt source");
          assert.include(next!.text, "release marker is violet");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "fork-first-compact",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live.each([
    { scenario: "missing native id", replacementFails: false, transport: false },
    { scenario: "replacement first fails", replacementFails: true, transport: false },
    { scenario: "transport disconnect", replacementFails: false, transport: true },
  ])("recovers a lost native ACP session ($scenario)", ({ replacementFails, transport }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("lost-native-start");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const loseNativeSessionOnce = yield* Ref.make(false);
        const failReplacement = yield* Ref.make(false);
        const loseNativeResumeOnce = yield* Ref.make(false);
        const selection = GROK_MODEL_SELECTION;
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            driver: GROK_DRIVER,
            instanceId: selection.instanceId,
            modelSelection: selection,
            capabilities: AcpProviderCapabilitiesV2,
            responseByRunOrdinal: { 1: "Prior answer", 2: "Recovered answer" },
            capturedTurns,
            loseNativeSessionOnce,
            ...(transport
              ? {
                  lostNativeSessionCause: new EffectAcpErrors.AcpTransportError({
                    detail: "The native ACP connection closed during session/load.",
                    cause: new Error("ACP input stream closed"),
                  }),
                }
              : {}),
            loseNativeResumeOnce,
            failReplacement,
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("lost:create"),
            threadId,
            projectId,
            title: "Lost ACP session",
            modelSelection: selection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          for (const ordinal of [1, 2]) {
            if (ordinal === 2) {
              if (replacementFails) {
                const prior = yield* orchestrator.getThreadProjection(threadId);
                const providerSessionId = prior.providerThreads[0]?.providerSessionId;
                if (providerSessionId == null)
                  return yield* Effect.die("Expected the source session");
                yield* orchestrator.dispatch({
                  type: "provider-session.detach",
                  commandId: CommandId.make("lost:detach"),
                  threadId,
                  providerSessionId,
                });
                yield* worker.drain();
                yield* Ref.set(loseNativeResumeOnce, true);
                yield* Ref.set(failReplacement, true);
              } else yield* Ref.set(loseNativeSessionOnce, true);
            }
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`lost:${ordinal}`),
              messageId: MessageId.make(`lost:${ordinal}`),
              threadId,
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
              createdBy: "user",
              creationSource: "web",
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          }
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            projection.runs.map((run) => run.status),
            ["completed", "completed"],
          );
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 2);
          assert.notEqual(turns[0]?.nativeThreadId, turns[1]?.nativeThreadId);
          assert.isTrue(
            projection.turnItems.some(
              (item) => item.type === "handoff" && item.runId === projection.runs[1]?.id,
            ),
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "lost-native-start",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              registry,
            ),
          ),
        );
      }),
    ),
  );

  it.live("shows the imported context handoff when the first send switches providers", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("imported-native-switch");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "PELICAN" },
          capturedTurns,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("imported-native:create"),
          threadId,
          projectId,
          createdBy: "system",
          creationSource: "server",
          title: "Imported Claude Code session",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        // The rows AgentSessionImporter writes: imported messages without a run,
        // bound to the strong native session they came from.
        const created = yield* orchestrator.getThreadProjection(threadId);
        const at = created.thread.createdAt;
        const providerThread: OrchestrationV2ProviderThread = {
          id: ProviderThreadId.make("provider-thread:imported-native"),
          driver: CLAUDE_DRIVER,
          providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: {
            driver: CLAUDE_DRIVER,
            nativeId: "native-session",
            strength: "strong",
          },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: at,
          updatedAt: at,
        };
        const common = {
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          status: "completed" as const,
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
        };
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("imported-native:thread"),
              type: "thread.metadata-updated",
              threadId,
              providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
              occurredAt: at,
              payload: {
                ...created.thread,
                historyOrigin: "v1_import",
                activeProviderThreadId: providerThread.id,
              },
            },
            {
              id: EventId.make("imported-native:user"),
              type: "turn-item.updated",
              threadId,
              occurredAt: at,
              payload: {
                ...common,
                id: TurnItemId.make("imported-native:user"),
                ordinal: 1,
                createdBy: "user",
                creationSource: "server",
                type: "user_message",
                messageId: MessageId.make("imported-native:user"),
                inputIntent: "turn_start",
                text: "Remember the code word PELICAN.",
                attachments: [],
              },
            },
            {
              id: EventId.make("imported-native:assistant"),
              type: "turn-item.updated",
              threadId,
              occurredAt: at,
              payload: {
                ...common,
                id: TurnItemId.make("imported-native:assistant"),
                ordinal: 2,
                type: "assistant_message",
                messageId: MessageId.make("imported-native:assistant"),
                text: "OK",
                streaming: false,
              },
            },
            {
              id: EventId.make("imported-native:provider-thread"),
              type: "provider-thread.updated",
              threadId,
              driver: CLAUDE_DRIVER,
              providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
              occurredAt: at,
              payload: providerThread,
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("imported-native:switch"),
          threadId,
          messageId: MessageId.make("imported-native:switch"),
          createdBy: "user",
          creationSource: "web",
          text: "What was the code word?",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* worker.drain();
        const projection = yield* waitForIdle(threadId).pipe(
          Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
        );
        const run = projection.runs[0];
        assert.isDefined(run);
        assert.isNotNull(run.contextHandoffId);
        const handoffItem = projection.turnItems.find(
          (item) => item.type === "handoff" && item.runId === run.id,
        );
        assert.isDefined(handoffItem);
        assert.equal(
          handoffItem.type === "handoff" ? handoffItem.contextHandoffId : null,
          run.contextHandoffId,
        );
        assert.equal(handoffItem.title, "Imported context");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "imported-native-switch",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  const accountSwitch = (mode: "queued" | "active" | "retry") =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`${mode}-account-switch`);
        const interrupted = yield* Deferred.make<void>();
        const releases = yield* Ref.make(0);
        const writerReleased = yield* Deferred.make<void>();
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const alternateSelection: ModelSelection = {
          ...CODEX_MODEL_SELECTION,
          instanceId: ProviderInstanceId.make("codex-alternate"),
        };
        const alternateCapabilities = {
          ...CodexProviderCapabilitiesV2,
          canConsumeHandoffSummaries: false,
        };
        const adapters = [
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            holdFirstTurn: started,
            interruptHeldTurn: interrupted,
            unloadThread: ({ awaitClosed, providerThread }) =>
              Effect.gen(function* () {
                if (!awaitClosed) return;
                assert.equal(providerThread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
                const count = yield* Ref.updateAndGet(releases, (n) => n + 1);
                if (mode === "retry" && count === 1) {
                  return yield* unimplemented(CODEX_DRIVER, "thread not closed");
                }
                yield* Deferred.succeed(writerReleased, undefined);
              }),
          }),
          makeTestAdapter({
            instanceId: alternateSelection.instanceId,
            driver: CODEX_DRIVER,
            capabilities: alternateCapabilities,
            modelSelection: alternateSelection,
            responseByRunOrdinal: { 2: "Alternate account complete" },
            beforeResume: Effect.gen(function* () {
              assert.isTrue(yield* Deferred.isDone(writerReleased));
            }),
            capturedTurns,
          }),
        ];
        const layerRegistry = Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            get: (instanceId) => {
              const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
              return adapter === undefined
                ? Effect.fail(
                    new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                  )
                : Effect.succeed(adapter);
            },
            list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
            getMetadata: (instanceId) => {
              const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
              return adapter === undefined
                ? Effect.fail(
                    new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                  )
                : Effect.succeed({
                    driver: CODEX_DRIVER,
                    continuationKey: "codex:shared-native-account-history",
                    enabled: true,
                    capabilities:
                      instanceId === alternateSelection.instanceId
                        ? alternateCapabilities
                        : CodexProviderCapabilitiesV2,
                  });
            },
          }),
        );
        const queuedThreadId = ThreadId.make("thread:queued-account-switch");
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-account-switch"),
            title: "Queued account switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:first"),
            threadId: queuedThreadId,
            messageId: MessageId.make("message:queued-account-switch:first"),
            text: "First account turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          if (mode !== "queued") {
            yield* worker.drain();
            const initial = yield* orchestrator.getThreadProjection(queuedThreadId);
            const run = initial.runs[0]!;
            const attempt = initial.attempts.find((item) => item.id === run.activeAttemptId)!;
            const source = initial.providerThreads[0]!;
            const now = yield* DateTime.now;
            const binding = {
              threadId: queuedThreadId,
              runId: run.id,
              nodeId: run.rootNodeId!,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
            };
            const turn = {
              id: ProviderTurnId.make("provider-turn:account-switch:first"),
              providerThreadId: source.id,
              nodeId: run.rootNodeId!,
              runAttemptId: attempt.id,
              nativeTurnRef: null,
              ordinal: 1,
              startedAt: now,
            };
            yield* eventSink.write({
              events: [
                {
                  ...binding,
                  id: EventId.make("event:account-switch:running"),
                  type: "provider-turn.updated",
                  driver: CODEX_DRIVER,
                  payload: { ...turn, status: "running", completedAt: null },
                },
              ],
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:account-switch:steer"),
              threadId: queuedThreadId,
              messageId: MessageId.make("message:account-switch:steer"),
              text: "Steered request",
              attachments: [],
              modelSelection: alternateSelection,
              dispatchMode: { type: "restart_active", targetRunId: run.id },
            });
            yield* Deferred.await(interrupted);
            const completedAt = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  ...binding,
                  id: EventId.make("event:account-switch:interrupted"),
                  type: "provider-turn.updated",
                  driver: CODEX_DRIVER,
                  payload: { ...turn, status: "interrupted", completedAt },
                },
                {
                  ...binding,
                  id: EventId.make("event:account-switch:attempt"),
                  type: "run-attempt.updated",
                  payload: { ...attempt, status: "interrupted", completedAt },
                },
              ],
            });
            if (mode === "retry") {
              yield* orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) => event.type === "run.updated" && event.payload.status === "failed",
                ),
                Stream.runHead,
              );
              yield* worker.drain();
              const failed = yield* orchestrator.getThreadProjection(queuedThreadId);
              assert.equal(failed.runs[0]?.status, "failed");
              assert.equal(failed.providerThreads[0]?.providerSessionId, source.providerSessionId);
              assert.equal(
                failed.providerThreads[0]?.providerInstanceId,
                source.providerInstanceId,
              );
              assert.lengthOf(yield* Ref.get(capturedTurns), 1);
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make("command:account-switch:retry"),
                threadId: queuedThreadId,
                messageId: MessageId.make("message:account-switch:retry"),
                text: "Retry request",
                attachments: [],
                modelSelection: alternateSelection,
                dispatchMode: { type: "start_immediately" },
              });
            }
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) => event.type === "run.updated" && event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            const delivered = yield* orchestrator.getThreadProjection(queuedThreadId);
            assert.lengthOf(delivered.providerThreads, 1);
            assert.equal(
              delivered.providerThreads[0]?.providerInstanceId,
              alternateSelection.instanceId,
            );
            assert.deepEqual(delivered.providerThreads[0]?.nativeThreadRef, source.nativeThreadRef);
            assert.equal(yield* Ref.get(releases), mode === "retry" ? 2 : 1);
            return delivered;
          }
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-account-switch:second"),
            threadId: queuedThreadId,
            messageId: MessageId.make("message:queued-account-switch:second"),
            text: "Alternate account turn",
            attachments: [],
            modelSelection: alternateSelection,
            dispatchMode: { type: "queue_after_active" },
          });
          const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued"],
          );
          assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          const sourceNativeRef = queued.providerThreads.find(
            (providerThread) => providerThread.id === queued.runs[0]?.providerThreadId,
          )?.nativeThreadRef;
          assert.isNotNull(sourceNativeRef);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-account-switch:first-complete"),
                type: "run.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[1]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const delivered = yield* orchestrator.getThreadProjection(queuedThreadId);
          const targetNativeRef = delivered.providerThreads.find(
            (providerThread) => providerThread.id === delivered.runs[1]?.providerThreadId,
          )?.nativeThreadRef;
          assert.deepEqual(targetNativeRef, sourceNativeRef);
          assert.isTrue(yield* Deferred.isDone(writerReleased));
          return delivered;
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-account-switch",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
        if (mode !== "queued") {
          assert.deepEqual(
            projection.runs.map((run) => run.status),
            mode === "retry" ? ["failed", "completed"] : ["completed"],
          );
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 2);
          assert.match(
            turns[1]!.text,
            mode === "retry" ? /Steered request[\s\S]*Retry request/ : /Steered request/,
          );
          return;
        }
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [CODEX_MODEL_SELECTION.instanceId, "completed"],
            [alternateSelection.instanceId, "completed"],
          ],
        );
        assert.lengthOf(projection.contextHandoffs, 0);
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.text),
          ["First account turn", "Alternate account turn"],
        );
      }),
    );

  it.live("resumes a queued account switch without requiring a portable handoff", () =>
    accountSwitch("queued"),
  );
  it.live("releases a pooled account before resuming an active account switch", () =>
    accountSwitch("active"),
  );
  it.live("retries a refused release after an active account switch", () => accountSwitch("retry"));

  it.live("finishes earlier queued Codex turns before handing context to queued Claude", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-provider-switch");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Codex current turn complete",
              2: "Codex first queued turn complete",
              3: "Codex second queued turn complete",
            },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 4: "Claude turn complete" },
            capturedTurns,
          }),
        ]);
        const queuedThreadId = ThreadId.make("thread:queued-provider-switch");
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
          const dispatch = (ordinal: number, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:queued-provider-switch:${ordinal}`),
              threadId: queuedThreadId,
              messageId: MessageId.make(`message:queued-provider-switch:${ordinal}`),
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection,
              dispatchMode: {
                type: ordinal === 1 ? "start_immediately" : "queue_after_active",
              },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-provider-switch:create"),
            threadId: queuedThreadId,
            projectId: ProjectId.make("project:queued-provider-switch"),
            title: "Queued provider switch",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch(1, CODEX_MODEL_SELECTION);
          yield* Deferred.await(started);
          yield* dispatch(2, CODEX_MODEL_SELECTION);
          yield* dispatch(3, CODEX_MODEL_SELECTION);
          yield* dispatch(4, CLAUDE_MODEL_SELECTION);
          const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued", "queued", "queued"],
          );
          assert.equal(queued.thread.activeProviderThreadId, queued.runs[0]?.providerThreadId);
          assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          assert.lengthOf(queued.contextHandoffs, 0);
          const activeSession = queued.providerSessions.find(
            (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
          );
          assert.isDefined(activeSession);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              ...(["stopped", "error"] as const).map((status) => ({
                id: EventId.make(`event:queued-provider-switch:dead-session:${status}`),
                type: "provider-session.updated" as const,
                threadId: queuedThreadId,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  ...activeSession!,
                  id: ProviderSessionId.make(`provider-session:queued-provider-switch:${status}`),
                  status,
                },
              })),
              {
                id: EventId.make("event:queued-provider-switch:first-response"),
                type: "turn-item.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                nodeId: queued.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("turn-item:queued-provider-switch:first-response"),
                  threadId: queuedThreadId,
                  runId: queued.runs[0]!.id,
                  nodeId: queued.runs[0]!.rootNodeId!,
                  providerThreadId: queued.runs[0]!.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 101,
                  status: "completed",
                  title: null,
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "assistant_message",
                  messageId: MessageId.make("message:queued-provider-switch:first-response"),
                  text: "Codex current turn complete",
                  streaming: false,
                },
              },
              {
                id: EventId.make("event:queued-provider-switch:first-complete"),
                type: "run.updated",
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[3]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const detachEvents = yield* eventSink.stream({ threadId: queuedThreadId }).pipe(
            Stream.filter((stored) => stored.event.type === "provider-session.detached"),
            Stream.take(1),
            Stream.runCollect,
          );
          assert.equal(
            detachEvents[0]?.event.type === "provider-session.detached"
              ? detachEvents[0].event.payload.providerSessionId
              : null,
            activeSession?.id,
          );
          const startCommandId = CommandId.make(
            `command:system:start-queued:${queued.runs[3]!.id}`,
          );
          const detachEffects = (yield* effectOutbox.listByCommandId(startCommandId)).filter(
            (effect) => effect.request.type === "provider-session.detach",
          );
          assert.deepEqual(
            detachEffects.map((effect) =>
              effect.request.type === "provider-session.detach"
                ? effect.request.providerSessionId
                : null,
            ),
            [activeSession?.id],
          );
          return yield* orchestrator.getThreadProjection(queuedThreadId);
        }).pipe(
          Effect.provide(
            Layer.merge(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "queued-provider-switch",
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                layerRegistry,
                { databaseLayer: layerDatabase },
              ),
              layerOutboxProvided,
            ),
          ),
        );
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "completed"],
            ["codex", "completed"],
            ["codex", "completed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.deepEqual(
          turns.map((turn) => [turn.driver, turn.text.includes("Prompt 4")]),
          [
            ["codex", false],
            ["codex", false],
            ["codex", false],
            ["claudeAgent", true],
          ],
        );
        assert.lengthOf(projection.contextHandoffs, 1);
        assert.equal(projection.contextHandoffs[0]?.targetRunId, projection.runs[3]?.id);
        const handoffItem = projection.turnItems.find(
          (item) => item.type === "handoff" && item.runId === projection.runs[3]?.id,
        );
        assert.equal(
          handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
          projection.contextHandoffs[0]?.id,
        );
        const queuedUserItem = projection.turnItems.find(
          (item) => item.type === "user_message" && item.runId === projection.runs[3]?.id,
        );
        assert.isBelow(handoffItem?.ordinal ?? Infinity, queuedUserItem?.ordinal ?? -Infinity);
        assert.include(
          handoffItem?.type === "handoff" ? handoffItem.summary : "",
          "Codex second queued turn complete",
        );
        assert.include(turns[3]?.text ?? "", "Codex current turn complete");
        assert.include(turns[3]?.text ?? "", "Codex first queued turn complete");
        assert.include(turns[3]?.text ?? "", "Codex second queued turn complete");
      }),
    ),
  );

  // regression: #20343 sending to an instance with separate history must release the old session
  it.live.each([
    [
      "detaches the previous instance's session when a send hands off to another instance",
      { background: false, queued: false, sharedHistory: false },
    ],
    [
      "keeps a busy previous session running when a hand-off starts",
      { background: true, queued: false, sharedHistory: false },
    ],
    [
      "refuses an account switch while the replaced session still runs background work",
      { background: true, queued: false, sharedHistory: true },
    ],
    [
      "keeps a busy previous session running when a queued hand-off starts",
      { background: true, queued: true, sharedHistory: false },
    ],
    [
      "holds a queued account switch while the replaced session still runs background work",
      { background: true, queued: true, sharedHistory: true },
    ],
  ] as const)("%s", ([, { background, queued, sharedHistory }]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("handoff-releases-session");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const backgroundWork = yield* Ref.make(background);
      const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const secondSelection: ModelSelection = {
        ...CLAUDE_MODEL_SELECTION,
        instanceId: ProviderInstanceId.make("claude-second-account"),
      };
      const adapters = [
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "First account complete" },
          capturedTurns,
          backgroundWork,
          closedSessions,
          ...(queued ? { holdFirstTurn: firstStarted, releaseFirstTurn: releaseFirst } : {}),
        }),
        makeTestAdapter({
          instanceId: secondSelection.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: secondSelection,
          responseByRunOrdinal: { 2: "Second account complete" },
          capturedTurns,
        }),
      ];
      // Without a shared continuation key, each Claude instance owns its own native history.
      const layerRegistry = sharedHistory
        ? Layer.succeed(
            ProviderAdapterRegistry.ProviderAdapterRegistryV2,
            ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
              get: (instanceId) => {
                const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
                return adapter === undefined
                  ? Effect.fail(
                      new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                        instanceId,
                      }),
                    )
                  : Effect.succeed(adapter);
              },
              list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
              getMetadata: () =>
                Effect.succeed({
                  driver: CLAUDE_DRIVER,
                  continuationKey: "claude:shared-native-account-history",
                  enabled: true,
                  capabilities: ClaudeProviderCapabilitiesV2,
                }),
            }),
          )
        : ProviderAdapterRegistry.layerFromAdapters(adapters);
      const handoffThreadId = ThreadId.make("thread:handoff-releases-session");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (ordinal: number, modelSelection: ModelSelection, attempt = "") =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:handoff-releases-session:${ordinal}${attempt}`),
            threadId: handoffThreadId,
            messageId: MessageId.make(`message:handoff-releases-session:${ordinal}${attempt}`),
            text: `Prompt ${ordinal}`,
            attachments: [],
            modelSelection,
            dispatchMode: { type: queued ? "queue_after_active" : "start_immediately" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:handoff-releases-session:create"),
          threadId: handoffThreadId,
          projectId: ProjectId.make("project:handoff-releases-session"),
          title: "Handoff releases session",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* send(1, CLAUDE_MODEL_SELECTION);

        if (queued) {
          yield* Deferred.await(firstStarted);
          yield* send(2, secondSelection);
          const queuedRunId = (yield* orchestrator.getThreadProjection(handoffThreadId)).runs[1]
            ?.id;
          assert.isDefined(queuedRunId);
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === queuedRunId &&
                (event.payload.queueHeld === true || event.payload.status === "completed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const afterQueue = yield* orchestrator.getThreadProjection(handoffThreadId);
          const firstSession = afterQueue.providerSessions.find(
            (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          );
          // Detaching would end the background agents, so the busy session must stay up.
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(firstSession?.status, "ready");
          if (!sharedHistory) {
            assert.deepEqual(
              afterQueue.runs.map((run) => [run.providerInstanceId, run.status]),
              [
                [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
                [secondSelection.instanceId, "completed"],
              ],
            );
            return;
          }
          // Resuming the native thread beside the busy session would fork its history.
          assert.deepEqual(
            afterQueue.runs.map((run) => [run.status, run.queueHeld === true]),
            [
              ["completed", false],
              ["queued", true],
            ],
          );
          assert.lengthOf(yield* Ref.get(capturedTurns), 1);
          yield* Ref.set(backgroundWork, false);
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("command:handoff-releases-session:resume"),
            threadId: handoffThreadId,
          });
          yield* worker.drain();
          const resumed = yield* waitForIdle(handoffThreadId);
          assert.deepEqual(
            resumed.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
              [secondSelection.instanceId, "completed"],
            ],
          );
          assert.deepEqual(yield* Ref.get(closedSessions), [firstSession!.id]);
          return;
        }

        yield* worker.drain();
        yield* waitForIdle(handoffThreadId);
        // The run completes before its checkpoint capture; let the capture finish first.
        yield* worker.drain();
        const afterFirst = yield* orchestrator.getThreadProjection(handoffThreadId);
        const firstSession = afterFirst.providerSessions.find(
          (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
        );
        assert.equal(firstSession?.status, "ready");

        if (background && !sharedHistory) {
          yield* send(2, secondSelection);
          yield* worker.drain();
          const afterHandoff = yield* waitForIdle(handoffThreadId);
          assert.deepEqual(
            afterHandoff.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
              [secondSelection.instanceId, "completed"],
            ],
          );
          // Detaching would end the background agents, so the busy session must stay up.
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(
            afterHandoff.providerSessions.find((session) => session.id === firstSession!.id)
              ?.status,
            "ready",
          );
          return;
        }

        if (background) {
          // Native subagents live only in the adapter's roster, so the projection's
          // pendingBackgroundTasks stays empty while the probe still reports work.
          assert.deepEqual(afterFirst.providerThreads[0]?.pendingBackgroundTasks ?? [], []);
          const refused = yield* send(2, secondSelection, ":refused").pipe(Effect.flip);
          assert.include(String(refused.cause), "still running background agents or commands");
          const unchanged = yield* orchestrator.getThreadProjection(handoffThreadId);
          assert.lengthOf(unchanged.runs, 1);
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(unchanged.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
          assert.deepEqual(
            unchanged.providerSessions.map((session) => [session.id, session.status]),
            [[firstSession!.id, "ready"]],
          );
          return;
        }

        yield* send(2, secondSelection);
        yield* worker.drain();
        const afterSecond = yield* waitForIdle(handoffThreadId);
        yield* worker.drain();
        const projection = yield* orchestrator.getThreadProjection(handoffThreadId);

        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
            [secondSelection.instanceId, "completed"],
          ],
        );
        assert.lengthOf(afterSecond.contextHandoffs, 1);
        assert.deepEqual(
          projection.providerSessions.map((session) => session.providerInstanceId),
          [secondSelection.instanceId],
        );
        // The detached event alone hides the session; the runtime must also close.
        assert.deepEqual(yield* Ref.get(closedSessions), [firstSession!.id]);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "handoff-releases-session",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live.each([
    ["runtime mode", "runtime-mode"],
    ["worktree", "worktree"],
    ["provider instance", "instance"],
  ] as const)("keeps background work alive when the %s changes on an idle thread", ([, change]) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`settings-background-${change}`);
        const nextCwd = yield* checkpointWorkspace(`settings-background-${change}-next`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const backgroundWork = yield* Ref.make(false);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const secondSelection: ModelSelection = {
          ...CLAUDE_MODEL_SELECTION,
          instanceId: ProviderInstanceId.make("claude-second-account"),
        };
        const threadId = ThreadId.make(`thread:settings-background-${change}`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:settings-background-${change}:create`),
            threadId,
            projectId: ProjectId.make(`project:settings-background-${change}`),
            title: "Settings change with background work",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:settings-background-${change}:send`),
            threadId,
            messageId: MessageId.make(`message:settings-background-${change}:send`),
            text: "Start background work",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* worker.drain();
          const afterFirst = yield* waitForIdle(threadId);
          const session = afterFirst.providerSessions[0];
          assert.equal(session?.status, "ready");
          yield* Ref.set(backgroundWork, true);

          const commandId = CommandId.make(`command:settings-background-${change}:change`);
          yield* orchestrator
            .dispatch(
              change === "runtime-mode"
                ? {
                    type: "thread.runtime-mode.set",
                    commandId,
                    threadId,
                    runtimeMode: "auto-accept-edits",
                  }
                : change === "worktree"
                  ? { type: "thread.metadata.update", commandId, threadId, worktreePath: nextCwd }
                  : {
                      type: "thread.model-selection.set",
                      commandId,
                      threadId,
                      modelSelection: secondSelection,
                    },
            )
            .pipe(Effect.ignore);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.deepEqual(
            projection.providerSessions.map((candidate) => [candidate.id, candidate.status]),
            [[session!.id, "ready"]],
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `settings-background-${change}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              ProviderAdapterRegistry.layerFromAdapters([
                makeTestAdapter({
                  instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  driver: CLAUDE_DRIVER,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  responseByRunOrdinal: { 1: "Background work started" },
                  capturedTurns,
                  backgroundWork,
                  closedSessions,
                }),
                makeTestAdapter({
                  instanceId: secondSelection.instanceId,
                  driver: CLAUDE_DRIVER,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  modelSelection: secondSelection,
                  responseByRunOrdinal: {},
                  capturedTurns,
                }),
              ]),
            ),
          ),
        );
      }),
    ),
  );

  it.live(
    "refuses a later instance change while a retained hand-off session runs background work",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("retained-session-background");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const codexBackgroundWork = yield* Ref.make(true);
        const firstStarted = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const threadId = ThreadId.make("thread:retained-session-background");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (ordinal: number, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:retained-session-background:${ordinal}`),
              threadId,
              messageId: MessageId.make(`message:retained-session-background:${ordinal}`),
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "queue_after_active" },
            });
          const selectGrok = (attempt: string) =>
            orchestrator.dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make(`command:retained-session-background:select:${attempt}`),
              threadId,
              modelSelection: GROK_MODEL_SELECTION,
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:retained-session-background:create"),
            threadId,
            projectId: ProjectId.make("project:retained-session-background"),
            title: "Retained session with background work",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* send(1, CODEX_MODEL_SELECTION);
          yield* Deferred.await(firstStarted);
          yield* send(2, CLAUDE_MODEL_SELECTION);
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* worker.drain();
          const afterHandoff = yield* waitForIdle(threadId);
          assert.deepEqual(
            afterHandoff.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CODEX_MODEL_SELECTION.instanceId, "completed"],
              [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
            ],
          );
          const codexSession = afterHandoff.providerSessions.find(
            (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
          );
          assert.equal(codexSession?.status, "ready");

          const refused = yield* selectGrok("busy").pipe(Effect.flip);
          assert.include(String(refused.cause), "still running background agents or commands");
          yield* worker.drain();
          const unchanged = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(unchanged.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
          assert.include(
            unchanged.providerSessions.map((session) => session.id),
            codexSession!.id,
          );

          yield* Ref.set(codexBackgroundWork, false);
          yield* selectGrok("idle");
          yield* worker.drain();
          const switched = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(switched.thread.providerInstanceId, GROK_MODEL_SELECTION.instanceId);
          assert.notInclude(
            switched.providerSessions.map((session) => session.id),
            codexSession!.id,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "retained-session-background",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              ProviderAdapterRegistry.layerFromAdapters([
                makeTestAdapter({
                  instanceId: CODEX_MODEL_SELECTION.instanceId,
                  driver: CODEX_DRIVER,
                  capabilities: CodexProviderCapabilitiesV2,
                  modelSelection: CODEX_MODEL_SELECTION,
                  responseByRunOrdinal: { 1: "Codex started background work" },
                  capturedTurns,
                  pendingBackgroundWork: codexBackgroundWork,
                  holdFirstTurn: firstStarted,
                  releaseFirstTurn: releaseFirst,
                }),
                makeTestAdapter({
                  instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  driver: CLAUDE_DRIVER,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  responseByRunOrdinal: { 2: "Claude complete" },
                  capturedTurns,
                }),
                makeTestAdapter({
                  instanceId: GROK_MODEL_SELECTION.instanceId,
                  driver: GROK_DRIVER,
                  capabilities: AcpProviderCapabilitiesV2,
                  modelSelection: GROK_MODEL_SELECTION,
                  responseByRunOrdinal: {},
                  capturedTurns,
                }),
              ]),
            ),
          ),
        );
      }),
  );

  it.live.each(["immediately", "behind a running turn"] as const)(
    "starts a fresh provider session %s and never hands earlier runs to a later provider",
    (variant) =>
      Effect.scoped(
        Effect.gen(function* () {
          const queued = variant !== "immediately";
          const key = queued ? "queued" : "immediate";
          const cwd = yield* checkpointWorkspace(`fresh-context-${key}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
          const backgroundWork = yield* Ref.make(queued);
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              closedSessions,
              backgroundWork,
              nativeThreadGeneration: yield* Ref.make(0),
              ...(queued
                ? { holdFirstTurn: started, releaseFirstTurn: release, holdRunOrdinal: 2 }
                : {}),
            }),
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
            }),
          ]);
          const freshThreadId = ThreadId.make(`thread:fresh-context:${key}`);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const send = (
              name: string,
              modelSelection: ModelSelection,
              options: { readonly freshContext?: boolean } = {},
            ) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make(`command:fresh-context:${key}:${name}`),
                threadId: freshThreadId,
                messageId: MessageId.make(`message:fresh-context:${key}:${name}`),
                text: `Prompt ${name}`,
                attachments: [],
                modelSelection,
                ...options,
                deliveryIntent: "auto",
                dispatchMode: { type: "start_immediately" },
              });
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fresh-context:${key}:create`),
              threadId: freshThreadId,
              projectId: ProjectId.make(`project:fresh-context:${key}`),
              title: "Fresh context",
              modelSelection: CLAUDE_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* send("zero", CODEX_MODEL_SELECTION);
            yield* worker.drain();
            yield* waitForIdle(freshThreadId);
            yield* send("alpha", CLAUDE_MODEL_SELECTION);
            if (queued) {
              yield* Deferred.await(started);
              yield* worker.drain();
            } else {
              yield* worker.drain();
              yield* waitForIdle(freshThreadId);
            }
            const firstSession = (yield* orchestrator.getThreadProjection(
              freshThreadId,
            )).providerSessions.find(
              (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* send("beta", CLAUDE_MODEL_SELECTION, { freshContext: true });
            if (queued) {
              yield* send("gamma", CLAUDE_MODEL_SELECTION);
              const waiting = yield* orchestrator.getThreadProjection(freshThreadId);
              assert.deepEqual(
                waiting.runs.map((run) => run.status),
                ["completed", "running", "queued", "queued"],
              );
              const promoted = yield* orchestrator
                .dispatch({
                  type: "queued-message.promote-to-steer",
                  commandId: CommandId.make(`command:fresh-context:${key}:promote`),
                  threadId: freshThreadId,
                  queuedRunId: waiting.runs.find((run) => run.freshContext === true)!.id,
                  targetRunId: waiting.runs.find((run) => run.status === "running")!.id,
                })
                .pipe(Effect.flip);
              assert.instanceOf(promoted, Orchestrator.OrchestratorDispatchError);
              assert.include(String(promoted.cause), "fresh session");
              yield* Deferred.succeed(release, undefined);
            }
            yield* worker.drain();
            yield* waitForIdle(freshThreadId);
            assert.deepEqual(yield* Ref.get(closedSessions), [firstSession.id]);
            yield* Ref.set(backgroundWork, false);
            yield* send("delta", CODEX_MODEL_SELECTION);
            yield* worker.drain();
            yield* waitForIdle(freshThreadId);
            yield* worker.drain();
            const projection = yield* orchestrator.getThreadProjection(freshThreadId);
            const turns = yield* Ref.get(capturedTurns);
            const turnFor = (name: string) =>
              turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!;

            const freshRun = projection.runs.find(
              (run) => run.userMessageId === `message:fresh-context:${key}:beta`,
            )!;
            assert.isTrue(freshRun.freshContext);
            assert.equal(freshRun.contextHandoffId, null);
            assert.isTrue(
              projection.turnItems.some(
                (item) =>
                  item.type === "user_message" &&
                  item.messageId === freshRun.userMessageId &&
                  item.freshContext === true,
              ),
            );
            assert.notEqual(turnFor("beta").providerThreadId, turnFor("alpha").providerThreadId);
            assert.notEqual(turnFor("beta").nativeThreadId, turnFor("alpha").nativeThreadId);
            assert.equal(turnFor("beta").text, "Prompt beta");
            if (queued) {
              assert.equal(turnFor("gamma").providerThreadId, turnFor("beta").providerThreadId);
            }
            const codexTurn = turnFor("delta");
            assert.notEqual(codexTurn.providerThreadId, turnFor("zero").providerThreadId);
            assert.include(codexTurn.text, "Prompt beta");
            assert.notInclude(codexTurn.text, "Prompt alpha");
            assert.notInclude(codexTurn.text, "Prompt zero");
            assert.equal(projection.contextHandoffs.at(-1)!.coveredRunOrdinals.from, 3);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: `fresh-context-${key}`,
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live(
    "starts a scheduled fresh run while the previous run's session still has background work",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("scheduled-fresh-background");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
          const backgroundWork = yield* Ref.make(false);
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              closedSessions,
              backgroundWork,
              nativeThreadGeneration: yield* Ref.make(0),
            }),
          ]);
          const threadId = ThreadId.make("thread:scheduled-fresh-background");
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            // The command ScheduledTaskService sends for a fresh-session schedule.
            const fire = (name: string) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make(`scheduled-task:scheduled-fresh-background:${name}`),
                threadId,
                messageId: MessageId.make(`message:scheduled-fresh-background:${name}`),
                scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-background"),
                text: `Scheduled ${name}`,
                attachments: [],
                modelSelection: CLAUDE_MODEL_SELECTION,
                freshContext: true,
                dispatchMode: { type: "queue_after_active" },
              });
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:scheduled-fresh-background:create"),
              threadId,
              projectId: ProjectId.make("project:scheduled-fresh-background"),
              title: "Scheduled fresh session",
              modelSelection: CLAUDE_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* fire("first");
            yield* worker.drain();
            yield* waitForIdle(threadId);
            // The first run left a background command running after its turn ended.
            yield* Ref.set(backgroundWork, true);
            yield* fire("second");
            yield* worker.drain();
            yield* waitForIdle(threadId);
            const turns = yield* Ref.get(capturedTurns);
            const turnFor = (name: string) =>
              turns.find((turn) => turn.text.endsWith(`Scheduled ${name}`));
            assert.isDefined(turnFor("second"));
            assert.notEqual(turnFor("second")!.nativeThreadId, turnFor("first")!.nativeThreadId);
            // Closing the busy session would end its background work.
            assert.deepEqual(yield* Ref.get(closedSessions), []);
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "scheduled-fresh-background",
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live("keeps the thread a queued fresh run reserved for that run", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("fresh-context-reserved");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            nativeThreadGeneration: yield* Ref.make(0),
            holdFirstTurn: started,
            releaseFirstTurn: release,
            holdRunOrdinal: 2,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        const reservedThreadId = ThreadId.make("thread:fresh-context-reserved");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (
            name: string,
            modelSelection: ModelSelection,
            options: { readonly freshContext?: boolean } = {},
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fresh-context-reserved:${name}`),
              threadId: reservedThreadId,
              messageId: MessageId.make(`message:fresh-context-reserved:${name}`),
              text: `Prompt ${name}`,
              attachments: [],
              modelSelection,
              ...options,
              dispatchMode: { type: "queue_after_active" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:fresh-context-reserved:create"),
            threadId: reservedThreadId,
            projectId: ProjectId.make("project:fresh-context-reserved"),
            title: "Fresh context reserved",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* send("zero", CODEX_MODEL_SELECTION);
          yield* worker.drain();
          yield* waitForIdle(reservedThreadId);
          yield* send("alpha", CLAUDE_MODEL_SELECTION);
          yield* Deferred.await(started);
          yield* worker.drain();
          yield* send("beta", CLAUDE_MODEL_SELECTION, { freshContext: true });
          yield* send("gamma", CODEX_MODEL_SELECTION);
          yield* send("delta", CODEX_MODEL_SELECTION, { freshContext: true });
          yield* Deferred.succeed(release, undefined);
          yield* worker.drain();
          yield* waitForIdle(reservedThreadId);
          yield* worker.drain();
          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!;

          assert.notEqual(turnFor("gamma").providerThreadId, turnFor("zero").providerThreadId);
          assert.notEqual(turnFor("delta").providerThreadId, turnFor("gamma").providerThreadId);
          assert.notEqual(turnFor("delta").nativeThreadId, turnFor("gamma").nativeThreadId);
          assert.equal(turnFor("delta").text, "Prompt delta");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "fresh-context-reserved",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
    ),
  );

  it.live("keeps the user's conversation after a scheduled fresh run in the same thread", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("scheduled-fresh-user-chat");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const threadId = ThreadId.make("thread:scheduled-fresh-user-chat");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (name: string, scheduled: boolean) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:scheduled-fresh-user-chat:${name}`),
            threadId,
            messageId: MessageId.make(`message:scheduled-fresh-user-chat:${name}`),
            text: name,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
            ...(scheduled
              ? {
                  scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-user-chat"),
                  freshContext: true,
                }
              : {}),
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-user-chat:create"),
          threadId,
          projectId: ProjectId.make("project:scheduled-fresh-user-chat"),
          title: "User chat with a fresh-session schedule",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const eventSink = yield* EventSink.EventSinkV2;
        for (const [name, scheduled] of [
          ["user-first", false],
          ["scheduled", true],
          ["user-second", false],
          ["compaction", false],
          ["scheduled-after-compaction", true],
          ["user-third", false],
        ] as const) {
          if (name === "compaction") {
            // The user's run compacts, so later dispatches no longer read the first scheduled run's message.
            const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            const compactedAt = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("event:scheduled-fresh-user-chat:compaction"),
                  type: "turn-item.updated",
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId!,
                  occurredAt: compactedAt,
                  payload: {
                    id: TurnItemId.make("item:scheduled-fresh-user-chat:compaction"),
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: null,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 1_000,
                    status: "completed",
                    title: null,
                    startedAt: compactedAt,
                    completedAt: compactedAt,
                    updatedAt: compactedAt,
                    type: "compaction",
                    driver: CLAUDE_DRIVER,
                  },
                },
              ],
            });
            continue;
          }
          yield* send(name, scheduled);
          yield* worker.drain();
          yield* waitForIdle(threadId);
        }
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) => turns.find((turn) => turn.text.endsWith(name));
        assert.notEqual(
          turnFor("scheduled")!.nativeThreadId,
          turnFor("user-first")!.nativeThreadId,
        );
        // The scheduled run's fresh session must not replace the user's conversation.
        assert.equal(turnFor("user-second")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
        assert.equal(turnFor("user-third")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "scheduled-fresh-user-chat",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  // regression: #50736 a follow-up in a thread a fresh-session schedule launched went to its first run's session;
  // a user who chatted in the launch session before the schedule went fresh keeps that session.
  it.live.each([
    { name: "only scheduled runs", userChatsInLaunchSession: false },
    { name: "a user chat in the launch session", userChatsInLaunchSession: true },
  ])(
    "continues the conversation in a thread a fresh-session schedule launched, after $name",
    ({ userChatsInLaunchSession }) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("scheduled-fresh-launched");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        const threadId = ThreadId.make("thread:scheduled-fresh-launched");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:scheduled-fresh-launched:create"),
            threadId,
            projectId: ProjectId.make("project:scheduled-fresh-launched"),
            title: "Thread launched by a fresh-session schedule",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          // The schedule's first run launches the thread without freshContext, like ThreadLaunchService.
          for (const [name, origin] of [
            ["scheduled-first", "launch"],
            ...(userChatsInLaunchSession ? ([["user-chat", "user"]] as const) : []),
            ["scheduled-second", "fresh"],
            ["scheduled-third", "fresh"],
            ["user-follow-up", "user"],
          ] as const) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:scheduled-fresh-launched:${name}`),
              threadId,
              messageId: MessageId.make(`message:scheduled-fresh-launched:${name}`),
              text: name,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "queue_after_active" },
              ...(origin === "user"
                ? {}
                : { scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-launched") }),
              ...(origin === "fresh" ? { freshContext: true } : {}),
            });
            yield* worker.drain();
            yield* waitForIdle(threadId);
          }
          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) => turns.find((turn) => turn.text.endsWith(name))!;
          assert.notEqual(
            turnFor("scheduled-third").nativeThreadId,
            turnFor("scheduled-first").nativeThreadId,
          );
          assert.equal(
            turnFor("user-follow-up").nativeThreadId,
            turnFor(userChatsInLaunchSession ? "user-chat" : "scheduled-third").nativeThreadId,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "scheduled-fresh-launched",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  // regression: #44614 a delegated task's completion woke the scheduled fresh run's session
  it.live("wakes the thread's own session for a delegated task after a scheduled fresh run", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("scheduled-fresh-delegated-wake");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const threadId = ThreadId.make("thread:scheduled-fresh-delegated-wake");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const settle = Effect.gen(function* () {
          yield* worker.drain();
          yield* waitForIdle(threadId);
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-delegated-wake:create"),
          threadId,
          projectId: ProjectId.make("project:scheduled-fresh-delegated-wake"),
          title: "Delegating thread with a fresh-session schedule",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-delegated-wake:user"),
          threadId,
          messageId: MessageId.make("message:scheduled-fresh-delegated-wake:user"),
          text: "user-first",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* settle;
        // The user's run dispatched a delegated task that is still running.
        const parentRun = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
        const wakeMessageId = MessageId.make("message:scheduled-fresh-delegated-wake:wake");
        const taskId = NodeId.make("task:scheduled-fresh-delegated-wake");
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:scheduled-fresh-delegated-wake:cohort"),
              type: "run.updated",
              threadId,
              runId: parentRun.id,
              occurredAt: now,
              payload: {
                ...parentRun,
                delegatedCompletion: {
                  disposition: "open",
                  nextGeneration: 2,
                  delivery: { generation: 1, messageId: wakeMessageId, taskIds: [taskId] },
                },
              },
            },
            {
              id: EventId.make("event:scheduled-fresh-delegated-wake:task"),
              type: "subagent.updated",
              threadId,
              runId: parentRun.id,
              nodeId: taskId,
              occurredAt: now,
              payload: {
                id: taskId,
                threadId,
                runId: parentRun.id,
                parentNodeId: parentRun.rootNodeId!,
                origin: "app_owned",
                createdBy: "agent",
                driver: CLAUDE_DRIVER,
                providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                providerThreadId: null,
                childThreadId: null,
                nativeTaskRef: null,
                prompt: "Do background work",
                title: "Background work",
                model: null,
                completionWake: "always",
                completionDelivery: { state: "claimed", observedByRunId: null },
                status: "completed",
                result: "done",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-delegated-wake:scheduled"),
          threadId,
          messageId: MessageId.make("message:scheduled-fresh-delegated-wake:scheduled"),
          text: "scheduled",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
          scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-delegated-wake"),
          freshContext: true,
        });
        yield* settle;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "agent",
          creationSource: "server",
          commandId: CommandId.make("command:scheduled-fresh-delegated-wake:wake"),
          threadId,
          messageId: wakeMessageId,
          text: "delegated-wake",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          delegatedCompletion: { parentRunId: parentRun.id, generation: 1, taskIds: [taskId] },
        });
        yield* settle;
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) => turns.find((turn) => turn.text.endsWith(name));
        assert.notEqual(
          turnFor("scheduled")!.nativeThreadId,
          turnFor("user-first")!.nativeThreadId,
        );
        // The task belongs to the user's session; the scheduled side session never saw it.
        const wake = turns.find((turn) =>
          turn.text.startsWith(
            `Delegated task "Background work" [completed] (…${taskId.slice(-4)})`,
          ),
        );
        assert.isDefined(wake);
        assert.equal(wake.nativeThreadId, turnFor("user-first")!.nativeThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "scheduled-fresh-delegated-wake",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live("keeps follow-up tasks a scheduled fresh run's session dispatched on that session", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("scheduled-fresh-follow-up-wake");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const threadId = ThreadId.make("thread:scheduled-fresh-follow-up-wake");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const settle = Effect.gen(function* () {
          yield* worker.drain();
          yield* waitForIdle(threadId);
        });
        // The latest run dispatched a delegated task that has since completed; its wake follows.
        const completeTaskOfLatestRun = (name: string) =>
          Effect.gen(function* () {
            const parentRun = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            const wakeMessageId = MessageId.make(`message:scheduled-fresh-follow-up-wake:${name}`);
            const taskId = NodeId.make(`task:scheduled-fresh-follow-up-wake:${name}`);
            const now = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(`event:scheduled-fresh-follow-up-wake:${name}:cohort`),
                  type: "run.updated",
                  threadId,
                  runId: parentRun.id,
                  occurredAt: now,
                  payload: {
                    ...parentRun,
                    delegatedCompletion: {
                      disposition: "open",
                      nextGeneration: 2,
                      delivery: { generation: 1, messageId: wakeMessageId, taskIds: [taskId] },
                    },
                  },
                },
                {
                  id: EventId.make(`event:scheduled-fresh-follow-up-wake:${name}:task`),
                  type: "subagent.updated",
                  threadId,
                  runId: parentRun.id,
                  nodeId: taskId,
                  occurredAt: now,
                  payload: {
                    id: taskId,
                    threadId,
                    runId: parentRun.id,
                    parentNodeId: parentRun.rootNodeId!,
                    origin: "app_owned",
                    createdBy: "agent",
                    driver: CLAUDE_DRIVER,
                    providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    providerThreadId: null,
                    childThreadId: null,
                    nativeTaskRef: null,
                    prompt: "Do background work",
                    title: "Background work",
                    model: null,
                    completionWake: "always",
                    completionDelivery: { state: "claimed", observedByRunId: null },
                    status: "completed",
                    result: "done",
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                  },
                },
              ],
            });
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "agent",
              creationSource: "server",
              commandId: CommandId.make(`command:scheduled-fresh-follow-up-wake:${name}`),
              threadId,
              messageId: wakeMessageId,
              text: name,
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              delegatedCompletion: { parentRunId: parentRun.id, generation: 1, taskIds: [taskId] },
            });
            yield* settle;
            return taskId;
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-follow-up-wake:create"),
          threadId,
          projectId: ProjectId.make("project:scheduled-fresh-follow-up-wake"),
          title: "Fresh-session schedule that delegates follow-ups",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-follow-up-wake:user"),
          threadId,
          messageId: MessageId.make("message:scheduled-fresh-follow-up-wake:user"),
          text: "user-first",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* settle;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-follow-up-wake:scheduled"),
          threadId,
          messageId: MessageId.make("message:scheduled-fresh-follow-up-wake:scheduled"),
          text: "scheduled",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
          scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-follow-up-wake"),
          freshContext: true,
        });
        yield* settle;
        const firstTask = yield* completeTaskOfLatestRun("first");
        // The first wake's run dispatched a follow-up task from the scheduled session.
        const followUpTask = yield* completeTaskOfLatestRun("follow-up");
        const turns = yield* Ref.get(capturedTurns);
        const scheduledThread = turns.find((turn) =>
          turn.text.endsWith("scheduled"),
        )!.nativeThreadId;
        assert.notEqual(
          scheduledThread,
          turns.find((turn) => turn.text.endsWith("user-first"))!.nativeThreadId,
        );
        const wakeFor = (taskId: string) => {
          const wake = turns.find((turn) =>
            turn.text.startsWith(
              `Delegated task "Background work" [completed] (…${taskId.slice(-4)})`,
            ),
          );
          assert.isDefined(wake);
          return wake;
        };
        const firstTaskWake = wakeFor(firstTask);
        assert.equal(firstTaskWake.nativeThreadId, scheduledThread);
        const followUpTaskWake = wakeFor(followUpTask);
        assert.equal(followUpTaskWake.nativeThreadId, scheduledThread);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "scheduled-fresh-follow-up-wake",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  // regression: #21314 a queued PR update must follow the provider that took over the thread
  it.live.each([
    ["automatic", "Claude"],
    ["queue.resume", "compatible Codex"],
  ] as const)(
    "delivers a queued PR update on the current provider through %s (%s)",
    ([delivery, target]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace(`pr-wake-${delivery}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const compatible = target === "compatible Codex";
          const selection = {
            ...(compatible
              ? { ...CODEX_MODEL_SELECTION, instanceId: ProviderInstanceId.make("codex-alternate") }
              : CLAUDE_MODEL_SELECTION),
            options: [{ id: "reasoningEffort", value: "low" }],
          };
          const targetCapabilities = compatible
            ? {
                ...CodexProviderCapabilitiesV2,
                context: {
                  ...CodexProviderCapabilitiesV2.context,
                  canConsumeHandoffSummaries: false,
                },
              }
            : ClaudeProviderCapabilitiesV2;
          const adapters = [
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns,
              holdFirstTurn: started,
              releaseFirstTurn: release,
              failedRunOrdinals: new Set([1]),
              failure: makeProviderFailure({
                message: "Usage limit reached",
                class: "usage_limit",
                code: "usage_limit",
              }),
            }),
            makeTestAdapter({
              instanceId: selection.instanceId,
              driver: compatible ? CODEX_DRIVER : CLAUDE_DRIVER,
              capabilities: targetCapabilities,
              modelSelection: selection,
              responseByRunOrdinal: {},
              capturedTurns,
            }),
          ];
          const layerRegistry = compatible
            ? Layer.succeed(
                ProviderAdapterRegistry.ProviderAdapterRegistryV2,
                ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
                  get: (instanceId) => {
                    const adapter = adapters.find(
                      (candidate) => candidate.instanceId === instanceId,
                    );
                    return adapter === undefined
                      ? Effect.fail(
                          new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                            instanceId,
                          }),
                        )
                      : Effect.succeed(adapter);
                  },
                  list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
                  getMetadata: (instanceId) =>
                    Effect.succeed({
                      driver: CODEX_DRIVER,
                      continuationKey: "codex:shared-native-account-history",
                      enabled: true,
                      capabilities:
                        instanceId === selection.instanceId
                          ? targetCapabilities
                          : CodexProviderCapabilitiesV2,
                    }),
                }),
              )
            : ProviderAdapterRegistry.layerFromAdapters(adapters);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const dispatch = (text: string, modelSelection: ModelSelection) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(text),
                messageId: MessageId.make(text),
                threadId,
                text,
                modelSelection,
                attachments: [],
                createdBy: "user",
                creationSource: "web",
                dispatchMode: { type: "start_immediately" },
              });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "PR wake",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: cwd,
            });
            yield* dispatch("Original work", CODEX_MODEL_SELECTION);
            yield* Deferred.await(started);
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("wake"),
              messageId: MessageId.make("wake"),
              threadId,
              text: "Review the new PR comments",
              attachments: [],
              createdBy: "agent",
              creationSource: "server",
              dispatchMode: { type: "queue_after_active" },
              notification: {
                source: { kind: "monitor" },
                outcome: "updated",
                summary: "New PR comments",
              },
            });
            const [active, wake] = (yield* orchestrator.getThreadProjection(threadId)).runs;
            assert.isDefined(active);
            assert.isDefined(wake);
            assert.equal(wake.status, "queued");
            yield* Deferred.succeed(release, undefined);
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.runId === active.id &&
                  event.payload.status === "failed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();

            if (delivery === "automatic") {
              yield* dispatch("Take over the work", selection);
            } else {
              yield* orchestrator.dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make("select"),
                threadId,
                modelSelection: selection,
              });
              yield* orchestrator.dispatch({
                type: "queue.resume",
                commandId: CommandId.make("resume"),
                threadId,
              });
            }
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.runId === wake.id &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            const after = yield* orchestrator.getThreadProjection(threadId);
            const turns = yield* Ref.get(capturedTurns);
            assert.lengthOf(turns, delivery === "automatic" ? 3 : 2);
            const executed = turns.at(-1)!;
            assert.equal(executed.driver, compatible ? CODEX_DRIVER : CLAUDE_DRIVER);
            assert.include(executed.text, "Review the new PR comments");
            assert.deepEqual(executed.modelSelection, selection);
            assert.deepEqual(after.thread.modelSelection, selection);
            const delivered = after.runs.find((run) => run.id === wake.id)!;
            assert.equal(delivered.status, "completed");
            assert.deepEqual(delivered.modelSelection, selection);
            assert.equal(delivered.providerInstanceId, selection.instanceId);
            assert.equal(delivered.providerThreadId, executed.providerThreadId);
            assert.equal(after.thread.activeProviderThreadId, delivered.providerThreadId);
            if (delivery === "automatic") {
              assert.equal(executed.providerThreadId, turns[1]!.providerThreadId);
              assert.equal(executed.nativeThreadId, turns[1]!.nativeThreadId);
            }
            if (compatible) {
              assert.equal(executed.nativeThreadId, turns[0]!.nativeThreadId);
              assert.isEmpty(after.contextHandoffs);
            }
            assert.equal(
              after.providerThreads.find((entry) => entry.id === delivered.providerThreadId)
                ?.providerInstanceId,
              selection.instanceId,
            );
            assert.equal(
              after.turnItems.find(
                (entry) => entry.type === "notification" && entry.runId === wake.id,
              )?.providerThreadId,
              delivered.providerThreadId,
            );
            const attempt = after.attempts.find((entry) => entry.id === delivered.activeAttemptId);
            const root = after.nodes.find((entry) => entry.id === delivered.rootNodeId);
            assert.equal(attempt?.providerInstanceId, selection.instanceId);
            assert.equal(attempt?.providerThreadId, delivered.providerThreadId);
            assert.equal(root?.providerThreadId, delivered.providerThreadId);
            assert.equal(
              after.checkpointScopes.find((entry) => entry.id === root?.checkpointScopeId)
                ?.providerThreadId,
              delivered.providerThreadId,
            );
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                { name: `pr-wake-${delivery}`, runtimePolicyOverride: { cwd } },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.live("fails an unsupported queued handoff and advances to the next queued provider", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("queued-handoff-rejection");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const rejectedThreadId = ThreadId.make("thread:queued-handoff-rejection");
        const rejectedMessageId = MessageId.make("message:queued-handoff-rejection:claude");
        const unsupportedClaudeCapabilities = {
          ...ClaudeProviderCapabilitiesV2,
          context: {
            ...ClaudeProviderCapabilitiesV2.context,
            canConsumeHandoffSummaries: false,
          },
        };
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 3: "Later Codex queued turn complete" },
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: unsupportedClaudeCapabilities,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:create"),
            threadId: rejectedThreadId,
            projectId: ProjectId.make("project:queued-handoff-rejection"),
            title: "Queued handoff rejection",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:first"),
            threadId: rejectedThreadId,
            messageId: MessageId.make("message:queued-handoff-rejection:first"),
            text: "First Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          const active = yield* orchestrator.getThreadProjection(rejectedThreadId);
          const now = yield* DateTime.now;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-handoff-rejection:existing-item"),
                type: "turn-item.updated",
                threadId: rejectedThreadId,
                runId: active.runs[0]!.id,
                nodeId: active.runs[0]!.rootNodeId!,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make("turn-item:queued-handoff-rejection:existing-item"),
                  threadId: rejectedThreadId,
                  runId: active.runs[0]!.id,
                  nodeId: active.runs[0]!.rootNodeId!,
                  providerThreadId: active.runs[0]!.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 150,
                  status: "completed",
                  title: null,
                  inputIntent: "turn_start",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "user_message",
                  messageId: rejectedMessageId,
                  text: "Unsupported Claude turn",
                  attachments: [],
                  createdBy: "user",
                  creationSource: "web",
                },
              },
            ],
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:claude"),
            threadId: rejectedThreadId,
            messageId: rejectedMessageId,
            text: "Unsupported Claude turn",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:queued-handoff-rejection:later"),
            threadId: rejectedThreadId,
            messageId: MessageId.make("message:queued-handoff-rejection:later"),
            text: "Later Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          const queued = yield* orchestrator.getThreadProjection(rejectedThreadId);
          assert.deepEqual(
            queued.runs.map((run) => run.status),
            ["running", "queued", "queued"],
          );
          const queuedItem = queued.turnItems.find(
            (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
          );
          assert.equal(queuedItem?.runId, queued.runs[1]?.id);
          assert.equal(queuedItem?.providerThreadId, queued.runs[1]?.providerThreadId);
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("event:queued-handoff-rejection:first-complete"),
                type: "run.updated",
                threadId: rejectedThreadId,
                runId: queued.runs[0]!.id,
                providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
                occurredAt: now,
                payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
              },
            ],
          });
          yield* orchestrator.resumeQueuedRuns;
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              (event) =>
                event.event.type === "run.updated" &&
                event.event.runId === queued.runs[2]?.id &&
                event.event.payload.status === "completed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          return yield* orchestrator.getThreadProjection(rejectedThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-handoff-rejection",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => run.status),
          ["completed", "failed", "completed"],
        );
        assert.equal(projection.runs[1]?.queuePosition, null);
        assert.equal(
          projection.attempts.find((attempt) => attempt.runId === projection.runs[1]?.id)?.status,
          "failed",
        );
        assert.equal(
          projection.nodes.find((node) => node.runId === projection.runs[1]?.id)?.status,
          "failed",
        );
        assert.equal(projection.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        assert.lengthOf(projection.contextHandoffs, 1);
        assert.include((yield* Ref.get(capturedTurns)).at(-1)!.text, "Unsupported Claude turn");
        const failureItem = projection.turnItems.find(
          (item) => item.type === "error" && item.runId === projection.runs[1]?.id,
        );
        assert.equal(
          failureItem?.type === "error" ? failureItem.failure.code : null,
          "context_handoff_unsupported",
        );
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.driver),
          [CODEX_DRIVER, CODEX_DRIVER],
        );
      }),
    ),
  );

  const importedFailureScenario = (queueBeforeFailure: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const importedThreadId = ThreadId.make("thread:provider-switch:legacy-import");
        const importedProjectId = ProjectId.make("project:provider-switch:legacy-import");
        const failedPrompt = "This first provider attempt should fail.";
        const recoveryPrompt = "What was the imported release marker?";
        const cwd = yield* checkpointWorkspace("provider-switch-legacy-import");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const firstTurnStarted = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failedRunOrdinals: new Set([1]),
            ...(queueBeforeFailure ? { holdFirstTurn: firstTurnStarted, releaseFirstTurn } : {}),
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "The imported release marker is violet." },
            capturedTurns,
          }),
        ]);
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));
        const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provideMerge(layerDatabase),
        );
        const layerStoresProvided = Layer.mergeAll(
          layerDatabase,
          layerEventStoreProvided,
          layerProjectionStoreProvided,
        );
        const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));
        const layerImporterProvided = LegacyV1ThreadImporter.layer.pipe(
          Layer.provide(Layer.mergeAll(layerStoresProvided, layerEventSinkProvided)),
        );
        const layerMaintenanceProvided = ProjectionMaintenance.layer.pipe(
          Layer.provide(layerStoresProvided),
        );
        const layerOrchestratorProvided = ProviderReplayHarness.layerWithRegistry(
          {
            name: "provider-switch-legacy-import",
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: {
                type: "readOnly",
                access: { type: "fullAccess" },
                networkAccess: false,
              },
            },
          },
          layerRegistry,
          { databaseLayer: layerDatabase },
        );
        const layerTest = Layer.mergeAll(
          layerStoresProvided,
          layerImporterProvided,
          layerMaintenanceProvided,
          layerOrchestratorProvided,
        );

        const projection = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
          const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

          yield* sql`
        INSERT INTO projection_projects (
          project_id,
          title,
          workspace_root,
          default_model_selection_json,
          scripts_json,
          created_at,
          updated_at,
          deleted_at
        ) VALUES (
          ${importedProjectId},
          'Imported provider switch project',
          ${cwd},
          '{"instanceId":"codex","model":"gpt-5.4"}',
          '[]',
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          branch,
          worktree_path,
          latest_turn_id,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          deleted_at
        ) VALUES (
          ${importedThreadId},
          ${importedProjectId},
          'Imported provider switch thread',
          '{"instanceId":"codex","model":"gpt-5.4"}',
          'full-access',
          'default',
          'main',
          ${cwd},
          NULL,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL,
          NULL,
          NULL,
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          is_streaming,
          created_at,
          updated_at
        ) VALUES
          (
            'message:provider-switch:legacy-import:user',
            ${importedThreadId},
            NULL,
            'user',
            'Remember that the imported release marker is violet.',
            '[]',
            0,
            '2026-01-01T01:00:00.000Z',
            '2026-01-01T01:00:00.000Z'
          ),
          (
            'message:provider-switch:legacy-import:assistant',
            ${importedThreadId},
            NULL,
            'assistant',
            'I will remember violet.',
            '[]',
            0,
            '2026-01-01T01:01:00.000Z',
            '2026-01-01T01:01:00.000Z'
          )
      `;

          yield* importer.reconcileShells;
          yield* maintenance.rebuild;
          yield* importer.ensureTranscript(importedThreadId);

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:failed"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:failed"),
            text: failedPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          if (queueBeforeFailure) {
            yield* Deferred.await(firstTurnStarted);
          } else {
            yield* waitForIdle(importedThreadId);
          }
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:recovery"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:recovery"),
            text: recoveryPrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: {
              type: queueBeforeFailure ? "queue_after_active" : "start_immediately",
            },
          });
          if (queueBeforeFailure) {
            const queued = yield* orchestrator.getThreadProjection(importedThreadId);
            assert.deepEqual(
              queued.runs.map((run) => run.status),
              ["running", "queued"],
            );
            assert.deepEqual(
              queued.contextHandoffs.map((handoff) => handoff.targetRunId),
              [queued.runs[0]?.id],
            );
            yield* Deferred.succeed(releaseFirstTurn, undefined);
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                (event) =>
                  event.event.type === "run.updated" &&
                  event.event.runId === queued.runs[1]?.id &&
                  event.event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          } else {
            yield* waitForIdle(importedThreadId);
          }
          const beforeRebuild = yield* orchestrator.getThreadProjection(importedThreadId);
          for (const attempt of beforeRebuild.attempts) {
            const nativeId = beforeRebuild.providerThreads.find(
              (thread) => thread.id === attempt.providerThreadId,
            )?.nativeThreadRef?.nativeId;
            assert.isDefined(nativeId);
            assert.equal(attempt.nativeThreadId, nativeId);
          }
          yield* maintenance.rebuild;
          const rebuilt = yield* orchestrator.getThreadProjection(importedThreadId);
          assert.deepEqual(rebuilt.attempts, beforeRebuild.attempts);
          return rebuilt;
        }).pipe(Effect.provide(layerTest));

        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "failed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.sameDeepMembers(
          projection.contextHandoffs.map((handoff) => [
            handoff.targetRunId,
            handoff.strategy,
            handoff.status,
          ]),
          [
            [projection.runs[0]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "full_thread_summary", "ready"],
          ],
        );
        const recoveryHandoff = projection.contextHandoffs.find(
          (handoff) => handoff.id === projection.runs[1]?.contextHandoffId,
        );
        assert.equal(recoveryHandoff?.strategy, "full_thread_summary");
        assert.include(recoveryHandoff?.summaryText ?? "", failedPrompt);
        if (queueBeforeFailure) {
          const handoffItem = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === projection.runs[1]?.id,
          );
          assert.equal(
            handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
            recoveryHandoff?.id,
          );
        }
        assert.include(turns[1]?.text ?? "", "Context handoff (manual_context):");
        assert.include(turns[1]?.text ?? "", "imported release marker is violet");
        assert.include(turns[1]?.text ?? "", "I will remember violet.");
        assert.include(turns[1]?.text ?? "", recoveryPrompt);
        assert.include(turns[1]?.text ?? "", failedPrompt);
      }),
    );
  it.live(
    "reissues imported v1 context when a queued provider starts after the first provider fails",
    () => importedFailureScenario(true),
  );

  it.live.each([
    "immediately",
    "behind a running turn",
    "after a cancelled queued switch",
  ] as const)(
    "hands a portable fork's inherited conversation to a provider switched %s",
    (variant) =>
      Effect.gen(function* () {
        const queued = variant !== "immediately";
        const cancelled = variant === "after a cancelled queued switch";
        const key = cancelled ? "cancelled" : queued ? "queued" : "immediate";
        const cwd = yield* checkpointWorkspace(`fork-switch-history-${key}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "The release marker is violet." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            ...(queued ? { holdFirstTurn: started, releaseFirstTurn: release } : {}),
          }),
        ]);
        const sourceThreadId = ThreadId.make(`thread:fork-switch-history:${key}:source`);
        const forkThreadId = ThreadId.make(`thread:fork-switch-history:${key}:fork`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (threadId: ThreadId, name: string, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fork-switch-history:${key}:${name}`),
              threadId,
              messageId: MessageId.make(`message:fork-switch-history:${key}:${name}`),
              text: `Prompt ${name}`,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
          const settle = (threadId: ThreadId) =>
            worker.drain().pipe(
              Effect.andThen(waitForIdle(threadId)),
              Effect.tap(() => worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:create`),
            threadId: sourceThreadId,
            projectId,
            title: "Fork switch history",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* send(sourceThreadId, "source", CODEX_MODEL_SELECTION);
          const source = yield* settle(sourceThreadId);
          yield* orchestrator.dispatch({
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:fork`),
            sourceThreadId,
            targetThreadId: forkThreadId,
            sourcePoint: { type: "run", runId: source.runs[0]!.id },
            title: "Fork",
          });
          // A first turn on another provider resolves the fork through portable context.
          yield* send(forkThreadId, "fork-claude", CLAUDE_MODEL_SELECTION);
          if (queued) {
            yield* Deferred.await(started);
            yield* worker.drain();
            yield* send(
              forkThreadId,
              cancelled ? "fork-codex-cancelled" : "fork-codex",
              CODEX_MODEL_SELECTION,
            );
            if (cancelled) {
              // The cancelled run leaves its reserved Codex row behind without a native thread.
              const pending = (yield* orchestrator.getThreadProjection(forkThreadId)).runs.at(-1)!;
              yield* orchestrator.dispatch({
                type: "queued-run.cancel",
                commandId: CommandId.make(`command:fork-switch-history:${key}:cancel`),
                threadId: forkThreadId,
                runId: pending.id,
              });
            }
            yield* Deferred.succeed(release, undefined);
            if (cancelled) {
              yield* settle(forkThreadId);
              yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
            }
          } else {
            yield* settle(forkThreadId);
            yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
          }
          yield* settle(forkThreadId);
          yield* send(forkThreadId, "fork-claude-again", CLAUDE_MODEL_SELECTION);
          yield* settle(forkThreadId);

          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!.text;
          const switched = turnFor("fork-codex");
          // The switched provider gets the conversation the fork shows, oldest first.
          assert.include(switched, "Prompt source");
          const positions = ["Prompt source", "release marker is violet", "Prompt fork-claude"].map(
            (text) => switched.indexOf(text),
          );
          assert.deepEqual(
            positions,
            positions.toSorted((a, b) => a - b),
          );
          // Claude already saw the inherited rows, so its return only carries the Codex run.
          const returned = turnFor("fork-claude-again");
          assert.include(returned, "Prompt fork-codex");
          assert.notInclude(returned, "Prompt source");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `fork-switch-history-${key}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );
  it.live.each([
    "live",
    "legacy",
    "raw-error",
    "other-error",
    "repaired-native",
    "background",
  ] as const)("recovers invalid encrypted Codex history on the next prompt: %s", (scenario) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("codex-rejected-history");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const generation = yield* Ref.make(0);
        const rejectedNativeThreads = yield* Ref.make<ReadonlySet<string>>(new Set());
        const pendingBackgroundWork = yield* Ref.make(false);
        const code =
          scenario === "raw-error"
            ? "other"
            : scenario === "other-error"
              ? "serverOverloaded"
              : "invalid_encrypted_content";
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            capturedTurns,
            injectedHistory,
            nativeThreadGeneration: generation,
            rejectedNativeThreads,
            pendingBackgroundWork,
            subagentOnlyBackgroundWork: true,
            failedRunOrdinals: new Set([2]),
            failure: makeProviderFailure({
              code,
              message:
                scenario === "raw-error"
                  ? JSON.stringify({
                      error: {
                        code: "invalid_encrypted_content",
                        message: "Encrypted content could not be verified",
                      },
                    })
                  : "Encrypted content could not be verified",
              class: "provider_error",
            }),
            responseByRunOrdinal: { 1: "BASELINE_OK", 3: "RECOVERY_OK", 4: "FOLLOWUP_OK" },
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const dispatch = Effect.fn("rejectedHistory.dispatch")(function* (
            ordinal: number,
            text: string,
          ) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`rejected:${ordinal}`),
              threadId,
              messageId: MessageId.make(`rejected:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection: CODEX_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(threadId);
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("rejected:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Rejected Codex history",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          assert.equal(
            (yield* dispatch(1, "Reply BASELINE_OK; remember the constraint")).runs.at(-1)?.status,
            "completed",
          );
          const failed = yield* dispatch(2, "Continue using encrypted history");
          assert.equal(failed.runs.at(-1)?.status, "failed");
          assert.isTrue(
            failed.turnItems.some((item) => item.type === "error" && item.failure.code === code),
          );
          if (scenario === "legacy") {
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("rejected:detach"),
              threadId,
              providerSessionId: failed.providerThreads[0]!.providerSessionId!,
            });
            yield* worker.drain();
          }
          if (scenario === "legacy") {
            yield* (yield* EventSink.EventSinkV2).write({
              events: failed.attempts.map(
                ({ nativeThreadId: _nativeThreadId, ...attempt }, index) => ({
                  id: EventId.make(`rejected:legacy:${index}`),
                  type: "run-attempt.updated" as const,
                  threadId,
                  occurredAt: failed.thread.createdAt,
                  payload: attempt,
                }),
              ),
            });
          }
          if (scenario === "repaired-native") {
            const providerThread = failed.providerThreads[0]!;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("rejected:repaired-native"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: failed.thread.createdAt,
                  payload: {
                    ...providerThread,
                    nativeThreadRef: {
                      ...providerThread.nativeThreadRef!,
                      nativeId: "already-repaired",
                    },
                  },
                },
              ],
            });
          }
          if (scenario === "background") yield* Ref.set(pendingBackgroundWork, true);
          const recovered = yield* dispatch(3, "huh");
          if (scenario === "repaired-native") {
            assert.equal(recovered.runs.at(-1)?.status, "completed");
            assert.equal(yield* Ref.get(generation), 1);
            assert.lengthOf(recovered.contextHandoffs, 0);
            return;
          }
          if (scenario === "other-error" || scenario === "background") {
            assert.equal(recovered.runs.at(-1)?.status, "failed");
            assert.equal(yield* Ref.get(generation), 1);
            assert.lengthOf(yield* Ref.get(capturedTurns), scenario === "background" ? 2 : 3);
            if (scenario === "background") {
              yield* Ref.set(pendingBackgroundWork, false);
              assert.equal(
                (yield* dispatch(4, "Continue after the worker finished")).runs.at(-1)?.status,
                "completed",
              );
              assert.equal(yield* Ref.get(generation), 2);
            }
            return;
          }
          assert.equal(recovered.runs.at(-1)?.status, "completed");
          assert.equal(yield* Ref.get(generation), 2);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 3);
          assert.equal(turns[2]!.text, "huh");
          assert.notEqual(turns[2]!.nativeThreadId, turns[1]!.nativeThreadId);
          assert.equal(turns[2]!.providerThreadId, turns[1]!.providerThreadId);
          const history = yield* encodeJson(yield* Ref.get(injectedHistory));
          assert.include(history, "remember the constraint");
          assert.include(history, "BASELINE_OK");
          assert.notInclude(history, '"encrypted_content"');
          assert.notInclude(history, "huh");
          assert.isTrue(
            recovered.turnItems.some(
              (item) => item.type === "assistant_message" && item.text === "RECOVERY_OK",
            ),
          );
          const next = yield* dispatch(4, "ok");
          assert.equal(next.runs.at(-1)?.status, "completed");
          assert.equal(yield* Ref.get(generation), 2);
          assert.equal(
            (yield* Ref.get(capturedTurns))[3]!.nativeThreadId,
            turns[2]!.nativeThreadId,
          );
          assert.equal(yield* encodeJson(yield* Ref.get(injectedHistory)), history);
          assert.equal(next.contextHandoffs.length, recovered.contextHandoffs.length);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "codex-rejected-history",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              registry,
            ),
          ),
        );
      }),
    ),
  );

  it.live.each([
    { name: "a slash command", text: "/implement do X", verbatim: true },
    { name: "a message opening with a path", text: "/usr/lib/foo is broken", verbatim: false },
  ] as const)(
    "a switched ACP provider gets $name with the handoff where the command allows it",
    ({ text: firstMessage, verbatim }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace(`slash-command-handoff-${verbatim}`);
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const originalPrompt = "Keep the release marker violet and preserve the existing API.";
          const codexResponse = "I checked the API and found the release configuration.";
          const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: { 1: codexResponse },
              capturedTurns,
            }),
            makeTestAdapter({
              instanceId: GROK_MODEL_SELECTION.instanceId,
              driver: GROK_DRIVER,
              capabilities: AcpProviderCapabilitiesV2,
              modelSelection: GROK_MODEL_SELECTION,
              responseByRunOrdinal: { 2: "Implemented.", 3: "Continued." },
              capturedTurns,
            }),
          ]);
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            const waitForRun = (ordinal: number) =>
              orchestrator.streamStoredEvents.pipe(
                Stream.filter(
                  ({ event }) =>
                    event.type === "run.updated" &&
                    event.threadId === threadId &&
                    event.payload.ordinal === ordinal &&
                    event.payload.status === "completed",
                ),
                Stream.runHead,
                Effect.andThen(worker.drain()),
              );
            const dispatch = (key: string, text: string, modelSelection: ModelSelection) =>
              orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`command:slash-handoff:${key}`),
                threadId,
                messageId: MessageId.make(`message:slash-handoff:${key}`),
                createdBy: "user",
                creationSource: "web",
                text,
                attachments: [],
                modelSelection,
                dispatchMode: { type: "start_immediately" },
              });
            yield* orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("command:slash-handoff:create"),
              threadId,
              projectId,
              createdBy: "user",
              creationSource: "web",
              title: "Slash command provider handoff",
              modelSelection: CODEX_MODEL_SELECTION,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
            });
            yield* dispatch("source", originalPrompt, CODEX_MODEL_SELECTION);
            yield* waitForRun(1);
            yield* dispatch("slash", firstMessage, GROK_MODEL_SELECTION);
            yield* waitForRun(2);
            const slashTurn = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.equal(slashTurn.driver, GROK_DRIVER);
            if (!verbatim) {
              assert.include(slashTurn.text, originalPrompt);
              assert.include(slashTurn.text, `User message:\n${firstMessage}`);
              return;
            }
            assert.equal(
              slashTurn.text,
              firstMessage,
              "ACP only expands a native slash command when the prompt starts with it",
            );

            yield* dispatch("next", "Continue", GROK_MODEL_SELECTION);
            yield* waitForRun(3);
            const next = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.include(next.text, originalPrompt);
            assert.include(next.text, codexResponse);
            assert.include(next.text, "User message:\nContinue");
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "slash-command-handoff",
                  runtimePolicyOverride: {
                    cwd,
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                layerRegistry,
              ),
            ),
          );
        }),
      ),
  );

  it.effect.each([
    "same-provider-retry",
    "cancelled-dropped",
    "cancelled-by-restart",
    "switch-away-and-return",
    "persisted-failure",
  ] as const)("handles an inline context handoff after a failed returning turn (%s)", (variant) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`dropped-handoff-${variant}`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      // A restart cancels the turn with no adapter left to report the drop.
      const cutByRestart = variant === "cancelled-by-restart";
      const dropped = variant !== "persisted-failure" && !cutByRestart;
      const cancelled = variant === "cancelled-dropped" || cutByRestart;
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {
            1: "Morning Codex summary.",
            3: "",
            4: "Recovered Codex answer.",
            5: "Recovered Codex after round-trip.",
          },
          capturedTurns,
          ...(cancelled
            ? { cancelledRunOrdinals: new Set([3]) }
            : { failedRunOrdinals: new Set([3]) }),
          ...(dropped ? { promptDroppedRunOrdinals: new Set([3]) } : {}),
          ...(cutByRestart
            ? { nativeTurnKept: (nativeTurnId: string) => !nativeTurnId.endsWith(":3") }
            : {}),
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {
            2: "Afternoon Claude shipped b63 live draft.",
            4: "Extra Claude turn after dropped handoff.",
          },
          capturedTurns,
        }),
      ]);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const testThreadId = ThreadId.make(`thread:dropped-handoff:${variant}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:dropped-handoff:${variant}:create`),
          threadId: testThreadId,
          projectId,
          title: `Dropped handoff ${variant}`,
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        let step = 0;
        const send = (text: string, modelSelection: ModelSelection) =>
          Effect.gen(function* () {
            step += 1;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:dropped-handoff:${variant}:msg-${step}`),
              threadId: testThreadId,
              messageId: MessageId.make(`message:dropped-handoff:${variant}:${step}`),
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* waitForIdle(testThreadId);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(testThreadId);
          });

        // Run 1: establish native session on Codex.
        yield* send("Morning task", CODEX_MODEL_SELECTION);
        // Run 2: switch to Claude and do real work.
        yield* send("Build live draft b63", CLAUDE_MODEL_SELECTION);
        // Run 3: switch back to Codex (delta handoff covering run 2); fails.
        const afterRun3 = yield* send("Resume after failure", CODEX_MODEL_SELECTION);
        const run3 = afterRun3.runs.find((run) => run.ordinal === 3)!;
        assert.equal(run3.status, cancelled ? "cancelled" : "failed");
        const run3Handoff = afterRun3.contextHandoffs.find(
          (handoff) => handoff.targetRunId === run3.id,
        );
        assert.isDefined(run3Handoff);
        assert.deepEqual(run3Handoff?.coveredRunOrdinals, { from: 2, to: 2 });

        if (dropped) {
          assert.isUndefined(
            run3Handoff?.delivery,
            "dropping the failed prompt must clear inline handoff delivery",
          );
          const run3Turn = afterRun3.providerTurns.find(
            (turn) => turn.runAttemptId === run3.activeAttemptId,
          );
          assert.equal(run3Turn?.promptDropped, true);
        } else {
          assert.equal(run3Handoff?.delivery?.status, "inline");
        }

        if (variant === "same-provider-retry" || variant === "cancelled-dropped" || cutByRestart) {
          // Run 4: stay on Codex; must re-deliver run 2's handoff.
          const afterRun4 = yield* send("Resume", CODEX_MODEL_SELECTION);
          const turns = yield* Ref.get(capturedTurns);
          const run4Turn = turns.at(-1)!;
          assert.include(run4Turn.text, "Afternoon Claude shipped b63 live draft.");
          assert.include(run4Turn.text, "Resume after failure");
          assert.include(run4Turn.text, "User message:\nResume");
          const updatedHandoff = afterRun4.contextHandoffs.find(
            (handoff) => handoff.id === run3Handoff!.id,
          );
          assert.equal(updatedHandoff?.delivery?.status, "inline");
          const run3Turn = afterRun4.providerTurns.find(
            (turn) => turn.runAttemptId === run3.activeAttemptId,
          );
          assert.equal(run3Turn?.promptDropped, true);
        } else if (variant === "switch-away-and-return") {
          // Run 4: bounce back to Claude, then Run 5: return to Codex.
          yield* send("Continue on Claude", CLAUDE_MODEL_SELECTION);
          const afterRun5 = yield* send("Back to Codex", CODEX_MODEL_SELECTION);
          const run5 = afterRun5.runs.find((run) => run.ordinal === 5)!;
          const run5Handoff = afterRun5.contextHandoffs.find(
            (handoff) => handoff.targetRunId === run5.id,
          );
          assert.isDefined(run5Handoff);
          assert.deepEqual(run5Handoff?.coveredRunOrdinals, { from: 2, to: 4 });
          const run5Turn = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.include(run5Turn.text, "Afternoon Claude shipped b63 live draft.");
          assert.include(run5Turn.text, "Extra Claude turn after dropped handoff.");
        } else {
          // Control: run 3 persisted its prompt before failing, so run 4 must not re-send run 2.
          yield* send("Resume", CODEX_MODEL_SELECTION);
          const run4Turn = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.notInclude(run4Turn.text, "Afternoon Claude shipped b63 live draft.");
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `dropped-handoff-${variant}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.effect("restores a handoff that a turn cut by a restart carried from an earlier run", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("carried-handoff-cut-by-restart");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const refuseStarts = yield* Ref.make(0);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "Morning Codex summary.", 4: "", 5: "Recovered." },
          capturedTurns,
          refuseStarts,
          // A restart cancels run 4 before the provider keeps its request.
          cancelledRunOrdinals: new Set([4]),
          nativeTurnKept: (nativeTurnId) => !nativeTurnId.endsWith(":4"),
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 2: "Afternoon Claude shipped b63 live draft." },
          capturedTurns,
        }),
      ]);

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const testThreadId = ThreadId.make("thread:carried-handoff-cut-by-restart");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:carried-handoff-cut:create"),
          threadId: testThreadId,
          projectId,
          title: "Carried handoff cut by restart",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        let step = 0;
        const send = (text: string, modelSelection: ModelSelection) =>
          Effect.gen(function* () {
            step += 1;
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:carried-handoff-cut:msg-${step}`),
              threadId: testThreadId,
              messageId: MessageId.make(`message:carried-handoff-cut:${step}`),
              text,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* waitForIdle(testThreadId);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(testThreadId);
          });

        yield* send("Morning task", CODEX_MODEL_SELECTION);
        yield* send("Build live draft b63", CLAUDE_MODEL_SELECTION);
        // Codex refuses run 3 before its prompt, so run 4 carries the handoff made for run 3.
        yield* Ref.set(refuseStarts, 1);
        const afterRun3 = yield* send("Resume after failure", CODEX_MODEL_SELECTION);
        const run3 = afterRun3.runs.find((run) => run.ordinal === 3)!;
        assert.equal(run3.status, "failed");
        const afterRun4 = yield* send("Carry the draft forward", CODEX_MODEL_SELECTION);
        const run4 = afterRun4.runs.find((run) => run.ordinal === 4)!;
        assert.equal(run4.status, "cancelled");
        const carried = afterRun4.contextHandoffs.find(
          (handoff) => handoff.targetRunId === run3.id,
        );
        assert.equal(carried?.delivery?.status, "inline");
        assert.include(
          (yield* Ref.get(capturedTurns)).at(-1)!.text,
          "Afternoon Claude shipped b63 live draft.",
        );

        const afterRun5 = yield* send("Resume", CODEX_MODEL_SELECTION);
        const run5Turn = (yield* Ref.get(capturedTurns)).at(-1)!;
        assert.include(run5Turn.text, "Afternoon Claude shipped b63 live draft.");
        assert.include(run5Turn.text, "Carry the draft forward");
        const run4Turn = afterRun5.providerTurns.find(
          (turn) => turn.runAttemptId === run4.activeAttemptId,
        );
        assert.equal(run4Turn?.promptDropped, true);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "carried-handoff-cut-by-restart",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );
  it.effect("keeps a legacy pin on echoed sends until the user selects the logical model", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("legacy-pin");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const serviceId = ModelServiceId.make("original");
      const backup = ModelServiceId.make("backup");
      const instanceId = CODEX_MODEL_SELECTION.instanceId;
      const logical = { instanceId, model: "gpt-5" };
      const pinned = { instanceId, model: modelServiceReadableId(serviceId, logical.model) };
      const service = {
        name: "Test",
        revision: 0,
        baseUrl: "https://test.invalid",
        headers: {},
        protocols: ["openai-chat"],
        models: [{ id: logical.model, capabilities: null }],
        enabled: true,
      } as const;
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: logical,
          responseByRunOrdinal: { 1: "Pinned.", 2: "Automatic." },
          capturedTurns,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("thread:legacy-pin");
        const send = (id: string) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(id),
            threadId,
            messageId: MessageId.make(id),
            text: id,
            attachments: [],
            modelSelection: logical,
            dispatchMode: { type: "start_immediately" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("legacy-pin:create"),
          threadId,
          projectId,
          title: "Legacy pin",
          modelSelection: pinned,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* send("legacy-pin:echo");
        assert.deepEqual((yield* waitForIdle(threadId)).thread.modelSelection, pinned);
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make("legacy-pin:opt-in"),
          threadId,
          modelSelection: logical,
        });
        yield* send("legacy-pin:auto");
        assert.deepEqual((yield* waitForIdle(threadId)).thread.modelSelection, logical);
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.modelSelection),
          [pinned, logical],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry({ name: "legacy-pin" }, registry, {
            settings: {
              modelServices: { [serviceId]: service, [backup]: service },
              providerInstances: {
                [instanceId]: {
                  driver: CODEX_DRIVER,
                  enabled: true,
                  modelService: {
                    routingMode: "model",
                    modelIds: [],
                    sources: [
                      { serviceId: backup, modelIds: [] },
                      { serviceId, modelIds: [] },
                    ],
                  },
                },
              },
            },
          }),
        ),
      );
    }),
  );
  it.effect("normalizes legacy selections on thread creation and a stale queued turn", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("legacy-selection-normalization");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const holdFirstTurn = yield* Deferred.make<void>();
      const releaseFirstTurn = yield* Deferred.make<void>();
      const serviceId = ModelServiceId.make("service-norm");
      const legacyModel = "cox-ms-d911cafd95636279836651ed3a891a4e6f86a3d94079dd56";
      const canonicalModel = modelServiceReadableId(serviceId, "gpt-6.2-sol");
      const instanceId = CODEX_MODEL_SELECTION.instanceId;
      const legacySelection = { instanceId, model: legacyModel } satisfies ModelSelection;
      const canonicalSelection = { instanceId, model: canonicalModel } satisfies ModelSelection;
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: canonicalSelection,
          responseByRunOrdinal: { 1: "First response.", 2: "Second response." },
          capturedTurns,
          holdFirstTurn,
          releaseFirstTurn,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const testThreadId = ThreadId.make("thread:legacy-selection-normalization");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("legacy-selection:create"),
          threadId: testThreadId,
          projectId,
          title: "Legacy selection normalization",
          modelSelection: legacySelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const created = yield* orchestrator.getThreadProjection(testThreadId);
        assert.equal(created.thread.modelSelection.model, canonicalModel);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("legacy-selection:first"),
          threadId: testThreadId,
          messageId: MessageId.make("legacy-selection:first"),
          text: "First request",
          attachments: [],
          modelSelection: legacySelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(holdFirstTurn);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("legacy-selection:second"),
          threadId: testThreadId,
          messageId: MessageId.make("legacy-selection:second"),
          text: "Second request",
          attachments: [],
          modelSelection: legacySelection,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* worker.drain();
        const queuedProjection = yield* orchestrator.getThreadProjection(testThreadId);
        const queued = queuedProjection.runs.find((run) => run.status === "queued");
        assert.isDefined(queued);
        assert.equal(queued.modelSelection.model, canonicalModel);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("legacy-selection:queued-run"),
              type: "run.updated",
              threadId: testThreadId,
              runId: queued.id,
              occurredAt: yield* DateTime.now,
              providerInstanceId: queued.providerInstanceId,
              payload: { ...queued, modelSelection: legacySelection },
            },
          ],
        });
        yield* Deferred.succeed(releaseFirstTurn, undefined);
        yield* waitForIdle(testThreadId);
        yield* worker.drain();
        const finalProjection = yield* orchestrator.getThreadProjection(testThreadId);
        assert.equal(finalProjection.thread.modelSelection.model, canonicalModel);
        assert.isTrue(
          finalProjection.runs.every((run) => run.modelSelection.model === canonicalModel),
        );
        assert.deepEqual(
          (yield* Ref.get(capturedTurns)).map((turn) => turn.modelSelection),
          [canonicalSelection, canonicalSelection],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "legacy-selection-normalization",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
            {
              settings: {
                modelServices: {
                  [serviceId]: {
                    name: "Normalization",
                    revision: 0,
                    baseUrl: "https://normalization.test",
                    headers: {},
                    protocols: ["openai-chat"],
                    models: [{ id: "gpt-6.2-sol", capabilities: null }],
                    enabled: true,
                  },
                },
                providerInstances: {
                  [instanceId]: {
                    driver: CODEX_DRIVER,
                    enabled: true,
                    modelService: {
                      modelIds: [],
                      sources: [{ serviceId, modelIds: [] }],
                      defaultModelRef: { serviceId, modelId: "gpt-6.2-sol" },
                    },
                  },
                },
              },
            },
          ),
        ),
      );
    }),
  );
});
