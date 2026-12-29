import {
  isOrchestrationV2WorkActive,
  isToolLifecycleItemType,
  type AssetImageDimensions,
  type AssetResource,
  type RuntimeItemStatus,
  type ToolActivitySource,
  type ToolActivitySurface,
  type ToolActivityIcon,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import {
  resolveT3McpSummaryAction,
  resolveT3McpToolDefinition,
  type T3McpToolDefinition,
  type T3McpToolSummaryAction,
} from "@t3tools/shared/t3McpToolPresentation";
import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import { resolveMediaSource } from "@t3tools/client-runtime/media-source";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { viewedImageMarkdownSource } from "@t3tools/shared/markdownLinks";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { formatPercent, formatTokens } from "@t3tools/shared/usageFormat";
import {
  classifyToolActivity,
  collectToolFilePaths,
  fileChangeOperation,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivity";
import { toolOutputIndicatesFailure } from "@t3tools/shared/toolOutput";
import { mFallback, msg, part, plural, type M } from "gt-i18n";

import {
  summarizeT3ToolCalls,
  t3ToolOutcomeLabel,
  t3ToolResultIndicatesFailure,
  type T3ToolSummaryCall,
} from "@t3tools/client-runtime/t3ToolSummary";

export type WorkLogToolLifecycleStatus = RuntimeItemStatus | "stopped" | "idle";

export function toolItemForDisplay(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "command_execution":
    case "dynamic_tool": {
      const { output: _output, ...displayItem } = item;
      return displayItem;
    }
    case "file_change": {
      const { diffStr, oldStr: _oldStr, newStr: _newStr, ...displayItem } = item;
      // A failed edit's diffStr holds the provider's error, not a diff.
      return item.status === "failed" && diffStr?.trim()
        ? { ...displayItem, diffStr }
        : displayItem;
    }
    default:
      return item;
  }
}

type CompactionLabelItem = Pick<
  Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
  "status" | "driver" | "title" | "beforeTokenCount" | "afterTokenCount"
>;

const compactionFormatters = new Map<string, Intl.NumberFormat>();

function formatCompactionTokens(value: number, locale = "en-US"): string {
  let formatter = compactionFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
    compactionFormatters.set(locale, formatter);
  }
  return formatter.format(value);
}

export interface ContextCompactionTokenCounts {
  readonly before: string;
  readonly after: string;
  readonly saved?: string;
}

export function contextCompactionTokenCounts(
  item: CompactionLabelItem,
  locale?: string,
): ContextCompactionTokenCounts | null {
  const { beforeTokenCount: before, afterTokenCount: after } = item;
  if (item.status !== "completed" || before === undefined || after === undefined) return null;
  const omp = item.driver === "omp";
  const format = omp ? formatCompactionTokens : formatTokens;
  return {
    before: format(before, locale),
    after: format(after, locale),
    ...(omp && before > after
      ? { saved: formatPercent((before - after) / before, 0, locale) }
      : {}),
  };
}

function completedCompactionTitle(item: CompactionLabelItem, idleTitle?: string) {
  if (item.driver === "omp" && item.status === "completed") {
    switch (item.title) {
      case "Context compaction skipped":
      case "Context compaction fallback":
        return item.title;
      case "Context compacted · Shake":
      case "Context compacted · Spotlight":
        return idleTitle ? item.title.replace("Context compacted", idleTitle) : item.title;
    }
  }
  return idleTitle;
}

export function completedContextCompaction(
  item: CompactionLabelItem,
  locale?: string,
  idleTitle?: string,
) {
  const title = completedCompactionTitle(item, idleTitle);
  const tokenCounts = contextCompactionTokenCounts(item, locale);
  const heading = title ?? "Context compacted";
  const saved = tokenCounts?.saved ? ` (-${tokenCounts.saved})` : "";
  return {
    ...(title ? { title } : {}),
    tokenCounts,
    label: tokenCounts
      ? `${heading} ${tokenCounts.before} → ${tokenCounts.after} tokens${saved}`
      : heading,
  };
}

export function contextCompactionLabel(item: CompactionLabelItem, locale?: string): string {
  if (item.status === "failed") return "Context compaction failed";
  if (item.status === "cancelled" || item.status === "interrupted")
    return "Context compaction stopped";
  if (isOrchestrationV2WorkActive(item.status)) return "Compacting context";
  return completedContextCompaction(item, locale).label;
}

export function providerErrorPresentation(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>,
  resolve: M = mFallback,
  locale?: string,
): { readonly label: string; readonly detail: string } {
  if (item.retry === undefined) {
    return {
      label:
        item.failure.class === "usage_limit"
          ? resolve(msg("Usage limit reached"))
          : item.title?.trim() || resolve(msg("Provider error")),
      detail: item.failure.message,
    };
  }
  const progress =
    item.retry.maxAttempts === null
      ? `${item.retry.attempt}`
      : `${item.retry.attempt}/${item.retry.maxAttempts}`;
  const counts = { progress, attempt: item.retry.attempt };
  const label =
    item.status === "running"
      ? resolve(msg`Retrying provider (${{ progress }})`)
      : item.status === "completed"
        ? resolve(
            msg`${plural(
              { attempt: counts.attempt },
              {
                one: part`Provider recovered (${{ progress: counts.progress }} retry)`,
                other: part`Provider recovered (${{ progress: counts.progress }} retries)`,
              },
            )}`,
          )
        : item.status === "failed"
          ? item.failure.class === "usage_limit"
            ? resolve(
                msg`${plural(
                  { attempt: counts.attempt },
                  {
                    one: part`Usage limit reached after ${{ progress: counts.progress }} retry`,
                    other: part`Usage limit reached after ${{ progress: counts.progress }} retries`,
                  },
                )}`,
              )
            : resolve(
                msg`${plural(
                  { attempt: counts.attempt },
                  {
                    one: part`Provider error after ${{ progress: counts.progress }} retry`,
                    other: part`Provider error after ${{ progress: counts.progress }} retries`,
                  },
                )}`,
              )
          : resolve(msg`Provider retry stopped (${{ progress }})`);
  const retryDelay =
    item.status === "running" && item.retry.retryDelayMs !== null && item.retry.retryDelayMs > 0
      ? item.retry.retryDelayMs < 1_000
        ? ` ${resolve(msg`Retrying in ${{ delay: item.retry.retryDelayMs }}ms.`)}`
        : ` ${resolve(
            msg`Retrying in ${{ delay: new Intl.NumberFormat(locale ?? "en-US", { maximumFractionDigits: 1, useGrouping: false }).format(item.retry.retryDelayMs / 1_000) }}s.`,
          )}`
      : "";
  return {
    label,
    detail: `${item.failure.message}${retryDelay}`,
  };
}

export interface WorkLogPresentationEntry {
  readonly questionAnswer?: import("@t3tools/contracts").UserInputAttachmentAnswerPayload;
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly tone: "thinking" | "tool" | "info" | "error";
  readonly command?: string;
  readonly rawCommand?: string;
  readonly detail?: string;
  readonly viewedImagePath?: string;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly toolTitle?: string;
  readonly toolData?: unknown;
  readonly requestKind?: string;
  readonly itemType?: OrchestrationV2TurnItem["type"];
  readonly toolLifecycleStatus?: WorkLogToolLifecycleStatus;
  readonly structuredPayload?: OrchestrationV2TurnItem;
  readonly toolSource?: ToolActivitySource;
  readonly toolSurface?: ToolActivitySurface;
  readonly toolIcon?: ToolActivityIcon;
}

export type ToolGroupAction =
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "read"
  | "edit"
  | "command"
  | "thread-create"
  | "browser"
  | "device"
  | "file-search"
  | "code-search"
  | "search"
  | "other"
  | "update";

export type ToolGroupSummaryKind =
  | "pull-request"
  | ToolGroupAction
  | "dynamic-tool"
  | "reasoning"
  | "agent-tool"
  | "tone-tool"
  | "mixed";

export function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

function workEntryToolName(
  entry: Pick<WorkLogPresentationEntry, "label" | "toolTitle" | "toolData" | "structuredPayload">,
): string | undefined {
  const item = entry.structuredPayload;
  if (item?.type === "dynamic_tool" && item.toolName) return item.toolName;
  const data = asRecord(entry.toolData);
  if (typeof data?.server === "string" && typeof data.tool === "string") {
    return `${data.server}.${data.tool}`;
  }
  if (typeof data?.toolName === "string") return data.toolName;
  return resolveT3McpToolDefinition(entry.toolTitle) ? entry.toolTitle : entry.label;
}

function workEntryToolInput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.input
    : (data?.arguments ?? data?.input ?? data?.rawInput);
}

function workEntryToolOutput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.output
    : (data?.output ?? data?.result ?? data?.rawOutput ?? data?.content);
}

function resolveT3McpToolPresentation(
  definition: T3McpToolDefinition | null,
  status: string | undefined,
  data?: unknown,
) {
  if (!definition) return null;
  const [action, running, completed, detail] = definition.labels;
  const verb =
    status === "inProgress"
      ? running
      : status === "completed"
        ? completed
        : status === "failed"
          ? `Failed to ${action.toLowerCase()}`
          : status === "declined"
            ? `Declined to ${action.toLowerCase()}`
            : status === "stopped"
              ? `Stopped ${running.toLowerCase()}`
              : running;

  const actionKind =
    definition.summaryAction === "link-pr" ||
    definition.summaryAction === "unlink-pr" ||
    definition.summaryAction === "list-prs" ||
    definition.summaryAction === "watch-pr" ||
    definition.summaryAction === "unwatch-pr"
      ? definition.summaryAction
      : undefined;
  const payload = asRecord(data);
  const input =
    asRecord(payload?.arguments) ?? asRecord(payload?.input) ?? asRecord(payload?.rawInput);
  const urlTarget =
    typeof input?.url === "string" ? sourceControlClients.parseChangeRequestUrl(input.url) : null;
  const number = urlTarget?.link.number ?? input?.number;
  const { shortLabel } = (urlTarget?.definition ?? sourceControlClients.get(undefined))
    .changeRequest;
  const target =
    actionKind !== undefined &&
    actionKind !== "list-prs" &&
    typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
      ? `${shortLabel} #${number}`
      : detail;
  return {
    displayName: `${verb} ${target}`,
    icon: definition.icon,
    ...(actionKind === undefined ? {} : { action: actionKind }),
  };
}

export function liveActivityToolStatus(status: string | undefined, presentTense: boolean) {
  if (
    status === "completed" ||
    status === "failed" ||
    status === "declined" ||
    status === "stopped" ||
    status === "idle"
  ) {
    return status;
  }
  if (presentTense || status === "inProgress") return "inProgress";
  return "completed";
}

export interface WorkEntryCommandDescription {
  readonly label: string;
  readonly status: "declined" | "stopped" | "running" | "failed" | null;
}

export function workEntryCommandDescription(
  entry: WorkLogPresentationEntry,
): WorkEntryCommandDescription | undefined {
  const item = entry.structuredPayload;
  if (item?.type !== "command_execution") return undefined;
  const label = item.description?.trim();
  if (!label) return undefined;
  const status = entry.toolLifecycleStatus;
  if (status === "declined" || status === "stopped") return { label, status };
  if (status === "inProgress") return { label, status: "running" };
  if (workEntryDisplayIndicatesToolFailure(entry)) return { label, status: "failed" };
  return { label, status: null };
}

export function genericCommandStatusLabel(status: ReturnType<typeof liveActivityToolStatus>) {
  return status === "inProgress"
    ? "Running command"
    : status === "failed"
      ? "Failed command"
      : status === "declined"
        ? "Declined command"
        : status === "stopped"
          ? "Stopped command"
          : "Ran command";
}

const GENERIC_COMMAND_TITLES = new Set(["Ran command", "Run command", "Command"]);

export function commandlessCommandLabel(
  entry: Pick<
    WorkLogPresentationEntry,
    "itemType" | "command" | "toolTitle" | "label" | "structuredPayload"
  >,
  status: ReturnType<typeof liveActivityToolStatus>,
): string | null {
  if (entry.itemType !== "command_execution" || entry.command?.trim()) return null;
  // The provider's own title, before a client substitutes its translated fallback.
  const title = (
    entry.structuredPayload ? entry.structuredPayload.title : entry.toolTitle || entry.label
  )?.trim();
  return !title || GENERIC_COMMAND_TITLES.has(normalizeCompactToolLabel(title))
    ? genericCommandStatusLabel(status)
    : null;
}

export function resolveWorkEntryToolPresentation(
  entry: Pick<
    WorkLogPresentationEntry,
    "label" | "toolTitle" | "toolData" | "toolLifecycleStatus" | "structuredPayload"
  >,
  fallbackStatus?: "inProgress" | "completed",
) {
  const definition = resolveT3McpToolDefinition(
    workEntryToolName(entry),
    workEntryToolInput(entry),
  );
  const output = workEntryToolOutput(entry);
  const failed = definition !== null && t3ToolResultIndicatesFailure(output);
  const status = entry.toolLifecycleStatus ?? fallbackStatus;
  const presentation = resolveT3McpToolPresentation(
    definition,
    failed ? "failed" : status,
    entry.toolData,
  );
  if (definition === null || presentation === null || failed || status !== "completed")
    return presentation;
  const label = t3ToolOutcomeLabel(definition.summaryAction, {
    input: workEntryToolInput(entry),
    output,
    outcome: "completed",
  });
  return label === undefined ? presentation : { ...presentation, displayName: label };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function workLogEntryIsToolLike(entry: WorkLogPresentationEntry): boolean {
  if (entry.tone === "tool" || entry.tone === "thinking" || entry.tone === "error") return true;
  if (entry.command !== undefined && entry.command.trim().length > 0) return true;
  if (entry.requestKind !== undefined) return true;
  return entry.itemType !== undefined && isToolLifecycleItemType(entry.itemType);
}

function workEntryIndicatesToolFailureFromOutput(
  entry: WorkLogPresentationEntry,
  includeCommand: boolean,
): boolean {
  if (
    entry.tone === "error" ||
    entry.toolLifecycleStatus === "failed" ||
    entry.toolLifecycleStatus === "declined"
  ) {
    return true;
  }
  // Reasoning detail is the model's own prose (often tens of KB), not tool
  // output: scanning it is slow on long threads and misreads phrases like
  // "that exit code 2 is expected" as a failed tool.
  if (!workLogEntryIsToolLike(entry) || entry.itemType === "reasoning") return false;
  if (
    resolveT3McpToolDefinition(workEntryToolName(entry)) &&
    t3ToolResultIndicatesFailure(workEntryToolOutput(entry))
  ) {
    return true;
  }
  const item = entry.structuredPayload;
  if (item?.type === "command_execution") {
    // The exit code outranks text in the output or the command itself.
    if (item.exitCode !== undefined) return item.exitCode !== 0;
    if (item.outputIndicatesFailure) return true;
    if (item.output && toolOutputIndicatesFailure(item.output.slice(0, 32_768))) {
      return true;
    }
  }
  const output = includeCommand
    ? [entry.detail, entry.command].filter(Boolean).join("\n")
    : (entry.detail ?? "");
  return output.length > 0 && toolOutputIndicatesFailure(output);
}

const entryChecks = new WeakMap<
  WorkLogPresentationEntry,
  { failure?: boolean; displayFailure?: boolean; action?: ToolGroupAction }
>();

function checksFor(entry: WorkLogPresentationEntry) {
  let checks = entryChecks.get(entry);
  if (!checks) {
    checks = {};
    entryChecks.set(entry, checks);
  }
  return checks;
}

export function workEntryIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).failure ??= workEntryIndicatesToolFailureFromOutput(entry, true));
}

export function workEntryDisplayIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).displayFailure ??= workEntryIndicatesToolFailureFromOutput(
    entry,
    false,
  ));
}

export function isCommandCompletion(item: OrchestrationV2TurnItem | undefined): boolean {
  return (
    item?.type === "notification" && item.source.kind === "command" && item.outcome === "completed"
  );
}

export function workEntryIsFoldableTrailingActivity(entry: WorkLogPresentationEntry): boolean {
  return entry.toolLifecycleStatus !== "inProgress" && !workEntryDisplayIndicatesToolFailure(entry);
}

const HIDEABLE_TOOL_CALL_ITEM_TYPES: ReadonlySet<WorkLogPresentationEntry["itemType"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);

export function workEntryHiddenByToolCallVisibility(
  entry: WorkLogPresentationEntry,
  visibility: ToolCallVisibility,
): boolean {
  if (visibility === "showAll" || !HIDEABLE_TOOL_CALL_ITEM_TYPES.has(entry.itemType)) return false;
  if (visibility !== "hideSuccessful") return true;
  return entry.toolLifecycleStatus === "completed" && !workEntryDisplayIndicatesToolFailure(entry);
}

function workLogEntryIsLocalCodeSearch(entry: WorkLogPresentationEntry): boolean {
  return (
    entry.itemType === "file_search" ||
    (entry.itemType === "web_search" &&
      /\bgrep\b/i.test(normalizeCompactToolLabel(entry.toolTitle ?? entry.label)))
  );
}

export function workEntryFileAction(entry: WorkLogPresentationEntry) {
  const item = entry.structuredPayload;
  if (item?.type !== "file_change") return undefined;
  const action = fileChangeOperation(item);
  return action === "create" || action === "edit" ? action : undefined;
}

export function toolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  return (checksFor(entry).action ??= computeToolGroupAction(entry));
}

/**
 * The entry a live row names: the latest running one. A provider can mark a whole batch of calls
 * running at once, and a file read or search ends almost as soon as it starts, so one that still
 * looks running beside another running tool is waiting for it and gives way.
 */
export function latestRunningWork<T>(
  items: ReadonlyArray<T>,
  runningEntryOf: (item: T) => WorkLogPresentationEntry | null,
): T | undefined {
  let latest: T | undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    const entry = runningEntryOf(item);
    if (entry === null) continue;
    const action = toolGroupAction(entry);
    const lookup = action === "read" || action === "file-search" || action === "code-search";
    if (latest === undefined) {
      if (!lookup) return item;
      latest = item;
    } else if (!lookup && action !== "update") {
      return item;
    }
  }
  return latest;
}

function computeToolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  if (entry.itemType === "thread_created") return "thread-create";
  const presentation = resolveWorkEntryToolPresentation(entry);
  if (presentation?.action !== undefined) return presentation.action;
  if (presentation?.icon === "browser") return "browser";
  if (presentation?.icon === "device") return "device";
  if (entry.requestKind === "file-read" || entry.viewedImagePath !== undefined) return "read";
  if (entry.itemType === "approval_request" || entry.itemType === "user_input_request") {
    return workLogEntryIsToolLike(entry) ? "other" : "update";
  }
  const data = asRecord(entry.toolData) ?? {};
  const toolName =
    entry.structuredPayload?.type === "dynamic_tool"
      ? entry.structuredPayload.toolName
      : typeof data.toolName === "string"
        ? data.toolName
        : entry.toolTitle;
  const item = entry.structuredPayload;
  if (item?.type === "file_search" && item.title && item.pattern) {
    const label = formatSearchToolLabel({ globPattern: item.pattern });
    if (label && (item.title === label || item.title.startsWith(label + " in ")))
      return "file-search";
  }
  const classified = classifyToolActivity({
    itemType:
      entry.itemType === "command_execution" ||
      entry.itemType === "file_change" ||
      entry.itemType === "web_search"
        ? entry.itemType
        : entry.itemType === "dynamic_tool"
          ? "dynamic_tool_call"
          : undefined,
    title: entry.toolTitle ?? entry.label,
    data: {
      ...data,
      ...(toolName ? { toolName } : {}),
    },
  });
  if (classified === "read") return "read";
  if (classified === "file_change" || entry.itemType === "file_change") return "edit";
  if (classified === "command" || entry.itemType === "command_execution" || entry.command) {
    return "command";
  }
  if (classified === "search") {
    return entry.itemType === "web_search" && !workLogEntryIsLocalCodeSearch(entry)
      ? "search"
      : "code-search";
  }
  if (workLogEntryIsLocalCodeSearch(entry)) return "code-search";
  if (entry.itemType === "web_search") return "search";
  if ((entry.changedFiles?.length ?? 0) > 0) return "edit";
  return workLogEntryIsToolLike(entry) ? "other" : "update";
}

export function workEntryViewedImagePath(entry: WorkLogPresentationEntry): string | null {
  // The file may not exist until the call runs, and an open row never retries a failed asset URL.
  return entry.toolLifecycleStatus === "failed" || entry.toolLifecycleStatus === "inProgress"
    ? null
    : viewedImagePathOf(entry);
}

/** The size the image's tool call recorded, used until the asset URL brings the file's own. */
export function workEntryViewedImageDimensions(
  entry: WorkLogPresentationEntry,
): AssetImageDimensions | undefined {
  const item = entry.structuredPayload;
  return item?.type === "dynamic_tool" ? item.viewedImageDimensions : undefined;
}

function viewedImagePathOf(entry: WorkLogPresentationEntry): string | null {
  return (
    viewedImagePreviewPath(entry.viewedImagePath) ??
    (toolGroupAction(entry) === "read" ? viewedImagePreviewPath(entry.detail) : undefined) ??
    null
  );
}

/** Distinct images the agent opened across a tool group, in viewing order. */
export function workEntriesViewedImagePaths(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): string[] {
  return workEntriesViewedImages(entries).flatMap(({ path, pending }) => (pending ? [] : path));
}

export interface ViewedImage {
  readonly path: string;
  /** Only running Reads opened it, so its file may not exist yet; show a placeholder, not a request. */
  readonly pending: boolean;
  readonly dimensions?: AssetImageDimensions;
}

/** {@link workEntriesViewedImagePaths}, plus the images a running Read is opening. */
export function workEntriesViewedImages(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ViewedImage[] {
  const imagesByPath = new Map<string, ViewedImage>();
  for (const entry of entries) {
    if (entry.toolLifecycleStatus === "failed") continue;
    const path = viewedImagePathOf(entry);
    if (path === null) continue;
    const pending = entry.toolLifecycleStatus === "inProgress";
    const earlier = imagesByPath.get(path);
    const dimensions = workEntryViewedImageDimensions(entry) ?? earlier?.dimensions;
    imagesByPath.set(path, {
      path,
      pending: (earlier?.pending ?? true) && pending,
      ...(dimensions ? { dimensions } : {}),
    });
  }
  return [...imagesByPath.values()];
}

export interface ViewedImageAsset {
  readonly resource: Extract<AssetResource, { readonly _tag: "media-file" }>;
  readonly alt: string;
  readonly srcFragment: string;
}

export function resolveViewedImageAsset(
  path: string,
  input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot?: string | null | undefined;
  },
): ViewedImageAsset | null {
  const source = viewedImageMarkdownSource(path);
  const imageSource = classifyMarkdownImageSource(source, input.workspaceRoot ?? ".");
  if (imageSource._tag !== "WorkspaceFile") return null;
  const resolvedFilePath =
    input.workspaceRoot == null && imageSource.path.startsWith("./")
      ? imageSource.path.slice(2)
      : imageSource.path;

  const media = resolveMediaSource(source, {
    threadId: input.threadId,
    workspaceRoot: input.workspaceRoot,
    resolvedFilePath,
  });
  if (media === null || media.access !== "environment") return null;
  return { resource: media.resource, alt: media.name, srcFragment: media.srcFragment };
}

function toolGroupEntryFiles(
  action: "edit" | "read",
  entry: WorkLogPresentationEntry,
): ReadonlyArray<string> {
  if (action === "edit") return entry.changedFiles ?? [];
  const item = entry.structuredPayload;
  return collectToolFilePaths(
    item?.type === "dynamic_tool" ? { input: item.input } : entry.toolData,
  );
}

function toolGroupActionCount(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): number {
  if (action !== "edit" && action !== "read") return entries.length;
  const files = new Set<string>();
  let entriesWithoutFiles = 0;
  for (const entry of entries) {
    const entryFiles = toolGroupEntryFiles(action, entry);
    if (entryFiles.length === 0) {
      entriesWithoutFiles += 1;
    } else {
      for (const file of entryFiles) files.add(file);
    }
  }
  return files.size + entriesWithoutFiles;
}

/** A command that exits with an error still ran, so only a declined one counts as not happening. */
function toolGroupStepDidNotHappen(
  action: "edit" | "command",
  entry: WorkLogPresentationEntry,
): boolean {
  if (entry.toolLifecycleStatus === "declined") return true;
  if (entry.toolLifecycleStatus !== "failed") return false;
  // Claude reports a declined call as failed and marks it as never executed.
  return action === "edit" || entry.structuredPayload?.toolNonExecutionKind !== undefined;
}

function summarizeToolGroupAction(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): string {
  if (action !== "edit" && action !== "command") {
    return toolGroupActionLabel(action, toolGroupActionCount(action, entries));
  }
  const happened = entries.filter((entry) => !toolGroupStepDidNotHappen(action, entry));
  if (happened.length > 0) {
    return toolGroupActionLabel(action, toolGroupActionCount(action, happened));
  }
  const count = toolGroupActionCount(action, entries);
  return action === "edit"
    ? `Tried to change ${count} ${count === 1 ? "file" : "files"}`
    : `Tried to run ${count} ${count === 1 ? "command" : "commands"}`;
}

function toolGroupActionLabel(action: ToolGroupAction, count: number): string {
  switch (action) {
    case "link-pr":
      return `Linked ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "unlink-pr":
      return `Unlinked ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "watch-pr":
      return `Watching ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "unwatch-pr":
      return `Stopped watching ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "list-prs":
      return count === 1
        ? "Checked linked pull requests"
        : `Checked linked pull requests ${count} times`;
    case "read":
      return `Read ${count} ${count === 1 ? "file" : "files"}`;
    case "edit":
      return `Changed ${count} ${count === 1 ? "file" : "files"}`;
    case "command":
      return `Ran ${count} ${count === 1 ? "command" : "commands"}`;
    case "thread-create":
      return `Created ${count} ${count === 1 ? "thread" : "threads"}`;
    case "device":
      return `Used device controls ${count} ${count === 1 ? "time" : "times"}`;
    case "browser":
      return `Used browser ${count} ${count === 1 ? "time" : "times"}`;
    case "search":
      return `Searched the web ${count} ${count === 1 ? "time" : "times"}`;
    case "file-search":
      return "Searched files";
    case "code-search":
      return `Searched code ${count} ${count === 1 ? "time" : "times"}`;
    case "other":
      return `Used ${count} ${count === 1 ? "tool" : "tools"}`;
    case "update":
      return `Received ${count} ${count === 1 ? "update" : "updates"}`;
  }
}

function t3ToolSummaryCall(entry: WorkLogPresentationEntry): T3ToolSummaryCall {
  return {
    input: workEntryToolInput(entry),
    output: workEntryToolOutput(entry),
    outcome:
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined" ||
      entry.tone === "error"
        ? "failed"
        : entry.toolLifecycleStatus === "completed"
          ? "completed"
          : "unfinished",
  };
}

function summaryActionPriority(action: ToolGroupAction | T3McpToolSummaryAction): number {
  switch (action) {
    case "command":
    case "edit":
    case "delegate":
    case "task-cancel":
    case "thread-create":
    case "thread-send":
    case "thread-interrupt":
    case "workflow-stop":
    case "background-wait":
    case "schedule-create":
    case "schedule-update":
    case "schedule-delete":
    case "schedule-run":
    case "thread-configure":
    case "thread-fork":
    case "thread-merge":
    case "thread-organize":
    case "thread-update":
    case "queue-edit":
    case "queue-cancel":
    case "queue-reorder":
    case "queue-steer":
    case "question-respond":
    case "worktree-handoff":
    case "project-create":
    case "project-update":
    case "project-delete":
    case "project-clone":
    case "environment-update":
    case "theme-set":
    case "mcp-server-update":
    case "mcp-server-remove":
    case "attachment-prepare":
    case "attachment-discard":
    case "attachment-send":
      return 0;
    case "other":
    case "update":
      return 2;
    default:
      return 1;
  }
}

// Approvals and completion notices report on other steps, so counting them inflates the total.
function summarizedSteps(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ReadonlyArray<WorkLogPresentationEntry> {
  const steps = entries.filter(
    (entry) => entry.itemType !== "approval_request" && entry.itemType !== "notification",
  );
  return steps.length > 0 ? steps : entries;
}

export function summarizeToolGroup(entries: ReadonlyArray<WorkLogPresentationEntry>): {
  summary: string;
  hasFailure: boolean;
} {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) {
    return {
      summary: entries.length === 1 ? "Thought" : `Thought (×${entries.length})`,
      hasFailure: false,
    };
  }
  entries = summarizedSteps(toolEntries);
  const groups = new Map<
    ToolGroupAction | T3McpToolSummaryAction,
    {
      action: ToolGroupAction;
      t3Action: T3McpToolSummaryAction | null;
      entries: WorkLogPresentationEntry[];
    }
  >();
  const sources = new Map<string, ToolActivitySource>();
  for (const entry of entries) {
    const t3Action = resolveT3McpSummaryAction(
      workEntryToolName(entry),
      t3ToolSummaryCall(entry).input,
    );
    if (entry.toolSource && t3Action === null) {
      sources.set(entry.toolSource.key, entry.toolSource);
      continue;
    }
    const action = toolGroupAction(entry);
    const key = t3Action ?? action;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { action, t3Action, entries: [entry] });
  }
  const summaries = [...groups].map(([action, group], index) => ({
    index,
    count: group.entries.length,
    priority: summaryActionPriority(action),
    ...(group.t3Action
      ? summarizeT3ToolCalls(group.t3Action, group.entries.map(t3ToolSummaryCall))
      : {
          label: summarizeToolGroupAction(group.action, group.entries),
          failedCount: group.entries.filter(workEntryDisplayIndicatesToolFailure).length,
        }),
  }));
  const selected = [...summaries]
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const labels = selected.map(({ label }) => label);
  if (sources.size > 0) {
    const sourceValues = [...sources.values()];
    const sourceNames = [...new Set(sourceValues.map((source) => source.name))];
    const formattedNames =
      sourceNames.length < 2
        ? sourceNames[0]!
        : sourceNames.length === 2
          ? sourceNames.join(" and ")
          : `${sourceNames.slice(0, -1).join(", ")}, and ${sourceNames.at(-1)}`;
    const allIntegrations = sourceValues.every((source) => source.kind === "integration");
    labels.unshift(
      `Used ${formattedNames}${allIntegrations ? ` ${sourceNames.length === 1 ? "integration" : "integrations"}` : ""}`,
    );
  }
  const sourcedCount = entries.filter(
    (entry) =>
      entry.toolSource !== undefined &&
      resolveT3McpToolDefinition(workEntryToolName(entry)) === null,
  ).length;
  const remainingCount =
    entries.length - sourcedCount - selected.reduce((count, group) => count + group.count, 0);
  if (remainingCount > 0) {
    labels.push(`Performed ${remainingCount} other ${remainingCount === 1 ? "action" : "actions"}`);
  }
  const sentenceLabels = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1),
  );
  const summary =
    sentenceLabels.length < 3
      ? sentenceLabels.join(" and ")
      : `${sentenceLabels.slice(0, -1).join(", ")}, and ${sentenceLabels.at(-1)}`;
  return { summary, hasFailure: summaries.some((group) => group.failedCount > 0) };
}

export function toolGroupSummaryKind(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ToolGroupSummaryKind {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) return "reasoning";
  entries = summarizedSteps(toolEntries);
  if (
    entries.length > 0 &&
    entries.every((entry) => resolveWorkEntryToolPresentation(entry)?.icon === "pull-request")
  )
    return "pull-request";
  const actions = new Set(entries.map(toolGroupAction));
  if (actions.size !== 1) return "mixed";
  const action = actions.values().next().value!;
  if (action !== "other") return action;
  const fallbackKinds = new Set(
    entries.map((entry): ToolGroupSummaryKind => {
      if (entry.itemType === "dynamic_tool") return "dynamic-tool";
      if (entry.itemType === "subagent") return "agent-tool";
      if (entry.tone === "thinking") return "agent-tool";
      if (entry.tone === "tool") return "tone-tool";
      return "other";
    }),
  );
  return fallbackKinds.size === 1 ? fallbackKinds.values().next().value! : "mixed";
}

const isBlank = (char: string) => char === "" || /\s/.test(char);
const isPunctuation = (char: string) => /[\p{P}\p{S}]/u.test(char);
const isPathSeparator = (char: string) => char === "/" || char === "\\";
const codeSpanPattern = /(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g;

// Removes the `**` pairs Markdown reads as bold and keeps code spans, exponents (`2**3`) and
// globstars (`src/**`). A pair whose ends could both be literal is bold around one word, or around
// a path with no other asterisk in it (`**/my dir/**`), unless its paragraph has another globstar:
// `**/*.ts, **/foo/** and dist/**` is three globs.
function stripBoldMarkers(text: string): string {
  if (!text.includes("**")) return text;
  const codeSpans = [...text.matchAll(codeSpanPattern)].map(
    (match) => [match.index, match.index + match[0].length] as const,
  );
  let codeSpan = 0;
  const removed = new Set<number>();
  let pathPairs: number[] = [];
  let pathRuns: number[] = [];
  let openers: Array<{
    index: number;
    end: number;
    certain: boolean;
    path: boolean;
    unclosed: boolean;
  }> = [];
  let scanned = 0;
  // A thought is read while it streams, so bold that has not closed yet is still bold.
  const endParagraph = () => {
    for (const opener of openers) if (opener.unclosed) removed.add(opener.index);
    if (pathRuns.every((index) => removed.has(index) || pathPairs.includes(index))) {
      for (const index of pathPairs) removed.add(index);
    }
    openers = [];
    pathPairs = [];
    pathRuns = [];
  };
  for (const match of text.matchAll(/(?<!\*)\*{2,3}(?!\*)/g)) {
    const index = match.index;
    const end = index + match[0].length;
    while (codeSpan < codeSpans.length && codeSpans[codeSpan]![1] <= index) codeSpan++;
    if (codeSpan < codeSpans.length && index > codeSpans[codeSpan]![0]) continue;
    if (/\n[ \t]*\n/.test(text.slice(scanned, index))) endParagraph();
    scanned = end;
    const prev = text[index - 1] ?? "";
    const next = text[end] ?? "";
    if (isPathSeparator(prev) || isPathSeparator(next)) pathRuns.push(index);
    // A backslash escapes the asterisk after it.
    if (prev === "\\" || (prev === "/" && isPathSeparator(next))) continue;
    const leftFlanking =
      !isBlank(next) && (!isPunctuation(next) || isBlank(prev) || isPunctuation(prev));
    const rightFlanking =
      !isBlank(prev) && (!isPunctuation(prev) || isBlank(next) || isPunctuation(next));
    const opener = openers.at(-1);
    if (opener && rightFlanking) {
      const inner = text.slice(opener.end, index);
      const certain = opener.certain || (!leftFlanking && prev !== "/");
      const aroundPath = opener.path && prev === "/" && !inner.includes("*");
      if (certain || !/\s/.test(inner) || aroundPath) {
        if (!certain && aroundPath) pathPairs.push(opener.index, index);
        else removed.add(opener.index).add(index);
        openers.pop();
        continue;
      }
    }
    if (!leftFlanking) continue;
    openers.push({
      index,
      end,
      // After a closing bracket it is an exponent: `(a+b)**2`.
      certain: !rightFlanking && !isPathSeparator(next) && !/[)\]}]/.test(prev),
      path: !rightFlanking && isPathSeparator(next),
      unclosed: isBlank(prev) && /[\p{L}\p{N}`]/u.test(next),
    });
  }
  endParagraph();
  let stripped = "";
  let from = 0;
  for (const index of [...removed].sort((a, b) => a - b)) {
    stripped += text.slice(from, index);
    from = index + 2;
  }
  return stripped + text.slice(from);
}

// Every `[` before the same `]` fails alike, so brackets that are no link are matched and kept whole:
// retrying from each one is quadratic.
const unlinkedText = (markdown: string) =>
  markdown
    .replace(
      /!?\[([^\]]*)(?:$|\](\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\))?)/g,
      (match, label: string, destination?: string) => (destination === undefined ? match : label),
    )
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "");

const plainText = (unlinked: string) =>
  stripBoldMarkers(unlinked)
    .replace(/`+|~~/g, "")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+)(?<!\s)\*(?![\w*])/g, "$1$2")
    .replace(/(^|\W)_(?![\s_])((?:[^_\n]|(?<=\w)_(?=\w))+)(?<![\s_])_(?!\w)/g, "$1$2")
    .replace(/\s+/g, " ");

const maxThoughtPrefix = 1024;

function firstSentence(text: string): string | undefined {
  const end = /[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?/.exec(text);
  return end ? text.slice(0, end.index + end[0].length) : undefined;
}

const leadingHeadingPattern = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/;
const headingLinePattern = /^ {0,3}\*\*([^*\r\n]+)\*\*[ \t]*\r?$/;
const fenceLinePattern = /^( {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]{1,4})+)? {0,3}(`{3,}|~{3,})/;

// Some providers concatenate every `**Heading**` section of a thought into one reasoning item;
// track the newest completed heading outside fenced code blocks.
function latestThoughtHeading(markdown: string): string | undefined {
  let heading = leadingHeadingPattern.exec(markdown)?.[1];
  if (heading === undefined) return undefined;
  let fence: { marker: string; indent: number } | undefined;
  let lineStart = 0;
  let lineEnd = markdown.indexOf("\n");
  // Skip the final unterminated line: it may still be streaming (`**Note:**` before ` more text`).
  while (lineEnd !== -1) {
    const line = markdown.slice(lineStart, lineEnd);
    // A list item's fence ends when a nonblank line leaves the item.
    if (fence?.indent && line.slice(0, fence.indent).trim()) fence = undefined;
    const content = line.slice(fence?.indent ?? 0);
    const match = fenceLinePattern.exec(content);
    if (match) {
      const marker = match[2]!;
      const indent = match[1]?.length ?? 0;
      const info = content.slice(match[0].length);
      if (!fence) {
        if (marker[0] === "~" || !info.includes("`")) fence = { marker, indent };
      } else if (!indent && marker.startsWith(fence.marker) && info.trim() === "") {
        fence = undefined;
      }
    } else if (!fence) {
      heading = headingLinePattern.exec(line)?.[1] ?? heading;
    }
    lineStart = lineEnd + 1;
    lineEnd = markdown.indexOf("\n", lineStart);
  }
  return heading;
}

export function liveThoughtLine(detail: string, sliceSource?: (text: string) => string): string {
  const heading = latestThoughtHeading(detail);
  const source = heading ?? detail;
  const markdown = sliceSource ? sliceSource(source) : source;
  if (heading !== undefined) return plainText(unlinkedText(markdown)).trim();
  const blankLine = /\n[ \t]*\n/g;
  while (
    blankLine.exec(markdown) &&
    blankLine.lastIndex <= maxThoughtPrefix &&
    blankLine.lastIndex * 2 < markdown.length
  ) {
    const prefix = markdown.slice(0, blankLine.lastIndex);
    blankLine.lastIndex *= 2;
    if (!/[.?!][^\s\p{L}\p{N}.?!]*\s|[。！？]/u.test(prefix)) continue;
    const unlinked = unlinkedText(prefix);
    if (unlinked.includes("[")) continue;
    if (unlinked.includes("**") && unlinked.replace(codeSpanPattern, "").includes("`")) continue;
    const sentence = firstSentence(plainText(unlinked).trimStart());
    if (sentence !== undefined) return sentence;
  }
  const text = plainText(unlinkedText(markdown)).trim();
  return firstSentence(text) ?? text;
}
