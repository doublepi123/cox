import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import {
  agentDelegateWorktrees,
  agentGitDirectories,
  agentWorkingDirectories,
} from "@t3tools/client-runtime/workspace-basename-lookup";
import { use, useState } from "react";
import { MessageId } from "@t3tools/contracts";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon, PencilIcon } from "lucide-react";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import {
  readEnvironmentThreadsWithFamily,
  readThreadTurnItems,
  useAssistantMessageText,
} from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { TransferToTeam } from "./TeamChat";
import { AnswerImageButton } from "./AnswerImageButton";
import { SaveKnowledgeButton } from "../knowledge/SaveKnowledgeButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { omoHistoryAssistantEntryId } from "./omoHistory.logic";
import { OmoAssistantMarkdown } from "./OmoAssistantMarkdown";

import { cn } from "~/lib/utils";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const ref = row.projectedItem?.item.nativeItemRef;
  const Markdown =
    ref?.driver === "omo" || (ref?.driver === "pi" && ref.fingerprint === "omo-session-entry")
      ? OmoAssistantMarkdown
      : ChatMarkdown;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? "(empty response)"
      : text;

  return (
    <>
      <div className="relative min-w-0 px-1 py-0.5">
        <MessageAuthorHeading>Cox</MessageAuthorHeading>
        <div data-thread-find-text="true">
          <AssistantCitationSource
            messageId={row.message.id}
            {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
            itemKey={row.id}
            request={ctx.citationRequest}
            listRef={ctx.listRef}
          >
            <Markdown
              text={messageText}
              previewMarkdownFences
              cwd={ctx.markdownCwd}
              agentDirectories={() => {
                const { threadRef, markdownCwd } = ctx;
                const reply = row.projectedItem;
                if (!threadRef || !reply || !markdownCwd) return { worked: [] };
                const items = readThreadTurnItems(threadRef);
                const visited = agentWorkingDirectories(items, reply, markdownCwd);
                return {
                  git: () =>
                    agentGitDirectories(items, reply, markdownCwd, [markdownCwd, ...visited]),
                  worked: [
                    () => visited,
                    async () =>
                      agentDelegateWorktrees(
                        items,
                        reply,
                        [markdownCwd, ...visited],
                        await readEnvironmentThreadsWithFamily(
                          threadRef.environmentId,
                          reply.sourceThreadId,
                        ),
                      ),
                  ],
                };
              }}
              threadRef={ctx.threadRef ?? undefined}
              isStreaming={Boolean(row.message.streaming)}
              streamingId={row.message.id}
              lineBreaks={shouldPreserveAssistantLineBreaks(messageText)}
              skills={ctx.skills}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onRunShellCommand={ctx.onRunShellCommand}
              onImageExpand={ctx.onImageExpand}
              mediaSizes={row.message.mediaSizes}
            />
          </AssistantCitationSource>
        </div>
        {row.showAssistantMeta ? (
          <AssistantMessageMeta
            className="mt-1.5"
            projectedItem={row.projectedItem}
            message={row.message}
            showCopyButton={row.showAssistantCopyButton}
            copyStreaming={row.assistantCopyStreaming}
          />
        ) : null}
      </div>
    </>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const { t } = useTranslation();
  const ctx = use(TimelineRowCtx);
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={t("Fork from this response")}
        />
      }
      side="top"
      label={t("Fork from this response")}
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const { t, language } = useTranslation();
  const ctx = use(TimelineRowCtx);
  const onEditOmoReply = ctx.onEditOmoReply;
  const omoEntryId =
    projectedItem === undefined || message.streaming
      ? null
      : omoHistoryAssistantEntryId(projectedItem.item);

  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible
          ? "opacity-100"
          : "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100 has-[[aria-describedby]]:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
          {projectedItem.item.status}
        </span>
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {showCopyButton && !copyStreaming && message.text.trim() ? (
        <>
          <AnswerImageButton
            messageId={message.id}
            text={message.text}
            timestamp={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, language)}
            cwd={ctx.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            skills={ctx.skills}
          />
          <SaveKnowledgeButton variant="message" messageId={message.id} body={message.text} />
          <TransferToTeam text={message.text} />
        </>
      ) : null}
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {omoEntryId !== null && onEditOmoReply !== undefined ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onEditOmoReply(omoEntryId)}
              aria-label={t("Edit reply")}
            />
          }
          side="top"
          label={t("Edit reply")}
        >
          <PencilIcon className="size-3" />
        </SharedTooltipTrigger>
      ) : null}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={
            <>{formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, language)}</>
          }
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, language)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const active = use(ThreadFindTimelineContext)?.activeFindMatch?.entryId === row.id;
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  const { threadRef } = ctx;
  const messageId = MessageId.make(row.id);
  const selectionAction = (action: typeof ctx.onCiteAssistantText) =>
    threadRef && action
      ? (text: string) =>
          action({
            version: 1,
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
            messageId,
            text,
            start: 0,
            end: text.length,
            prefix: "",
            suffix: "",
          })
      : undefined;

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane relative min-w-0 px-1">
      <AssistantCitationSource
        messageId={messageId}
        itemKey={row.id}
        {...(threadRef ? { threadRef } : {})}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
        textInFrame
      >
        <HtmlRenderFrame
          key={row.htmlRender.attachmentId}
          environmentId={ctx.activeThreadEnvironmentId}
          htmlRender={row.htmlRender}
          threadRef={threadRef ?? undefined}
          onFullscreenChange={onFullscreenChange}
          onCite={selectionAction(ctx.onCiteAssistantText)}
          onAskInSideChat={selectionAction(ctx.onAskAssistantTextInSideChat)}
        />
      </AssistantCitationSource>
      <span
        aria-hidden
        data-thread-find-text
        data-thread-find-visual
        className={cn(
          "pointer-events-none absolute inset-0 rounded-md",
          active &&
            "outline-2 outline-(color:--app-theme-search-match-active-background,oklch(0.774202_0.151946_74.331))",
        )}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
