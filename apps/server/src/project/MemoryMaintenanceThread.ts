import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  EventId,
  MessageId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type ProjectId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const TITLE = "Memory maintenance";
const SAFE_FAILURE_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

export type MaintenanceReport = {
  readonly runId: string;
  readonly projectId: ProjectId;
  readonly at: string;
  readonly modelSelection: ModelSelection;
  readonly scheduled: boolean;
  readonly entryCount: number;
} & (
  | { readonly phase: "started" }
  | { readonly phase: "completed"; readonly proposed: number; readonly pending: number }
  | { readonly phase: "failed"; readonly code: string }
);

const plural = (count: number, singular: string, pluralForm: string) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

const modeOf = (report: MaintenanceReport) => (report.scheduled ? "scheduled" : "manual");

function startedText(report: Extract<MaintenanceReport, { readonly phase: "started" }>) {
  return `Memory maintenance started (${modeOf(report)}). Reviewing ${plural(report.entryCount, "project memory", "project memories")}.`;
}

function completedText(report: Extract<MaintenanceReport, { readonly phase: "completed" }>) {
  const autoApplied = report.proposed - report.pending;
  const applied = autoApplied > 0 ? `, ${autoApplied} auto-applied` : "";
  const pending =
    report.pending > 0 ? `, ${report.pending} pending review in Memory maintenance` : "";
  return `Memory maintenance completed (${modeOf(report)}). Reviewed ${plural(report.entryCount, "project memory", "project memories")}; ${plural(report.proposed, "change", "changes")} proposed${applied}${pending}.`;
}

function failedText(report: Extract<MaintenanceReport, { readonly phase: "failed" }>) {
  const code = SAFE_FAILURE_CODE.test(report.code) ? report.code : "unknown";
  return `Memory maintenance failed (${modeOf(report)}; code: ${code}).`;
}

const threadIdFor = (runId: string) => ThreadId.make(`memory-maintenance:${runId}`);

function maintenanceThread(input: {
  readonly threadId: ThreadId;
  readonly report: Extract<MaintenanceReport, { readonly phase: "started" }>;
  readonly at: DateTime.Utc;
}): OrchestrationV2AppThread {
  const { threadId, report, at } = input;
  return {
    createdBy: "system",
    creationSource: "server",
    id: threadId,
    projectId: report.projectId,
    title: TITLE,
    providerInstanceId: report.modelSelection.instanceId,
    modelSelection: report.modelSelection,
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function messageEvents(input: {
  readonly threadId: ThreadId;
  readonly label: MaintenanceReport["phase"];
  readonly ordinal: number;
  readonly at: DateTime.Utc;
  readonly text: string;
}): ReadonlyArray<OrchestrationV2DomainEvent> {
  const messageId = MessageId.make(`${input.threadId}:${input.label}:message`);
  const turnItemId = TurnItemId.make(`${input.threadId}:${input.label}:item`);
  const message: OrchestrationV2ConversationMessage = {
    createdBy: "system",
    creationSource: "server",
    id: messageId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    role: "assistant",
    text: input.text,
    attachments: [],
    streaming: false,
    createdAt: input.at,
    updatedAt: input.at,
  };
  const turnItem: OrchestrationV2TurnItem = {
    id: turnItemId,
    threadId: input.threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "completed",
    title: null,
    startedAt: input.at,
    completedAt: input.at,
    updatedAt: input.at,
    type: "assistant_message",
    messageId,
    text: input.text,
    streaming: false,
  };
  return [
    {
      id: EventId.make(`${input.threadId}:${input.label}:message`),
      type: "message.updated",
      threadId: input.threadId,
      occurredAt: input.at,
      payload: message,
    },
    {
      id: EventId.make(`${input.threadId}:${input.label}:item`),
      type: "turn-item.updated",
      threadId: input.threadId,
      occurredAt: input.at,
      payload: turnItem,
    },
  ];
}

const failureTag = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return Predicate.hasProperty(error, "_tag") ? String(error._tag) : "unknown";
};

export const makeMaintenanceReporter: Effect.Effect<
  (report: MaintenanceReport) => Promise<void>,
  never,
  EventSink.EventSinkV2 | ProjectionStore.ProjectionStoreV2
> = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());

  const writeReport = Effect.fn("MemoryMaintenance.report")(function* (report: MaintenanceReport) {
    const threadId = threadIdFor(report.runId);
    if (report.phase === "started") {
      const at = DateTime.makeUnsafe(report.at);
      yield* eventSink.write({
        onlyIf: projections.findThread(threadId).pipe(
          Effect.map((existing) => existing === null),
          Effect.orDie,
        ),
        events: [
          {
            id: EventId.make(`${threadId}:created`),
            type: "thread.created",
            threadId,
            providerInstanceId: report.modelSelection.instanceId,
            occurredAt: at,
            payload: maintenanceThread({ threadId, report, at }),
          },
          ...messageEvents({
            threadId,
            label: "started",
            ordinal: 1,
            at,
            text: startedText(report),
          }),
        ],
      });
      return;
    }
    const at = yield* DateTime.now;
    const text = report.phase === "completed" ? completedText(report) : failedText(report);
    yield* eventSink.write({
      onlyIf: projections.findThread(threadId).pipe(
        Effect.map(
          (thread) =>
            thread !== null &&
            thread.projectId === report.projectId &&
            thread.createdBy === "system" &&
            thread.creationSource === "server" &&
            thread.archivedAt === null &&
            thread.deletedAt === null,
        ),
        Effect.orDie,
      ),
      events: messageEvents({ threadId, label: report.phase, ordinal: 2, at, text }),
    });
  });

  return (report: MaintenanceReport): Promise<void> =>
    run(
      writeReport(report).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not update the memory maintenance thread.", {
            runId: report.runId,
            projectId: report.projectId,
            phase: report.phase,
            cause: failureTag(cause),
          }),
        ),
      ),
    );
});
