import * as ServerConfig from "../config.ts";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import {
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "vite-plus/test";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { liveThreadShell } from "./McpToolAccess.testkit.ts";

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(
    Layer.succeed(ServerConfig.ServerConfig, {
      attachmentsDir: "/tmp/cox-test-attachments",
    } as unknown as ServerConfig.ServerConfig["Service"]),
  ),
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

const environmentId = EnvironmentId.make("environment-mcp-orchestrator-detail");
const projectId = ProjectId.make("project-mcp-orchestrator-detail");
const parentThreadId = ThreadId.make("thread-mcp-orchestrator-parent");
const childThreadId = ThreadId.make("thread-mcp-orchestrator-child");
const activeRunId = RunId.make("run-mcp-active");
const cancelledRunId = RunId.make("run-mcp-cancelled");
const childRunId = RunId.make("run-mcp-child");
const taskId = NodeId.make("node-mcp-task-1");
const now = DateTime.makeUnsafe("2026-08-04T12:00:00.000Z");
const codexDriver = ProviderDriverKind.make("codex");

const customCodexInstanceId = ProviderInstanceId.make("codex-custom-workspace");
const parentInstanceId = ProviderInstanceId.make("codex");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-mcp-orchestrator-detail",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session-mcp-orchestrator-detail",
    providerInstanceId: parentInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

function baseThread(input: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}) {
  return {
    id: input.threadId,
    projectId,
    title: input.title,
    createdBy: "user" as const,
    creationSource: "mcp" as const,
    modelSelection: {
      instanceId: input.instanceId,
      model: input.model,
    },
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    archivedAt: null,
    deletedAt: null,
    providerInstanceId: input.instanceId,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRun(input: {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: "running" | "waiting" | "cancelled" | "queued" | "completed";
  readonly instanceId?: ProviderInstanceId;
}) {
  return {
    id: input.id,
    ordinal: input.ordinal,
    status: input.status,
    modelSelection: {
      instanceId: input.instanceId ?? parentInstanceId,
      model: "gpt-5.4",
    },
    providerInstanceId: input.instanceId ?? parentInstanceId,
    requestedAt: now,
    startedAt: input.status === "cancelled" || input.status === "queued" ? null : now,
    completedAt: input.status === "cancelled" || input.status === "completed" ? now : null,
  };
}

it("readThread preserves caller access errors and prefers activity-run status over a newer cancelled queued run", async () => {
  let callerUnavailable = false;
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      makeRun({ id: activeRunId, ordinal: 1, status: "running" }),
      makeRun({ id: cancelledRunId, ordinal: 2, status: "cancelled" }),
    ],
    providerTurns: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () => Effect.succeed({ items: [], totalItems: 0, hasMore: false }),
          getThreadRecords: (threadId) =>
            callerUnavailable
              ? Effect.fail(
                  new Orchestrator.OrchestratorProjectionError({
                    threadId,
                    cause: "Caller unavailable",
                  }),
                )
              : threadId === parentThreadId
                ? Effect.succeed(projection)
                : Effect.die(`unexpected thread ${threadId}`),
          getThreadShell: (threadId) =>
            callerUnavailable
              ? Effect.die("A failed caller read must not reach the target")
              : Effect.succeed(
                  threadId === parentThreadId
                    ? (projection.thread as unknown as OrchestrationV2ThreadShell)
                    : null,
                ),
          getProjectThreadRecords: (input) =>
            input.threadId === parentThreadId
              ? Effect.succeed(projection)
              : Effect.die(`unexpected thread ${input.threadId}`),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.readThread(makeScope(), { threadId: parentThreadId });
    expect(result.thread.status).toBe("running");
    expect(result.thread.latestRunId).toBe(cancelledRunId);
    expect(result.thread.activeRunId).toBe(activeRunId);
    expect(result.recentRuns.map((run) => run.ordinal)).toEqual([2]);

    callerUnavailable = true;
    const denied = yield* service
      .readThread({ ...makeScope(), capabilities: new Set() }, { threadId: parentThreadId })
      .pipe(Effect.flip);
    expect(denied.code).toBe("capability_denied");
    const missingCaller = yield* service
      .readThread(makeScope(), { threadId: parentThreadId })
      .pipe(Effect.flip);
    expect(missingCaller.code).toBe("orchestration_error");
    expect(missingCaller.message).toContain(`Unable to read thread ${parentThreadId}:`);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread keeps an activity page within an MCP client's output limit and pages the rest", async () => {
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const commandInput = "echo /api/hooks/task/token\nprintf '😀'";
  const commandOutput = "😀a".repeat(30_000);
  const rows = Array.from({ length: 60 }, (_, position) => ({
    position,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-reasoning-${position}`),
    item: {
      ...(position === 0
        ? { type: "command_execution", input: commandInput, output: commandOutput }
        : { type: "reasoning", text: `${position} ${"標".repeat(1_500)}` }),
      runId: activeRunId,
      status: "completed",
      title: position === 1 ? "標".repeat(60_000) : null,
      updatedAt: now,
    },
  }));

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            const after =
              options.itemId === undefined
                ? rows.filter(
                    (row) =>
                      row.position > (options.afterPosition ?? -1) &&
                      row.position < (options.beforePosition ?? Number.POSITIVE_INFINITY),
                  )
                : rows.filter((row) => row.sourceItemId === options.itemId);
            const page =
              options.beforePosition === undefined
                ? after.slice(0, options.limit)
                : after.slice(-options.limit);
            return Effect.succeed({
              items: page as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: after.length > options.limit,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const positions: Array<number> = [];
    let afterPosition: number | undefined;
    for (let page = 0; page < rows.length; page++) {
      const result = yield* service.readThread(makeScope(), {
        threadId: parentThreadId,
        view: "activity",
        limit: 100,
        maxCharsPerItem: 1_500,
        afterPosition: afterPosition ?? -1,
      });
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(30_000);
      if (page === 0) expect(result.hasMore).toBe(true);
      positions.push(...result.items.map((item) => item.position));
      if (!result.hasMore) break;
      afterPosition = result.nextPosition ?? undefined;
    }
    expect(positions).toEqual(rows.map((row) => row.position));
    const outside = {
      ...makeScope(),
      thread: undefined,
      client: { sessionId: "outside", label: "Outside", access: "read-only" as const },
    };
    const read = {
      threadId: parentThreadId,
      view: "activity" as const,
      limit: 100,
      maxCharsPerItem: 1_500,
    };
    const latest = yield* service.readThread(outside, read);
    expect(latest.items.at(-1)?.position).toBe(59);
    expect(latest.earlierPosition).toBe(latest.items[0]?.position);
    expect(latest.hasMore).toBe(false);
    const earlier = yield* service.readThread(outside, {
      ...read,
      beforePosition: latest.earlierPosition!,
    });
    expect(earlier.items.at(-1)?.position).toBe(latest.earlierPosition! - 1);

    const redacted = commandInput.replace("token", "[withheld]");
    const pages: Array<string> = [];
    const inputs: Array<string> = [];
    const outputs: Array<string> = [];
    let textOffset: number | null = 0;
    while (textOffset !== null) {
      const result: import("@t3tools/contracts").OrchestratorMcpThreadReadResult =
        yield* service.readThread(makeScope(), {
          threadId: parentThreadId,
          view: "activity",
          itemId: rows[0]!.sourceItemId,
          textOffset,
          maxCharsPerItem: 50_000,
        });
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(30_000);
      const [item] = result.items;
      expect(item?.text?.isWellFormed()).toBe(true);
      pages.push(item!.text!);
      inputs.push(item!.commandInput!);
      outputs.push(item!.commandOutput ?? "");
      textOffset = item!.nextTextOffset ?? null;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join("")).toBe(`$ ${redacted}\n${commandOutput}`);
    expect(inputs.join("")).toBe(redacted);
    expect(outputs.join("")).toBe(commandOutput);

    const replyId = TurnItemId.make("turn-item-mcp-reply");
    const quotes = ["春", "夏", "秋"].map((season) => {
      const quoted = season.repeat(200);
      return serializeAssistantCitation({
        version: 1,
        environmentId,
        threadId: parentThreadId,
        messageId: MessageId.make(`answer-${season}`),
        text: quoted,
        start: 0,
        end: quoted.length,
        prefix: "",
        suffix: "",
      });
    });
    const reply = `読む順番は${quotes.join("、")}です。冬も追加してください。`;
    (rows as Array<unknown>).push({
      position: 60,
      visibility: "visible",
      sourceThreadId: parentThreadId,
      sourceItemId: replyId,
      item: {
        type: "user_message",
        messageId: MessageId.make("reply"),
        runId: activeRunId,
        status: "completed",
        title: null,
        text: reply,
        updatedAt: now,
      },
    });
    const replyRead = { threadId: parentThreadId, itemId: replyId, maxCharsPerItem: 1_500 };
    const replyPage = (yield* service.readThread(makeScope(), replyRead)).items[0]!;
    expect(replyPage.text).toContain("冬も追加してください。\n\n<assistant_citations>");
    expect(replyPage.text).not.toContain("citation://");
    expect(replyPage.textTruncated).toBe(true);
    const replyRest = yield* service.readThread(makeScope(), {
      ...replyRead,
      textOffset: replyPage.nextTextOffset!,
    });
    expect(replyRest.items[0]?.textTruncated).toBe(false);
    expect([replyPage.text, replyRest.items[0]?.text].join("")).toBe(
      expandAssistantCitationsForProvider(reply),
    );

    (projection.thread as { title: string }).title = "標".repeat(30_000);
    const underHugeTitle = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: rows[0]!.sourceItemId,
      maxCharsPerItem: 50_000,
    });
    expect(underHugeTitle.items[0]?.text?.length).toBeGreaterThan(1_000);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread includes completed user input answers in activity text", async () => {
  const requestId = "request-mcp-user-input";
  const questions = [
    {
      id: "choice",
      header: "Choice",
      question: "Choose a color",
      options: [{ label: "Blue", description: "Use blue" }],
    },
  ];
  const attachment = {
    type: "file",
    id: "attachment-mcp-user-input",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
    source: { _tag: "pasted-text" },
  };
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "completed" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const pendingItemId = TurnItemId.make("turn-item-mcp-user-input-pending");
  const completedItemId = TurnItemId.make("turn-item-mcp-user-input-completed");
  const emptyAttachmentsItemId = TurnItemId.make("turn-item-mcp-user-input-empty-attachments");
  const item = (itemId: TurnItemId, questionAnswer?: unknown) => ({
    position: itemId === pendingItemId ? 0 : itemId === completedItemId ? 1 : 2,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: itemId,
    item: {
      type: "user_input_request",
      runId: activeRunId,
      status: questionAnswer === undefined ? "waiting" : "completed",
      title: "User input",
      requestId,
      questions,
      ...(questionAnswer === undefined ? {} : { questionAnswer }),
      updatedAt: now,
    },
  });
  const rows = [
    item(pendingItemId),
    item(completedItemId, {
      requestId,
      answers: { choice: "blue" },
      attachmentsByQuestionId: { choice: [attachment] },
      questionTextById: { choice: "Choose a color" },
    }),
    item(emptyAttachmentsItemId, {
      requestId,
      answers: { choice: "red" },
      attachmentsByQuestionId: {},
    }),
  ];
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            const filtered = rows.filter(
              (row) =>
                (options.itemId === undefined || row.sourceItemId === options.itemId) &&
                row.position > (options.afterPosition ?? -1) &&
                row.position < (options.beforePosition ?? Number.POSITIVE_INFINITY),
            );
            return Effect.succeed({
              items: filtered.slice(
                0,
                options.limit,
              ) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: false,
              hasEarlier: false,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const pending = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: pendingItemId,
      maxCharsPerItem: 5_000,
    });
    expect(pending.items[0]?.text).toBe(JSON.stringify(questions));

    const completed = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: completedItemId,
      maxCharsPerItem: 5_000,
    });
    const answer = JSON.parse(completed.items[0]?.text ?? "{}");
    // Answers lead so a truncated first page still shows them.
    expect(Object.keys(answer)[0]).toBe("answers");
    expect(answer).toEqual({
      answers: { choice: "blue" },
      attachmentsByQuestionId: {
        choice: [
          {
            type: "file",
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          },
        ],
      },
      questions,
    });

    const emptyAttachments = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: emptyAttachmentsItemId,
      maxCharsPerItem: 5_000,
    });
    expect(JSON.parse(emptyAttachments.items[0]?.text ?? "{}")).toEqual({
      answers: { choice: "red" },
      questions,
    });
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread does not attribute the /compact Cox sends before a stale send to the user", async () => {
  const compactRunId = RunId.make("run-mcp-compact-on-return");
  const sendRunId = RunId.make("run-mcp-held-send");
  const compactMessageId = MessageId.make("message-mcp-compact-on-return");
  const sendMessageId = MessageId.make("message-mcp-held-send");
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      makeRun({ id: compactRunId, ordinal: 1, status: "completed" }),
      makeRun({ id: sendRunId, ordinal: 2, status: "completed" }),
    ],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: compactMessageId,
        threadId: parentThreadId,
        runId: compactRunId,
        role: "user",
        text: "/compact",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        idleCompaction: "onReturn",
      },
      {
        id: sendMessageId,
        threadId: parentThreadId,
        runId: sendRunId,
        role: "user",
        text: "use webgpu",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
    ],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const userRow = (position: number, runId: RunId, messageId: MessageId, text: string) => ({
    position,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-user-${position}`),
    item: {
      type: "user_message",
      runId,
      messageId,
      status: "completed",
      title: null,
      text,
      attachments: [],
      updatedAt: now,
    },
  });
  const rows = [
    userRow(0, compactRunId, compactMessageId, "/compact"),
    {
      position: 1,
      visibility: "visible",
      sourceThreadId: parentThreadId,
      sourceItemId: TurnItemId.make("turn-item-mcp-compaction"),
      item: {
        type: "compaction",
        runId: compactRunId,
        status: "completed",
        title: null,
        summary: "Context compacted",
        updatedAt: now,
      },
    },
    userRow(2, sendRunId, sendMessageId, "use webgpu"),
  ];

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({
              items: rows as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: false,
              hasEarlier: false,
            }),
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    for (const view of ["activity", "messages"] as const) {
      const result = yield* service.readThread(makeScope(), { threadId: parentThreadId, view });
      const fromUser = result.items.filter(
        (item) => item.type === "user_message" && item.createdBy === "user",
      );
      expect(fromUser.map((item) => item.text)).toEqual(["use webgpu"]);
    }
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread keeps pages compact without splitting an emoji across pages", async () => {
  const text = "a😀bc";
  const itemId = TurnItemId.make("turn-item-mcp-reasoning");
  const webhookToolItemId = TurnItemId.make("turn-item-mcp-webhook-tool");
  const webhookToken = "wJalrXUtnFEMI_K7MDENG-bPxRfiCYEXAMPLEKEY1234";
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      ...Array.from({ length: 5 }, (_, index) =>
        makeRun({
          id: RunId.make(`run-mcp-compact-${index + 1}`),
          ordinal: index + 1,
          status: "completed",
        }),
      ),
      makeRun({ id: activeRunId, ordinal: 6, status: "running" }),
    ],
    providerTurns: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const row = {
    position: 0,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: itemId,
    item: {
      type: "reasoning",
      runId: activeRunId,
      status: "completed",
      title: null,
      text,
      updatedAt: now,
    },
  };

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) =>
            Effect.succeed({
              items: (options.itemId === webhookToolItemId
                ? [
                    {
                      ...row,
                      position: 12,
                      sourceItemId: webhookToolItemId,
                      item: {
                        ...row.item,
                        type: "dynamic_tool",
                        toolName: "schedule_task",
                        input: {
                          prompt: "Triage {{body.action}}",
                          schedule: {
                            type: "webhook",
                            signature: {
                              header: "x-hub-signature-256",
                              encoding: "hex",
                              prefix: "",
                              secret: "s3",
                            },
                          },
                        },
                        output: {
                          webhookUrl: `https://relay.test/v1/hooks/0123456789abcdef/task-1/${webhookToken}`,
                          path: `/api/hooks/task-1/${webhookToken}`,
                          escaped: "/api/hooks/task-2/example".replaceAll("/", "\\/"),
                          encoded: "/api/hooks/task-3/%41bc%44?test=1",
                        },
                      },
                    },
                  ]
                : [row]) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: 13,
              hasMore: false,
            }),
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    for (const [maxCharsPerItem, expected] of [
      [2, ["a", "😀", "bc"]],
      [1, ["a", "😀", "b", "c"]],
    ] as const) {
      let textOffset = 0;
      for (const [index, text] of expected.entries()) {
        const result = yield* service.readThread(makeScope(), {
          threadId: parentThreadId,
          view: "activity",
          itemId,
          textOffset,
          maxCharsPerItem,
        });
        textOffset += text.length;
        expect(result.items[0]).toMatchObject({
          text,
          textTruncated: index < expected.length - 1,
          ...(index < expected.length - 1 ? { nextTextOffset: textOffset } : {}),
        });
        if (index === expected.length - 1) expect(result.items[0]?.nextTextOffset).toBeUndefined();
        if (index < expected.length - 1) {
          expect(result).toMatchObject({
            note: expect.stringContaining("textOffset=nextTextOffset"),
          });
          expect(result).toMatchObject({ note: expect.stringContaining("maxCharsPerItem") });
        } else {
          expect(result).not.toHaveProperty("note");
        }
      }
    }

    for (const [maxCharsPerItem, expected] of [
      [1, { text: "😀", textTruncated: true, nextTextOffset: 3 }],
      [5, { text: "😀bc", textTruncated: false }],
    ] as const) {
      const midPair = yield* service.readThread(makeScope(), {
        threadId: parentThreadId,
        view: "activity",
        itemId,
        textOffset: 2,
        maxCharsPerItem,
      });
      expect(midPair.items[0]).toMatchObject(expected);
      if (!expected.textTruncated) {
        expect(midPair.items[0]?.nextTextOffset).toBeUndefined();
      }
    }

    const first = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
    });
    expect(first.recentRuns.map((run) => run.ordinal)).toEqual([6]);
    expect("executedModel" in first.recentRuns[0]!).toBe(false);
    expect("pullRequests" in first.thread).toBe(false);
    expect("pullRequestCount" in first.thread).toBe(false);
    expect("openPullRequestCount" in first.thread).toBe(false);
    expect("lastTitleRegeneration" in first.thread).toBe(false);
    expect("pinned" in first.thread).toBe(false);
    expect("blockedOnThreadWait" in first.thread).toBe(false);
    expect("pendingBackgroundTasks" in first.thread).toBe(false);
    expect("earlierPosition" in first).toBe(false);
    expect("nextTextOffset" in first.items[0]!).toBe(false);

    const paged = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      beforePosition: 1,
    });
    expect(paged.recentRuns).toEqual([]);

    const explicit = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      runLimit: 4,
    });
    expect(explicit.recentRuns.map((run) => run.ordinal)).toEqual([6, 5, 4, 3]);

    const webhookTool = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: webhookToolItemId,
      maxCharsPerItem: 2_000,
    });
    const webhookToolText = webhookTool.items[0]?.text ?? "";
    expect(webhookToolText).toContain("/v1/hooks/0123456789abcdef/task-1/[withheld]");
    expect(webhookToolText).toContain("/api/hooks/task-1/[withheld]");
    expect(webhookToolText).toContain("task-2\\\\/[withheld]");
    expect(webhookToolText).toContain("/api/hooks/task-3/[withheld]?test=1");
    expect(webhookToolText).not.toContain(webhookToken);
    expect(webhookToolText).not.toContain('"s3"');
    expect(webhookToolText).not.toContain('\n  "');
    expect(webhookTool.recentRuns).toEqual([]);
    expect(webhookTool.earlierPosition).toBeUndefined();
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("taskStatus returns task.providerInstanceId rather than the driver kind", async () => {
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    providerTurns: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [
      {
        id: taskId,
        threadId: parentThreadId,
        runId: activeRunId,
        parentNodeId: NodeId.make("node-parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: codexDriver,
        providerInstanceId: customCodexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Inspect the custom instance.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: {
      ...baseThread({
        threadId: childThreadId,
        title: "Child",
        instanceId: customCodexInstanceId,
        model: "gpt-5.4",
      }),
      lineage: {
        parentThreadId,
        relationshipToParent: "subagent",
        rootThreadId: parentThreadId,
      },
      createdBy: "agent",
    },
    runs: [
      makeRun({
        id: childRunId,
        ordinal: 1,
        status: "running",
        instanceId: customCodexInstanceId,
      }),
    ],
    providerTurns: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [
      {
        type: "subagent_spawn",
        sourceThreadId: parentThreadId,
        targetThreadId: childThreadId,
        targetRunId: childRunId,
      },
    ],
    subagents: [],
    providerThreads: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () => Effect.succeed({ items: [], totalItems: 0, hasMore: false }),
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === childThreadId) return Effect.succeed(childProjection);
            return Effect.die(`unexpected thread ${threadId}`);
          },
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.taskStatus(makeScope(), taskId);
    expect(result.providerInstanceId).toBe(customCodexInstanceId);
    expect(result.providerInstanceId).not.toBe(ProviderInstanceId.make(String(codexDriver)));
    expect(result.status).toBe("running");
    expect(result.taskId).toBe(taskId);
    expect(result.childThreadId).toBe(childThreadId);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread and sendToThread reach threads in other projects", async () => {
  let parentShell: OrchestrationV2ThreadShell | null = null;
  let parentRuns: ReadonlyArray<unknown> = [
    makeRun({ id: RunId.make("run-parent-live"), ordinal: 1, status: "running" }),
  ];
  const foreignProjectId = ProjectId.make("project-mcp-orchestrator-foreign");
  const foreignThreadId = ThreadId.make("thread-mcp-orchestrator-foreign");
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    get runs() {
      return parentRuns;
    },
    providerTurns: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const foreignProjection = (threadId: ThreadId) =>
    ({
      thread: {
        ...baseThread({
          threadId,
          title: "Foreign",
          instanceId: parentInstanceId,
          model: "gpt-5.4",
        }),
        projectId: foreignProjectId,
      },
      runs: [],
      providerTurns: [],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "inherited",
          sourceThreadId: threadId,
          sourceItemId: "item-1",
          item: {
            id: "item-1",
            type: "assistant_message",
            messageId: "assistant-1",
            status: "completed",
            title: null,
            text: "Foreign thread said hello",
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === foreignThreadId) return Effect.succeed(foreignProjection(threadId));
            return Effect.die(`unexpected thread ${threadId}`);
          },
          getThreadShell: (threadId) =>
            Effect.succeed(
              threadId === foreignThreadId
                ? (foreignProjection(threadId).thread as unknown as OrchestrationV2ThreadShell)
                : threadId === parentThreadId
                  ? parentShell
                  : null,
            ),
          getTimelinePage: (threadId) =>
            Effect.succeed({
              items: foreignProjection(threadId).visibleTurnItems,
              totalItems: 1,
              hasMore: false,
            }),
          getProjectThreadRecords: (input) =>
            input.threadId === foreignThreadId && input.projectId === foreignProjectId
              ? Effect.succeed(foreignProjection(input.threadId))
              : Effect.fail(
                  new ThreadManagementService.ThreadManagementThreadNotFoundError({
                    projectId: input.projectId,
                    threadId: input.threadId,
                  }),
                ),
          sendToThread: () =>
            Effect.succeed({
              dispatch: { replayed: false, storedEvents: [] },
              run: { id: "run-foreign", status: "queued" },
              delivery: "started",
            } as unknown as ThreadManagementService.ThreadManagementSendResult),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () =>
            Effect.succeed({
              tasks: [
                {
                  id: "task-foreign",
                  projectId: foreignProjectId,
                  runtimeMode: "approval-required",
                  interactionMode: "default",
                } as never,
              ],
            }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const foreign = yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    expect(foreign.thread.threadId).toBe(foreignThreadId);
    expect(foreign.thread.projectId).toBe(foreignProjectId);
    expect(foreign.items.map((item) => item.text)).toEqual(["Foreign thread said hello"]);

    const sent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "hi",
    });
    expect(sent.threadId).toBe(foreignThreadId);

    parentRuns = [];
    yield* service.readThread(makeScope(), { threadId: foreignThreadId });
    const stale = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "hi again" })
      .pipe(Effect.flip);
    expect(stale.code).toBe("parent_not_active");
    const staleInterrupt = yield* service
      .interruptThread(makeScope(), { threadId: foreignThreadId })
      .pipe(Effect.flip);
    expect(staleInterrupt.code).toBe("parent_not_active");

    const staleSchedule = yield* service
      .scheduleTask(makeScope(), {
        projectId: foreignProjectId,
        prompt: "check in later",
        schedule: { type: "interval", everyMs: 3_600_000 },
      })
      .pipe(Effect.flip);
    expect(staleSchedule.code).toBe("parent_not_active");
    const staleUpdate = yield* service
      .updateScheduledTask(makeScope(), {
        scheduledTaskId: ScheduledTaskId.make("task-foreign"),
        enabled: false,
      })
      .pipe(Effect.flip);
    expect(staleUpdate.code).toBe("parent_not_active");
    const staleDelete = yield* service
      .deleteScheduledTask(makeScope(), { scheduledTaskId: ScheduledTaskId.make("task-foreign") })
      .pipe(Effect.flip);
    expect(staleDelete.code).toBe("parent_not_active");

    const backgroundTasks = [
      {
        taskId: "background-subagent",
        kind: "subagent" as const,
        providerInstanceId: parentInstanceId,
      },
    ];
    parentShell = {
      ...liveThreadShell(parentThreadId, { activeRunId: null }),
      pendingBackgroundTasks: backgroundTasks,
    };
    const backgroundSent = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "background",
    });
    expect(backgroundSent.threadId).toBe(foreignThreadId);
    const delegate = yield* service
      .delegateTask(makeScope(), { task: "requires a run" })
      .pipe(Effect.flip);
    expect(delegate.code).toBe("parent_not_active");
    const create = yield* service
      .createThreads(makeScope(), { threads: [{ prompt: "requires a run" }] })
      .pipe(Effect.flip);
    expect(create.code).toBe("parent_not_active");
    const secret = yield* service
      .requestSecret(makeScope(), { label: "Secret", reason: "requires a run" })
      .pipe(Effect.flip);
    expect(secret.code).toBe("parent_not_active");

    parentShell = { ...parentShell, providerInstanceId: customCodexInstanceId };
    const switchedScope = {
      ...makeScope(),
      thread: { ...makeScope().thread!, providerInstanceId: customCodexInstanceId },
    };
    const switched = yield* service
      .sendToThread(switchedScope, { threadId: foreignThreadId, message: "wrong owner" })
      .pipe(Effect.flip);
    expect(switched.code).toBe("parent_not_active");
    const mismatched = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "stale provider" })
      .pipe(Effect.flip);
    expect(mismatched.code).toBe("parent_not_active");

    parentShell = liveThreadShell(parentThreadId);
    const restarted = yield* service.sendToThread(makeScope(), {
      threadId: foreignThreadId,
      message: "new run",
    });
    expect(restarted.threadId).toBe(foreignThreadId);

    parentShell = {
      ...parentShell,
      activeRunId: null,
      pendingBackgroundTasks: backgroundTasks,
      archivedAt: now,
    };
    const archived = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "archived" })
      .pipe(Effect.flip);
    expect(archived.code).toBe("parent_not_active");

    parentShell = { ...parentShell, archivedAt: null, pendingBackgroundTasks: [] };
    const stopped = yield* service
      .sendToThread(makeScope(), { threadId: foreignThreadId, message: "after stop" })
      .pipe(Effect.flip);
    expect(stopped.code).toBe("parent_not_active");
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("requestSecret closes its card when the call is aborted while the card is being recorded", async () => {
  const statuses: Array<string> = [];
  const projection = () =>
    ({
      thread: baseThread({
        threadId: parentThreadId,
        title: "Parent",
        instanceId: parentInstanceId,
        model: "gpt-5.4",
      }),
      runs: [
        { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId },
      ],
      visibleTurnItems: [],
      turnItems: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;

  await Effect.gen(function* () {
    const recorded = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.sync(projection),
            getThreadShell: () =>
              Effect.sync(() => projection().thread as unknown as OrchestrationV2ThreadShell),
            // The pending card is stored before the dispatch returns to the caller.
            dispatch: (command) =>
              Effect.gen(function* () {
                if (command.type !== "secret_request.record") return {} as never;
                statuses.push(command.secretStatus);
                if (command.secretStatus === "pending") {
                  yield* Deferred.succeed(recorded, undefined);
                  yield* Deferred.await(release);
                }
                return {} as never;
              }),
          } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([]),
          } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
          NodeCrypto.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const request = yield* service
        .requestSecret(makeScope(), {
          label: "Staging password",
          reason: "Signs in the QA account.",
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(recorded);
      const abort = yield* Fiber.interrupt(request).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(abort);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.runPromise);

  expect(statuses).toEqual(["pending", "cancelled"]);
});

it("requestSecret reads only its own run's records while it waits", async () => {
  const dispatched: Array<{
    readonly type: string;
    readonly turnItemId?: string;
    readonly secretStatus?: string;
  }> = [];
  const filters: Array<unknown> = [];
  const projection = () => {
    const card = dispatched.find((command) => command.type === "secret_request.record");
    return {
      thread: baseThread({
        threadId: parentThreadId,
        title: "Parent",
        instanceId: parentInstanceId,
        model: "gpt-5.4",
      }),
      runs: [
        {
          ...makeRun({ id: RunId.make("run-old-finished"), ordinal: 0, status: "completed" }),
          rootNodeId: taskId,
        },
        { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId },
      ],
      visibleTurnItems: [],
      turnItems:
        card === undefined
          ? []
          : [{ type: "secret_request", id: card.turnItemId, secretStatus: "saved" }],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    } as unknown as OrchestrationV2ThreadProjection;
  };
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (_threadId, _fields, filter) => {
            filters.push(filter);
            return Effect.sync(projection);
          },
          getThreadShell: () =>
            Effect.sync(() => projection().thread as unknown as OrchestrationV2ThreadShell),
          dispatch: (command) => Effect.sync(() => void dispatched.push(command) as never),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({
          savedRef: () => Effect.succeedSome(SecretRef.make("/secrets/ref")),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.requestSecret(makeScope(), {
      label: "Staging password",
      reason: "Signs in the QA account.",
    });
    expect(result).toEqual({ status: "saved", secretRef: SecretRef.make("/secrets/ref") });
    expect(filters.at(-1)).toMatchObject({
      runIds: [activeRunId],
      turnItemTypes: ["secret_request"],
      messageRoles: [],
    });
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("requestSecret delivers a fields card as one file per field", async () => {
  const dispatched: Array<{
    readonly type: string;
    readonly turnItemId?: string;
    readonly secretStatus?: string;
  }> = [];
  const files = {
    email: "/home/user/.cox/userdata/secrets/files/0123456789abcdef0123456789abcdef",
    password: "/home/user/.cox/userdata/secrets/files/fedcba9876543210fedcba9876543210",
  };
  const projection = () => {
    const card = dispatched.find((command) => command.type === "secret_request.record");
    return {
      thread: baseThread({
        threadId: parentThreadId,
        title: "Parent",
        instanceId: parentInstanceId,
        model: "gpt-5.4",
      }),
      runs: [
        { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId },
      ],
      visibleTurnItems: [],
      turnItems:
        card === undefined
          ? []
          : [{ type: "secret_request", id: card.turnItemId, secretStatus: "saved" }],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    } as unknown as OrchestrationV2ThreadProjection;
  };
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.sync(projection),
          getThreadShell: () =>
            Effect.sync(() => projection().thread as unknown as OrchestrationV2ThreadShell),
          dispatch: (command) => Effect.sync(() => void dispatched.push(command) as never),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({
          saveToFile: () => Effect.succeed({ files }),
        }),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        NodeCrypto.layer,
      ),
    ),
  );
  const fields = [
    { name: "email", label: "Email", secret: false },
    { name: "password", label: "Password" },
  ];

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    {
      const refused = yield* service
        .requestSecret(makeScope(), {
          label: "Staging login",
          reason: "Signs in the QA account.",
          fields,
          delivery: "secretRef",
        })
        .pipe(Effect.flip);
      expect(refused.code).toBe("invalid_request");
    }
    expect(dispatched).toEqual([]);

    const result = yield* service.requestSecret(makeScope(), {
      label: "Staging login",
      reason: "Signs in the QA account.",
      fields,
    });
    expect(result).toEqual({ status: "saved", files });
    expect(dispatched[0]).toMatchObject({
      type: "secret_request.record",
      secretStatus: "pending",
      delivery: "file",
      fields,
    });
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("provider-run subagents are read-only to sends; delegate_task children are not", async () => {
  const otherParentId = ThreadId.make("thread-mcp-other-parent");
  const ownNativeId = ThreadId.make("thread-mcp-own-native");
  const otherNativeId = ThreadId.make("thread-mcp-other-native");
  const delegatedChildId = ThreadId.make("thread-mcp-delegated-child");
  const thread = (threadId: ThreadId, parent?: ThreadId, creationSource = "web") => ({
    ...baseThread({ threadId, title: threadId, instanceId: parentInstanceId, model: "gpt-5.4" }),
    creationSource,
    lineage: {
      parentThreadId: parent ?? null,
      relationshipToParent: parent === undefined ? null : "subagent",
      rootThreadId: parent ?? threadId,
    },
  });
  const threads = new Map(
    [
      thread(parentThreadId),
      thread(otherParentId),
      thread(ownNativeId, parentThreadId, "provider"),
      thread(otherNativeId, otherParentId, "provider"),
      thread(delegatedChildId, parentThreadId, "mcp"),
    ].map((entry) => [entry.id, entry]),
  );
  const projection = (threadId: ThreadId) =>
    ({
      thread: threads.get(threadId),
      runs: [
        makeRun({
          id: activeRunId,
          ordinal: 1,
          status: threadId === parentThreadId ? "running" : "completed",
        }),
      ],
      visibleTurnItems: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;
  const shell = (threadId: ThreadId) =>
    ({
      ...liveThreadShell(threadId, { activeRunId: null }),
      ...threads.get(threadId),
      status: "completed",
    }) as unknown as OrchestrationV2ThreadShell;
  const sends: Array<ThreadId> = [];

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: (threadId) => Effect.succeed(projection(threadId)),
          getProjectThreadRecords: (input) => Effect.succeed(projection(input.threadId)),
          getThreadShell: (threadId) => Effect.succeed(shell(threadId)),
          getTimelinePage: () =>
            Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
          listActiveThreadPage: () =>
            Effect.succeed({
              threads: [...threads.values()].map((entry) => ({ id: entry.id })),
              total: threads.size,
            }),
          listProjectThreads: () => Effect.succeed([...threads.keys()].map(shell)),
          getShellSnapshot: () =>
            Effect.succeed({ threads: [...threads.keys()].map(shell) } as never),
          sendToThread: (input) => {
            sends.push(input.threadId);
            return Effect.succeed({
              dispatch: { replayed: false, storedEvents: [] },
              run: { id: "run-follow-up", status: "queued" },
              delivery: "started",
            } as unknown as ThreadManagementService.ThreadManagementSendResult);
          },
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const listed = yield* service.listThreads(makeScope(), {});
    expect(listed.threads.map((item) => [item.threadId, item.readOnly])).toEqual([
      [parentThreadId, undefined],
      [otherParentId, undefined],
      [ownNativeId, true],
      [otherNativeId, true],
      [delegatedChildId, undefined],
    ]);
    expect(
      (yield* service.readThread(makeScope(), { threadId: otherNativeId })).thread.readOnly,
    ).toBe(true);
    expect(
      (yield* service.readThread(makeScope(), { threadId: delegatedChildId })).thread.readOnly,
    ).toBeUndefined();

    const own = yield* service
      .sendToThread(makeScope(), { threadId: ownNativeId, message: "also check X" })
      .pipe(Effect.flip);
    expect(own.code).toBe("thread_not_sendable");
    expect(own.message).toContain("your own subagent");
    const other = yield* service
      .sendToThread(makeScope(), { threadId: otherNativeId, message: "also check X" })
      .pipe(Effect.flip);
    expect(other.code).toBe("thread_not_sendable");
    expect(other.message).toContain(`message its parent thread ${otherParentId}`);

    yield* service.sendToThread(makeScope(), { threadId: delegatedChildId, message: "follow-up" });
    expect(sends).toEqual([delegatedChildId]);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});
