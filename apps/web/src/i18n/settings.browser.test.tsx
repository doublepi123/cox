import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { ReactNode } from "react";

import { act, render } from "../../test/render";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  BackgroundActivityAdvancedDialog,
  BackgroundActivitySettingsRow,
} from "../components/settings/BackgroundActivitySettings";
import { BranchNamingSettings } from "../components/settings/BranchNamingSettings";
import { DeviceNotificationsSection } from "../components/settings/NotificationSettings";
import {
  ChatSettingsPanel,
  CompactIdleThreadsRow,
  GeneralSettingsPanel,
  ThreadsSettingsPanel,
} from "../components/settings/SettingsPanels";
import { WorkflowSettings } from "../components/settings/WorkflowSettings";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { LANGUAGE_STORAGE_KEY, setLanguagePreference } from "./index";
import "../index.css";

const state = vi.hoisted(() => ({ settings: {} as UnifiedSettings, mixed: false }));

vi.mock(import("../components/settings/useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: <Selected = UnifiedSettings,>(
    selector?: (settings: UnifiedSettings) => Selected,
  ): Selected => (selector ? selector(state.settings) : (state.settings as Selected)),
  useScopedSettingsMixed: () => state.mixed,
  useUpdateScopedSettings: () => vi.fn(),
  useScopedSettingsWriteAllowed: () => true,
}));

vi.mock(import("../components/settings/settingsLayout"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    SettingsRow: (props) => <actual.SettingsRow {...props} serverScoped={false} />,
  };
});

function SettingsFixture({ children }: { children: ReactNode }) {
  return (
    <AppAtomRegistryProvider>
      <SettingsScopeProvider search={{}} onChange={() => undefined}>
        {children}
      </SettingsScopeProvider>
    </AppAtomRegistryProvider>
  );
}

function chineseSettings() {
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.mixed = false;
  setLanguagePreference("zh");
  return {
    [Symbol.dispose]() {
      setLanguagePreference("system");
      localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    },
  };
}

it.each(["enter", "mod-enter", "mod-enter-multiline"] as const)(
  "translates both parts of the follow-up description for %s and switches live",
  async (sendShortcut) => {
    using _settings = chineseSettings();
    state.settings = { ...DEFAULT_UNIFIED_SETTINGS, sendShortcut };
    await using screen = await render(
      <SettingsFixture>
        <ChatSettingsPanel />
      </SettingsFixture>,
    );
    const row = screen.container.querySelector("#follow-up-behavior")!;
    expect(row.textContent).toContain("代理运行时将后续消息排队，或立即引导当前运行。");
    expect(row.textContent).not.toContain("Queue follow-ups");
    expect(row.textContent).not.toContain("Press ");
    expect(row.textContent).toContain("Enter");
    expect(row.textContent).not.toMatch(/\{(modifier|shift|multilineModifier)\}/);
    if (sendShortcut === "mod-enter-multiline") {
      expect(row.textContent).toContain("多行");
    }
    await act(() => setLanguagePreference("en"));
    expect(screen.container.querySelector("#follow-up-behavior")).toBe(row);
    expect(row.textContent).toContain(
      "Queue follow-ups while the agent runs or steer the current run. Press ",
    );
    expect(row.textContent).not.toMatch(/\{(modifier|shift|multilineModifier)\}/);
    await act(() => setLanguagePreference("zh"));
    expect(row.textContent).not.toContain("Queue follow-ups");
    expect(row.textContent).not.toMatch(/\{(modifier|shift|multilineModifier)\}/);
  },
);

it("translates sidebar options and broadcast mode live with retained selections", async () => {
  using _settings = chineseSettings();
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    boringSidebarEnabled: true,
    boringSidebarMultilineRows: true,
    broadcastMode: true,
  };
  await using screen = await render(
    <SettingsFixture>
      <GeneralSettingsPanel />
    </SettingsFixture>,
  );
  const broadcast = screen.getByRole("switch", { name: "广播模式" });
  const boringSidebar = screen.getByRole("switch", { name: "简洁侧边栏（按项目分组）" });
  const multiline = screen.getByRole("switch", { name: "文件夹行显示两行" });
  await expect.element(broadcast).toBeChecked();
  await expect.element(boringSidebar).toBeChecked();
  await expect.element(multiline).toBeChecked();
  expect(screen.container.textContent).toContain("在屏幕上隐藏检测到的邮箱、IP 地址和 API 密钥。");
  expect(screen.container.textContent).toContain("将侧栏对话按项目分组。");
  expect(screen.container.textContent).toContain("在极简侧栏中用两行显示项目内对话");
  await expect
    .element(screen.getByRole("button", { name: /^导航条目：已启用 \d+\/3 项$/ }))
    .toBeVisible();
  expect(screen.container.textContent).not.toMatch(/\{(enabled|total|count)\}/);
  expect(screen.container.textContent).not.toContain("Broadcast mode");
  expect(screen.container.textContent).not.toContain("Boring sidebar (group by project)");
  const broadcastElement = broadcast.element();
  const boringSidebarElement = boringSidebar.element();
  const multilineElement = multiline.element();
  await act(() => setLanguagePreference("en"));
  const broadcastEnglish = screen.getByRole("switch", { name: "Broadcast mode" });
  const boringSidebarEnglish = screen.getByRole("switch", {
    name: "Boring sidebar (group by project)",
  });
  const multilineEnglish = screen.getByRole("switch", { name: "Two-line folder rows" });
  await expect.element(broadcastEnglish).toBeChecked();
  await expect.element(boringSidebarEnglish).toBeChecked();
  await expect.element(multilineEnglish).toBeChecked();
  expect(broadcastEnglish.element()).toBe(broadcastElement);
  expect(boringSidebarEnglish.element()).toBe(boringSidebarElement);
  expect(multilineEnglish.element()).toBe(multilineElement);
  expect(screen.container.textContent).toContain("Hide detected emails, IP addresses and API keys");
  expect(screen.container.textContent).toContain("Group sidebar threads into project folders.");
  await expect
    .element(screen.getByRole("button", { name: /^Navigation entries: \d+ of 3 on$/ }))
    .toBeVisible();
  expect(screen.container.textContent).not.toMatch(/\{(enabled|total|count)\}/);
  expect(screen.container.textContent).not.toContain("广播模式");
  await act(() => setLanguagePreference("zh"));
  expect(screen.getByRole("switch", { name: "广播模式" }).element()).toBe(broadcastElement);
  expect(screen.getByRole("switch", { name: "简洁侧边栏（按项目分组）" }).element()).toBe(
    boringSidebarElement,
  );
  expect(screen.container.textContent).toContain("广播模式");
  expect(screen.container.textContent).not.toContain("Broadcast mode");
});

it("translates tool calls, side thread targets and legacy features live", async () => {
  using _settings = chineseSettings();
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    toolCallVisibility: "hideSuccessful",
    sideThreadOpenTarget: "main",
    planModeEnabled: true,
    contextWindowMeterEnabled: true,
  };
  await using screen = await render(
    <SettingsFixture>
      <ChatSettingsPanel />
    </SettingsFixture>,
  );
  const toolCalls = screen.getByRole("combobox", { name: "聊天中的工具调用" });
  await expect.element(toolCalls).toHaveTextContent("隐藏成功调用");
  const toolCallsElement = toolCalls.element();
  await toolCalls.click();
  for (const option of ["全部显示", "隐藏成功调用", "隐藏全部调用", "专注模式"]) {
    await expect.element(page.getByRole("option", { name: option, exact: true })).toBeVisible();
  }
  await userEvent.keyboard("{Escape}");
  const sideThread = screen.getByRole("combobox", { name: "子代理和侧边聊天的打开位置" });
  await expect.element(sideThread).toHaveTextContent("主视图");
  const sideThreadElement = sideThread.element();
  await screen.getByRole("button", { name: "旧版功能", exact: true }).click();
  const planMode = screen.getByRole("switch", { name: "计划模式（旧版）" });
  const contextWindow = screen.getByRole("switch", { name: "上下文窗口指示器（旧版）" });
  await expect.element(planMode).toBeChecked();
  await expect.element(contextWindow).toBeChecked();
  const planModeElement = planMode.element();
  expect(screen.container.textContent).not.toMatch(/\{[a-zA-Z][^}]*\}/);
  expect(screen.container.textContent).not.toContain("Hide successful");
  expect(screen.container.textContent).not.toContain("Side panel");
  expect(screen.container.textContent).not.toContain("Plan mode (legacy)");
  await act(() => setLanguagePreference("en"));
  const toolCallsEnglish = screen.getByRole("combobox", { name: "Tool calls in chat" });
  await expect.element(toolCallsEnglish).toHaveTextContent("Hide successful");
  expect(toolCallsEnglish.element()).toBe(toolCallsElement);
  const sideThreadEnglish = screen.getByRole("combobox", {
    name: "Open subagents and side chats",
  });
  await expect.element(sideThreadEnglish).toHaveTextContent("Main view");
  expect(sideThreadEnglish.element()).toBe(sideThreadElement);
  await expect.element(screen.getByRole("button", { name: "Legacy", exact: true })).toBeVisible();
  const planModeEnglish = screen.getByRole("switch", { name: "Plan mode (legacy)" });
  await expect.element(planModeEnglish).toBeChecked();
  expect(planModeEnglish.element()).toBe(planModeElement);
  await expect
    .element(screen.getByRole("switch", { name: "Context window indicator (legacy)" }))
    .toBeChecked();
  expect(screen.container.textContent).not.toMatch(/\{[a-zA-Z][^}]*\}/);
  expect(state.settings.toolCallVisibility).toBe("hideSuccessful");
  expect(state.settings.sideThreadOpenTarget).toBe("main");
  expect(state.settings.planModeEnabled).toBe(true);
  expect(state.settings.contextWindowMeterEnabled).toBe(true);
  await act(() => setLanguagePreference("zh"));
  expect(screen.getByRole("combobox", { name: "聊天中的工具调用" }).element()).toBe(
    toolCallsElement,
  );
  await expect
    .element(screen.getByRole("combobox", { name: "聊天中的工具调用" }))
    .toHaveTextContent("隐藏成功调用");
  await expect
    .element(screen.getByRole("combobox", { name: "子代理和侧边聊天的打开位置" }))
    .toHaveTextContent("主视图");
  await expect.element(screen.getByRole("switch", { name: "计划模式（旧版）" })).toBeChecked();
});

it("translates background compaction live", async () => {
  using _settings = chineseSettings();
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, backgroundCompactionEnabled: true };
  await using screen = await render(
    <SettingsFixture>
      <ThreadsSettingsPanel />
    </SettingsFixture>,
  );
  await expect
    .element(screen.getByRole("heading", { name: "上下文与记忆", level: 2 }))
    .toBeVisible();
  const compaction = screen.getByRole("switch", { name: "后台压缩" });
  await expect.element(compaction).toBeChecked();
  expect(screen.container.textContent).toContain(
    "在智能体工作时提前压缩上下文。支持 Codex、Claude、Pi 和 OpenCode 1.x。",
  );
  expect(screen.container.textContent).not.toContain("Prepare a shorter context");
  const compactionElement = compaction.element();
  await act(() => setLanguagePreference("en"));
  await expect
    .element(screen.getByRole("heading", { name: "Context & memory", level: 2 }))
    .toBeVisible();
  const compactionEnglish = screen.getByRole("switch", { name: "Background compaction" });
  await expect.element(compactionEnglish).toBeChecked();
  expect(compactionEnglish.element()).toBe(compactionElement);
  expect(screen.container.textContent).toContain(
    "Prepare a shorter context while the agent works.",
  );
  expect(screen.container.textContent).not.toContain("后台压缩");
  expect(state.settings.backgroundCompactionEnabled).toBe(true);
});

it("translates workflows and device notifications live with retained values", async () => {
  using _settings = chineseSettings();
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    workflowsEnabled: true,
    workflowSkippedRunsKept: 42,
    notificationMode: "sound",
    inAppNotificationsEnabled: true,
  };
  await using screen = await render(
    <SettingsFixture>
      <WorkflowSettings />
      <DeviceNotificationsSection />
    </SettingsFixture>,
  );
  await expect.element(screen.getByRole("heading", { name: "工作流", level: 2 })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "仅此设备", level: 2 })).toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "工作流" })).toBeChecked();
  const skippedRuns = screen.getByRole("textbox", { name: "保留的已跳过运行数" });
  await expect.element(skippedRuns).toHaveValue("42");
  const skippedRunsElement = skippedRuns.element();
  const threadNotifications = screen.getByRole("combobox", { name: "对话通知" });
  await expect.element(threadNotifications).toHaveTextContent("仅声音");
  const threadNotificationsElement = threadNotifications.element();
  const inApp = screen.getByRole("switch", { name: "应用内通知" });
  await expect.element(inApp).toBeChecked();
  const inAppElement = inApp.element();
  expect(screen.container.textContent).toContain("每个工作流在历史记录中保留的已跳过运行数。");
  expect(screen.container.textContent).not.toMatch(/\{[a-zA-Z][^}]*\}/);
  expect(screen.container.textContent).not.toContain("Run workflows");
  expect(screen.container.textContent).not.toContain("In-app notifications");
  await act(() => setLanguagePreference("en"));
  await expect.element(screen.getByRole("heading", { name: "Workflows", level: 2 })).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "This device", level: 2 }))
    .toBeVisible();
  await expect.element(screen.getByRole("switch", { name: "Workflows" })).toBeChecked();
  const skippedRunsEnglish = screen.getByRole("textbox", { name: "Skipped runs kept" });
  await expect.element(skippedRunsEnglish).toHaveValue("42");
  expect(skippedRunsEnglish.element()).toBe(skippedRunsElement);
  const threadNotificationsEnglish = screen.getByRole("combobox", {
    name: "Thread notifications",
  });
  await expect.element(threadNotificationsEnglish).toHaveTextContent("Sound only");
  expect(threadNotificationsEnglish.element()).toBe(threadNotificationsElement);
  const inAppEnglish = screen.getByRole("switch", { name: "In-app notifications" });
  await expect.element(inAppEnglish).toBeChecked();
  expect(inAppEnglish.element()).toBe(inAppElement);
  expect(screen.container.textContent).toContain(
    "How many skipped runs each workflow keeps in its history.",
  );
  expect(screen.container.textContent).not.toMatch(/\{[a-zA-Z][^}]*\}/);
  expect(screen.container.textContent).not.toContain("工作流");
  expect(state.settings.workflowSkippedRunsKept).toBe(42);
  expect(state.settings.notificationMode).toBe("sound");
  await act(() => setLanguagePreference("zh"));
  await expect
    .element(screen.getByRole("textbox", { name: "保留的已跳过运行数" }))
    .toHaveValue("42");
  await expect
    .element(screen.getByRole("combobox", { name: "对话通知" }))
    .toHaveTextContent("仅声音");
});

it("translates composite background titles and advanced policy interpolation", async () => {
  using _settings = chineseSettings();
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    backgroundActivity: {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { pauseWhenOnBattery: true },
    },
  };
  await using screen = await render(
    <SettingsFixture>
      <BackgroundActivitySettingsRow />
    </SettingsFixture>,
  );
  await expect.element(screen.getByRole("heading", { name: /^后台活动/ })).toBeVisible();
  expect(screen.container.textContent).toContain("使用自定义间隔。 共享策略：均衡。");
  expect(screen.container.textContent).not.toMatch(/Background activity|Uses custom|Balanced/);
  await screen.getByRole("combobox", { name: "后台活动配置" }).click();
  await expect.element(page.getByRole("option", { name: "高级（单个环境）" })).toBeVisible();
});

it("translates branch naming and compaction option labels without changing stored values", async () => {
  using _settings = chineseSettings();
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, branchNamingMode: "semantic" };
  await using screen = await render(
    <SettingsFixture>
      <BranchNamingSettings />
      <CompactIdleThreadsRow />
    </SettingsFixture>,
  );
  const naming = screen.getByRole("combobox", { name: "工作树分支命名" });
  await expect.element(naming).toHaveTextContent("语义前缀");
  await naming.click();
  await expect.element(page.getByRole("option", { name: "固定前缀" })).toBeVisible();
  await expect.element(page.getByRole("option", { name: "自定义指令" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(state.settings.branchNamingMode).toBe("semantic");
  expect(screen.container.textContent).not.toMatch(/When you return|Before the cache/);
  await screen.getByRole("combobox", { name: "压缩空闲对话" }).click();
  await expect.element(page.getByRole("option", { name: "返回时", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: "缓存到期前（测试版）", exact: true }))
    .toBeVisible();
  await expect.element(page.getByRole("option", { name: "从不", exact: true })).toBeVisible();
});

it("translates mixed branch naming and background profile selections", async () => {
  using _settings = chineseSettings();
  state.mixed = true;
  await using screen = await render(
    <SettingsFixture>
      <BranchNamingSettings />
      <BackgroundActivitySettingsRow />
    </SettingsFixture>,
  );
  await expect
    .element(screen.getByRole("combobox", { name: "工作树分支命名" }))
    .toHaveTextContent("不一致");
  await expect
    .element(screen.getByRole("combobox", { name: "后台活动配置" }))
    .toHaveTextContent("不一致");
});

it("shows the singular provider interval and one bottom edge around the last toggle row", async () => {
  state.mixed = false;
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    backgroundActivity: {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { providerHealthRefreshInterval: Duration.seconds(1) },
    },
  };
  await page.viewport(1100, 800);
  await using _screen = await render(
    <SettingsFixture>
      <BackgroundActivityAdvancedDialog open onOpenChange={() => undefined} />
    </SettingsFixture>,
  );
  const interval = page
    .getByLabelText("Provider health interval in seconds", { exact: true })
    .element();
  const group = interval.closest('[data-slot="number-field"]')!;
  expect(group.parentElement!.nextElementSibling?.textContent).toBe("second");
  const label = page
    .getByText("Pause on client low power", { exact: true })
    .element()
    .closest("label")!;
  expect(getComputedStyle(label).borderBottomWidth).toBe("0px");
  await page.viewport(600, 800);
  await expect.poll(() => getComputedStyle(label).borderBottomWidth).toBe("1px");
});
