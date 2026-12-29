import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isWebhookDedupeTemplate } from "@t3tools/contracts";
import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import {
  EnvironmentId,
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  type ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskThreadMode,
  type ScheduledTaskSendMode,
  type ScheduledTaskUpsertSchedule,
  scheduledTaskThreadMode,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookDedupeDraft,
  webhookDedupeDraftChanged,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookDedupeDraft,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";

import type { ResolvedSettingsScope } from "./settingsScope";
import { translate } from "../../i18n/language";
import { formatRelativeTime } from "../../timestampFormat";

export function matchesScheduledTaskScope(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): boolean {
  if (scope.kind === "unavailable" || !scope.environmentIds.includes(environmentId)) return false;
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
  }
  return true;
}

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeScheduledTaskId = Schema.decodeUnknownOption(ScheduledTaskId);

export function validateScheduledTasksSearch(raw: Record<string, unknown>): {
  environmentId?: EnvironmentId | undefined;
  taskId?: ScheduledTaskId | undefined;
} {
  return {
    ...(Object.hasOwn(raw, "environmentId")
      ? { environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)) }
      : {}),
    ...(Object.hasOwn(raw, "taskId")
      ? { taskId: Option.getOrUndefined(decodeScheduledTaskId(raw.taskId)) }
      : {}),
  };
}

export type ScheduleMode = "fixed" | "interval" | "once" | "webhook";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";

export interface DraftState extends WebhookDedupeDraft {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalMinutes: string;
  readonly runAtLocal: string;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  readonly projectId: string;
  readonly threadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly sendMode: ScheduledTaskSendMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly gateScript: string;
  readonly signatureEnabled: boolean;
  readonly signatureHeader: string;
  readonly signatureEncoding: "hex" | "base64";
  readonly signaturePrefix: string;
  /** Write-only: empty keeps the secret already stored on the server. */
  readonly signatureSecret: string;
  readonly maxDeliveryAgeMinutes: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
}

export const WEBHOOK_SIGNATURE_DEFAULTS = {
  signatureHeader: "x-hub-signature-256",
  signatureEncoding: "hex",
  signaturePrefix: "sha256=",
} as const;

export function webhookDraftErrors(
  draft: DraftState,
  t: (key: string, values?: Readonly<Record<string, string | number>>) => string = translate.bind(
    null,
    "en",
  ),
) {
  if (draft.scheduleMode !== "webhook") return [];
  if (parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes) === undefined)
    return [
      {
        title: t("Invalid age limit"),
        description: t("Enter whole minutes from 1 to {limit}, or leave it blank.", {
          limit: MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
        }),
      },
    ];
  const errors: Array<{ title: string; description: string }> = [];
  for (const [label, value] of [
    ["Duplicate request key", draft.replayKey],
    ["Coalesce key", draft.coalesceKey],
  ] as const) {
    if (value.trim() && !isWebhookDedupeTemplate(value.trim()))
      errors.push({
        title: t("Invalid webhook settings"),
        description: t("{name} must contain a valid request placeholder.", { name: t(label) }),
      });
  }
  const window = draft.coalesceWindowSeconds.trim();
  if (window && (!Number.isInteger(Number(window)) || Number(window) < 10 || Number(window) > 3600))
    errors.push({
      title: t("Invalid webhook settings"),
      description: t("Coalesce window must be whole seconds from 10 to 3600."),
    });
  return errors;
}

export function webhookDeliveryLabel(delivery: {
  readonly outcome: string;
  readonly pendingWindow?: boolean | undefined;
}) {
  if (delivery.outcome === "accepted") return delivery.pendingWindow ? "Opened window" : "Ran";
  const labels: Record<string, string> = {
    dispatch_failed: "Run failed",
    duplicate: "Duplicate",
    coalesced: "Coalesced",
    filtered: "Filtered",
    rejected_signature: "Bad signature",
    disabled: "Task paused",
    rate_limited: "Rate limited",
    expired: "Too old",
  };
  return labels[delivery.outcome] ?? delivery.outcome.replaceAll("_", " ");
}

export function scheduleFromDraft(
  draft: DraftState,
  sendWebhookSettings = false,
): ScheduledTaskUpsertSchedule | null {
  if (draft.scheduleMode === "webhook") {
    if (webhookDraftErrors(draft).length > 0) return null;
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    const coalesceWindowSeconds = draft.coalesceWindowSeconds.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (maxDeliveryAgeMinutes === undefined) return null;
    const sendFilters =
      sendWebhookSettings || webhookFilterDraftsChanged(draft.savedFilters, draft.filters);
    const parsedFilters = sendFilters ? parseWebhookFilterDrafts(draft.filters) : null;
    if (parsedFilters !== null && !("filters" in parsedFilters)) return null;
    const secret = draft.signatureSecret.trim();
    return {
      type: "webhook",
      signature: draft.signatureEnabled
        ? {
            header: draft.signatureHeader.trim(),
            encoding: draft.signatureEncoding,
            prefix: draft.signaturePrefix,
            ...(secret ? { secret } : {}),
          }
        : null,
      maxDeliveryAgeMinutes,
      ...(sendWebhookSettings || webhookDedupeDraftChanged(draft)
        ? {
            dedupe: {
              ...(replayKey ? { replayKey } : {}),
              ...(coalesceKey ? { coalesceKey } : {}),
              ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
            },
          }
        : {}),
      // Only edited filters are sent; the server keeps the stored ones otherwise.
      ...(parsedFilters !== null ? { filters: parsedFilters.filters } : {}),
    };
  }
  if (draft.scheduleMode === "interval") {
    const everyMs = Math.round(Number(draft.intervalMinutes) * 60_000);
    return { type: "interval", everyMs };
  }
  if (draft.scheduleMode === "once") {
    const runAt = new Date(draft.runAtLocal).getTime();
    return Number.isFinite(runAt) ? { type: "once", runAt: new Date(runAt).toISOString() } : null;
  }
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay || "09:00",
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
  };
}

export function isFutureRunAt(runAt: string): boolean {
  return Date.parse(runAt) > Date.now();
}

export function localDateTimeInputValue(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const filters = webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined);
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode:
      schedule.type === "fixed_time"
        ? "fixed"
        : schedule.type === "interval"
          ? "interval"
          : schedule.type === "once"
            ? "once"
            : "webhook",
    intervalMinutes:
      schedule.type === "interval" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    runAtLocal: schedule.type === "once" ? localDateTimeInputValue(schedule.runAt) : "",
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    weekdays,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    sendMode: task.sendMode,
    workspaceMode: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "main",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    gateScript: task.gateScript ?? "",
    ...(schedule.type === "webhook" && schedule.signature !== null
      ? {
          signatureEnabled: true,
          signatureHeader: schedule.signature.header,
          signatureEncoding: schedule.signature.encoding,
          signaturePrefix: schedule.signature.prefix,
        }
      : { signatureEnabled: false, ...WEBHOOK_SIGNATURE_DEFAULTS }),
    signatureSecret: "",
    ...webhookDedupeDraft(schedule.type === "webhook" ? schedule.dedupe : undefined),
    maxDeliveryAgeMinutes:
      schedule.type === "webhook" && schedule.maxDeliveryAgeMinutes != null
        ? String(schedule.maxDeliveryAgeMinutes)
        : "",
    filters,
    savedFilters: filters,
  };
}

type DraftField = keyof DraftState;

export interface RebasedTaskDraft {
  readonly base: DraftState;
  readonly draft: DraftState;
}

const sameDraftValue = (left: unknown, right: unknown) =>
  JSON.stringify(left, (_key, value) => (value instanceof Set ? [...value].toSorted() : value)) ===
  JSON.stringify(right, (_key, value) => (value instanceof Set ? [...value].toSorted() : value));

const takeRemoteFields = (
  session: RebasedTaskDraft,
  keys: ReadonlyArray<DraftField>,
  remote: DraftState,
): RebasedTaskDraft => {
  const values: Partial<DraftState> = {};
  for (const key of keys) {
    (values as Record<string, unknown>)[key] = remote[key];
  }
  return { base: { ...session.base, ...values }, draft: { ...session.draft, ...values } };
};

const rebaseDraftGroups = (
  groups: ReadonlyArray<ReadonlyArray<DraftField>>,
  session: RebasedTaskDraft,
  remote: DraftState,
): RebasedTaskDraft => {
  let rebased = session;
  for (const keys of groups) {
    if (keys.some((key) => !sameDraftValue(session.base[key], session.draft[key]))) {
      const baseline = keys.find((key) => String(key).startsWith("saved"));
      if (baseline !== undefined) {
        rebased = {
          base: rebased.base,
          draft: { ...rebased.draft, [baseline]: remote[baseline] },
        };
      }
      continue;
    }
    if (keys.every((key) => sameDraftValue(session.base[key], remote[key]))) continue;
    rebased = takeRemoteFields(rebased, keys, remote);
  }
  return rebased;
};

export function rebaseTaskDraft(session: RebasedTaskDraft, task: ScheduledTask): RebasedTaskDraft {
  const remote = taskToDraft(task);
  let next = rebaseDraftGroups(
    [
      ["title"],
      ["prompt"],
      ["enabled"],
      ["runtimeMode"],
      ["interactionMode"],
      ["sendMode"],
      ["gateScript"],
      ["modelSelection"],
    ],
    session,
    remote,
  );
  const destinationGroups: ReadonlyArray<ReadonlyArray<DraftField>> =
    remote.projectId === session.base.projectId &&
    session.draft.projectId === session.base.projectId
      ? [
          ["projectId", "threadId", "threadMode"],
          ["workspaceMode", "baseRef", "startFromOrigin", "existingWorktreePath"],
        ]
      : [
          [
            "projectId",
            "threadId",
            "threadMode",
            "workspaceMode",
            "baseRef",
            "startFromOrigin",
            "existingWorktreePath",
          ],
        ];
  next = rebaseDraftGroups(destinationGroups, next, remote);
  const scheduleGroups: ReadonlyArray<ReadonlyArray<DraftField>> = [
    ["timeOfDay"],
    ["runAtLocal"],
    ["weekdays"],
    ["intervalMinutes"],
    [
      "signatureEnabled",
      "signatureHeader",
      "signatureEncoding",
      "signaturePrefix",
      "signatureSecret",
    ],
    ["maxDeliveryAgeMinutes"],
    ["replayKey", "savedReplayKey"],
    ["coalesceKey", "savedCoalesceKey"],
    ["coalesceWindowSeconds", "savedCoalesceWindowSeconds"],
    ["filters", "savedFilters"],
  ];
  if (
    next.base.scheduleMode === next.draft.scheduleMode &&
    next.draft.scheduleMode === remote.scheduleMode
  ) {
    return rebaseDraftGroups(scheduleGroups, next, remote);
  }
  const keys: ReadonlyArray<DraftField> = ["scheduleMode", ...scheduleGroups.flat()];
  return keys.every((key) => sameDraftValue(next.base[key], next.draft[key]))
    ? takeRemoteFields(next, keys, remote)
    : next;
}

export function moveDraftToThread(
  draft: DraftState,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): DraftState {
  return {
    ...draft,
    threadId: thread.id,
    projectId: thread.projectId,
    threadMode: draft.threadMode === "new_thread" ? "continue" : draft.threadMode,
  };
}

export function unbindDraftFromThread(draft: DraftState): DraftState {
  if (!draft.threadId) return draft;
  return {
    ...draft,
    threadId: "",
    ...(draft.workspaceMode === "root"
      ? { workspaceMode: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(
  draft: DraftState,
  projectId: string,
  saved?: ScheduledTask | null,
): DraftState {
  if (projectId === draft.projectId) return draft;
  if (saved && projectId === saved.projectId) {
    const { workspaceMode, baseRef, startFromOrigin, existingWorktreePath, threadId } =
      taskToDraft(saved);
    const restored = {
      ...draft,
      projectId,
      workspaceMode,
      baseRef,
      startFromOrigin,
      existingWorktreePath,
      threadId,
    };
    return draft.threadMode === "new_thread" ? unbindDraftFromThread(restored) : restored;
  }
  return { ...unbindDraftFromThread(draft), projectId, baseRef: "", existingWorktreePath: "" };
}

export function matchesDestinationQuery(title: string, query: string): boolean {
  const search = query.trim().toLocaleLowerCase();
  const lower = title.toLocaleLowerCase();
  return lower.includes(search) || lower.normalize("NFC").includes(search.normalize("NFC"));
}

export function scheduledTaskDestinationThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly currentThreadId: ThreadId | null;
    readonly query: string;
  },
): ReadonlyArray<EnvironmentThreadShell> {
  return filterSearchableThreads(threads)
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        thread.projectId === target.projectId &&
        thread.id !== target.currentThreadId &&
        threadTitleMatchesQuery(thread.title, target.query),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/**
 * A new task's project: a pinned open project, then any open one. An archived
 * project only when Settings is scoped to it, so that scope can still save.
 */
export function defaultScheduledTaskProjectId<
  TProject extends {
    readonly id: ProjectId;
    readonly pinnedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(scopedProjects: ReadonlyArray<TProject>, scope: ResolvedSettingsScope): ProjectId | "" {
  const open = scopedProjects.filter((project) => project.archivedAt == null);
  const scopedToProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    (
      open.find((project) => project.pinnedAt != null) ??
      open[0] ??
      (scopedToProject ? scopedProjects[0] : undefined)
    )?.id ?? ""
  );
}

type MessageResolver = (key: string, values?: Readonly<Record<string, string | number>>) => string;

export function scheduledRelativeLabel(
  value: string | null,
  nowMs: number,
  resolve: MessageResolver = (key, values) => translate("en", key, values),
): string {
  if (!value) return resolve("Not scheduled");
  const diffMs = new Date(value).getTime() - nowMs;
  if (diffMs <= 0) {
    const relative = formatRelativeTime(value, nowMs);
    if (!relative) return resolve("Not scheduled");
    return relative.suffix
      ? resolve("{time} ago", { time: relative.value })
      : resolve(relative.value);
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return resolve("in under a minute");
  if (minutes < 60) return resolve("in {minutes}m", { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return resolve("in {hours}h", { hours });
  return resolve("in {days}d", { days: Math.round(hours / 24) });
}
