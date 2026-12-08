import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as FileSystem from "effect/FileSystem";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { humanRequest } from "../notifications/AgentAttentionNotifier.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { makeCoCodeAndroidLink } from "./CoCodeAndroidLink.ts";
import {
  currentTool,
  isPhoneTool,
  latestMessage,
  terminalState,
  type ThreadActivity,
} from "./threadActivity.ts";

interface TrackedRun {
  readonly runId: RunId;
  latest: ThreadActivity;
  sent?: ThreadActivity;
  sentAt: number;
  flushScheduled: boolean;
}

export class CoCodeAndroidActivityRelay extends Context.Service<
  CoCodeAndroidActivityRelay,
  { readonly start: Effect.Effect<void> }
>()("cox/cocode/CoCodeAndroidActivityRelay") {}

interface PendingRefresh {
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

const make = Effect.gen(function* () {
  const { cocodeAndroidBridgeAddressFile: addressFile } = yield* ServerConfig;
  if (!addressFile) return CoCodeAndroidActivityRelay.of({ start: Effect.void });

  const projections = yield* ProjectionStoreV2;
  const events = yield* EventSinkV2;
  const environment = yield* ServerEnvironment;
  const threads = yield* ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Scope.Scope;
  const fs = yield* FileSystem.FileSystem;
  const start = Effect.gen(function* () {
    const environmentId = yield* environment.getEnvironmentId;
    const clock = yield* Clock.Clock;
    const tracked = new Map<ThreadId, TrackedRun>();
    const dirty = new Map<ThreadId, PendingRefresh>();
    const refreshes = yield* Queue.unbounded<PendingRefresh>();
    const stops = yield* Queue.dropping<{ readonly threadId: ThreadId; readonly runId: RunId }>(64);
    const link = yield* makeCoCodeAndroidLink({
      addressFile,
      onReady: () => {
        for (const entry of tracked.values()) publish(entry);
      },
      onStop: (threadId) => {
        const entry = tracked.get(threadId);
        if (entry) Queue.offerUnsafe(stops, { threadId, runId: entry.runId });
      },
    });

    function publish(entry: TrackedRun) {
      if (!link.send(entry.latest)) return;
      entry.sent = entry.latest;
      entry.sentAt = clock.currentTimeMillisUnsafe();
    }

    const activeRunId = Effect.fnUntraced(function* (shell: OrchestrationV2ThreadShell) {
      if (shell.activeRunId !== null) return shell.activeRunId;
      if (shell.activityRunStatus !== "waiting") return null;
      const { runs } = yield* projections.getThreadRecords(shell.id, ["runs"], {
        runStatuses: ["waiting"],
      });
      return runs.at(-1)?.id ?? null;
    });

    const update = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
      const existing = tracked.get(threadId);
      const entry = existing?.runId === runId ? existing : undefined;
      const view = yield* sql.withTransaction(
        Effect.gen(function* () {
          const shell = yield* projections.getThreadShell(threadId);
          if (shell === null || (entry === undefined && (yield* activeRunId(shell)) !== runId))
            return;
          const { runs, turnItems } = yield* projections.getThreadRecords(
            threadId,
            ["runs", "turnItems"],
            {
              runIds: [runId],
              turnItemRunIds: [runId],
            },
          );
          const run = runs[0];
          if (run === undefined || (entry === undefined && !turnItems.some(isPhoneTool))) return;
          const stopRequested =
            (shell.latestRunId === runId && shell.latestRunStopRequested === true) ||
            turnItems.some(
              (item) => item.type === "run_interrupt_request" && item.status !== "cancelled",
            );
          const terminal = terminalState(run.status, stopRequested);
          const { runtimeRequests } = yield* projections.getThreadRecords(
            threadId,
            ["runtimeRequests"],
            {
              runtimeRequestStatuses: ["pending"],
            },
          );
          const waiting =
            runtimeRequests.some(humanRequest) ||
            turnItems.some(
              (item) => item.type === "secret_request" && item.secretStatus === "pending",
            );
          return {
            type: "thread",
            threadId,
            title: shell.title,
            path: "/" + encodeURIComponent(environmentId) + "/" + encodeURIComponent(threadId),
            state: terminal ?? (waiting ? "waiting" : "running"),
            tool: terminal === null ? currentTool(turnItems) : null,
            message: latestMessage(turnItems),
          } satisfies ThreadActivity;
        }),
      );
      if (view === undefined) return;
      const current = entry ?? { runId, latest: view, sentAt: 0, flushScheduled: false };
      current.latest = view;
      if (view.state !== "running" && view.state !== "waiting") {
        publish(current);
        if (existing === entry) tracked.delete(threadId);
        return;
      }
      tracked.set(threadId, current);
      const sent = current.sent;
      if (
        sent === undefined ||
        sent.state !== view.state ||
        sent.title !== view.title ||
        sent.path !== view.path ||
        sent.tool !== view.tool
      ) {
        publish(current);
      } else if (sent.message !== view.message && !current.flushScheduled) {
        const remaining = current.sentAt + 1_000 - clock.currentTimeMillisUnsafe();
        if (remaining <= 0) {
          publish(current);
        } else {
          current.flushScheduled = true;
          yield* Effect.forkScoped(
            Effect.gen(function* () {
              let delay = remaining;
              while (delay > 0) {
                yield* Effect.sleep(delay);
                if (
                  tracked.get(threadId) !== current ||
                  current.sent?.message === current.latest.message
                )
                  break;
                delay = current.sentAt + 1_000 - clock.currentTimeMillisUnsafe();
                if (delay <= 0) publish(current);
              }
              current.flushScheduled = false;
            }),
          );
        }
      }
    });

    const snapshotSequence = yield* sql.withTransaction(
      Effect.gen(function* () {
        const snapshot = yield* projections.getShellSnapshot();
        for (const thread of [...snapshot.threads, ...snapshot.archivedThreads]) {
          const runId = yield* activeRunId(thread);
          if (runId !== null) yield* update(thread.id, runId);
        }
        return snapshot.snapshotSequence;
      }),
    );
    yield* Effect.forkScoped(link.run);
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.gen(function* () {
          const { threadId, runId } = yield* Queue.take(stops);
          if (tracked.get(threadId)?.runId !== runId) return;
          const shell = yield* projections.getThreadShell(threadId);
          if (
            shell === null ||
            (yield* activeRunId(shell)) !== runId ||
            (shell.latestRunId === runId && shell.latestRunStopRequested)
          )
            return;
          const commandId = CommandId.make(uuidV4Unsafe());
          yield* threads.dispatch(
            shell.activeRunId === runId
              ? { type: "thread.stop", commandId, threadId }
              : { type: "run.interrupt", commandId, threadId, runId, holdQueue: true },
          );
        }).pipe(
          Effect.catch(() =>
            Effect.logDebug("CoCode Android activity stop command did not complete"),
          ),
        ),
      ),
    );
    yield* Effect.forkScoped(
      Stream.merge(
        events.stream({ afterSequence: snapshotSequence }),
        Stream.fromQueue(refreshes),
      ).pipe(
        Stream.runForEach((input) =>
          Effect.gen(function* () {
            if (!("event" in input)) {
              if (dirty.get(input.threadId) !== input) return;
              dirty.delete(input.threadId);
              yield* update(input.threadId, input.runId);
              return;
            }
            const { event } = input;
            const { threadId } = event;
            if (event.type === "thread.deleted") {
              dirty.delete(threadId);
              tracked.delete(threadId);
              return;
            }
            const previous = tracked.get(threadId);
            const startingRun =
              event.type === "turn-item.updated" &&
              event.payload.runId !== previous?.runId &&
              isPhoneTool(event.payload)
                ? event.payload.runId
                : null;
            if (
              startingRun !== null ||
              event.type === "run.created" ||
              event.type === "run.updated" ||
              event.type === "runtime-request.updated" ||
              (event.type === "turn-item.updated" && event.payload.type === "secret_request")
            ) {
              dirty.delete(threadId);
              if (previous) yield* update(threadId, previous.runId);
              if (startingRun !== null) yield* update(threadId, startingRun);
              return;
            }
            if (!previous || dirty.has(threadId)) return;
            const refresh = { threadId, runId: previous.runId };
            dirty.set(threadId, refresh);
            yield* Effect.sleep(250).pipe(
              Effect.andThen(Queue.offer(refreshes, refresh)),
              Effect.forkScoped,
            );
          }).pipe(
            Effect.catch(() => Effect.logDebug("CoCode Android activity projection read failed")),
          ),
        ),
        Effect.catch(() => Effect.logWarning("CoCode Android activity event stream stopped")),
      ),
    );
  });
  return CoCodeAndroidActivityRelay.of({
    start: start.pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.catch(() => Effect.logWarning("CoCode Android activity relay could not start")),
    ),
  });
});

export const layer = Layer.effect(CoCodeAndroidActivityRelay, make);
