import type { ModelSelection, RunId, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import {
  WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  type EnvironmentId,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

import { createOptimisticThreadLifecycle } from "./threadLifecycle.ts";
import type { EnvironmentShellStatus } from "./shell.ts";
import { createThreadTriageOutbox } from "./threadTriageOutbox.ts";
import * as DateTime from "effect/DateTime";

import {
  type AtomCommand,
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
} from "./runtime.ts";
import {
  type InterruptThreadTurnInput,
  type UpdateThreadMetadataInput,
  archiveThread,
  cancelQueuedRun,
  confirmSideChatTurn,
  createThread,
  deleteThread,
  editQueuedRun,
  interruptThreadTurn,
  forkSideChat,
  forkThreadFromRun,
  markThreadUnread,
  mergeThreadBack,
  moveThreadToProject,
  promoteQueuedRun,
  reorderQueuedRun,
  resumeThreadQueue,
  retryWorkspacePreparation,
  linkThreadPullRequest,
  respondToThreadApproval,
  respondToThreadUserInput,
  dismissThreadUserInput,
  revertThreadCheckpoint,
  setThreadInteractionMode,
  setThreadRuntimeMode,
  setThreadToolOverrides,
  pinThread,
  reorderPinnedThread,
  reorderActiveThread,
  setThreadAutoSettle,
  settleThread,
  snoozeThread,
  startThreadTurn,
  stopThreadSession,
  unarchiveThread,
  unlinkThreadPullRequest,
  unpinThread,
  unsettleThread,
  unsnoozeThread,
  updateThreadMetadata,
  visitThread,
  watchThreadPullRequest,
} from "../operations/commands.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { EnvironmentRpcUnavailableError, isLostTransportCause } from "../rpc/client.ts";
import * as ThreadHistoryController from "./threadHistoryController.ts";
import { bumpMcpGatewayRevision } from "./mcpGatewayRevision.ts";

export type LoadEarlierThreadHistoryInput = {
  readonly threadId: ThreadId;
  readonly throughEntryId?: string;
  readonly workAnchorId?: string;
  readonly detach?: boolean;
  readonly gapSeamItemId?: string;
  readonly throughStart?: boolean;
  readonly runId?: RunId | null;
};

function applySettle(
  thread: OrchestrationV2ThreadShell,
  now: DateTime.Utc,
  accepted: boolean,
): OrchestrationV2ThreadShell {
  return !accepted &&
    (thread.pendingRuntimeRequest !== null ||
      ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status))
    ? thread
    : {
        ...thread,
        pendingRuntimeRequest: null,
        settledOverride: "settled",
        settledAt: thread.settledOverride === "settled" ? (thread.settledAt ?? now) : now,
        unsettledAt: null,
        activeOrderKey: null,
        activeOrderAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        snoozedAt: null,
        snoozedUntil: null,
      };
}

function applySnooze(
  thread: OrchestrationV2ThreadShell,
  snoozedUntil: string,
  now: DateTime.Utc,
  accepted: boolean,
): OrchestrationV2ThreadShell {
  return (!accepted &&
    ((thread.pendingRuntimeRequest !== null &&
      thread.pendingRuntimeRequest.kind !== "user_input") ||
      ["preparing", "queued", "starting"].includes(thread.status))) ||
    !(Date.parse(snoozedUntil) > DateTime.toEpochMillis(now))
    ? thread
    : {
        ...thread,
        snoozedUntil: DateTime.makeUnsafe(snoozedUntil),
        snoozedAt: now,
      };
}

export function createThreadEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | SecureRandom.SecureRandom | R, E>,
  snapshotAtom: (environmentId: EnvironmentId) => Atom.Atom<OrchestrationV2ShellSnapshot | null>,
  /** Offline settle and snooze are sent once this reports a synchronized shell. */
  shellStatusAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellStatus>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { threadId: string } }) =>
      JSON.stringify([environmentId, input.threadId]),
  };
  const loadEarlierHistory = Effect.fn("ThreadCommands.loadEarlierHistory")(function* (
    input: LoadEarlierThreadHistoryInput,
  ) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const controller = yield* Effect.serviceOption(ThreadHistoryController.ThreadHistoryController);
    if (Option.isNone(controller)) {
      return {
        _tag: "noop",
      } satisfies ThreadHistoryController.ThreadHistoryLoadEarlierResult;
    }
    return yield* controller.value.loadEarlier(
      supervisor.target.environmentId,
      input.threadId,
      input.throughEntryId,
      input.workAnchorId,
      input.detach === undefined &&
        input.gapSeamItemId === undefined &&
        input.runId === undefined &&
        input.throughStart === undefined
        ? undefined
        : {
            ...(input.detach === undefined ? {} : { detach: input.detach }),
            ...(input.gapSeamItemId === undefined ? {} : { gapSeamItemId: input.gapSeamItemId }),
            ...(input.runId === undefined ? {} : { runId: input.runId }),
            ...(input.throughStart === undefined ? {} : { throughStart: input.throughStart }),
          },
    );
  });

  // Runs whether or not the server accepted the interrupt, so a stale cached item still
  // settles when Stop had nothing to interrupt; the interrupt's own failure still surfaces.
  // The repair is detached: its lookups must not hold the thread's serial command key, and
  // closing the thread cancels the repair, not the Stop that triggered it.
  const interruptTurn = Effect.fn("ThreadCommands.interruptTurn")(function* (
    input: InterruptThreadTurnInput,
  ) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const controller = yield* Effect.serviceOption(ThreadHistoryController.ThreadHistoryController);
    return yield* interruptThreadTurn(input).pipe(
      Effect.ensuring(
        Option.match(controller, {
          onNone: () => Effect.void,
          onSome: (value) =>
            value
              .reconcilePendingWork(supervisor.target.environmentId, input.threadId)
              .pipe(Effect.forkDetach, Effect.asVoid),
        }),
      ),
    );
  });

  // The environment's time of the last sign-in to a server in a thread, until the app reloads.
  const mcpSignedInAtFamily = Atom.family((_key: string) =>
    Atom.make<number | null>(null).pipe(Atom.keepAlive),
  );
  const mcpSignInKey = (
    environmentId: EnvironmentId,
    input: { readonly threadId: ThreadId; readonly server: string },
  ) => JSON.stringify([environmentId, input.threadId, input.server]);
  const markMcpSignedIn = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    input: { readonly threadId: ThreadId; readonly server: string },
    signedInAt: string,
  ) =>
    registry.update(mcpSignedInAtFamily(mcpSignInKey(environmentId, input)), (current) =>
      Math.max(current ?? 0, Date.parse(signedInAt)),
    );
  const mcpNoticeSignedInFamily = Atom.family((key: string) => {
    const [signInKey, noticeAt] = JSON.parse(key) as [string, number];
    // A notice newer than the sign-in means the server needs one again.
    return Atom.make((get) => {
      const signedInAt = get(mcpSignedInAtFamily(signInKey));
      return signedInAt !== null && noticeAt <= signedInAt;
    });
  });
  /** Whether a sign-in notice, by its environment time, came before the server was signed in. */
  const mcpSignedInAtom = (
    environmentId: EnvironmentId,
    input: { readonly threadId: ThreadId; readonly server: string; readonly noticeAt: number },
  ) =>
    mcpNoticeSignedInFamily(JSON.stringify([mcpSignInKey(environmentId, input), input.noticeAt]));
  const commands = {
    create: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:create",
      execute: createThread,
      scheduler,
      concurrency,
    }),
    delete: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:delete",
      execute: deleteThread,
      scheduler,
      concurrency,
    }),
    archive: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:archive",
      execute: archiveThread,
      scheduler,
      concurrency,
    }),
    unarchive: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:unarchive",
      execute: unarchiveThread,
      scheduler,
      concurrency,
    }),
    settle: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:settle",
      execute: settleThread,
      scheduler,
      concurrency,
    }),
    unsettle: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:unsettle",
      execute: unsettleThread,
      scheduler,
      concurrency,
    }),
    snooze: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:snooze",
      execute: snoozeThread,
      scheduler,
      concurrency,
    }),
    unsnooze: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:unsnooze",
      execute: unsnoozeThread,
      scheduler,
      concurrency,
    }),
    pin: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:pin",
      execute: pinThread,
      scheduler,
      concurrency,
    }),
    unpin: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:unpin",
      execute: unpinThread,
      scheduler,
      concurrency,
    }),
    reorderPin: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:reorder-pin",
      execute: reorderPinnedThread,
      scheduler,
      concurrency,
    }),
    setAutoSettle: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:set-auto-settle",
      execute: setThreadAutoSettle,
      scheduler,
      concurrency,
    }),
    reorderActive: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:reorder-active",
      execute: reorderActiveThread,
      scheduler,
      concurrency,
    }),
    visit: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:visit",
      execute: visitThread,
      scheduler,
      concurrency,
    }),
    markUnread: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:mark-unread",
      execute: markThreadUnread,
      scheduler,
      concurrency,
    }),
    setModelSelection: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:set-model-selection",
      execute: (input: UpdateThreadMetadataInput & { readonly modelSelection: ModelSelection }) =>
        updateThreadMetadata(input),
      scheduler,
      concurrency,
    }),
    moveToProject: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:move-to-project",
      execute: moveThreadToProject,
      scheduler,
      concurrency,
    }),
    moveWorkspace: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:move-workspace",
      tag: WS_METHODS.threadsMoveWorkspace,
      scheduler,
      concurrency,
    }),
    updateMetadata: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:update-metadata",
      execute: updateThreadMetadata,
      scheduler,
      concurrency,
    }),
    linkPullRequest: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:link-pull-request",
      execute: linkThreadPullRequest,
      scheduler,
      concurrency,
    }),
    unlinkPullRequest: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:unlink-pull-request",
      execute: unlinkThreadPullRequest,
      scheduler,
      concurrency,
    }),
    watchPullRequest: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:watch-pull-request",
      execute: watchThreadPullRequest,
      scheduler,
      concurrency,
    }),
    setRuntimeMode: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:set-runtime-mode",
      execute: setThreadRuntimeMode,
      scheduler,
      concurrency,
    }),
    setInteractionMode: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:set-interaction-mode",
      execute: setThreadInteractionMode,
      scheduler,
      concurrency,
    }),
    setToolOverrides: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:set-tool-overrides",
      execute: setThreadToolOverrides,
      scheduler,
      concurrency,
    }),
    confirmSideChatTurn: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:confirm-side-chat-turn",
      execute: confirmSideChatTurn,
      scheduler,
      concurrency,
    }),
    startTurn: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:start-turn",
      execute: startThreadTurn,
      scheduler,
      concurrency,
    }),
    omoHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:omo-history",
      tag: ORCHESTRATION_V2_WS_METHODS.omoHistory,
    }),
    omoSubagentConsole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:omo-subagent-console",
      tag: ORCHESTRATION_V2_WS_METHODS.omoSubagentConsole,
    }),
    nativeHandoff: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:native-handoff",
      tag: ORCHESTRATION_V2_WS_METHODS.nativeHandoff,
    }),
    ompControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:omp-control",
      tag: ORCHESTRATION_V2_WS_METHODS.ompControl,
    }),
    nativeSideQuestionAsk: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:native-side-question-ask",
      tag: ORCHESTRATION_V2_WS_METHODS.nativeSideQuestionAsk,
    }),
    nativeSideQuestionCancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:native-side-question-cancel",
      tag: ORCHESTRATION_V2_WS_METHODS.nativeSideQuestionCancel,
    }),
    nativeSideQuestionHistory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:native-side-question-history",
      tag: ORCHESTRATION_V2_WS_METHODS.nativeSideQuestionHistory,
    }),
    stopOmoBrowser: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:stop-omo-browser",
      tag: ORCHESTRATION_V2_WS_METHODS.stopOmoBrowser,
    }),
    interruptTurn: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:interrupt-turn",
      execute: interruptTurn,
      scheduler,
      concurrency,
    }),
    respondToApproval: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:respond-to-approval",
      execute: respondToThreadApproval,
      scheduler,
      concurrency,
    }),
    respondToUserInput: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:respond-to-user-input",
      execute: respondToThreadUserInput,
      scheduler,
      concurrency,
    }),
    dismissUserInput: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:dismiss-user-input",
      execute: dismissThreadUserInput,
      scheduler,
      concurrency,
    }),
    revertCheckpoint: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:revert-checkpoint",
      execute: revertThreadCheckpoint,
      scheduler,
      concurrency,
    }),
    stopSession: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:stop-session",
      execute: stopThreadSession,
      scheduler,
      concurrency,
    }),
    forkFromRun: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:fork-from-run",
      execute: forkThreadFromRun,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.sourceThreadId]),
      },
    }),
    forkSideChat: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:fork-side-chat",
      execute: forkSideChat,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.sourceThreadId]),
      },
    }),
    mergeBack: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:merge-back",
      execute: mergeThreadBack,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.sourceThreadId, input.targetThreadId]),
      },
    }),
    resumeThreadQueue: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:resume-queue",
      execute: resumeThreadQueue,
      scheduler,
      concurrency,
    }),
    promoteQueuedRun: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:promote-queued-run",
      execute: promoteQueuedRun,
      scheduler,
      concurrency,
    }),
    cancelQueuedRun: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:cancel-queued-run",
      execute: cancelQueuedRun,
      scheduler,
      concurrency,
    }),
    reorderQueuedRun: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:reorder-queued-run",
      execute: reorderQueuedRun,
      scheduler,
      concurrency,
    }),
    retryWorkspacePreparation: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:retry-workspace-preparation",
      execute: retryWorkspacePreparation,
      scheduler,
      concurrency,
    }),
    editQueuedRun: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:edit-queued-run",
      execute: editQueuedRun,
      scheduler,
      concurrency,
    }),
    loadEarlierHistory: createEnvironmentCommand(runtime, {
      label: "environment-data:commands:thread:load-earlier-history",
      execute: loadEarlierHistory,
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          `history:${JSON.stringify([environmentId, input.threadId])}`,
      },
    }),
    uploadFeedback: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:upload-feedback",
      tag: WS_METHODS.providerUploadFeedback,
      scheduler,
      concurrency,
    }),
    // Outside the thread's queue: finishing can wait on the agent, and messages must not.
    mcpSignInStart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:mcp-sign-in-start",
      tag: WS_METHODS.providerMcpSignInStart,
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          if (result.signedInAt !== null) {
            markMcpSignedIn(registry, environmentId, input, result.signedInAt);
          }
        }),
    }),
    mcpSignInComplete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:commands:thread:mcp-sign-in-complete",
      tag: WS_METHODS.providerMcpSignInComplete,
      onSuccess: ({ environmentId, input }, registry, result) =>
        Effect.sync(() => {
          markMcpSignedIn(registry, environmentId, input, result.signedInAt);
          // A gateway sign-in from a thread changes the server's state and icon too.
          bumpMcpGatewayRevision(registry, environmentId);
        }),
    }),
  };
  const triage = createThreadTriageOutbox({
    runtime,
    sourceSnapshotAtom: snapshotAtom,
    shellStatusAtom,
    apply: (thread, action, queuedAt) =>
      action.type === "settle"
        ? applySettle(thread, queuedAt, false)
        : applySnooze(thread, action.snoozedUntil, queuedAt, false),
    send: (registry, { environmentId, threadId, commandId, action }) =>
      action.type === "settle"
        ? settle.run(registry, { environmentId, input: { threadId, commandId } })
        : snooze.run(registry, {
            environmentId,
            input: { threadId, commandId, snoozedUntil: action.snoozedUntil },
          }),
  });
  const optimistic = createOptimisticThreadLifecycle(triage.snapshotAtom);
  /**
   * Shows `update` before the reply. A dropped connection interrupts the request, and callers say
   * nothing about an interrupt. Here the row goes back, so it fails with a reason.
   */
  const early = <
    Input extends { readonly threadId: ThreadId },
    A extends { readonly sequence: number },
    CE,
  >(
    command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: Input }, A, CE>,
    update: (
      thread: OrchestrationV2ThreadShell,
      input: Input,
      now: DateTime.Utc,
      accepted: boolean,
    ) => OrchestrationV2ThreadShell,
  ) => {
    const wrapped = optimistic.wrap(command, update);
    return {
      label: wrapped.label,
      run: async (
        registry: AtomRegistry.AtomRegistry,
        target: { readonly environmentId: EnvironmentId; readonly input: Input },
      ) => {
        const result = await wrapped.run(registry, target);
        if (result._tag === "Failure" && isLostTransportCause(result.cause)) {
          return AsyncResult.failure(
            Cause.fail(
              new EnvironmentRpcUnavailableError({
                environmentId: target.environmentId,
                message: "The connection dropped before this finished.",
              }),
            ),
          );
        }
        return result;
      },
    };
  };
  const markUnreadUpdate: (
    thread: OrchestrationV2ThreadShell,
    input: unknown,
    now: DateTime.Utc,
  ) => OrchestrationV2ThreadShell = (thread, _input, now) =>
    thread.lastVisitedAt === undefined || thread.latestRunCompletedAt == null
      ? thread
      : {
          ...thread,
          lastVisitedAt: DateTime.subtract(thread.latestRunCompletedAt, { milliseconds: 1 }),
          ...(thread.snoozedUntil != null && DateTime.isLessThanOrEqualTo(thread.snoozedUntil, now)
            ? { snoozedUntil: null, snoozedAt: null }
            : {}),
        };
  const archiveUpdate: (
    thread: OrchestrationV2ThreadShell,
    input: unknown,
    now: DateTime.Utc,
    accepted: boolean,
  ) => OrchestrationV2ThreadShell = (thread, _input, now, accepted) =>
    !accepted && (thread.runningSubagentCount ?? 0) > 0 ? thread : { ...thread, archivedAt: now };
  const deleteUpdate: (
    thread: OrchestrationV2ThreadShell,
    input: { readonly threadId: ThreadId; readonly onlyIfUnused?: boolean },
    now: DateTime.Utc,
  ) => OrchestrationV2ThreadShell = (thread, input, now) =>
    input.onlyIfUnused === true ? thread : { ...thread, archivedAt: now };
  const renameUpdate: (
    thread: OrchestrationV2ThreadShell,
    input: UpdateThreadMetadataInput,
  ) => OrchestrationV2ThreadShell = (thread, input) =>
    input.title === undefined ? thread : { ...thread, title: input.title };
  const renameMetadata = early(commands.updateMetadata, renameUpdate);
  const settle = optimistic.wrap(commands.settle, (thread, _input, now, accepted) =>
    applySettle(thread, now, accepted),
  );
  const snooze = optimistic.wrap(commands.snooze, (thread, input, now, accepted) =>
    applySnooze(thread, input.snoozedUntil, now, accepted),
  );
  return {
    ...commands,
    mcpSignedInAtom,
    snapshotAtom: optimistic.snapshotAtom,
    pendingThreadIdsAtom: optimistic.pendingThreadIdsAtom,
    pendingSyncAtom: triage.pendingSyncAtom,
    settle: optimistic.wrap(
      triage.queueWhenOffline(commands.settle, () => ({ type: "settle" as const })),
      (thread, _input, now, accepted) => applySettle(thread, now, accepted),
    ),
    setModelSelection: optimistic.wrap(commands.setModelSelection, (thread, input) => ({
      ...thread,
      modelSelection: input.modelSelection,
    })),
    // A new title shows until the server publishes it; other metadata is sent as before.
    updateMetadata: {
      label: commands.updateMetadata.label,
      run: (
        registry: AtomRegistry.AtomRegistry,
        target: {
          readonly environmentId: EnvironmentId;
          readonly input: UpdateThreadMetadataInput;
        },
      ) =>
        (target.input.title === undefined ? commands.updateMetadata : renameMetadata).run(
          registry,
          target,
        ),
    },
    unsettle: optimistic.wrap(
      triage.cancelQueued(commands.unsettle, "settle"),
      (thread, input, now) => ({
        ...thread,
        settledOverride: input.reason === "user" ? "active" : null,
        settledAt: null,
        unsettledAt: thread.settledOverride === "active" ? (thread.unsettledAt ?? null) : now,
      }),
    ),
    snooze: optimistic.wrap(
      triage.queueWhenOffline(commands.snooze, (input) => ({
        type: "snooze" as const,
        snoozedUntil: input.snoozedUntil,
      })),
      (thread, input, now, accepted) => applySnooze(thread, input.snoozedUntil, now, accepted),
    ),
    unsnooze: optimistic.wrap(triage.cancelQueued(commands.unsnooze, "snooze"), (thread) => ({
      ...thread,
      snoozedUntil: null,
      snoozedAt: null,
    })),
    setAutoSettle: optimistic.wrap(commands.setAutoSettle, (thread, input, now) => ({
      ...thread,
      autoSettleDisabledAt: input.enabled ? null : (thread.autoSettleDisabledAt ?? now),
    })),
    pin: optimistic.wrap(commands.pin, (thread, input, now) => ({
      ...thread,
      pinnedAt: thread.pinnedAt ?? now,
      pinOrderKey: thread.pinnedAt == null ? (input.orderKey ?? null) : thread.pinOrderKey,
      ...(thread.settledOverride === "settled"
        ? {
            settledOverride: "active" as const,
            settledAt: null,
            unsettledAt: now,
          }
        : {}),
      snoozedUntil: null,
      snoozedAt: null,
    })),
    unpin: optimistic.wrap(commands.unpin, (thread) => ({
      ...thread,
      pinnedAt: null,
      pinOrderKey: null,
    })),
    reorderPin: optimistic.wrap(commands.reorderPin, (thread, input) => ({
      ...thread,
      pinOrderKey: input.orderKey,
    })),
    reorderActive: optimistic.wrap(commands.reorderActive, (thread, input, now) => ({
      ...thread,
      activeOrderKey: input.orderKey,
      activeOrderAt: now,
    })),
    markUnread: early(commands.markUnread, markUnreadUpdate),
    archive: early(commands.archive, archiveUpdate),
    delete: early(commands.delete, deleteUpdate),
  };
}
