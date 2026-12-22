import { RegistryContext } from "@effect/atom-react";
import {
  EMPTY_THREAD_HISTORY_META,
  type ThreadHistoryMeta,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type ServerSettings,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import type { ComponentProps, ReactElement } from "react";

import "~/index.css";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { environmentProjects } from "../../state/projects";
import { page as browserPage, userEvent } from "vite-plus/test/browser";
import { ThreadSessionOverview } from "./ThreadSessionOverview";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";
import { formatThreadUsageTokens } from "./ThreadUsageAmount";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { PopoverCreateHandle } from "../ui/popover";
import { ProjectId } from "@t3tools/contracts";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";

const environmentId = EnvironmentId.make("local");
const threadId = ThreadId.make("thread");
const providerInstanceId = ProviderInstanceId.make("omp");
const now = DateTime.makeUnsafe("2026-12-22T00:00:00.000Z");
const price = {
  usagePriceOverrides: {
    "test-model": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 4 },
  },
} as const;

function languageScope() {
  const preference = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference(preference) };
}

function themeScope(theme: "light" | "dark") {
  const wasDark = document.documentElement.classList.contains("dark");
  document.documentElement.classList.toggle("dark", theme === "dark");
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.toggle("dark", wasDark);
    },
  };
}

function agent(
  id: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent {
  return {
    id: NodeId.make(id),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("parent"),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("omp"),
    providerInstanceId,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Review authorization",
    title: "Review auth",
    model: "test-model",
    status: "running",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    ...overrides,
  };
}

function projection(subagents: ReadonlyArray<OrchestrationV2Subagent>, withMainUsage = false) {
  return {
    subagents,
    providerTurns: withMainUsage
      ? [
          {
            id: "turn",
            turnTokenUsage: {
              inputTokens: 1000,
              cachedInputTokens: 200,
              outputTokens: 500,
              usageStatus: "complete",
              models: ["test-model"],
            },
          },
        ]
      : [],
    runs: [],
    attempts: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

function usageScope(
  value: OrchestrationV2ThreadProjection,
  history: ThreadHistoryMeta = EMPTY_THREAD_HISTORY_META,
) {
  const thread = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(Atom.make({ environmentId, projection: value }) as never);
  const histories = vi
    .spyOn(environmentThreadDetails, "historyAtom")
    .mockReturnValue(Atom.make(history));
  const settings = vi
    .spyOn(serverEnvironment, "settingsValueAtom")
    .mockReturnValue(Atom.make(price as Partial<ServerSettings>) as never);
  return {
    [Symbol.dispose]() {
      thread[Symbol.dispose]();
      histories[Symbol.dispose]();
      settings[Symbol.dispose]();
    },
  };
}

function page(children: ReactElement) {
  return <RegistryContext.Provider value={appAtomRegistry}>{children}</RegistryContext.Provider>;
}

function usagePanels() {
  return page(
    <>
      <ThreadSessionOverview
        environmentId={environmentId}
        threadId={threadId}
        projectTitle="Cox"
        showProject
        contextWindow={null}
        settingsControl={null}
        workspaceControls={null}
      />
      <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />
    </>,
  );
}

it("keeps one decimal in compact token counts", () => {
  expect(formatThreadUsageTokens(210_800)).toBe("210.8K");
  expect(formatThreadUsageTokens(1_200_000)).toBe("1.2M");
});

it.each(["light", "dark"] as const)(
  "shows total, main and subagent usage inline with partial history in $theme theme",
  async (theme) => {
    using _language = languageScope();
    using _theme = themeScope(theme);
    using _usage = usageScope(
      projection(
        [
          agent("estimated", {
            execution: {
              usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
            },
          }),
        ],
        true,
      ),
      { ...EMPTY_THREAD_HISTORY_META, hasMoreHistory: true },
    );
    const container = document.createElement("div");
    container.style.width = "320px";
    await using screen = await render(usagePanels(), { container });
    await expect.element(screen.getByText("Usage", { exact: true })).toBeVisible();
    const summary = container.querySelector("[data-thread-session-usage]")!;
    expect(summary.textContent).toContain("1.7K Tokens");
    expect(summary.textContent).toContain("≈$0.0044");
    expect(summary.querySelector('[title="1,650 Tokens"]')).not.toBeNull();
    expect(summary.textContent).toContain("Main session");
    expect(summary.textContent).toContain("Subagents");
    expect(summary.textContent).toContain("Partial");
    const row = container.querySelector('[data-subagent-usage="estimated"]')!;
    expect(row.textContent).toContain("150");
    expect(row.textContent).toContain("≈$0.0004");
    expect(row.querySelector('[title="150 Tokens"]')).not.toBeNull();
    await expect.element(screen.getByText("Review auth", { exact: true })).toBeVisible();
    expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1);
  },
);

it("keeps small costs and history gaps truthful without inventing missing usage", async () => {
  using _language = languageScope();
  using _usage = usageScope(
    projection([
      agent("small", {
        status: "completed",
        result: "Done",
        completedAt: now,
        execution: { usage: { totalTokens: 10, costUsd: 0.00005 } },
      }),
      agent("missing"),
    ]),
    {
      ...EMPTY_THREAD_HISTORY_META,
      gaps: [{ cursor: "before-1", seamItemId: "gap", afterOrdinal: 1, ordinal: 2 }],
    },
  );
  await using screen = await render(usagePanels());
  const summary = screen.container.querySelector("[data-thread-session-usage]")!;
  expect(summary.textContent).toContain("10 Tokens");
  expect(summary.textContent).toContain("<$0.0001");
  expect(summary.querySelector('[title="10 Tokens"]')).not.toBeNull();
  expect(summary.textContent).toContain("Partial");
  expect(summary.textContent).not.toContain("$0.0000");
  expect(screen.container.querySelector('[data-subagent-usage="missing"]')).toBeNull();
  expect(screen.container.querySelector('[title="0 Tokens"]')).toBeNull();
});

it("mounts session usage before version control in ThreadDetailsPanel and skips drafts", async () => {
  using _language = languageScope();
  using _usage = usageScope(projection([agent("estimated")], true));
  using _project = vi.spyOn(environmentProjects, "projectAtom").mockReturnValue(
    Atom.make({
      id: "project",
      title: "Cox",
      workspaceRoot: "/repo",
      trackedFolders: [],
    }) as never,
  );
  using _config = vi
    .spyOn(serverEnvironment, "configValueAtom")
    .mockReturnValue(Atom.make({ scratchWorkspaceRoot: "/scratch" }) as never);
  const previous = getClientSettings();
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(previous),
  };
  __setClientSettingsForTests({
    ...previous,
    threadDetailsOrder: ["environment", "branch"],
    threadDetailsItems: Object.fromEntries(
      THREAD_DETAILS_ITEMS.map((item) => [
        item.id,
        item.id === "branch" || item.id === "openIn" || item.id === "workspace",
      ]),
    ),
  });
  const props = {
    anchor: { current: null },
    handle: PopoverCreateHandle(),
    environmentId,
    threadId,
    projectId: ProjectId.make("project"),
    worktreePath: null,
    isServerThread: false,
    activeProjectName: undefined,
    activeProjectScripts: undefined,
    preferredScriptId: null,
    keybindings: [],
    availableEditors: [],
    showOpenInPicker: true,
    openInShortcutEnabled: false,
    gitCwd: "/repo",
    isGitRepo: true,
    offersWorkspaceModes: true,
    envLocked: true,
    availableEnvironments: [],
    onEnvModeChange: vi.fn(),
    envMode: "local",
    startFromOrigin: false,
    onStartFromOriginChange: vi.fn(),
    composerDraftTarget: { environmentId, threadId },
    onComposerFocusRequest: vi.fn(),
    onRunProjectScript: vi.fn(),
    usage: { providerInstanceId: null, model: null, sources: [], contextWindow: null },
    computerTiming: null,
    taskList: null,
    onAddProjectScript: vi.fn(),
    onUpdateProjectScript: vi.fn(),
    onDeleteProjectScript: vi.fn(),
  } as ComponentProps<typeof ThreadDetailsPanel>;
  const ref = { environmentId, threadId };
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", true));
  using _panel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false),
  };
  await using screen = await render(<ThreadDetailsPanel {...props} />);
  const summary = document.querySelector("[data-thread-session-usage]")!;
  expect(summary).not.toBeNull();
  const versionControl = document.querySelector("#thread-details-version-control-heading")!;
  expect(versionControl).not.toBeNull();
  expect(summary.compareDocumentPosition(versionControl) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await browserPage.getByText("Cox", { exact: true }).click();
  await expect
    .element(document.querySelector<HTMLElement>("[data-thread-panel-run-context]")!)
    .toBeVisible();
  await browserPage.getByRole("button", { name: "Session settings" }).click();
  await expect.element(browserPage.getByText("Context window", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await screen.rerender(<ThreadDetailsPanel {...props} draftId={"draft" as never} />);
  expect(document.querySelector("[data-thread-session-usage]")).toBeNull();
  await expect
    .element(document.querySelector<HTMLElement>("[data-workspace-controls]")!)
    .toBeVisible();
  await expect.element(browserPage.getByRole("button", { name: "Session settings" })).toBeVisible();
});

it("renders and captures a compact Chinese overview with context, cache and subagents", async () => {
  using _language = languageScope();
  using _theme = themeScope("light");
  const first = agent("estimated", {
    execution: { usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } },
  });
  const second = agent("small", {
    status: "completed",
    result: "Done",
    completedAt: now,
    execution: { usage: { totalTokens: 10, costUsd: 0.00005 } },
  });
  const failed = agent("failed-long-title", {
    title:
      "Review authorization and migration logic with a very long task title that must stay readable",
    status: "failed",
    result: "Authorization validation failed",
    completedAt: now,
    execution: { currentTool: "grep · authorization", usage: { totalTokens: 90, costUsd: 0.0123 } },
  });
  const waiting = agent("waiting", {
    title: "Wait for approval",
    status: "waiting",
    execution: { currentTool: "bash · pnpm test", usage: { totalTokens: 80, costUsd: 0.02 } },
  });
  const fixed = agent("fixed", {
    title: "Fix authorization checks",
    status: "completed",
    result: "Fixed all authorization checks",
    completedAt: now,
    execution: { usage: { totalTokens: 120, costUsd: 0.12 } },
  });
  const noResult = agent("no-result", {
    title: "Verify generated files",
    status: "completed",
    completedAt: now,
    execution: { usage: { totalTokens: 20, costUsd: 0.05 } },
  });
  const regression = agent("regression", {
    title: "Add regression tests",
    status: "completed",
    result: "Added regression tests",
    completedAt: now,
    execution: { usage: { totalTokens: 30, costUsd: 0.25 } },
  });
  using _usage = usageScope(
    projection([first, second, failed, waiting, fixed, noResult, regression], true),
  );
  using _shell = vi
    .spyOn(environmentThreadShells, "threadShellAtom")
    .mockReturnValue(Atom.make({ source: { branch: "main" } }) as never);
  setLanguagePreference("zh");
  const previous = getClientSettings();
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(previous),
  };
  __setClientSettingsForTests({
    ...previous,
    threadDetailsOrder: ["environment", "branch", "subagents"],
    threadDetailsItems: Object.fromEntries(
      THREAD_DETAILS_ITEMS.map((item) => [
        item.id,
        item.id === "branch" || item.id === "subagents" || item.id === "context",
      ]),
    ),
  });
  const props = {
    anchor: { current: null },
    handle: PopoverCreateHandle(),
    environmentId,
    threadId,
    projectId: ProjectId.make("project"),
    worktreePath: null,
    isServerThread: false,
    activeProjectName: "Cox",
    activeProjectScripts: undefined,
    preferredScriptId: null,
    keybindings: [],
    availableEditors: [],
    showOpenInPicker: false,
    openInShortcutEnabled: false,
    gitCwd: null,
    isGitRepo: false,
    offersWorkspaceModes: false,
    envLocked: true,
    availableEnvironments: [],
    onEnvModeChange: vi.fn(),
    envMode: "local",
    startFromOrigin: false,
    onStartFromOriginChange: vi.fn(),
    composerDraftTarget: { environmentId, threadId },
    onComposerFocusRequest: vi.fn(),
    onRunProjectScript: vi.fn(),
    usage: {
      providerInstanceId: null,
      model: null,
      sources: [],
      contextWindow: {
        usedTokens: 64_000,
        usedPercentage: 64,
        maxTokens: 100_000,
        remainingTokens: 36_000,
        remainingPercentage: 36,
        updatedAt: "2026-12-22T00:00:00.000Z",
      },
    },
    computerTiming: null,
    taskList: null,
    onAddProjectScript: vi.fn(),
    onUpdateProjectScript: vi.fn(),
    onDeleteProjectScript: vi.fn(),
  } as ComponentProps<typeof ThreadDetailsPanel>;
  const ref = { environmentId, threadId };
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", true));
  using _panel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().setThreadPanelOpen(ref, "popover", false),
  };
  await browserPage.viewport(320, 900);
  await using _viewport = { [Symbol.asyncDispose]: async () => browserPage.viewport(1280, 900) };
  await using _screen = await render(<ThreadDetailsPanel {...props} />);
  await expect
    .element(document.querySelector<HTMLElement>("[data-session-overview]")!)
    .toBeVisible();
  await expect
    .element(document.querySelector<HTMLElement>("[data-session-context]")!)
    .toBeVisible();
  expect(document.querySelectorAll("[data-session-context]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-session-cache]")).toHaveLength(1);
  expect(document.querySelector("#thread-details-context-heading")).toBeNull();
  expect(document.querySelector("[data-session-cache] .ms-auto")?.textContent).toBe("20.0%");
  expect(document.querySelector('[data-subagent-usage="estimated"]')).not.toBeNull();
  expect(document.querySelectorAll("[data-subagent-id]")).toHaveLength(5);
  await browserPage.getByRole("button", { name: "显示 2 个已完成子任务" }).click();
  expect(document.querySelectorAll("[data-subagent-id]")).toHaveLength(7);
  expect(document.querySelector('[data-subagent-usage="small"]')).not.toBeNull();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  await act(() =>
    __setClientSettingsForTests({
      ...getClientSettings(),
      threadDetailsItems: { ...getClientSettings().threadDetailsItems, context: false },
    }),
  );
  await _screen.rerender(<ThreadDetailsPanel {...props} />);
  await expect.element(document.querySelector<HTMLElement>("[data-session-context]")).toBeNull();
  await expect.element(document.querySelector<HTMLElement>("[data-session-cache]")).toBeNull();
  const overview = document.querySelector<HTMLElement>("[data-session-overview]")!;
  expect(overview.getBoundingClientRect().width).toBeLessThanOrEqual(320);
});

it("keeps an unknown context limit indeterminate without compaction claims", async () => {
  using _language = languageScope();
  using _usage = usageScope(projection([]));
  await using screen = await render(
    <ThreadSessionOverview
      environmentId={environmentId}
      threadId={threadId}
      projectTitle={undefined}
      showProject={false}
      contextWindow={{
        usedTokens: 100,
        usedPercentage: null,
        maxTokens: null,
        remainingTokens: null,
        remainingPercentage: null,
        autoCompactThreshold: 50,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }}
      settingsControl={null}
      workspaceControls={null}
    />,
  );
  const bar = screen.getByRole("progressbar");
  await expect.element(bar).not.toHaveAttribute("aria-valuenow");
  await expect.element(bar).not.toHaveAttribute("title");
  expect(screen.container.textContent).not.toContain("automatically compact");
});

it("omits empty project rows and workspace disclosures", async () => {
  using _language = languageScope();
  await using screen = await render(
    <ThreadSessionOverview
      environmentId={environmentId}
      threadId={threadId}
      projectTitle={undefined}
      showProject={false}
      contextWindow={null}
      settingsControl={null}
      workspaceControls={null}
    />,
  );
  expect(screen.container.textContent).not.toContain("—");
  expect(screen.container.querySelector("[data-workspace-controls]")).toBeNull();
});

it("hides the session summary when no usage is available", async () => {
  using _language = languageScope();
  using _usage = usageScope(projection([]));
  await using screen = await render(usagePanels());
  expect(screen.container.querySelector("[data-thread-session-usage]")).toBeNull();
});
