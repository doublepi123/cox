import { useSyncLayout } from "@legendapp/list/react";
import { sliceThoughtPreviewSource, thoughtPreviewDirection } from "./TimelineWorkEntryRow.logic";
import {
  sideThreadOpenIntentOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { isMacPlatform } from "~/lib/utils";
import { useTranslation } from "../../i18n";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import {
  getQuestionAnswerHistory,
  getQuestionTextPreview,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link } from "@tanstack/react-router";
import { notificationChildThreadId } from "@t3tools/client-runtime/state/thread-execution";
import {
  resolveViewedImageAsset,
  toolGroupAction,
  workEntryViewedImageDimensions,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  threadReadTarget,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  workThreadReferences,
} from "@t3tools/client-runtime/work-log/item-detail";
import { claudeSkillInvocation, commandNotificationLabel } from "@t3tools/shared/toolActivity";
import { memo, use, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
} from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import { workGroupImageGallery } from "./markdownImageGallery";
import { findRevealRef } from "./markdownFindContext";
import { McpSignInAction } from "./McpSignInAction";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { McpSignInCard } from "./McpSignInCard";
import * as DateTime from "effect/DateTime";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  XIcon,
  RotateCcwIcon,
} from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { useAssetUrls } from "../../assets/assetUrls";
import { observeResize } from "../../lib/observeResize";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { environmentThreadShells } from "../../state/threads";
import { useTurnItemDetail } from "../../state/queries";
import {
  threadReadLabelPrefix,
  threadReadTargetTitle,
  workEntryDisplayLabel,
  workEntryReadOutput,
} from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { FetchedToolOutput, TurnItemDetailStatus, V2ItemInspector } from "./V2ItemInspector";
import { SubagentNotificationLink } from "./V2LifecycleRow";
import { ThreadNameLink } from "./ThreadNameLink";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type TimelineRow,
  type TimelineWorkEntry,
} from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  workToneIcon,
  workEntryRawCommand,
  buildToolCallExpandedBody,
  workEntryIconName,
  THINKING_PREVIEW_MARKDOWN,
  THOUGHT_PREVIEW_MARKDOWN,
} from "./TimelineWorkEntryRow.logic";
import { inspectorHasDetail } from "./V2ItemInspector.logic";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

const NO_THREAD_READ_SHELL = Atom.make(null);

export function useThreadReadTarget(entry: TimelineWorkEntry, environmentId: EnvironmentId) {
  const target = threadReadTarget(entry.structuredPayload, environmentId);
  const shellTitle = useAtomValue(
    target ? environmentThreadShells.quietThreadShellAtom(target.ref) : NO_THREAD_READ_SHELL,
    threadReadTargetTitle,
  );
  const title = shellTitle ?? target?.title;
  return target && title ? { ...target.ref, title } : null;
}

export function threadReadLabel(label: string, target: ReturnType<typeof useThreadReadTarget>) {
  const prefix = target && threadReadLabelPrefix(label);
  return prefix ? { ...target, prefix, text: `${prefix} “${target.title}”` } : null;
}

export function ThreadReadLabel({
  label,
  linked,
}: {
  label: NonNullable<ReturnType<typeof threadReadLabel>>;
  linked: boolean;
}) {
  const dir = textDirection(label.title);
  return (
    <span className="flex min-w-0">
      <span className="shrink-0">{label.prefix} “</span>
      {linked ? (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: label.environmentId, threadId: label.threadId }}
          className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={stopRowToggle}
          onKeyDown={stopRowToggle}
          dir={dir}
        >
          {label.title}
        </Link>
      ) : (
        <span className="min-w-0 truncate" dir={dir}>
          {label.title}
        </span>
      )}
      <span className="shrink-0">”</span>
    </span>
  );
}

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

function ReasoningTraceEntry({
  entry,
  isStreaming,
}: {
  readonly entry: TimelineWorkEntry;
  readonly isStreaming: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const projected = entry.projectedItem;
  const fetches =
    projected !== undefined &&
    projected.item.type === "reasoning" &&
    turnItemNeedsDetailFetch(projected.item);
  const detail = useTurnItemDetail(
    fetches && projected !== undefined
      ? {
          environmentId: ctx.activeThreadEnvironmentId,
          threadId: projected.sourceThreadId,
          itemId: projected.sourceItemId,
          revision: turnItemDetailRevision(projected.item),
        }
      : null,
    ctx.turnItemSource?.detail,
  );
  const fetchedItem = detail.data?.item;
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const text = fetchedReasoning !== null ? fetchedReasoning.text : (entry.detail ?? "");
  const pending = fetches && fetchedReasoning === null && detail.isPending;
  const unavailable = fetches && fetchedReasoning === null && detail.data?.item === null;
  const error = fetches && fetchedReasoning === null && !unavailable ? detail.error : null;
  return (
    <>
      {text ? (
        <ChatMarkdown
          className="text-foreground"
          text={text}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={ctx.skills}
          isStreaming={isStreaming}
          streamingId={entry.id}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onImageExpand={ctx.onImageExpand}
          lineBreaks
        />
      ) : null}
      {pending || error || unavailable ? (
        <TurnItemDetailStatus pending={pending} error={error} unavailable={unavailable} />
      ) : null}
    </>
  );
}

export function ReasoningTraceContent({ entries }: { entries: ReadonlyArray<TimelineWorkEntry> }) {
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const isStreaming = (entry: TimelineWorkEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  return (
    <WorkLogDetails followLive={entries.some(isStreaming)}>
      {entries.map((entry) => (
        <ReasoningTraceEntry key={entry.id} entry={entry} isStreaming={isStreaming(entry)} />
      ))}
    </WorkLogDetails>
  );
}

type WorkEntryRowProps = {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
  displayLabel?: string | undefined;
  onToggleEntry?: ((collapsed: boolean) => void) | undefined;
  groupAnchorKey?: string;
};

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const item = props.workEntry.projectedItem?.item;
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  if (item?.type !== "notification" || childThreadId === undefined) {
    return <WorkEntryLogRow {...props} />;
  }
  const ctx = use(TimelineRowCtx);
  return (
    <SubagentNotificationLink
      parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
      childThreadId={childThreadId}
      taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
      outcome={item.outcome}
      createdAt={props.workEntry.createdAt}
      timestampFormat={ctx.timestampFormat}
      onOpenThread={ctx.onOpenThread}
      fallback={<WorkEntryLogRow {...props} />}
    />
  );
});

export function ViewedImagesTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "viewed-images" }>;
}) {
  const { threadRef, workspaceRoot, onImageExpand } = use(TimelineRowCtx);
  if (!threadRef) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 px-0.5" data-image-gallery>
      {row.images.map(({ path, pending, dimensions }) => {
        const image = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return image ? (
          <ChatMarkdownAssetImage
            key={path}
            environmentId={threadRef.environmentId}
            resource={image.resource}
            pending={pending}
            alt={image.alt}
            srcFragment={image.srcFragment}
            knownSize={dimensions}
            workspaceRoot={workspaceRoot}
            maxHeightRem={10}
            onImageExpand={onImageExpand}
          />
        ) : null;
      })}
    </div>
  );
}

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const { t } = useTranslation();
  const { workEntry, workspaceRoot, displayLabel, groupAnchorKey } = props;
  const ctx = use(TimelineRowCtx);
  const { threadRef, onImageExpand, timestampFormat } = ctx;
  const { retryableWorkspacePreparationRunIds, onRetryWorkspacePreparation } = ctx;
  const serverIcon = useMcpServerIcon(workEntry.toolSource?.key);
  const threadTarget = useThreadReadTarget(workEntry, ctx.activeThreadEnvironmentId);
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  const groupView = use(WorkGroupViewCtx);
  const expandedEntries =
    groupView?.state.expandedEntries ?? ctx.workGroupViewState.expandedEntries;
  const [expanded, setExpanded] = useState(() => expandedEntries.has(workEntry.id));
  const syncLayout = useSyncLayout();
  const noticeMessage =
    workEntry.structuredPayload?.type === "system_notice"
      ? workEntry.structuredPayload.message
      : null;
  const labelRef = useRef<HTMLSpanElement>(null);
  const [noticeCutOff, setNoticeCutOff] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether a notice fits its row
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label || noticeMessage === null || workEntry.label !== noticeMessage) return;
    const measure = () => setNoticeCutOff(label.scrollWidth > label.clientWidth);
    measure();
    return observeResize(label, measure);
  }, [noticeMessage, workEntry.label]);
  const toggleExpanded = () => {
    const next = !expanded;
    if (groupView) groupView.onToggleEntry(!next);
    else if (groupAnchorKey !== undefined) ctx.onToggleWorkEntry(groupAnchorKey, !next);
    else props.onToggleEntry?.(!next);
    if (next) expandedEntries.add(workEntry.id);
    else expandedEntries.delete(workEntry.id);
    syncLayout();
    setExpanded(next);
  };
  const failureItem = workEntry.projectedItem?.item;
  const references = workThreadReferences(failureItem);
  const pendingApproval =
    failureItem?.type === "approval_request"
      ? ctx.pendingApprovals.get(failureItem.requestId)
      : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;
  const notice = workEntry.structuredPayload;
  // The sign-in that finishes a server an agent added for the user; other notices stay rows.
  if (
    notice?.type === "system_notice" &&
    notice.mcpSignIn?.requested === true &&
    notice.providerThreadId !== null
  ) {
    return (
      <McpSignInCard
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={notice.threadId}
        providerThreadId={notice.providerThreadId}
        server={notice.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(notice.updatedAt)}
      />
    );
  }
  if (failureItem?.type === "error" && failureItem.status === "failed") {
    const item = failureItem;
    const memoryWarning =
      item.title === "OMO automatic memory" && item.failure.class === "provider_error";
    const warning = item.failure.class === "usage_limit" || memoryWarning;
    const resetAt = item.failure.resetAt;
    const verificationUrl = item.failure.verificationUrl;
    // The reset time is the viewer's local time; naming the zone keeps it
    // unambiguous. Both read the zone now, since the device's can change.
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const resetTime = resetAt
      ? `${formatUpcomingTimestamp(resetAt, timestampFormat)} (${timeZone})`
      : null;
    const label = memoryWarning
      ? t("OMO automatic memory warning")
      : warning
        ? resetTime
          ? t("Usage limit reached. Retry after {time}.", { time: resetTime })
          : t("Usage limit reached.")
        : workEntry.label;
    const retryRunId =
      failureItem.runId !== null &&
      retryableWorkspacePreparationRunIds.has(failureItem.runId) &&
      failureItem.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
        ? failureItem.runId
        : null;
    return (
      <WorkLogRow
        data-v2-item-type="error"
        data-v2-item-visibility={workEntry.projectedItem?.visibility}
        wrapLabel
        icon={
          <CircleAlertIcon
            className={cn("size-4", warning ? "text-warning" : "text-destructive")}
          />
        }
        label={
          <span
            className={cn(
              "text-sm font-medium",
              warning ? "text-warning-foreground" : "text-destructive-foreground",
            )}
          >
            {label}
          </span>
        }
        trailing={
          <TimelineRowTimestamp
            createdAt={workEntry.createdAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        }
      >
        {memoryWarning ? (
          <div className="ms-7 py-1 text-sm leading-relaxed text-foreground/80">
            <p>
              {t(
                "Automatic memory may miss background updates in this session. You can continue chatting.",
              )}
            </p>
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">{t("Technical details")}</summary>
              <p className="mt-1 wrap-anywhere whitespace-pre-wrap">{item.failure.message}</p>
            </details>
          </div>
        ) : !warning ? (
          <p className="ms-7 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
            {failureItem.failure.message}
          </p>
        ) : null}
        {verificationUrl !== undefined ? (
          <div className="ms-7 pb-1">
            <Button
              size="xs"
              variant="outline"
              render={<a href={verificationUrl} target="_blank" rel="noopener noreferrer" />}
            >
              {t("Verify Google account")}
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        {retryRunId !== null && onRetryWorkspacePreparation ? (
          <div className="ms-7.5 pb-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onRetryWorkspacePreparation(retryRunId)}
            >
              <RotateCcwIcon aria-hidden />
              {t("Retry")}
            </Button>
          </div>
        ) : null}
      </WorkLogRow>
    );
  }
  const iconConfig = workToneIcon(workEntry.tone);
  const noticeLevel =
    workEntry.structuredPayload?.type === "system_notice"
      ? workEntry.structuredPayload.level
      : undefined;
  const showWarningIndicator =
    noticeLevel === "warning" ||
    (noticeLevel === undefined && workEntry.sourceActivityKind === "runtime.warning");
  const showFailedIndicator =
    !showWarningIndicator &&
    (noticeLevel === "error" ||
      workEntry.sourceActivityKind === "runtime.error" ||
      workEntryDisplayIndicatesToolFailure(workEntry));
  const showDestructiveRowStyle =
    !showWarningIndicator &&
    showFailedIndicator &&
    (workEntrySignalsSevereFailure(workEntry) || !workLogEntryIsToolLike(workEntry));
  const entryIconName =
    showWarningIndicator || showDestructiveRowStyle ? "circle-alert" : workEntryIconName(workEntry);
  const entryToolIcon =
    showWarningIndicator || showDestructiveRowStyle
      ? undefined
      : (workEntry.toolIcon ?? workEntry.toolSource?.icon ?? serverIcon);
  const isReasoning = workEntry.itemType === "reasoning";
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";
  const taskList =
    workEntry.projectedItem?.item.type === "todo_list"
      ? workEntry.projectedItem.item
      : workEntry.structuredPayload?.type === "todo_list"
        ? workEntry.structuredPayload
        : null;
  const currentTask =
    taskList?.steps.find((step) => step.status === "running") ??
    taskList?.steps.find((step) => step.status === "pending");
  const taskListLabel = taskList
    ? [
        t("Execution steps {completed}/{total}", {
          completed: taskList.steps.filter((step) => step.status === "completed").length,
          total: taskList.steps.length,
        }),
        currentTask?.text,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const previewText =
    isReasoning && expanded
      ? workEntry.toolLifecycleStatus === "inProgress"
        ? t("Thinking")
        : t("Thought")
      : (taskListLabel ??
        (questionHeading || displayLabel || workEntryDisplayLabel(workEntry, workspaceRoot)));
  const commandNotice =
    failureItem?.type === "notification" && failureItem.summary === previewText
      ? commandNotificationLabel(failureItem)
      : undefined;
  const payload = workEntry.structuredPayload;
  const questions = userInputRequestQuestions(workEntry.structuredPayload);
  const answerPreview = workEntry.questionAnswer
    ? getQuestionAnswerHistory(workEntry.questionAnswer, questions, () => t("None selected"))
        .preview
    : null;
  const viewedImagePath = workEntryViewedImagePath(workEntry);
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input)
      : undefined;
  const fileRead = toolGroupAction(workEntry) === "read";
  const plainOutput = fileRead
    ? workEntryReadOutput(workEntry, workspaceRoot)
    : skill
      ? (skill.args ?? null)
      : undefined;
  const viewedImage =
    viewedImagePath && threadRef
      ? resolveViewedImageAsset(viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const groupViewedImages = groupView?.viewedImages;
  // Images in this entry's expanded body page through the group's viewed images, like its strip.
  const expandImage =
    viewedImage && groupViewedImages
      ? (preview: ExpandedImagePreview) =>
          onImageExpand(workGroupImageGallery(groupViewedImages, viewedImagePath, preview))
      : onImageExpand;
  const canExpand =
    previewText.trim().length > 0 ||
    (workEntry.itemType === "dynamic_tool" && workEntry.toolData !== undefined) ||
    Boolean(
      workEntryRawCommand(workEntry) ||
      workEntry.command?.trim() ||
      workEntry.detail?.trim() ||
      workEntry.changedFiles?.length ||
      viewedImage,
    );
  const expandedBody =
    expanded && !isReasoning
      ? plainOutput !== undefined
        ? plainOutput
        : buildToolCallExpandedBody(
            workEntry,
            workspaceRoot,
            previewText,
            viewedImage ? viewedImagePath : null,
          )
      : null;
  const plainBody = expandedBody ? (
    <pre className={toolCallExpandedBodyClassName}>{expandedBody}</pre>
  ) : null;
  const showsPlainToolOutput =
    plainOutput !== undefined &&
    workEntry.projectedItem !== undefined &&
    (turnItemNeedsDetailFetch(workEntry.projectedItem.item) ||
      (fileRead &&
        workEntry.projectedItem.item.type === "dynamic_tool" &&
        workEntry.projectedItem.item.output != null));
  const canExpandProjectedItem =
    (noticeMessage === null || noticeMessage !== previewText || noticeCutOff) &&
    (plainOutput !== undefined
      ? Boolean(plainOutput || viewedImage || workEntry.questionAnswer || showsPlainToolOutput)
      : workEntry.projectedItem === undefined
        ? canExpand
        : isReasoning
          ? Boolean(workEntry.detail?.trim())
          : Boolean(
              viewedImage ||
              workEntry.questionAnswer ||
              inspectorHasDetail(workEntry.projectedItem.item),
            ));
  const iconWrapperClass = cn(
    "flex size-4 items-center justify-center",
    showWarningIndicator
      ? "text-warning"
      : showDestructiveRowStyle
        ? "text-destructive"
        : showFailedIndicator
          ? failedToolIconClassName
          : workEntry.tone === "tool"
            ? "text-icon-muted"
            : iconConfig.className,
  );
  const headingClass = showWarningIndicator
    ? "font-medium text-warning-foreground"
    : showDestructiveRowStyle
      ? "font-medium text-destructive-foreground"
      : workLogEntryIsToolLike(workEntry)
        ? "text-secondary-label"
        : "text-foreground/80";
  const thoughtPreview =
    isReasoning && !expanded ? sliceThoughtPreviewSource(workEntry.detail ?? previewText) : null;
  const threadLabel = isReasoning ? null : threadReadLabel(previewText, threadTarget);
  const accessiblePreview = [threadLabel?.text ?? previewText, answerPreview]
    .filter(Boolean)
    .join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? t("{preview}, tool call failed", { preview: accessiblePreview })
    : accessiblePreview;
  const rowToggleProps = canExpandProjectedItem
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": accessibleDisplayText,
        "aria-expanded": expanded,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            toggleExpanded();
          }
        },
      }
    : undefined;

  return (
    <WorkLogRow
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      onClick={
        canExpandProjectedItem
          ? (event) => {
              const selection = event.currentTarget.ownerDocument.defaultView?.getSelection();
              if (
                selection &&
                !selection.isCollapsed &&
                labelRef.current?.contains(selection.anchorNode) &&
                selection.containsNode(event.target as Node, true)
              ) {
                event.stopPropagation();
                return;
              }
              toggleExpanded();
            }
          : undefined
      }
      toggle={rowToggleProps}
      icon={
        <span
          className={iconWrapperClass}
          role={showFailedIndicator ? "img" : undefined}
          aria-label={showFailedIndicator ? t("Tool call failed") : undefined}
        >
          <ToolActivityIconView
            icon={entryToolIcon}
            fallbackName={entryIconName}
            className="block size-4 shrink-0 stroke-2"
            muted
          />
        </span>
      }
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span
              ref={labelRef}
              className={cn(
                answerPreview ? "min-w-0" : "min-w-0 flex-1",
                commandNotice ? "flex" : "truncate",
                headingClass,
              )}
              dir={thoughtPreview === null ? undefined : thoughtPreviewDirection(thoughtPreview)}
            >
              {thoughtPreview !== null ? (
                <ChatMarkdown
                  inline
                  text={thoughtPreview}
                  cwd={ctx.markdownCwd}
                  parseRawHtml={false}
                  extensions={
                    workEntry.toolLifecycleStatus === "inProgress"
                      ? THINKING_PREVIEW_MARKDOWN
                      : THOUGHT_PREVIEW_MARKDOWN
                  }
                />
              ) : commandNotice ? (
                <>
                  <span className="truncate">{commandNotice.label}</span>
                  <span className="shrink-0">{commandNotice.suffix}</span>
                </>
              ) : threadLabel ? (
                <ThreadReadLabel label={threadLabel} linked />
              ) : (
                previewText
              )}
            </span>
            {answerPreview ? (
              <span
                dir="auto"
                className={cn(
                  "min-w-0 truncate",
                  expanded ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {answerPreview}
              </span>
            ) : null}
          </p>
        </div>
      }
      beside={
        references.length > 0 ? (
          <>
            {failureItem?.type === "user_input_request" ? (
              <span className="text-muted-foreground">{t("Answered by")}</span>
            ) : null}
            {references.map((reference) => (
              <ThreadNameLink
                key={reference.threadId}
                environmentId={ctx.activeThreadEnvironmentId}
                reference={reference}
                onOpenThread={ctx.onOpenThread}
              />
            ))}
          </>
        ) : null
      }
      trailing={
        <>
          {/* First, so revealing it takes label space instead of moving the controls. Notices
              skip it, so hovering never changes what fits. */}
          {noticeMessage === null ? (
            <TimelineRowTimestamp
              createdAt={workEntry.createdAt}
              timestampFormat={timestampFormat}
              className="leading-6"
            />
          ) : null}
          {createdThread ? (
            <button
              type="button"
              className="shrink-0 rounded-sm text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={t("Open {title}", {
                title: createdThread.title ?? t("created thread"),
              })}
              onClick={(event) => {
                event.stopPropagation();
                ctx.onOpenThread(createdThread.targetThreadId);
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Open chat")}
            </button>
          ) : null}
          {payload?.type === "system_notice" &&
          payload.mcpSignIn !== undefined &&
          payload.providerThreadId !== null ? (
            <McpSignInAction
              environmentId={ctx.activeThreadEnvironmentId}
              threadId={payload.threadId}
              providerThreadId={payload.providerThreadId}
              server={payload.mcpSignIn.server}
              noticeAt={DateTime.toEpochMillis(payload.updatedAt)}
            />
          ) : null}
          {notifiedSubagentThreadId ? (
            <InlineButton
              aria-label={t("Open subagent thread")}
              onClick={(event) => {
                event.stopPropagation();
                const openThread: (
                  threadId: ThreadId,
                  environmentId?: EnvironmentId,
                  intent?: SideThreadOpenIntent,
                ) => void = ctx.onOpenThread;
                openThread(
                  notifiedSubagentThreadId,
                  undefined,
                  sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
                );
              }}
              onKeyDown={stopRowToggle}
            >
              {t("Open subagent")}
            </InlineButton>
          ) : null}
          {showFailedIndicator &&
          !showDestructiveRowStyle &&
          !toolIconAcceptsTint(entryToolIcon) ? (
            <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
          {canExpandProjectedItem ? (
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center",
                !expanded &&
                  "opacity-0 transition-opacity group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100 pointer-coarse:opacity-100",
              )}
              aria-hidden
            >
              <ChevronRightIcon
                className={cn(
                  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
                  expanded && "rotate-90",
                )}
              />
            </span>
          ) : null}
        </>
      }
    >
      {expanded && viewedImage && threadRef ? (
        <WorkLogDetails kind="media">
          <ChatMarkdownAssetImage
            environmentId={threadRef.environmentId}
            resource={viewedImage.resource}
            alt={viewedImage.alt}
            srcFragment={viewedImage.srcFragment}
            knownSize={workEntryViewedImageDimensions(workEntry)}
            workspaceRoot={workspaceRoot}
            maxHeightRem={16}
            onImageExpand={expandImage}
          />
        </WorkLogDetails>
      ) : null}
      {(expanded || ctx.findActive) && workEntry.questionAnswer ? (
        <QuestionAnswerHistory
          answer={workEntry.questionAnswer}
          questions={questions}
          hidden={!expanded}
          revealRef={findRevealRef(() => {
            if (!expanded) toggleExpanded();
          })}
        />
      ) : null}
      {expanded && isReasoning ? <ReasoningTraceContent entries={[workEntry]} /> : null}
      {expanded &&
      !isReasoning &&
      !workEntry.questionAnswer &&
      canExpandProjectedItem &&
      (expandedBody ||
        showsPlainToolOutput ||
        (workEntry.projectedItem && plainOutput === undefined)) ? (
        <WorkLogDetails kind="panel">
          {workEntry.projectedItem && plainOutput === undefined ? (
            <V2ItemInspector
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              cwd={ctx.markdownCwd}
              workspaceRoot={workspaceRoot}
              onOpenToolDiff={ctx.onOpenToolDiff}
              onImageExpand={expandImage}
              source={ctx.turnItemSource}
              rowLabel={previewText}
            />
          ) : showsPlainToolOutput && workEntry.projectedItem ? (
            <FetchedToolOutput
              projectedItem={workEntry.projectedItem}
              environmentId={ctx.activeThreadEnvironmentId}
              fileRead={fileRead}
              cwd={ctx.markdownCwd ?? workspaceRoot}
              workspaceRoot={workspaceRoot}
              fallbackBody={plainBody}
              onImageExpand={expandImage}
              source={ctx.turnItemSource}
              showsViewedImage={Boolean(viewedImage)}
            />
          ) : (
            plainBody
          )}
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}

function QuestionAnswerHistory({
  answer,
  questions,
  hidden,
  revealRef,
}: {
  answer: import("@t3tools/contracts").UserInputAttachmentAnswerPayload;
  questions: ReturnType<typeof userInputRequestQuestions>;
  hidden: boolean;
  revealRef: ReturnType<typeof findRevealRef>;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const { t } = useTranslation();
  const { entries } = getQuestionAnswerHistory(answer, questions, () => t("None selected"));
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  return (
    // Mounted while find is open so a collapsed card's matches exist; `beforematch` does not bubble.
    <div
      ref={revealRef}
      hidden={hidden}
      className="ms-7.5 mt-2 space-y-2"
      onClick={stopRowToggle}
      data-thread-find-text="true"
    >
      {entries.map((entry) => {
        return (
          <div key={entry.id} className="space-y-1">
            {entry.question ? (
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{entry.question}</p>
            ) : null}
            {entry.text ? (
              <p className="ms-3 whitespace-pre-wrap text-sm text-muted-foreground">{entry.text}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {entry.attachments.map((attachment) => {
                const url = urls[attachments.indexOf(attachment)];
                return (
                  <a
                    key={attachment.id}
                    href={url ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm underline"
                  >
                    {attachment.type === "image" && url ? (
                      <img
                        src={url}
                        alt={attachment.name}
                        className="h-20 max-w-32 rounded object-contain"
                      />
                    ) : (
                      attachment.name
                    )}
                  </a>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
