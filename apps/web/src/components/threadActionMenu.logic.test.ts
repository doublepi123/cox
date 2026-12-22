import { describe, expect, it } from "vite-plus/test";

import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  formatSnoozePresetMenuLabel,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("shows bindings only for the open thread and preserves permissions in Organize", () => {
    const state = {
      ...baseState,
      sidebar: true,
      canOperate: false,
      isPinned: true,
      canMoveToProject: true,
    };
    const other = buildThreadActionMenuItems(state);
    expect(other.find((item) => item.id === "unpin")?.detail).toBeUndefined();
    const open = buildThreadActionMenuItems({
      ...state,
      shortcutLabel: (command) => (command === "thread.pin" ? "Ctrl+P" : null),
    });
    expect(open.find((item) => item.id === "unpin")).toMatchObject({
      detail: "Ctrl+P",
      disabled: true,
    });
    expect(open.some((item) => item.id === "auto-settle")).toBe(false);
    const children = open.find((item) => item.id === "organize")?.children;
    expect(children?.find((item) => item.id === "move-to-project")?.disabled).toBe(true);
    expect(children?.find((item) => item.id === "project-settings")?.disabled).toBeFalsy();
  });

  it("localizes the thread menu and its children without translating project or branch names", () => {
    const items = buildThreadActionMenuItems(
      {
        ...baseState,
        branch: "feature/Copy",
        projectFilter: { label: "Settings", isActive: false },
        canFind: true,
        canTurnIntoProject: true,
        canMoveToProject: true,
      },
      "zh",
    );
    expect(items.map((item) => item.label)).toEqual([
      "在对话中查找",
      "在分支 feature/Copy 上新建对话",
      "置顶对话",
      "搞定",
      "稍后处理",
      "重命名对话",
      "移动到项目…",
      "重新生成标题",
      "标为未读",
      "仅显示项目 Settings",
      "转换为项目",
      "自动标为已搞定",
      "复制链接",
      "复制其他内容",
      "项目设置",
      "存档对话",
      "删除",
    ]);
    expect(items.find((item) => item.id === "snooze")?.children?.map((item) => item.label)).toEqual(
      ["1 小时后 (3:00 PM)", "自定义…"],
    );
    expect(
      items.find((item) => item.id === "auto-settle")?.children?.map((item) => item.label),
    ).toEqual(["跟随设置", "从不"]);
    expect(items.find((item) => item.id === "copy")?.children?.map((item) => item.label)).toEqual([
      "路径",
      "分支",
      "对话 ID",
    ]);
  });

  it("localizes reversed actions while preserving permissions", () => {
    const items = buildThreadActionMenuItems(
      {
        ...baseState,
        canOperate: false,
        isPinned: true,
        isSettled: true,
        isSnoozed: true,
        isRegeneratingTitle: true,
        projectFilter: { label: "project", isActive: true },
      },
      "zh",
    );
    expect(items.find((item) => item.id === "unpin")).toMatchObject({
      label: "取消置顶对话",
      disabled: true,
    });
    expect(items.find((item) => item.id === "unsettle")?.label).toBe("恢复对话");
    expect(items.find((item) => item.id === "unsnooze")?.label).toBe("唤醒对话");
    expect(items.find((item) => item.id === "regenerate-title")?.label).toBe("正在重新生成…");
    expect(items.find((item) => item.id === "filter-by-project")?.label).toBe("显示所有项目");
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canMoveToProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "move-to-project")?.disabled).toBe(true);
  });

  it("requires operate permission to move a thread", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canMoveToProject: true,
    });
    expect(items.find((item) => item.id === "move-to-project")?.disabled).toBe(true);
  });

  it("offers localized session history and HTML export only to threads that support history", () => {
    expect(
      buildThreadActionMenuItems(baseState).some((item) => item.id.startsWith("omo-history")),
    ).toBe(false);
    const items = buildThreadActionMenuItems(
      { ...baseState, isRunning: true, canUseOmoHistory: true },
      "zh",
    );
    expect(
      items
        .filter((item) => item.id.startsWith("omo-history"))
        .map(({ id, label, disabled }) => ({ id, label, disabled })),
    ).toEqual([
      { id: "omo-history", label: "会话历史…", disabled: undefined },
      { id: "omo-history-export", label: "导出 HTML", disabled: undefined },
    ]);
    const readOnly = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canUseOmoHistory: true,
    });
    expect(
      readOnly.filter((item) => item.id.startsWith("omo-history")).map((item) => item.disabled),
    ).toEqual([true, true]);
  });

  it("offers native handoff export only when the provider capability allows it", () => {
    expect(buildThreadActionMenuItems(baseState).some((item) => item.id === "native-handoff")).toBe(
      false,
    );
    const english = buildThreadActionMenuItems({ ...baseState, canNativeHandoff: true });
    expect(
      english.find((item) => item.id === "native-handoff")?.children?.map((item) => item.label),
    ).toEqual([
      "Save a brief file only (requires Oh My Pi 19.8.6 or newer)",
      "Generate handoff with the model (compacts this conversation)",
    ]);
    const items = buildThreadActionMenuItems({ ...baseState, canNativeHandoff: true }, "zh");
    expect(items.find((item) => item.id === "native-handoff")).toMatchObject({
      label: "导出 Oh My Pi 交接",
      children: [
        { id: "native-handoff:local", label: "仅保存交接文件（需要 Oh My Pi 19.8.6 或更高版本）" },
        { id: "native-handoff:model", label: "用模型生成交接（会压缩当前对话上下文）" },
      ],
    });
    const readOnly = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canNativeHandoff: true,
    });
    const item = readOnly.find((candidate) => candidate.id === "native-handoff");
    expect(item?.disabled).toBe(true);
    expect(item?.children?.map((child) => child.disabled)).toEqual([true, true]);
  });
});

describe("draft menu localization", () => {
  it("translates both the draft actions and copy submenu", () => {
    const items = buildDraftActionMenuItems(
      { hasPath: true, hasBranch: true, hasProject: true },
      "zh",
    );
    expect(items.map((item) => item.label)).toEqual(["复制", "项目设置", "丢弃草稿"]);
    expect(items[0]?.children?.map((item) => item.label)).toEqual(["路径", "分支"]);
  });
});

describe("snooze label localization", () => {
  it.each([
    ["In 30 minutes", "30 分钟后"],
    ["In 1 hour", "1 小时后"],
    ["In 3 hours", "3 小时后"],
    ["In 1 day", "1 天后"],
    ["In 2 days", "2 天后"],
    ["Tomorrow", "明天"],
    ["Next Monday", "下周一"],
  ])("translates %s while preserving the displayed wake time", (label, translated) => {
    const preset = { ...baseState.snoozePresets[0]!, label };
    expect(formatSnoozePresetMenuLabel(preset, "zh")).toBe(`${translated} (3:00 PM)`);
    expect(formatSnoozePresetMenuLabel(preset, "en")).toBe(`${label} (3:00 PM)`);
  });
});

it.each([
  ["while the thread is running", { isRunning: true }],
  ["before any run has completed", { hasCompletedRun: false }],
])("omits mark unread %s", (_, overrides) => {
  const items = buildThreadActionMenuItems({ ...baseState, ...overrides });
  expect(items.map((item) => item.id)).not.toContain("mark-unread");
});

describe("canMarkLatestRunUnread", () => {
  const completed = { status: "completed", completedAt: "2026-01-01T00:00:00.000Z" };

  it("does not offer Mark unread after a scheduled check that said nothing", () => {
    expect(canMarkLatestRunUnread(completed)).toBe(true);
    expect(canMarkLatestRunUnread(completed, { latestRunQuiet: false })).toBe(true);
    expect(canMarkLatestRunUnread(completed, { latestRunQuiet: true })).toBe(false);
    expect(canMarkLatestRunUnread({ ...completed, status: "interrupted" })).toBe(false);
  });
});
