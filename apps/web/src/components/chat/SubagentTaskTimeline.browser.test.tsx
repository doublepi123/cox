import { RegistryProvider } from "@effect/atom-react";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import type { ReactElement } from "react";

import "~/index.css";

import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import type { TimelineEntry } from "../../session-logic";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { V2EventTimelineRow } from "./TimelineV2EventRow";
import { TimelineRowCtx, type TimelineRow, type TurnItemSource } from "./timelineRowContext";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("parent");
const runId = RunId.make("run");
const providerTurnId = ProviderTurnId.make("batch");
const at = (second: number) =>
  DateTime.makeUnsafe(`2026-11-01T10:${String(second).padStart(2, "0")}:00.000Z`);

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;
type SubagentEventRow = Extract<TimelineRow, { kind: "event" }>;
type TurnItemDetailRequest = Parameters<TurnItemSource["detail"]>[0];

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference(preference) };
}

function turnItemSource(item: SubagentTurnItem, requests: TurnItemDetailRequest[]): TurnItemSource {
  return {
    detail: (input) => {
      requests.push(input);
      return Atom.make(AsyncResult.success({ item }));
    },
    commandOutput: () => Atom.make(AsyncResult.initial(false)),
  };
}

function workpool(objective: string) {
  return `Complete assignment thoroughly:\n<workpool pool="audit">\nFollow the pool instructions.\n## Item 1\n\n${objective}\n</workpool>`;
}

function subagent(id: string, overrides: Partial<SubagentTurnItem> = {}): SubagentTurnItem {
  const status = overrides.status ?? "running";
  const terminal = ["completed", "failed", "cancelled", "interrupted"].includes(status);
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status,
    title: "scout",
    startedAt: at(0),
    completedAt: terminal ? at(1) : null,
    updatedAt: at(1),
    type: "subagent",
    subagentId: NodeId.make(id),
    origin: "app_owned",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    childThreadId: ThreadId.make(`${id}-child`),
    prompt: workpool(`Task ${id}`),
    result: status === "completed" ? `Result ${id}` : null,
    ...overrides,
  };
}

function projected(item: SubagentTurnItem) {
  return {
    position: item.ordinal,
    visibility: "local" as const,
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
}

function entry(item: SubagentTurnItem): Extract<TimelineEntry, { kind: "event" }> {
  return {
    id: item.id,
    kind: "event",
    createdAt: DateTime.formatIso(item.updatedAt),
    projectedItem: projected(item),
  };
}

function record(
  item: SubagentTurnItem,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return {
    id: item.subagentId,
    threadId,
    runId,
    parentNodeId: NodeId.make("parent-node"),
    origin: item.origin,
    createdBy: "agent",
    driver: item.driver,
    providerInstanceId: item.providerInstanceId,
    providerThreadId: null,
    childThreadId: item.childThreadId,
    nativeTaskRef: null,
    prompt: item.prompt,
    title: item.title,
    model: "test-model",
    status: item.status,
    progress: item.progress,
    result: item.result,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    updatedAt: item.updatedAt,
    ...overrides,
  };
}

function batchRows(
  items: ReadonlyArray<SubagentTurnItem>,
  options: {
    readonly expandedEntries?: ReadonlySet<string>;
    readonly expandedGroupIds?: ReadonlySet<string>;
    readonly showCompleted?: boolean;
    readonly requests?: ReadonlyMap<ThreadId, "approval" | "user_input">;
  } = {},
): SubagentEventRow[] {
  const rows = deriveMessagesTimelineRows({
    timelineEntries: items.map(entry),
    latestRun: null,
    expandedRunIds: new Set([runId]),
    expandedWorkGroupIds:
      options.expandedGroupIds ??
      (options.showCompleted ? new Set([`agents:${runId}`]) : new Set()),
    expandedSubagentIds: options.expandedEntries ?? new Set<string>(),
    subagentRequests: options.requests ?? new Map<ThreadId, "approval" | "user_input">(),
    isWorking: false,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
  });
  return rows.filter((row): row is SubagentEventRow => row.kind === "event");
}

function batchRow(
  items: ReadonlyArray<SubagentTurnItem>,
  options: Parameters<typeof batchRows>[1] = {},
): SubagentEventRow {
  const row = batchRows(items, options)[0];
  if (!row) throw new Error("Expected a subagent event row");
  return row;
}

function context(
  expandedEntries: Set<string>,
  onOpenThread: (id: ThreadId) => void,
  onToggleWorkGroup: (groupId: string, anchorKey: string) => void,
  requests?: ReadonlyMap<ThreadId, "approval" | "user_input">,
  turnItemSource?: TurnItemSource,
) {
  return {
    activeThreadEnvironmentId: environmentId,
    threadRef: { environmentId, threadId },
    timestampFormat: "24-hour",
    runs: [],
    onOpenThread,
    onToggleWorkGroup,
    onToggleWorkEntry: () => {},
    subagentRequests: requests,
    turnItemSource,
    workGroupViewState: { scrollPositions: new Map(), expandedEntries },
  } as never;
}

function view(row: SubagentEventRow, value: ReturnType<typeof context>): ReactElement {
  return (
    <TimelineRowCtx value={value}>
      <V2EventTimelineRow row={row} />
    </TimelineRowCtx>
  );
}

function mockRecords(records: ReadonlyArray<OrchestrationV2Subagent>) {
  return vi
    .spyOn(environmentThreadDetails, "threadAtom")
    .mockReturnValue(Atom.make({ projection: { subagents: records } }) as never);
}

it("shows a stable task title, secondary role and latest activity before expanding in place", async () => {
  using _language = languageScope();
  const detailRequests: TurnItemDetailRequest[] = [];
  const objective = "Inspect event delivery\nCheck retry handling.";
  const item = subagent("inspect", {
    prompt: workpool(objective),
    progress: "Reading source files",
  });
  const agent = record(item, {
    execution: {
      recentActivity: [{ summary: "read · Inspect producer", at: "2026-11-01T10:05:00.000Z" }],
      usage: { toolUses: 4, totalTokens: 1234, costUsd: 0.25 },
    },
  });
  using _records = mockRecords([agent]);
  const onOpenThread = vi.fn<(id: ThreadId) => void>();
  await using screen = await render(
    view(
      batchRow([item]),
      context(new Set(), onOpenThread, vi.fn(), undefined, turnItemSource(item, detailRequests)),
    ),
  );
  const toggle = screen.getByRole("button", {
    name: "Details for subagent Inspect event delivery",
  });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("scout", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("read · Inspect producer", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("10:05", { exact: true })).toBeVisible();
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("heading", { name: "Objective" })).toBeVisible();
  await expect.element(screen.getByText("Full prompt", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(objective, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("read · Inspect producer", { exact: true }).nth(1))
    .toBeVisible();
  await expect.element(screen.getByText("Tool calls: 4", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Total tokens: 1,234", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain("Cost: USD 0.25");
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).not.toBeVisible();
  await screen.getByText("Full prompt", { exact: true }).click();
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).toBeVisible();
  expect(detailRequests).toHaveLength(0);
  await screen.getByRole("button", { name: "Open full record for Inspect event delivery" }).click();
  expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("inspect-child"));
});

it("shows the OMP instance's catalog name instead of the subagent routing ID", async () => {
  using _language = languageScope();
  const model = "cox/deepseek-v4.1-flash~82538bff7a";
  const item = subagent("worker", {
    origin: "provider_native",
    driver: ProviderDriverKind.make("omp"),
    providerInstanceId: ProviderInstanceId.make("omp-work"),
    childThreadId: null,
  });
  const provider: ServerProvider = {
    instanceId: item.providerInstanceId,
    driver: item.driver,
    displayName: "Work OMP",
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated" },
    checkedAt: DateTime.formatIso(at(0)),
    models: [{ slug: model, name: "Review Flash", isCustom: true, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
  using _records = mockRecords([record(item, { model })]);
  await using screen = await render(
    <RegistryProvider initialValues={[[providersIgnoringCheckedAtAtom(environmentId), [provider]]]}>
      {view(batchRow([item]), context(new Set(), vi.fn(), vi.fn()))}
    </RegistryProvider>,
  );
  await screen.getByRole("button", { name: "Details for subagent Task worker" }).click();
  await expect.element(screen.getByText("Review Flash", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain(model);
});

it("loads the complete historical prompt and result only after expansion", async () => {
  using _language = languageScope();
  const detailRequests: TurnItemDetailRequest[] = [];
  const item = subagent("history", {
    status: "completed",
    prompt: "Check event delivery",
    promptOmitted: true,
    result: "Preview…",
    resultOmitted: true,
  });
  const objective = "Check the event delivery contract\nVerify retries.";
  const fullItem = subagent("history", {
    status: "completed",
    prompt: workpool(objective),
    result: "Full result\nAll producers verified.",
  });
  using _records = mockRecords([
    record(item, {
      execution: { recentActivity: [{ summary: "read · src/auth.go" }] },
    }),
  ]);
  await using screen = await render(
    view(
      batchRow([item]),
      context(new Set(), vi.fn(), vi.fn(), undefined, turnItemSource(fullItem, detailRequests)),
    ),
  );
  expect(detailRequests).toHaveLength(0);
  await screen.getByRole("button", { name: "Details for subagent Check event delivery" }).click();
  await expect.element(screen.getByText(objective, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("Full result\nAll producers verified.", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("Read src/auth.go", { exact: true })).toBeVisible();
  expect(screen.getByText("Reading src/auth.go", { exact: true }).query()).toBeNull();
  expect(detailRequests).toContainEqual({
    threadId,
    itemId: item.id,
    revision: DateTime.formatIso(item.updatedAt),
  });
});

it("prioritizes live intent and current tools over latest-first OMP activity", async () => {
  using _language = languageScope();
  const intent = subagent("intent");
  const tool = subagent("tool");
  const latest = subagent("latest");
  const completed = subagent("completed", {
    status: "completed",
    progress: "stale completed progress",
    result: null,
  });
  const currentWithFailure = subagent("current-with-failure");
  const records = [
    record(intent, {
      execution: {
        streaming: "thinking",
        currentTool: "current tool behind intent",
        recentActivity: [{ summary: "activity behind intent" }],
      },
    }),
    record(tool, {
      execution: {
        currentTool: "current tool summary",
        recentActivity: [{ summary: "activity behind current tool" }],
      },
    }),
    record(latest, {
      execution: {
        recentActivity: [{ summary: "newest activity" }, { summary: "oldest activity" }],
      },
    }),
    record(completed, {
      execution: {
        currentTool: "stale completed tool",
        recentActivity: [{ summary: "stale completed activity" }],
      },
    }),
    record(currentWithFailure, {
      execution: {
        currentTool: "write · src/new.go",
        recentActivity: [
          { summary: "write · src/new.go", at: "2026-11-01T10:09:00.000Z", isError: true },
        ],
      },
    }),
  ];
  using _records = mockRecords(records);
  await using screen = await render(
    view(
      batchRow([intent, tool, latest, completed, currentWithFailure]),
      context(new Set(), vi.fn(), vi.fn()),
    ),
  );
  await expect.element(screen.getByText("Thinking", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("current tool summary", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("newest activity", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Completed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Writing src/new.go", { exact: true })).toBeVisible();
  const currentRow = screen.getByRole("button", {
    name: "Details for subagent Task current-with-failure",
  });
  expect(currentRow.element().querySelector("[data-subagent-activity]")?.className).not.toContain(
    "text-destructive",
  );
  expect(screen.getByText("10:09", { exact: true }).query()).toBeNull();
  expect(screen.container.textContent).not.toContain("write · src/new.go");
  expect(screen.container.textContent).not.toContain("activity behind intent");
  expect(screen.container.textContent).not.toContain("activity behind current tool");
  expect(screen.container.textContent).not.toContain("oldest activity");
  expect(screen.container.textContent).not.toContain("stale completed");
});

it("keeps three Workpool operations distinct with tool objects in a narrow compact batch", async () => {
  using _language = languageScope();
  const firstPrompt = workpool(
    "# Target\n- src/auth.go\n# Change\n1. Modify authorization validation logic.",
  );
  const secondPrompt = workpool(
    "# Target\n- src/auth_test.go\n# Change\n1. Add authorization regression tests.",
  );
  const thirdPrompt = workpool(
    "# Target\n- src/session/authz.go\n# Change\n1. Modify authorization validation logic.",
  );
  const items = [
    subagent("auth", { prompt: firstPrompt }),
    subagent("auth-test", { prompt: secondPrompt }),
    subagent("session-auth", { prompt: thirdPrompt }),
  ];
  using _records = mockRecords([
    record(items[0]!, {
      execution: { streaming: "call", currentTool: "edit · src/auth.go" },
    }),
    record(items[1]!, {
      execution: { streaming: "call", currentTool: "write · src/auth_test.go" },
    }),
    record(items[2]!, {
      execution: { streaming: "call", currentTool: "bash · go test ./src/auth" },
    }),
  ]);
  setLanguagePreference("zh");
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(view(batchRow(items), context(new Set(), vi.fn(), vi.fn())), {
    container,
  });
  const sharedTitle = "Modify authorization validation logic. · auth.go";
  await expect.element(screen.getByText(sharedTitle, { exact: true }).first()).toBeVisible();
  await expect
    .element(screen.getByText("Add authorization regression tests.", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Modify authorization validation logic. · authz.go", { exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("正在编辑 src/auth.go", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText("正在写入 src/auth_test.go", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText("正在运行 go test ./src/auth", { exact: true }))
    .toBeVisible();
  expect(screen.getByText("# Target", { exact: true }).query()).toBeNull();
  expect(screen.container.textContent).not.toContain("正在准备调用工具");
  await screen.getByRole("button", { name: "紧凑视图" }).click();
  await expect.element(screen.getByText(sharedTitle, { exact: true }).first()).toBeVisible();
  expect(container.querySelectorAll('[data-v2-item-type="subagent"]')).toHaveLength(3);
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
});

it("uses the original projection ordinal for an untitled fallback", async () => {
  using _language = languageScope();
  const named = subagent("named", { title: "Named task" });
  const unnamed = subagent("unnamed", { title: "scout", prompt: "" });
  using _records = mockRecords([record(named), record(unnamed)]);
  await using screen = await render(
    view(batchRow([unnamed]), context(new Set(), vi.fn(), vi.fn())),
  );
  await expect
    .element(screen.getByRole("button", { name: "Details for subagent scout #2" }))
    .toBeVisible();
});

it("shows the OMP workers without an extra workpool agent in the batch", async () => {
  using _language = languageScope();
  const driver = ProviderDriverKind.make("omp");
  const items = ["audit-1", "workpool:audit", "audit-2"].map((id) =>
    subagent(id, {
      driver,
      origin: "provider_native",
      childThreadId: null,
      nativeItemRef: { driver, nativeId: `session/${id}`, strength: "strong" },
    }),
  );
  using _records = mockRecords(items.map((item) => record(item)));
  await using screen = await render(view(batchRow(items), context(new Set(), vi.fn(), vi.fn())));
  await expect.element(screen.getByText("2 remaining")).toBeVisible();
  expect(screen.container.querySelectorAll('[data-v2-item-type="subagent"]')).toHaveLength(2);
});

it("folds adjacent provider-turn batches independently within the same run", () => {
  const first = Array.from({ length: 6 }, (_, index) =>
    subagent(`first-${index}`, { status: "completed" }),
  );
  const second = Array.from({ length: 6 }, (_, index) =>
    subagent(`second-${index}`, {
      status: "completed",
      providerTurnId: ProviderTurnId.make("second-batch"),
    }),
  );
  const rows = batchRows([...first, ...second]);
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.subagents?.length)).toEqual([5, 5]);
  expect(rows.map((row) => row.agentBatch)).toEqual([
    { total: 6, completed: 6, remaining: 0 },
    { total: 6, completed: 6, remaining: 0 },
  ]);
  expect(rows.map((row) => row.agentDisclosure?.count)).toEqual([1, 1]);
  expect(rows[0]?.agentDisclosure?.groupId).toBe(`agents:${runId}`);
  expect(rows[0]?.agentDisclosure?.groupId).toBe(batchRow(first).agentDisclosure?.groupId);
  expect(rows[0]?.agentDisclosure?.groupId).not.toBe(rows[1]?.agentDisclosure?.groupId);
  const firstGroupId = rows[0]?.agentDisclosure?.groupId;
  if (!firstGroupId) throw new Error("Expected the first batch disclosure");
  const expanded = batchRows([...first, ...second], {
    expandedGroupIds: new Set([firstGroupId]),
  });
  expect(expanded.map((row) => row.subagents?.length)).toEqual([6, 5]);
});

it("collapses only successful tasks in larger batches and keeps failures and approvals visible", async () => {
  using _language = languageScope();
  const items = [
    ...Array.from({ length: 6 }, (_, index) => subagent(`task-${index}`, { status: "completed" })),
    subagent("task-6", { status: "failed", result: "Queue contract failed" }),
    subagent("task-7", { status: "running" }),
  ];
  const requests = new Map<ThreadId, "approval" | "user_input">([
    [ThreadId.make("task-2-child"), "approval"],
  ]);
  const row = batchRow(items, { requests });
  expect(row.subagents).toHaveLength(5);
  expect(row.agentBatch).toEqual({ total: 8, completed: 6, remaining: 1 });
  expect(row.agentDisclosure).toMatchObject({ count: 3, expanded: false });
  using _records = mockRecords(items.map((item) => record(item)));
  const onToggleWorkGroup = vi.fn<(groupId: string, anchorKey: string) => void>();
  await using screen = await render(
    view(row, context(new Set(), vi.fn(), onToggleWorkGroup, requests)),
  );
  await expect.element(screen.getByText("6/8 completed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("1 remaining", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Queue contract failed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Needs approval", { exact: true })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Details for subagent Task task-3" }).query(),
  ).toBeNull();
  expect(
    screen.container.querySelector("[data-subagent-activity]")?.parentElement?.className,
  ).toContain("flex-col");
  await screen.getByRole("button", { name: "Compact view" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Comfortable view" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(
    screen.container.querySelector("[data-subagent-activity]")?.parentElement?.className,
  ).not.toContain("flex-col");
  await screen.getByRole("button", { name: "Show 3 completed" }).click();
  expect(onToggleWorkGroup).toHaveBeenCalledWith(`agents:${runId}`, row.id);
  expect(batchRow(items, { requests, showCompleted: true }).subagents).toHaveLength(8);
  expect(batchRow(items.slice(0, 5)).agentDisclosure).toBeUndefined();
});

it("keeps an expanded task mounted and open when another completion changes batch folding", async () => {
  using _language = languageScope();
  const expandedEntries = new Set<string>();
  const items = Array.from({ length: 5 }, (_, index) =>
    subagent(`task-${index}`, { status: "completed" }),
  );
  using _records = mockRecords(items.map((item) => record(item)));
  const value = context(expandedEntries, vi.fn(), vi.fn());
  await using screen = await render(view(batchRow(items, { expandedEntries }), value));
  const toggle = screen.getByRole("button", { name: "Details for subagent Task task-0" });
  await toggle.click();
  expect(expandedEntries.has(items[0]!.id)).toBe(true);
  const nextItems = [...items, subagent("task-5", { status: "completed" })];
  await screen.rerender(view(batchRow(nextItems, { expandedEntries }), value));
  await expect
    .element(screen.getByRole("button", { name: "Details for subagent Task task-0" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByRole("heading", { name: "Objective" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Details for subagent Task task-5" }).query(),
  ).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Show 1 completed" })).toBeVisible();
});

it("keeps the compact batch and expanded details usable in Chinese on a narrow screen", async () => {
  using _language = languageScope();
  const title = `检查${"很长的任务标题".repeat(8)}`;
  const items = [
    subagent("compact", { status: "completed", prompt: workpool(title) }),
    subagent("waiting", { status: "running" }),
  ];
  using _records = mockRecords(items.map((item) => record(item)));
  setLanguagePreference("zh");
  const container = document.createElement("div");
  container.style.width = "320px";
  await using screen = await render(view(batchRow(items), context(new Set(), vi.fn(), vi.fn())), {
    container,
  });
  await expect.element(screen.getByText("已完成 1/2", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("剩余 1 项", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: `子 Agent 详情：${title}` }).click();
  await expect.element(screen.getByRole("heading", { name: "目标" })).toBeVisible();
  await expect.element(screen.getByText("完整提示词", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: `打开${title}的完整记录` }))
    .toBeVisible();
  await screen.getByText("完整提示词", { exact: true }).click();
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).toBeVisible();
  expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
});
