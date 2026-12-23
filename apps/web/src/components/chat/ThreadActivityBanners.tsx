import {
  sideThreadOpenIntentOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderGoal,
  OrchestrationV2ProviderSession,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell, ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  presentPendingBackgroundWork,
  presentProviderGoal,
  providerGoalControls,
  type RunStopPresentation,
} from "@t3tools/client-runtime/state/thread-execution";
import { childThreadInputsTitle } from "@t3tools/client-runtime/state/threads";
import * as DateTime from "effect/DateTime";
import {
  ChevronDownIcon,
  CircleDashedIcon,
  CircleStopIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  ShieldQuestionIcon,
  TargetIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Fragment } from "react";
import { useTranslation, translateCurrent } from "../../i18n";
import { useIsCompactPhoneViewport } from "../../mobile/mobileShellBridge";
import { tickLiveDuration } from "~/lib/tickTextContent";
import { cn, isMacPlatform } from "~/lib/utils";
import { UserRoundCheckIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

import { ComposerBanner } from "./ComposerBanner";
import { BackgroundWorkDetailsPanel, BackgroundWorkDetailsTrigger } from "./BackgroundWorkDetails";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import type { ThreadNowItem } from "./ThreadNow";

type ExtensionStatuses = NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]>;

type MemoryStatusText = "Memory reflecting" | "Memory sync blocked" | "Memory sync held";

const OMP_NATIVE_STATUS_PREFIX = "omp-native:";
const OMP_ADVISOR_STATUS_LABELS: Readonly<Record<string, string>> = {
  error: "error",
  quota_exhausted: "quota exhausted",
  paused: "paused",
  no_model: "no model",
};

type TranslateUi = (key: string, values?: Readonly<Record<string, string | number>>) => string;

export type VisibleExtensionStatus =
  | { readonly kind: "memory"; readonly key: string; readonly text: MemoryStatusText }
  | { readonly kind: "raw"; readonly key: string; readonly text: string };

function ompNativeStatusText(
  status: VisibleExtensionStatus,
  translateUi: TranslateUi,
): string | null {
  if (!status.key.startsWith(OMP_NATIVE_STATUS_PREFIX)) return null;
  const kind = status.key.slice(OMP_NATIVE_STATUS_PREFIX.length);
  if (kind === "plan") return translateUi("Plan mode");
  if (kind === "fast") return translateUi("Fast active");
  if (kind === "long-context") return translateUi("Long context");
  if (kind === "slow") return translateUi("Slow mode active");
  if (kind === "computer") return translateUi("Computer use active");
  if (kind === "dictation") return translateUi("Dictation available");
  if (kind === "advisor-empty") return translateUi("Advisor: no model");
  if (!kind.startsWith("advisor:")) return null;
  const rest = kind.slice("advisor:".length);
  const separator = rest.indexOf(":");
  if (separator < 0) return status.text;
  try {
    const model = decodeURIComponent(rest.slice(0, separator));
    const rawStatus = decodeURIComponent(rest.slice(separator + 1));
    if (rawStatus === "running") return translateUi("Advisor: {model}", { model });
    const statusLabel = translateUi(OMP_ADVISOR_STATUS_LABELS[rawStatus] ?? rawStatus);
    return translateUi("Advisor: {model} ({status})", { model, status: statusLabel });
  } catch {
    return status.text;
  }
}

function memoryStatusText(text: string): MemoryStatusText | null {
  if (text.includes("reflecting")) return "Memory reflecting";
  if (text.includes(" sync blocked")) return "Memory sync blocked";
  if (text.includes(" sync held")) return "Memory sync held";
  return null;
}

function visibleExtensionStatuses(
  statuses: ExtensionStatuses,
  driver: ProviderDriverKind | undefined,
): ReadonlyArray<VisibleExtensionStatus> {
  return statuses.flatMap((status): ReadonlyArray<VisibleExtensionStatus> => {
    const key = status.key.trim();
    if (key === "omo-native" || (driver === "omo" && (key === "goal" || key === "goal-wait"))) {
      return [];
    }
    if (status.key !== "memory") return [{ kind: "raw", key: status.key, text: status.text }];
    const text = memoryStatusText(status.text);
    return text === null ? [] : [{ kind: "memory", key: status.key, text }];
  });
}

type ExtensionStatusTone = "blocked" | "running" | "settled" | "neutral";

function extensionStatusTone(text: string): ExtensionStatusTone {
  const head = text.slice(0, 96);
  if (/\b(blocked|paused|held)\b/i.test(head)) return "blocked";
  if (/\b(achieved|completed)\b/i.test(head)) return "settled";
  if (/\b(reflecting|pursuing|running)\b/i.test(head)) return "running";
  return "neutral";
}

function splitLongExtensionStatus(
  text: string,
): { readonly title: string; readonly separator: string; readonly body: string } | null {
  const match = /^(.{1,48}?)([:：]\s+)([\s\S]{48,})$/u.exec(text);
  const title = match?.[1]?.trim();
  const separator = match?.[2];
  const body = match?.[3];
  if (!title || !separator || !body) return null;
  return { title, separator, body };
}

const extensionToneClassName: Record<ExtensionStatusTone, string> = {
  blocked: "text-warning-foreground",
  running: "text-info-foreground",
  settled: "text-success-foreground",
  neutral: "",
};

function ExtensionStatusDisclosure({
  statuses,
  providerLabel,
}: {
  readonly statuses: ReadonlyArray<VisibleExtensionStatus>;
  readonly providerLabel: string;
}) {
  const { t: translateUi } = useTranslation();
  const compact = useIsCompactPhoneViewport();
  const label = translateUi("{provider} extension status", { provider: providerLabel });
  const texts = statuses.map((status) =>
    status.kind === "memory"
      ? translateUi(status.text)
      : (ompNativeStatusText(status, translateUi) ?? status.text),
  );
  const summaryIndex = Math.max(
    0,
    statuses.findIndex((status) => status.key === "goal-wait"),
  );
  const summary = texts[summaryIndex] ?? "";
  const split = compact ? splitLongExtensionStatus(summary) : null;
  const tone = extensionStatusTone(summary);
  const reflecting = statuses.some(
    (status) => status.kind === "memory" && status.text === "Memory reflecting",
  );
  return (
    <Popover>
      <PopoverTrigger
        render={<ComposerBanner.Row render={<button type="button" />} />}
        aria-label={label}
        data-extension-status-tone={tone}
        className={cn("pe-2 sm:pe-1.5", split && "items-start")}
      >
        <ComposerBanner.Icon
          className={cn(split && "pt-2.5", compact && extensionToneClassName[tone])}
        >
          {reflecting ? (
            <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
          ) : (
            <CircleDashedIcon />
          )}
        </ComposerBanner.Icon>
        <ComposerBanner.Content className={cn("leading-7 sm:leading-6", split && "items-start")}>
          {split ? (
            <span className="grid min-w-0 flex-1 gap-1 py-1.5 text-start">
              <span className="truncate font-semibold">{split.title}</span>
              <span className="sr-only">{split.separator}</span>
              <span className="line-clamp-2 font-normal leading-5 text-muted-foreground">
                {split.body}
              </span>
            </span>
          ) : (
            <span
              className={cn(
                "min-w-0 flex-1 font-medium",
                compact ? "line-clamp-2" : "whitespace-normal break-words",
              )}
            >
              {summary}
            </span>
          )}
          {texts.length > 1 ? (
            <span className="flex-none text-muted-foreground tabular-nums">
              +{texts.length - 1}
            </span>
          ) : null}
          <ChevronDownIcon className="size-3 flex-none text-muted-foreground transition-transform duration-150 group-data-popup-open/banner-row:rotate-180 motion-reduce:transition-none" />
        </ComposerBanner.Content>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" presentation="banner" padding="compact" touchBackdrop>
        <div className="grid gap-2">
          <PopoverTitle>{label}</PopoverTitle>
          <ComposerBanner.Scroll preset="banner-activity">
            <ul className="grid gap-1 text-xs break-words select-text">
              {statuses.map((status, index) => (
                <li key={status.key}>{texts[index]}</li>
              ))}
            </ul>
          </ComposerBanner.Scroll>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function extensionStatusBannerItem(
  statuses: ExtensionStatuses,
  driver: ProviderDriverKind | undefined,
  providerLabel = "Pi",
): ComposerBannerStackItem | null {
  const visible = visibleExtensionStatuses(statuses, driver);
  if (visible.length === 0) return null;
  return {
    id: "provider-extension-status",
    width: "fill",
    variant: "default",
    icon: <CircleDashedIcon />,
    title: providerLabel,
    row: <ExtensionStatusDisclosure statuses={visible} providerLabel={providerLabel} />,
  };
}

/** Subagents and side chats waiting on the user, unless the parent is itself waiting on them. */
export function childInputNowItem(input: {
  readonly childThreadInputs: ReadonlyArray<EnvironmentThreadShell>;
  readonly parentAwaitingUser: boolean;
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
}): (ThreadNowItem & { readonly waitingLabel: string }) | null {
  const { childThreadInputs, onOpenThread } = input;
  const first = childThreadInputs[0];
  if (!first || input.parentAwaitingUser) return null;
  return {
    id: `child-input:${first.id}`,
    // The only line at the end of the timeline that needs you gets the info color.
    icon: first.hasPendingApprovals ? (
      <ShieldQuestionIcon className="text-info-foreground" />
    ) : (
      <MessageCircleIcon className="text-info-foreground" />
    ),
    title: childThreadInputsTitle(childThreadInputs),
    waitingLabel: childThreadInputs.every((child) => child.lineage.sideChat === true)
      ? translateCurrent("Side chat waiting")
      : translateCurrent("Subagent waiting"),
    description: childThreadInputs.map((child, index) => (
      <Fragment key={child.id}>
        {index > 0 ? " " : null}
        <span className="whitespace-nowrap">
          <InlineButton
            tone="muted"
            onClick={(event) =>
              onOpenThread(
                child.id,
                child.environmentId,
                sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
              )
            }
          >
            {child.title}
          </InlineButton>
          {index < childThreadInputs.length - 1 ? "," : null}
        </span>
      </Fragment>
    )),
    actions: (
      <InlineButton
        onClick={(event) =>
          onOpenThread(
            first.id,
            first.environmentId,
            sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
          )
        }
      >
        {first.hasPendingApprovals
          ? translateCurrent("Open approval")
          : translateCurrent("Open question")}
      </InlineButton>
    ),
  };
}

/** The thread's goal, for the end of the timeline. */
export function goalNowItem(input: {
  readonly threadId: ThreadId;
  readonly goal: OrchestrationV2ProviderGoal;
  /** The driver of the thread's provider; it decides which controls the server accepts. */
  readonly driver: ProviderDriverKind | null;
  readonly isWorking: boolean;
  readonly translate: Parameters<typeof presentProviderGoal>[2];
  readonly locale: string | undefined;
  readonly onSendCommand: (text: string, failureMessage: string) => Promise<void>;
}): ThreadNowItem {
  const { isWorking, onSendCommand } = input;
  const presentation = presentProviderGoal(input.goal, isWorking, input.translate, input.locale);
  const controls = providerGoalControls({
    goal: input.goal,
    driver: input.driver,
    busy: isWorking,
  });
  return {
    id: `goal:${input.threadId}`,
    icon: <TargetIcon />,
    title:
      presentation.usage === null
        ? presentation.title
        : `${presentation.title} · ${presentation.usage}`,
    description: presentation.objective,
    actions: controls.canClear ? (
      <>
        {controls.canResume ? (
          <>
            <InlineButton
              onClick={() =>
                void onSendCommand("/goal resume", translateCurrent("Failed to resume goal."))
              }
            >
              {translateCurrent("Resume")}
            </InlineButton>
            <span aria-hidden>·</span>
          </>
        ) : null}
        <InlineButton
          tone="muted"
          onClick={() =>
            void onSendCommand("/goal clear", translateCurrent("Failed to clear goal."))
          }
        >
          {translateCurrent("Clear")}
        </InlineButton>
      </>
    ) : undefined,
  };
}

/** A Stop the provider has not finished; Force stop once it stops answering. */
export function runStopNowItem(input: {
  readonly threadId: ThreadId;
  readonly locale: string | undefined;
  readonly stop: RunStopPresentation;
  readonly canForceStop: boolean;
  readonly forceStopping: boolean;
  readonly onForceStop: () => void;
}): ThreadNowItem {
  const unresponsive = input.stop.state === "unresponsive";
  const requestedAtMs = Date.parse(input.stop.requestedAt);
  return {
    id: `run-stop:${input.threadId}`,
    icon: unresponsive ? (
      <TriangleAlertIcon className="text-warning-foreground" />
    ) : (
      <CircleStopIcon />
    ),
    title: unresponsive
      ? translateCurrent("Agent not responding to Stop")
      : translateCurrent("Stopping"),
    description: unresponsive
      ? translateCurrent("It may be short on memory. Force stop kills its processes.")
      : undefined,
    actions: (
      <>
        <span ref={tickLiveDuration(requestedAtMs, input.locale)} className="tabular-nums" />
        {unresponsive && input.canForceStop ? (
          <InlineButton disabled={input.forceStopping} onClick={input.onForceStop}>
            {input.forceStopping
              ? translateCurrent("Force stopping...")
              : translateCurrent("Force stop")}
          </InlineButton>
        ) : null}
      </>
    ),
  };
}

export function backgroundWorkNowItems(input: BackgroundWorkNowInput): {
  readonly userAction: ThreadNowItem | null;
  readonly background: ThreadNowItem | null;
} {
  const forUser = input.tasks.filter((task) => task.needsUserAction === true);
  const background = input.tasks.filter((task) => task.needsUserAction !== true);
  return {
    userAction: backgroundWorkNowItem(
      { ...input, tasks: forUser, showStop: background.length === 0 },
      true,
    ),
    background: backgroundWorkNowItem({ ...input, tasks: background, showStop: true }, false),
  };
}

interface BackgroundWorkNowInput {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly locale: string | undefined;
  readonly stopDisabled: boolean;
  readonly stopping: boolean;
  readonly onStop: () => Promise<void>;
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
}

function backgroundWorkNowItem(
  input: BackgroundWorkNowInput & { readonly showStop: boolean },
  forUser: boolean,
): ThreadNowItem | null {
  const { onOpenThread } = input;
  const presentation = presentPendingBackgroundWork(input.tasks);
  if (presentation === null) return null;
  const rows = presentation.items.map((task) => {
    // Same key derivePendingBackgroundWork gives turn-item tasks; subagent items carry progress.
    const item = input.turnItems.findLast(
      (candidate) => (candidate.nativeItemRef?.nativeId || candidate.id) === task.taskId,
    );
    const subagent = item?.type === "subagent" ? item : undefined;
    return {
      task,
      activity: subagent?.progress?.replace(/\s+/gu, " ").trim() || null,
      startedAtMs: item?.startedAt ? DateTime.toEpochMillis(item.startedAt) : null,
      updatedAtMs: subagent ? DateTime.toEpochMillis(subagent.updatedAt) : 0,
      childThreadId: task.childThreadId ?? subagent?.childThreadId ?? undefined,
    };
  });
  const [only] = rows.length === 1 ? rows : [];
  const newest = rows
    .filter((row) => row.activity)
    .toSorted((left, right) => right.updatedAtMs - left.updatedAtMs)[0];
  const isCommand = (row: (typeof rows)[number]) => row.task.kind !== "subagent";
  const verb = presentation.waiting
    ? `${translateCurrent("Waiting")} ·`
    : translateCurrent("Running");
  const onlyThreadId = only?.childThreadId;
  const startedAtMs = only?.startedAtMs ?? null;
  return {
    id: `${forUser ? "user-action" : "background-work"}:${input.threadId}`,
    icon: forUser ? (
      <UserRoundCheckIcon className="text-info-foreground" />
    ) : rows.every(isCommand) ? (
      <TerminalIcon />
    ) : (
      <CircleDashedIcon />
    ),
    title: forUser ? (
      translateCurrent("Waiting on you")
    ) : only ? (
      <>
        {verb}{" "}
        <span
          className={cn(
            isCommand(only) && "font-mono in-data-[slot=popover-popup]:whitespace-pre-wrap",
          )}
        >
          {only.task.label}
        </span>
      </>
    ) : (
      presentation.title
    ),
    description: forUser ? (
      rows.map((row) => row.task.label).join(", ")
    ) : only ? (
      only.activity
    ) : newest ? (
      `${newest.task.label}: ${newest.activity}`
    ) : rows.every(isCommand) ? (
      <span className="font-mono">{rows.map((row) => row.task.label).join(", ")}</span>
    ) : (
      rows.map((row) => row.task.label).join(", ")
    ),
    actions: (
      <>
        {startedAtMs === null ? null : (
          <span ref={tickLiveDuration(startedAtMs, input.locale)} className="tabular-nums" />
        )}
        <BackgroundWorkDetailsTrigger
          environmentId={input.environmentId}
          threadId={input.threadId}
          tasks={input.tasks}
          turnItems={input.turnItems}
          lineLabel={forUser ? undefined : only?.task.label}
        />
        {onlyThreadId === undefined ? null : (
          <InlineButton
            tone="muted"
            onClick={(event) =>
              onOpenThread(
                onlyThreadId,
                undefined,
                sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
              )
            }
          >
            {translateCurrent("Open")}
          </InlineButton>
        )}
        {input.showStop ? (
          <InlineButton disabled={input.stopDisabled} onClick={() => void input.onStop()}>
            {input.stopping ? translateCurrent("Stopping...") : translateCurrent("Stop")}
          </InlineButton>
        ) : null}
      </>
    ),
    details: (
      <BackgroundWorkDetailsPanel
        environmentId={input.environmentId}
        threadId={input.threadId}
        tasks={input.tasks}
        turnItems={input.turnItems}
        onOpenThread={onOpenThread}
        lineLabel={forUser ? undefined : only?.task.label}
      />
    ),
  };
}

/** The local checkout moved off the branch this thread last ran on. */
export function branchMismatchBannerItem(input: {
  readonly mismatchKey: string;
  readonly mismatch: { readonly threadBranch: string; readonly currentBranch: string };
  readonly restoreDisabled: boolean;
  readonly restoring: boolean;
  readonly onRestore: () => void;
  readonly onDismiss: () => void;
}): ComposerBannerStackItem {
  const { mismatch } = input;
  return {
    id: `branch-mismatch:${input.mismatchKey}`,
    variant: "info",
    icon: <GitBranchIcon />,
    title: (
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 font-normal text-muted-foreground">
          {translateCurrent("Branch changed from")}
        </span>
        <SharedTooltipTrigger
          render={
            <code className="min-w-0 truncate font-medium text-foreground">
              {mismatch.threadBranch}
            </code>
          }
          side="top"
          label={translateCurrent(
            "This thread last ran on {branch}. Sending will continue on {currentBranch}.",
            { branch: mismatch.threadBranch, currentBranch: mismatch.currentBranch },
          )}
        />
      </span>
    ),
    actions: (
      <Button size="xs" variant="ghost" disabled={input.restoreDisabled} onClick={input.onRestore}>
        {input.restoring ? translateCurrent("Restoring...") : translateCurrent("Restore branch")}
      </Button>
    ),
    dismissLabel: translateCurrent("Dismiss branch change notice"),
    onDismiss: input.onDismiss,
  };
}
