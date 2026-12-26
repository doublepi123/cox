import { secondTick } from "@t3tools/client-runtime/clock";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  EnvironmentId,
  NodeId,
  ProviderInstanceId,
  ServerProvider,
  ThreadId,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  subagents: [] as ReadonlyArray<OrchestrationV2Subagent>,
  providerSessions: [] as ReadonlyArray<unknown>,
  childShells: [] as ReadonlyArray<unknown>,
  childShellsComplete: false,
}));

vi.mock(import("../../state/entities"), () => ({
  useQuietThreadProjection: (() => ({
    projection: { subagents: state.subagents, providerSessions: state.providerSessions },
  })) as never,
  useDescendantSubagentShells: (() => state.childShells) as never,
  useSubagentChildShellsComplete: (() => state.childShellsComplete) as never,
}));
vi.mock(import("../../state/environments"), () => ({
  useEnvironmentProvidersIgnoringCheckedAt: (() =>
    new Map([[environmentId, [provider, omoProvider, ompProvider]]])) as never,
}));

vi.mock(import("./OmoSubagentConsole"), () => ({
  OmoSubagentConsole: ({ subagentId }) => <div data-testid="subagent-console">{subagentId}</div>,
}));

import { act, fakeTimers, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("parent");
const provider = Schema.decodeSync(ServerProvider)({
  instanceId: "codex-review",
  driver: "codex",
  displayName: "Review instance",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-01T00:00:00.000Z",
  models: [],
});
const omoProvider = Schema.decodeSync(ServerProvider)({
  ...provider,
  instanceId: "omo-native",
  driver: "omo",
  displayName: "Native OMO",
});
const ompProvider = Schema.decodeSync(ServerProvider)({
  ...provider,
  instanceId: "omp-native",
  driver: "omp",
  displayName: "Oh My Pi",
  models: [
    {
      slug: "cox/deepseek-v4.1-flash~82538bff7a",
      name: "DeepSeek V4.1 Flash",
      isCustom: true,
      capabilities: null,
    },
  ],
});

function agent(overrides: Partial<OrchestrationV2Subagent> = {}): OrchestrationV2Subagent {
  return {
    id: NodeId.make("review"),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned",
    createdBy: "user",
    driver: provider.driver,
    providerInstanceId: ProviderInstanceId.make("codex-review"),
    providerThreadId: null,
    childThreadId: ThreadId.make("child"),
    nativeTaskRef: null,
    prompt: "Review the changes",
    title: "Review task",
    model: "raw-model-name",
    status: "running",
    result: null,
    startedAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
    ...overrides,
  };
}

function nativeAgent(overrides: Partial<OrchestrationV2Subagent> = {}): OrchestrationV2Subagent {
  return agent({
    id: NodeId.make("atlas"),
    driver: omoProvider.driver,
    providerInstanceId: omoProvider.instanceId,
    origin: "provider_native",
    childThreadId: null,
    title: "atlas",
    prompt: "Plan the UI implementation\nKeep existing behavior.",
    ...overrides,
  });
}

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return {
    [Symbol.dispose]() {
      state.subagents = [];
      state.providerSessions = [];
      state.childShells = [];
      state.childShellsComplete = false;
      setLanguagePreference(preference);
    },
  };
}

it("shows live instances and their provider/model, with links only for app-owned child threads", async () => {
  using _language = languageScope();
  state.subagents = [
    agent(),
    agent({
      id: NodeId.make("native"),
      origin: "provider_native",
      title: "Native task",
      childThreadId: null,
      status: "waiting",
      progress: "Reading source files",
    }),
    agent({
      id: NodeId.make("queued"),
      title: "Queued task",
      status: "pending",
      childThreadId: null,
      startedAt: null,
    }),
    agent({ id: NodeId.make("finished"), title: "Finished task", status: "completed" }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByRole("heading", { name: "Active subagents" })).toBeVisible();
  await expect.element(screen.getByLabelText("3 active subagents")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open subagent Review task" }))
    .toHaveAttribute("href", "/environment/child");
  await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Waiting", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Queued", { exact: true })).toBeVisible();
  expect(screen.container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.container.textContent).toContain("Review instance · raw-model-name");
  expect(screen.container.textContent).not.toContain("Finished task");

  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByRole("heading", { name: "活跃子 Agent" })).toBeVisible();
  await expect
    .element(
      screen
        .getByLabelText("子 Agent 详情：Native task")
        .getByText("Reading source files", { exact: true }),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "打开子 Agent：Review task" }))
    .toBeVisible();
  expect(screen.container.textContent).toContain("Review instance · raw-model-name");

  state.subagents = state.subagents.map((entry) => ({ ...entry, status: "completed" }));
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  expect(screen.container.querySelector("[data-thread-subagents-panel]")).toBeNull();
});

it("uses the timeline task title and secondary role while keeping the full prompt folded", async () => {
  using _language = languageScope();
  const prompt = `Complete assignment thoroughly:\n<workpool pool="audit">\nFollow instructions.\n## Item 1\n\nCheck event delivery\nVerify retries.\n</workpool>`;
  state.subagents = [nativeAgent({ title: "scout", prompt })];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", {
    name: "Details for subagent Check event delivery",
  });
  await expect.element(toggle).toBeVisible();
  expect(screen.container.textContent).toContain("scout · Native OMO");
  await toggle.click();
  await expect.element(screen.getByText("Objective", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).not.toBeVisible();
  await screen.getByText("Show full prompt", { exact: true }).click();
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).toBeVisible();
});

it("shows a missing model without a placeholder or dangling separator", async () => {
  using _language = languageScope();
  state.subagents = [
    nativeAgent({
      title: "scout",
      prompt: "Review the changes",
      model: null,
      status: "completed",
      completedAt: DateTime.makeUnsafe("2026-11-01T00:01:00Z"),
    }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", { name: "Details for subagent Review the changes" });
  await expect.element(toggle).toHaveAccessibleDescription("Completed scout · Native OMO");
  const model = screen.container.querySelector('[id$="-model"]');
  expect(model?.textContent).toBe("scout · Native OMO");
  expect(screen.container.textContent).not.toContain("Model not reported");
  await expect.element(screen.getByText("Completed", { exact: true })).toBeVisible();
  expect(screen.container.querySelector('[aria-label="Elapsed: 1m"]')).not.toBeNull();
});

it("folds an unparsed workpool template without exposing it by default", async () => {
  using _language = languageScope();
  const prompt = `Complete assignment thoroughly:\n<workpool pool="LightPolish" batch="LightPolish-1-b1">\nYou are a worker in pool \`LightPolish\`.\n## Item 1\n</workpool>`;
  state.subagents = [nativeAgent({ title: "atlas", prompt, model: null })];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", { name: "Details for subagent atlas" });
  await toggle.click();
  const details = document.getElementById(toggle.element().getAttribute("aria-controls")!)!;
  expect(Array.from(details.querySelectorAll("dt"), (term) => term.textContent)).toContain("Task");
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).not.toBeVisible();
  await expect.element(screen.getByText(/You are a worker in pool/)).not.toBeVisible();
  const disclosure = screen.getByText("Show full prompt", { exact: true });
  await expect.element(disclosure).toBeVisible();
  await disclosure.click();
  await expect.element(screen.getByText(/Complete assignment thoroughly/)).toBeVisible();
  await expect.element(screen.getByText(/You are a worker in pool/)).toBeVisible();
});

it("reuses operation titles and localized tool objects in the right panel", async () => {
  using _language = languageScope();
  const prompt = `Complete assignment thoroughly:\n<workpool pool="audit">\nFollow instructions.\n## Item 1\n\n# Target\n- src/auth.go\n# Change\n1. Modify authorization validation logic.\n</workpool>`;
  state.subagents = [
    nativeAgent({
      title: "scout",
      prompt,
      execution: {
        streaming: "call",
        currentTool: "edit · src/auth.go",
        recentActivity: [{ summary: "read · src/auth.go" }],
      },
    }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", {
    name: "Details for subagent Modify authorization validation logic.",
  });
  await expect.element(toggle).toBeVisible();
  await expect.element(screen.getByText("Editing src/auth.go", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Preparing a tool call");
  await toggle.click();
  await expect.element(screen.getByText("Read src/auth.go", { exact: true })).toBeVisible();
  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByText("正在编辑 src/auth.go", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("已读取 src/auth.go", { exact: true })).toBeVisible();
});

it("keeps a right-to-left agent title's opening words", async () => {
  const title = "مراجعة ملفات الترحيل";
  state.subagents = [agent({ title })];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByText(title, { exact: true })).toHaveAttribute("dir", "rtl");
});

it("counts only OMP workers while a workpool runs and after it finishes", async () => {
  using _language = languageScope();
  const worker = nativeAgent({
    driver: ompProvider.driver,
    providerInstanceId: ompProvider.instanceId,
  });
  state.subagents = [
    worker,
    {
      ...worker,
      id: NodeId.make("pool"),
      title: "Audit pool",
      workflow: {
        phases: [],
        agents: [],
        graph: {
          schemaVersion: 1,
          runId: "audit",
          parentSessionId: "parent",
          generation: 1,
          lastSeq: 1,
          name: "Audit pool",
          status: "running",
          createdAt: 100,
          updatedAt: 200,
          nodes: [{ id: "audit-1", label: "Audit", prompt: "Check", state: "running", attempt: 1 }],
          edges: [],
          waves: [],
        },
      },
    },
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByLabelText("1 active subagents")).toBeVisible();
  state.subagents = state.subagents.map((entry) => ({ ...entry, status: "completed" }));
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  await expect
    .element(screen.getByLabelText("0 active subagents, 1 recent subagents"))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Audit pool");
});

it("counts workflow workers without duplicating the coordinator", async () => {
  using _language = languageScope();
  state.subagents = [
    agent({
      workflow: {
        phases: [],
        agents: [
          { index: 1, label: "Worker one", state: "running" },
          { index: 2, label: "Worker two", state: "queued" },
          { index: 3, label: "Finished worker", state: "completed" },
        ],
      },
    }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByLabelText("2 active subagents")).toBeVisible();
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(2);
  expect(screen.container.textContent).not.toContain("Review task");
});

it("mounts only the agents in view for a long subagent list", async () => {
  using _language = languageScope();
  state.subagents = Array.from({ length: 30 }, (_, index) =>
    agent({
      id: NodeId.make(`worker-${index}`),
      title: `Worker ${index}`,
      childThreadId: null,
    }),
  );
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect.element(screen.getByLabelText("30 active subagents")).toBeVisible();
  await vi.waitFor(() => {
    const mounted = screen.container.querySelectorAll("[data-subagent-id]").length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(30);
  });
});

it("keeps native task details and terminal output available without a child thread", async () => {
  using _language = languageScope();
  const task = "Plan the UI implementation\nKeep existing behavior.";
  const progress = "Reading apps/web/src/components/chat";
  const result = "Use the existing projection.\nDo not create another agent.\n<raw-output>";
  state.subagents = [nativeAgent({ progress })];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", { name: "Details for subagent atlas" });
  const details = document.getElementById(toggle.element().getAttribute("aria-controls")!)!;
  expect(details.hidden).toBe(true);
  expect(screen.getByTestId("subagent-console").query()).toBeNull();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.element(toggle).toHaveAccessibleDescription("Running Native OMO · raw-model-name");
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: /Active subagents/ })).toHaveFocus();
  await userEvent.tab();
  await expect.element(toggle).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(details.hidden).toBe(false);
  await expect.element(screen.getByTestId("subagent-console")).toHaveTextContent("atlas");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText(task, { exact: true })).toBeVisible();
  const values = details.querySelectorAll("dd");
  expect(Array.from(details.querySelectorAll("dt"), (term) => term.textContent)).toEqual([
    "Objective",
    "Progress",
    "Result",
    "Error",
  ]);
  expect(values[0]?.textContent).toBe(task);
  expect(values[1]?.textContent).toBe(progress);
  expect(values[2]?.textContent).toBe("Not reported");
  expect(values[3]?.textContent).toBe("Not reported");

  state.subagents = [
    nativeAgent({
      status: "completed",
      progress,
      result,
      completedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
    }),
  ];
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  await expect
    .element(screen.getByRole("heading", { name: "Subagents", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByLabelText("0 active subagents, 1 recent subagents"))
    .toBeVisible();
  await expect.element(screen.getByText("Completed", { exact: true })).toBeVisible();
  await expect.element(toggle).toHaveAccessibleDescription("Completed Native OMO · raw-model-name");
  expect(document.getElementById(toggle.element().getAttribute("aria-controls")!)).toBe(details);
  expect(details.hidden).toBe(false);
  expect(details.querySelectorAll("dd")[1]?.textContent).toBe(result);
  expect(details.querySelector("raw-output")).toBeNull();
  expect(screen.container.querySelectorAll("a")).toHaveLength(0);

  await act(() => setLanguagePreference("zh"));
  await expect
    .element(screen.getByRole("heading", { name: "子智能体", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByText("已完成", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "子 Agent 详情：atlas" })).toBeVisible();
  expect(Array.from(details.querySelectorAll("dt"), (term) => term.textContent)).toEqual([
    "目标",
    "结果",
    "错误",
  ]);
  expect(details.querySelectorAll("dd")[0]?.textContent).toBe(task);
  expect(details.querySelectorAll("dd")[1]?.textContent).toBe(result);
  expect(screen.container.textContent).toContain("Native OMO · raw-model-name");
  await userEvent.keyboard("{Enter}");
  expect(details.hidden).toBe(true);
});

it("keeps OMP execution details visible after the child exits, even without a console", async () => {
  using _language = languageScope();
  const worker = nativeAgent({
    driver: ompProvider.driver,
    providerInstanceId: ompProvider.instanceId,
    model: "cox/deepseek-v4.1-flash~82538bff7a",
    progress: "Checking source files",
    execution: {
      thinkingLevel: "high",
      completionPercent: 0,
      streaming: "thinking",
      currentTool: "read · Inspect source",
      usage: { workTokens: 42, outputTokens: 0, toolUses: 3 },
      recentActivity: [{ summary: "search · Locate declarations", isError: true }],
    },
  });
  state.subagents = [worker];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", { name: "Details for subagent atlas" });
  await expect
    .element(toggle.getByText("0% Thinking · Checking source files", { exact: true }))
    .toBeVisible();
  await toggle.click();
  await expect.element(screen.getByText("DeepSeek V4.1 Flash", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("cox/deepseek-v4.1-flash~82538bff7a");
  await expect.element(screen.getByText("high", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Tokens excluding cache reads: 42")).toBeVisible();
  await expect.element(screen.getByText("Output tokens: 0")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Input tokens:");
  await expect.element(screen.getByText("read · Inspect source")).toBeVisible();
  await expect.element(screen.getByText("search · Locate declarations · Failed")).toBeVisible();
  state.subagents = [
    {
      ...worker,
      status: "completed",
      result: "Verified all paths",
      execution: { thinkingLevel: "high", usage: { totalTokens: 52, outputTokens: 10 } },
    },
  ];
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  await expect.element(toggle.getByText("Verified all paths", { exact: true })).toBeVisible();
  const details = document.getElementById(toggle.element().getAttribute("aria-controls")!)!;
  expect(Array.from(details.querySelectorAll("dd"), (value) => value.textContent)).toContain(
    "Verified all paths",
  );
  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByText("思考强度")).toBeVisible();
  await expect.element(screen.getByText("总 token: 52")).toBeVisible();
  expect(screen.getByTestId("subagent-console").query()).toBeNull();
});

it("shows the subagent console for OMP only when its session capability allows it", async () => {
  using _language = languageScope();
  state.subagents = [
    nativeAgent({
      id: NodeId.make("omp-worker"),
      driver: ompProvider.driver,
      providerInstanceId: ompProvider.instanceId,
      title: "omp-worker",
    }),
  ];
  state.providerSessions = [
    {
      id: "session",
      driver: "omp",
      providerInstanceId: ompProvider.instanceId,
      capabilities: {
        subagents: { supportsNativeSubagentConsole: true },
        context: { supportsNativeHandoff: true },
      },
    },
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  const toggle = screen.getByRole("button", { name: "Details for subagent omp-worker" });
  await toggle.click();
  await expect.element(screen.getByTestId("subagent-console")).toHaveTextContent("omp-worker");
  state.providerSessions = [
    {
      id: "session",
      driver: "omp",
      providerInstanceId: ompProvider.instanceId,
      capabilities: { subagents: { supportsNativeSubagentConsole: false } },
    },
  ];
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  const updatedToggle = screen.getByRole("button", { name: "Details for subagent omp-worker" });
  if (updatedToggle.element().getAttribute("aria-expanded") === "false")
    await updatedToggle.click();
  expect(screen.getByTestId("subagent-console").query()).toBeNull();
});

it("retains native completed, failed, cancelled and interrupted rows with truthful status and raw errors", async () => {
  using _language = languageScope();
  const error =
    "Native tool failed\nError: <script>must remain raw</script>\n/path/to/source.ts:42";
  state.subagents = [
    nativeAgent({
      id: NodeId.make("explore"),
      title: "explore",
      status: "completed",
      result: "Found three call sites",
    }),
    nativeAgent({ id: NodeId.make("oracle"), title: "oracle", status: "failed", result: error }),
    nativeAgent({
      id: NodeId.make("cancelled"),
      title: "Cancelled native task",
      status: "cancelled",
    }),
    nativeAgent({
      id: NodeId.make("interrupted"),
      title: "Interrupted native task",
      status: "interrupted",
    }),
    agent({
      id: NodeId.make("app-completed"),
      title: "Hidden app completion",
      status: "completed",
    }),
    agent({ id: NodeId.make("app-failed"), title: "Hidden app failure", status: "failed" }),
    nativeAgent({
      id: NodeId.make("omo-app-completed"),
      origin: "app_owned",
      title: "Hidden OMO app completion",
      status: "completed",
    }),
    agent({
      id: NodeId.make("other-native-completed"),
      origin: "provider_native",
      title: "Hidden other native completion",
      status: "completed",
      childThreadId: null,
    }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByLabelText("0 active subagents, 4 recent subagents"))
    .toBeVisible();
  for (const status of ["Completed", "Failed", "Cancelled", "Interrupted"]) {
    await expect.element(screen.getByText(status, { exact: true })).toBeVisible();
  }
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(4);
  expect(screen.container.textContent).not.toContain("Hidden");
  expect(screen.container.querySelectorAll(".animate-spin")).toHaveLength(0);
  const toggle = screen.getByRole("button", { name: "Details for subagent oracle" });
  await toggle.click();
  const details = document.getElementById(toggle.element().getAttribute("aria-controls")!)!;
  expect(details.querySelectorAll("dd")[1]?.textContent).toBe("Not reported");
  expect(details.querySelectorAll("dd")[2]?.textContent).toBe(error);
  expect(details.querySelector("script")).toBeNull();
  await expect.element(toggle.getByText(error, { exact: true })).toBeVisible();
  await act(() => setLanguagePreference("zh"));
  await expect.element(screen.getByText("失败", { exact: true })).toBeVisible();
  expect(details.querySelectorAll("dd")[2]?.textContent).toBe(error);
});

it("resets group and completed disclosures when switching threads", async () => {
  using _language = languageScope();
  state.subagents = [
    nativeAgent(),
    ...Array.from({ length: 6 }, (_, index) =>
      nativeAgent({
        id: NodeId.make(`done-${index}`),
        title: `Done ${index}`,
        status: "completed",
        completedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
      }),
    ),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(5);
  await screen.getByRole("button", { name: /^Subagents/ }).click();
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(0);
  await screen.rerender(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={ThreadId.make("other")} />,
  );
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(5);
  await expect.element(screen.getByRole("button", { name: "Show 2 completed" })).toBeVisible();
});

it("caps terminal OMO history at 20 while retaining active rows and nonduplicate workflow counts", async () => {
  using _language = languageScope();
  state.subagents = [
    ...Array.from({ length: 25 }, (_, index) =>
      nativeAgent({
        id: NodeId.make(`recent-${index}`),
        title: `Recent ${index}`,
        status: "completed",
        completedAt: DateTime.makeUnsafe(Date.UTC(2026, 10, 1, 0, 0, index)),
      }),
    ),
    nativeAgent(),
    agent({
      workflow: {
        phases: [],
        agents: [
          { index: 1, label: "Worker one", state: "running" },
          { index: 2, label: "Worker two", state: "queued" },
          { index: 3, label: "Finished worker", state: "completed" },
        ],
      },
    }),
  ];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await expect
    .element(screen.getByLabelText("3 active subagents, 20 recent subagents"))
    .toBeVisible();
  expect(screen.container.querySelectorAll("[data-subagent-id]")).toHaveLength(5);
  await screen.getByRole("button", { name: "Show 18 completed" }).click();
  expect(
    Array.from(screen.container.querySelectorAll("[data-subagent-id]"), (row) =>
      row.getAttribute("data-subagent-id"),
    ),
  ).toEqual([
    "atlas",
    "review:agent:1",
    "review:agent:2",
    ...Array.from({ length: 20 }, (_, index) => `recent-${24 - index}`),
  ]);
  expect(screen.container.textContent).not.toContain("Review task");
  expect(screen.container.textContent).not.toContain("Finished worker");
});

it("stops the native elapsed clock at completion and never ticks retained terminal rows", async () => {
  using _language = languageScope();
  using _timers = fakeTimers();
  vi.setSystemTime(new Date("2026-11-01T00:00:05Z"));
  const subscribe = secondTick.subscribe;
  const unsubscribe = vi.fn<() => void>();
  using subscriptions = vi.spyOn(secondTick, "subscribe").mockImplementation((listener) => {
    const dispose = subscribe(listener);
    return () => {
      dispose();
      unsubscribe();
    };
  });
  state.subagents = [nativeAgent()];
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  expect(screen.getByLabelText("Elapsed: 5s").element().textContent).toBe("5s");
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByLabelText("Elapsed: 7s").element().textContent).toBe("7s");
  state.subagents = [
    nativeAgent({ status: "completed", completedAt: DateTime.makeUnsafe("2026-11-01T00:00:07Z") }),
  ];
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByLabelText("Elapsed: 7s").element().textContent).toBe("7s");
  expect(subscriptions).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);

  state.subagents = [nativeAgent({ status: "failed", completedAt: null })];
  await screen.rerender(<ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.container.querySelector('[aria-label^="Elapsed:"]')).toBeNull();
  expect(subscriptions).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("opens a child in the panel when that is the preferred target", async () => {
  using _language = languageScope();
  const previous = getClientSettings();
  using _settings = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(previous);
    },
  };
  __setClientSettingsForTests({ ...previous, sideThreadOpenTarget: "panel" });
  state.subagents = [agent()];
  using open = vi.spyOn(useRightPanelStore.getState(), "openSideChat");
  await using screen = await render(
    <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />,
  );
  await screen.getByRole("link", { name: "Open subagent Review task" }).click();
  expect(open).toHaveBeenCalledWith({ environmentId, threadId }, ThreadId.make("child"));
});
