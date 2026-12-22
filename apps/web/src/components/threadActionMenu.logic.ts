import type { ContextMenuItem, KeybindingCommand } from "@t3tools/contracts";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { translate, type Language } from "../i18n/language";

function localizeActionMenuItems<Action extends string>(
  items: ReadonlyArray<ContextMenuItem<Action>>,
  language: Language,
): ReadonlyArray<ContextMenuItem<Action>> {
  return items.map((item) => ({
    ...item,
    label: translate(language, item.label),
    ...(item.children ? { children: localizeActionMenuItems(item.children, language) } : {}),
  }));
}

export function formatSnoozePresetMenuLabel(preset: SnoozePreset, language: Language): string {
  const duration = preset.label.match(/^In (\d+) (minutes?|hours?|days?)$/);
  const label = duration
    ? translate(language, `In {count} ${duration[2]}`, { count: duration[1]! })
    : translate(language, preset.label);
  return preset.whenLabel ? `${label} (${preset.whenLabel})` : label;
}

export type ThreadActionMenuId =
  | "organize"
  | "find"
  | "new-thread-on-branch"
  | "filter-by-project"
  | "move-to-project"
  | "turn-into-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "omo-history"
  | "omo-history-export"
  | "native-handoff"
  | "native-handoff:local"
  | "native-handoff:model"
  | "share-guest"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "archive"
  | "delete";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(
  options: {
    readonly hasPath: boolean;
    readonly hasBranch: boolean;
    readonly hasProject: boolean;
  },
  language: Language = "en",
): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return localizeActionMenuItems<DraftActionMenuId>(
    [
      {
        id: "copy",
        label: "Copy",
        icon: "copy",
        disabled: !options.hasPath && !options.hasBranch,
        children: [
          ...(options.hasPath ? [{ id: "copy-path" as const, label: "Path", icon: "folder" }] : []),
          ...(options.hasBranch
            ? [{ id: "copy-branch" as const, label: "Branch", icon: "git-branch" }]
            : []),
        ],
      },
      ...(options.hasProject
        ? [{ id: "project-settings" as const, label: "Project settings", icon: "settings" }]
        : []),
      {
        id: "discard",
        label: "Discard draft",
        icon: "trash",
        destructive: true,
        separatorBefore: true,
      },
    ],
    language,
  );
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly canTriage?: boolean;
  readonly sidebar?: boolean;
  readonly shortcutLabel?: (command: KeybindingCommand) => string | null;
  readonly canFind?: boolean;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  readonly hasCompletedRun: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Guest links need their own grant, so the caller checks it instead of `canOperate`. */
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  readonly canMoveToProject?: boolean;
  readonly canUseOmoHistory?: boolean;
  readonly canNativeHandoff?: boolean;
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  return ![
    "find",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "share-guest",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

export function isThreadTriageAction(action: string): boolean {
  return (
    ["settle", "unsettle", "snooze", "unsnooze"].includes(action) || action.startsWith("snooze:")
  );
}

/**
 * The server marks unread against the latest run's completion, but a stopped run and a scheduled
 * check that said nothing never read as unread, so neither can be marked unread.
 */
export function canMarkLatestRunUnread(
  run: { readonly status: string; readonly completedAt?: string | null } | null | undefined,
  source?: { readonly latestRunQuiet?: boolean | undefined } | undefined,
): boolean {
  return (
    run?.completedAt != null &&
    run.status !== "interrupted" &&
    run.status !== "cancelled" &&
    source?.latestRunQuiet !== true
  );
}

export const THREAD_ACTION_SHORTCUTS: Partial<Record<ThreadActionMenuId, KeybindingCommand>> = {
  settle: "thread.settle",
  unsettle: "thread.settle",
  pin: "thread.pin",
  unpin: "thread.pin",
};

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
  language: Language = "en",
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const actions: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canFind
      ? [{ id: "find" as const, label: "Find in thread", icon: "text-search" }]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: translate(language, "New thread on {branch}", { branch: state.branch }),
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: "Unpin thread", icon: "pin-off" }
            : { id: "pin" as const, label: "Pin thread", icon: "pin" },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? { id: "unsettle" as const, label: "Un-settle thread", icon: "circle-check" }
            : { id: "settle" as const, label: "Settle thread", icon: "circle-check" },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: "Wake thread", icon: "clock" }
            : {
                id: "snooze" as const,
                label: "Snooze",
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: [
                  ...state.snoozePresets.map((preset) => ({
                    id: `snooze:${preset.id}` as const,
                    label: formatSnoozePresetMenuLabel(preset, language),
                  })),
                  {
                    id: "snooze:custom" as const,
                    label: "Custom…",
                    separatorBefore: state.snoozePresets.length > 0,
                  },
                ],
              },
        ]
      : []),
    { id: "rename", label: "Rename thread", icon: "pencil", separatorBefore: true },
    ...(state.canMoveToProject
      ? [
          {
            id: "move-to-project" as const,
            label: "Move to project…",
            icon: "folder-tree",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle ? "Regenerating…" : "Regenerate title",
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: "Mark unread", icon: "mail-open" }]
      : []),
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? "Show all projects"
              : translate(language, "Filter by {project}", { project: state.projectFilter.label }),
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: "Turn into project",
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(!state.sidebar && state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: "Auto-settle behavior",
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: "Follow settings",
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: "Never",
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
    ...(state.canUseOmoHistory
      ? [
          {
            id: "omo-history" as const,
            label: "Session history…",
            icon: "history",
            separatorBefore: true,
          },
          { id: "omo-history-export" as const, label: "Export HTML", icon: "download" },
        ]
      : []),
    ...(state.canNativeHandoff
      ? [
          {
            id: "native-handoff" as const,
            label: "Export Oh My Pi handoff",
            icon: "download",
            separatorBefore: true,
            children: [
              {
                id: "native-handoff:local" as const,
                label: "Save a brief file only (requires Oh My Pi 19.8.6 or newer)",
              },
              {
                id: "native-handoff:model" as const,
                label: "Generate handoff with the model (compacts this conversation)",
              },
            ],
          },
        ]
      : []),
    { id: "copy-thread", label: "Copy link", icon: "message-square", separatorBefore: true },
    {
      id: "copy",
      label: "Copy other",
      icon: "copy",
      children: [
        { id: "copy-path", label: "Path", icon: "folder" },
        ...(state.branch
          ? [{ id: "copy-branch" as const, label: "Branch", icon: "git-branch" }]
          : []),
        { id: "copy-thread-id", label: "Thread ID", icon: "hash" },
      ],
    },
    { id: "project-settings", label: "Project settings", icon: "settings" },
    {
      id: "archive",
      label: "Archive thread",
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: "Delete",
      destructive: true,
      icon: "trash",
    },
  ];
  const items = actions.map((item) => {
    const command = THREAD_ACTION_SHORTCUTS[item.id];
    const detail = command && state.shortcutLabel?.(command);
    return detail ? { ...item, detail } : item;
  });
  const enabled = state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id) && !(state.canTriage && isThreadTriageAction(item.id))
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
                : {}),
            }
          : item,
      );
  if (!state.sidebar) return localizeActionMenuItems(enabled, language);
  const organize = new Set<ThreadActionMenuId>([
    "move-to-project",
    "turn-into-project",
    "project-settings",
    "filter-by-project",
    "regenerate-title",
    "omo-history",
    "omo-history-export",
    "native-handoff",
  ]);
  const children = enabled.filter((item) => organize.has(item.id));
  const compact = enabled.filter((item) => !organize.has(item.id));
  compact.splice(
    compact.findIndex((item) => item.id === "copy-thread"),
    0,
    ...(children.length > 1
      ? [{ id: "organize" as const, label: "Organize", icon: "folder", children }]
      : children),
  );
  return localizeActionMenuItems(compact, language);
}
