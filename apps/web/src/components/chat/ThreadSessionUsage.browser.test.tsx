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
import { environmentThreadDetails } from "../../state/threads";
import { ThreadSessionUsageSummary } from "./ThreadSessionUsageSummary";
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
      <ThreadSessionUsageSummary environmentId={environmentId} threadId={threadId} />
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
    await expect.element(screen.getByRole("heading", { name: "Session usage" })).toBeVisible();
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
  const previous = getClientSettings();
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(previous),
  };
  __setClientSettingsForTests({
    ...previous,
    threadDetailsOrder: ["environment", "branch"],
    threadDetailsItems: Object.fromEntries(
      THREAD_DETAILS_ITEMS.map((item) => [item.id, item.id === "branch"]),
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
  await screen.rerender(<ThreadDetailsPanel {...props} draftId={"draft" as never} />);
  expect(document.querySelector("[data-thread-session-usage]")).toBeNull();
});

it("hides the session summary when no usage is available", async () => {
  using _language = languageScope();
  using _usage = usageScope(projection([]));
  await using screen = await render(usagePanels());
  expect(screen.container.querySelector("[data-thread-session-usage]")).toBeNull();
});
