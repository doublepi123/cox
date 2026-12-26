import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useFormattingLocale, useTranslation } from "../../i18n";
import {
  capitalizeTerm,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";
import { useAtomCommand } from "~/state/use-atom-command";
import type {
  EnvironmentId,
  PullRequestActor,
  PullRequestComment,
  PullRequestDetailView,
  PullRequestRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  ChevronDownIcon,
  CircleCheckIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  GitCommitHorizontalIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  parsePullRequestAnchor,
  pullRequestAnchorMatchesUrl,
  resolvePullRequestReviewAnchor,
} from "@t3tools/shared/pullRequestAnchor";
import { holdLinkedNodeInView, holdScrollTop } from "./holdLinkedNodeInView";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useOpenLink } from "~/browser/useOpenLink";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { RelativeTime } from "~/components/RelativeTime";

import { Button } from "../ui/button";
import { PullRequestEditButton } from "./PullRequestEditButton";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { toastManager } from "../ui/toast";

import {
  buildPullRequestTimeline,
  groupPullRequestTimelineConversations,
  type PullRequestTimelineRow,
  pullRequestReviewOutcome,
  type PullRequestChatSubject,
  type PullRequestReviewOutcome,
  type PullRequestTimelineEvent,
  type PullRequestTimelineThread,
} from "./pullRequestDetail.logic";
import { canEditPullRequestComment } from "@t3tools/client-runtime/pull-request-editing";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestMoreReplies } from "./PullRequestMoreReplies";
import { PullRequestMarkdownEditor } from "./PullRequestMarkdownEditor";
import { PullRequestReactionBar } from "./PullRequestReactions";
import {
  newestPullRequestCommitTime,
  pullRequestReviewFreshness,
} from "@t3tools/client-runtime/pull-request-reviewers";
import { canReactPullRequestComment } from "@t3tools/client-runtime/pull-request-reactions";
import {
  PullRequestActorAvatar,
  PullRequestDiffStat,
  PullRequestMetaLine,
  PullRequestReviewOutcomeIcon,
  pullRequestReviewOutcomeToneClassName,
} from "./pullRequestPresentation";
import { PullRequestGlyph } from "./pullRequestIcons";
import {
  type PullRequestCompletionScope,
  pullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";
import { LegendList, type LegendListRef } from "@legendapp/list/react";

interface ReactionSurface {
  readonly revealAnchor: string | null;
  readonly canReact: boolean;

  readonly onAddToChat?: ((comment: PullRequestComment) => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly reference: PullRequestRef;
  readonly completionScope: PullRequestCompletionScope | null;
  readonly onRefresh: () => void;
  readonly setEditingIds: Dispatch<SetStateAction<ReadonlySet<string>>>;
}

function TimelineBody({
  body,
  markdown,
  cwd,
  environmentId,
  threadRef,
}: {
  body: string;
  markdown: boolean;
  cwd: string;
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
}) {
  return (
    <div className="mt-3">
      {markdown ? (
        <PullRequestMarkdown
          text={body}
          cwd={cwd}
          environmentId={environmentId}
          threadRef={threadRef}
        />
      ) : (
        <p className="whitespace-pre-wrap text-xs text-muted-foreground">{body}</p>
      )}
    </div>
  );
}

function ActorName({ actor }: { actor: PullRequestActor | null }) {
  return <span className="font-semibold text-foreground">{actor?.login ?? "ghost"}</span>;
}

function TimelineMarker({
  children,
  className,
}: {
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <span
      className={cn(
        "absolute left-0 top-1/2 z-10 flex size-8 -translate-y-1/2 items-center justify-center bg-background",
        className,
      )}
    >
      {children}
    </span>
  );
}

function IconMarker({ icon, className }: { icon: ReactNode; className?: string | undefined }) {
  return (
    <TimelineMarker className={className}>
      <span className="flex size-7 items-center justify-center bg-background text-muted-foreground">
        {icon}
      </span>
    </TimelineMarker>
  );
}

function ActorTimelineMarker({
  actors,
  className,
  fallback,
  muted = false,
}: {
  actors: ReadonlyArray<PullRequestActor>;
  className?: string | undefined;
  fallback: ReactNode;
  muted?: boolean;
}) {
  const actor = actors[0];
  return actor === undefined ? (
    <IconMarker className={className} icon={fallback} />
  ) : (
    <TimelineMarker className={className}>
      <PullRequestActorAvatar
        actor={actor}
        className={cn(
          "size-7 bg-muted text-3xs transition-opacity",
          muted && "opacity-45 grayscale",
        )}
      />
    </TimelineMarker>
  );
}

const REVIEW_STATE_LABEL_KEYS: Readonly<Record<string, string>> = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  commented: "Commented",
  dismissed: "Dismissed",
  pending: "Pending",
};

function friendlyReviewState(value: string): string {
  const words = value.toLowerCase().replaceAll("_", " ").replaceAll("-", " ");
  return words.replace(/^\w/u, (letter) => letter.toUpperCase());
}

function ReviewStateBadge({ state }: { state: string }) {
  const { t } = useTranslation();
  const labelKey = REVIEW_STATE_LABEL_KEYS[state.trim().toLowerCase().replaceAll("_", "-")] ?? null;
  return (
    <span className="text-3xs font-medium text-muted-foreground">
      {labelKey === null ? friendlyReviewState(state) : t(labelKey)}
    </span>
  );
}

function AddToChatButton({
  comment,
  reactions,
}: {
  comment: PullRequestComment;
  reactions: ReactionSurface;
}) {
  const { t } = useTranslation();
  const onAddToChat = reactions.onAddToChat;
  return onAddToChat === undefined ? null : (
    <span className="-mt-1 shrink-0">
      <SharedTooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={t("Add to chat")}
            onClick={() => onAddToChat(comment)}
          />
        }
        label={t("Add to chat")}
      >
        <MessageSquarePlusIcon className="size-3" />
      </SharedTooltipTrigger>
    </span>
  );
}

type OpenOnHost = (
  url: string,
  event: { readonly metaKey: boolean; readonly ctrlKey: boolean; readonly button?: number },
) => void;

function OpenOnHostButton({ url, onOpen }: { url: string | null; onOpen: OpenOnHost }) {
  const { t } = useTranslation();
  return url === null ? null : (
    <span className="inline-flex min-w-0 -mr-1 shrink-0">
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label={t("Open activity on host")}
        onClick={(event) => onOpen(url, event)}
      >
        <ExternalLinkIcon className="size-3" />
      </Button>
    </span>
  );
}

function ConversationCard({
  event,
  editable,
  cwd,
  onOpen,
  reactions,
  showPath = true,
  reply = false,
}: {
  event: PullRequestTimelineEvent;
  editable: PullRequestComment | null;
  cwd: string;
  onOpen: OpenOnHost;
  reactions: ReactionSurface;
  showPath?: boolean;
  reply?: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const editorOpen = editing && editable !== null;
  const { setEditingIds } = reactions;
  useEffect(() => {
    if (!editorOpen) return;
    setEditingIds((ids) => new Set(ids).add(event.id));
    return () => setEditingIds((ids) => new Set([...ids].filter((id) => id !== event.id)));
  }, [editorOpen, event.id, setEditingIds]);
  const updateComment = useAtomCommand(pullRequestEnvironment.updateComment, {
    reportFailure: false,
  });

  const save = async (body: string) => {
    if (editable === null || saving || editable.kind === "review") return;
    setSaving(true);
    const result = await updateComment({
      environmentId: reactions.environmentId,
      input: { ...reactions.reference, commentId: editable.id, kind: editable.kind, body },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: translateCurrent("Could not save the comment") });
      return;
    }
    setEditing(false);
    reactions.onRefresh();
  };

  return (
    <article
      data-pr-link-target={
        reactions.revealAnchor !== null &&
        pullRequestAnchorMatchesUrl(reactions.revealAnchor, event.url)
          ? "true"
          : undefined
      }
      tabIndex={-1}
      className="group py-2 outline-none data-[pr-link-target]:rounded-lg data-[pr-link-target]:ring-1 data-[pr-link-target]:ring-primary/40"
    >
      <div className="px-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
              <ActorName actor={event.actor} />
              <span className="text-muted-foreground">{event.title}</span>
              {event.reviewState ? <ReviewStateBadge state={event.reviewState} /> : null}
            </h2>
            <PullRequestMetaLine className="mt-1 flex-wrap text-2xs text-muted-foreground">
              <span>
                <RelativeTime timestamp={event.at} />
              </span>
              {showPath && event.path ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <FileCode2Icon aria-hidden className="size-3 shrink-0" />
                  <span dir="ltr" className="truncate">
                    {event.path}
                  </span>
                </span>
              ) : null}
            </PullRequestMetaLine>
          </div>
          {editable !== null && !editing ? (
            <PullRequestEditButton
              aria-label={t("Edit comment")}
              onClick={() => setEditing(true)}
            />
          ) : null}
          {event.body && event.comment && !reply ? (
            <AddToChatButton comment={event.comment} reactions={reactions} />
          ) : null}
          {reactions.canReact || event.reactions.length > 0 ? (
            <PullRequestReactionBar
              className="ml-auto justify-end"
              reactions={event.reactions}
              canReact={reactions.canReact}
              subjectId={event.id}
              environmentId={reactions.environmentId}
              reference={reactions.reference}
              onRefresh={reactions.onRefresh}
            />
          ) : null}
          <OpenOnHostButton url={event.url} onOpen={onOpen} />
        </div>
      </div>
      {editing && editable !== null ? (
        <div className="px-2 pb-2 pt-3">
          <PullRequestMarkdownEditor
            value={editable.body}
            cwd={cwd}
            environmentId={reactions.environmentId}
            completionScope={reactions.completionScope}
            threadRef={reactions.threadRef}
            label={t("Edit comment")}
            saving={saving}
            onSave={(body) => void save(body)}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : event.body ? (
        <div className="px-2 pb-2">
          <TimelineBody
            body={event.body}
            markdown={event.markdown}
            cwd={cwd}
            environmentId={reactions.environmentId}
            threadRef={reactions.threadRef}
          />
        </div>
      ) : null}
    </article>
  );
}

function uniqueConversationActors(events: ReadonlyArray<PullRequestTimelineEvent>) {
  const actors = new Map<string, PullRequestActor>();
  for (const event of events) {
    const actor = event.actor;
    if (actor !== null && !actors.has(actor.login)) actors.set(actor.login, actor);
  }
  return [...actors.values()];
}

interface Disclosure {
  readonly saved: boolean | undefined;
  readonly onChange: (open: boolean) => void;
}

function ConversationGroup({
  disclosure,
  events,
  editable,
  cwd,
  onOpen,
  reactions,
}: {
  disclosure: Disclosure;
  events: ReadonlyArray<PullRequestTimelineEvent>;
  editable: ReadonlyMap<string, PullRequestComment>;
  cwd: string;
  onOpen: OpenOnHost;
  reactions: ReactionSurface;
}) {
  const { t } = useTranslation();
  const formatCount = new Intl.NumberFormat(useFormattingLocale()).format;
  const [open, setOpenState] = useState(
    () =>
      (reactions.revealAnchor !== null &&
        events.some((event) => pullRequestAnchorMatchesUrl(reactions.revealAnchor!, event.url))) ||
      (disclosure.saved ?? false),
  );
  const setOpen = (next: boolean) => {
    setOpenState(next);
    disclosure.onChange(next);
  };
  const actors = uniqueConversationActors(events);
  const first = events[0];
  if (first === undefined) return null;

  return (
    <div className="relative mb-5 pl-12 [contain-intrinsic-block-size:48px] [content-visibility:auto]">
      <ActorTimelineMarker
        actors={actors}
        className="top-6"
        fallback={<MessageSquareIcon className="size-3.5" />}
        muted={!open}
      />
      <Collapsible open={open} onOpenChange={setOpen}>
        <div>
          <CollapsibleTrigger variant="review-thread" emphasized={open}>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold">
                {events.length === 1
                  ? t("{count} comment", { count: formatCount(events.length) })
                  : t("{count} comments", { count: formatCount(events.length) })}
              </span>
              <span className="block truncate text-3xs text-muted-foreground">
                {actors.length === 1
                  ? t("{count} author", { count: formatCount(actors.length) })
                  : t("{count} authors", { count: formatCount(actors.length) })}{" "}
                · <RelativeTime timestamp={first.at} />
              </span>
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
          <CollapsiblePanel>
            {open ? (
              <div className="mt-1 space-y-1">
                {events.map((event) => (
                  <ConversationCard
                    // Host comment ids can collide across pull requests.
                    key={`${reactions.reference.projectId}#${reactions.reference.number}:${event.id}`}
                    event={event}
                    editable={editable.get(event.id) ?? null}
                    cwd={cwd}
                    onOpen={onOpen}
                    reactions={reactions}
                  />
                ))}
              </div>
            ) : null}
          </CollapsiblePanel>
        </div>
      </Collapsible>
    </div>
  );
}

function ReviewThreadEvent({
  disclosure,
  event,
  thread,
  editable,
  cwd,
  onOpen,
  reactions,
}: {
  disclosure: Disclosure;
  event: PullRequestTimelineEvent;
  thread: PullRequestTimelineThread;
  editable: ReadonlyMap<string, PullRequestComment>;
  cwd: string;
  onOpen: OpenOnHost;
  reactions: ReactionSurface;
}) {
  const { t } = useTranslation();
  const formatCount = new Intl.NumberFormat(useFormattingLocale()).format;
  const dismissed = pullRequestReviewOutcome(event.reviewState) === "dismissed";
  const [expanded, setExpanded] = useState(
    () =>
      disclosure.saved ??
      ((!thread.isResolved && !dismissed) ||
        (reactions.revealAnchor !== null &&
          [event, ...thread.replies].some((item) =>
            pullRequestAnchorMatchesUrl(reactions.revealAnchor!, item.url),
          ))),
  );
  const replyCount = thread.replies.length + thread.moreReplies;

  return (
    <div className="group relative mb-5 pl-12 [contain-intrinsic-block-size:48px] [content-visibility:auto]">
      <ActorTimelineMarker
        actors={event.actor ? [event.actor] : []}
        className="top-4"
        fallback={<MessageSquareIcon className="size-3.5" />}
        muted={!expanded}
      />
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-2 px-2 py-2 text-left text-2xs text-muted-foreground hover:text-foreground"
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
          disclosure.onChange(!expanded);
        }}
      >
        <FileCode2Icon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate font-mono">
          {thread.line === null ? thread.path : `${thread.path}:${thread.line}`}
        </span>
        {thread.isResolved ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground">
            <CircleCheckIcon aria-hidden className="size-3" />
            {t("Resolved")}
          </span>
        ) : null}
        {dismissed ? <span className="shrink-0 font-medium">{t("Review dismissed")}</span> : null}
        {thread.isOutdated ? <span className="shrink-0 font-medium">{t("Outdated")}</span> : null}
        {expanded ? null : (
          <span className="shrink-0">
            · {event.actor?.login ?? "ghost"}
            {replyCount > 0 ? (
              <>
                {" "}
                ·{" "}
                {replyCount === 1
                  ? t("{count} reply", { count: formatCount(replyCount) })
                  : t("{count} replies", { count: formatCount(replyCount) })}
              </>
            ) : null}
          </span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={cn("ml-auto size-3.5 shrink-0 transition-transform", expanded && "rotate-180")}
        />
      </button>
      {expanded ? (
        <>
          <ConversationCard
            event={event}
            editable={editable.get(event.id) ?? null}
            cwd={cwd}
            onOpen={onOpen}
            reactions={reactions}
            showPath={false}
          />
          {thread.replies.length > 0 ? (
            <div className="ml-2 space-y-1 border-l border-border/60 pl-3">
              {thread.replies.map((reply) => (
                <ConversationCard
                  key={reply.id}
                  event={reply}
                  editable={editable.get(reply.id) ?? null}
                  cwd={cwd}
                  onOpen={onOpen}
                  reactions={reactions}
                  showPath={false}
                  reply
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      {thread.hasMoreReplies ? (
        <div className="px-2">
          <PullRequestMoreReplies {...thread} threadRef={reactions.threadRef} />
        </div>
      ) : null}
    </div>
  );
}

function CommitEvent({
  event,
  onOpen,
}: {
  event: PullRequestTimelineEvent;
  onOpen: (oid: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="group relative mb-5 block w-full cursor-pointer rounded-sm pl-12 text-left outline-none [contain-intrinsic-block-size:48px] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      aria-label={t("View commit {id}", { id: event.id })}
      onClick={() => onOpen(event.id)}
    >
      <ActorTimelineMarker
        actors={event.commitAuthors}
        fallback={<GitCommitHorizontalIcon className="size-3.5" />}
      />
      <div className="flex min-w-0 items-center gap-2.5 py-1.5">
        <div className="min-w-0 flex-1">
          <div
            className="truncate text-xs font-semibold text-foreground transition-colors group-hover:text-primary"
            dir={event.body ? textDirection(event.body) : undefined}
          >
            {event.body ?? t("Untitled commit")}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs text-muted-foreground">
            <code className="font-mono">{event.id.slice(0, 7)}</code>
            <span>
              <RelativeTime timestamp={event.at} />
            </span>
          </div>
        </div>
        {event.additions !== null && event.deletions !== null ? (
          <PullRequestDiffStat
            additions={event.additions}
            deletions={event.deletions}
            className="ml-auto shrink-0 font-mono text-3xs"
          />
        ) : null}
      </div>
    </button>
  );
}

function LifecycleEvent({ event, term }: { event: PullRequestTimelineEvent; term: string }) {
  const { t } = useTranslation();
  const title = capitalizeTerm(term);
  const presentation =
    event.kind === "opened"
      ? {
          icon: <PullRequestGlyph.pullRequest className="size-3.5" />,
          label: t("{term} opened", { term: title }),
        }
      : event.kind === "merged"
        ? {
            icon: <PullRequestGlyph.merged className="size-3.5" />,
            label: t("{term} merged", { term: title }),
          }
        : {
            icon: <PullRequestGlyph.closed className="size-3.5" />,
            label: t("{term} closed", { term: title }),
          };

  return (
    <div className="relative mb-5 pl-12 [contain-intrinsic-block-size:48px] [content-visibility:auto]">
      <IconMarker icon={presentation.icon} />
      <div className="py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {event.actor ? <ActorName actor={event.actor} /> : null}
          <span className="font-semibold text-foreground">{presentation.label}</span>
        </div>
        <div className="mt-0.5 text-2xs text-muted-foreground">
          <RelativeTime timestamp={event.at} />
        </div>
      </div>
    </div>
  );
}

function ReviewVerdictEvent({
  event,
  outcome,
  freshness,
  canReact,
  cwd,
  onOpen,
  reactions,
}: {
  event: PullRequestTimelineEvent;
  outcome: PullRequestReviewOutcome;
  freshness: ReturnType<typeof pullRequestReviewFreshness>;
  canReact: boolean;
  cwd: string;
  onOpen: OpenOnHost;
  reactions: ReactionSurface;
}) {
  const { t } = useTranslation();
  const stale = freshness === "outdated";
  const outcomeLabel = t(
    outcome === "approved"
      ? "Approved"
      : outcome === "changes-requested"
        ? "Changes requested"
        : "Review dismissed",
  );
  const staleLabel = t("{label} earlier changes", { label: outcomeLabel });
  return (
    <div
      data-pr-link-target={
        reactions.revealAnchor !== null &&
        pullRequestAnchorMatchesUrl(reactions.revealAnchor, event.url)
          ? "true"
          : undefined
      }
      tabIndex={-1}
      className="group relative mb-5 pl-12 outline-none [contain-intrinsic-block-size:48px] [content-visibility:auto] data-[pr-link-target]:rounded-lg data-[pr-link-target]:ring-1 data-[pr-link-target]:ring-inset data-[pr-link-target]:ring-primary/40"
    >
      <ActorTimelineMarker
        actors={event.actor ? [event.actor] : []}
        className="top-6"
        fallback={
          freshness === "historical" ? (
            <CircleCheckIcon aria-hidden className="size-3.5" />
          ) : (
            <PullRequestReviewOutcomeIcon outcome={outcome} />
          )
        }
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
        <div className="min-w-0 flex-1">
          <h2 className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
            <ActorName actor={event.actor} />
            <SharedTooltipTrigger
              disabled={freshness === "current"}
              render={
                <span
                  className={cn(
                    "font-medium lowercase",
                    freshness !== "current"
                      ? "text-muted-foreground opacity-70"
                      : pullRequestReviewOutcomeToneClassName(outcome),
                  )}
                />
              }
              label={freshness === "historical" ? t("Previously approved") : staleLabel}
            >
              {freshness === "historical" ? (
                t("Previously approved")
              ) : (
                <>
                  {outcomeLabel}
                  {stale ? (
                    <span className="sr-only">{t(", before the latest commits")}</span>
                  ) : null}
                </>
              )}
            </SharedTooltipTrigger>
          </h2>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <PullRequestMetaLine className="flex-wrap text-2xs text-muted-foreground">
              <span>
                <RelativeTime timestamp={event.at} />
              </span>
              {event.path ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <FileCode2Icon aria-hidden className="size-3 shrink-0" />
                  <span dir="ltr" className="truncate">
                    {event.path}
                  </span>
                </span>
              ) : null}
            </PullRequestMetaLine>
          </div>
        </div>
        {event.body && event.comment ? (
          <AddToChatButton comment={event.comment} reactions={reactions} />
        ) : null}
        {canReact || event.reactions.length > 0 ? (
          <PullRequestReactionBar
            className="ml-auto justify-end"
            reactions={event.reactions}
            canReact={canReact}
            subjectId={event.id}
            environmentId={reactions.environmentId}
            reference={reactions.reference}
            onRefresh={reactions.onRefresh}
          />
        ) : null}
        <OpenOnHostButton url={event.url} onOpen={onOpen} />
      </div>
      {event.body ? (
        <TimelineBody
          body={event.body}
          markdown={event.markdown}
          cwd={cwd}
          environmentId={reactions.environmentId}
          threadRef={reactions.threadRef}
        />
      ) : null}
    </div>
  );
}

const timelineScrollTopByScopeKey = new Map<string, number>();
const timelineDisclosureByScopeKey = new Map<string, Map<string, boolean>>();

export function PullRequestTimelineTab({
  revealUrl,
  onRevealSettled,
  scrollerRef,
  detail,
  environmentId,
  threadRef = null,
  reference,
  order,
  onOpenCommit,
  onAddToChat,
  onRefresh,
}: {
  revealUrl?: string | undefined;
  onRevealSettled?: ((url: string) => void) | undefined;
  scrollerRef: (node: HTMLElement | null) => void;
  detail: PullRequestDetailView;
  environmentId: EnvironmentId;
  threadRef?: ScopedThreadRef | null;
  reference: PullRequestRef;
  order: "newest" | "oldest";
  onOpenCommit: (oid: string) => void;
  onAddToChat?: (subject: PullRequestChatSubject) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const events = buildPullRequestTimeline(detail);
  const location = parsePullRequestAnchor(revealUrl);
  const [linked, setLinked] = useState<{ anchor: string; count: number } | null>(() =>
    location?.kind === "timeline" ? { anchor: location.anchor, count: 1 } : null,
  );
  const [seenReveal, setSeenReveal] = useState(revealUrl);
  if (seenReveal !== revealUrl) {
    setSeenReveal(revealUrl);
    if (location?.kind === "timeline") {
      setLinked({ anchor: location.anchor, count: (linked?.count ?? 0) + 1 });
    }
  }
  const anchor = linked
    ? resolvePullRequestReviewAnchor(linked.anchor, detail.comments, detail.reviewThreads)
    : null;
  const matches = (event: PullRequestTimelineEvent) =>
    anchor !== null &&
    (pullRequestAnchorMatchesUrl(anchor, event.url) ||
      (event.thread?.replies.some((reply) => pullRequestAnchorMatchesUrl(anchor, reply.url)) ??
        false));
  const listRef = useRef<LegendListRef | null>(null);
  const term = sourceControlClients.get(detail.provider).changeRequest.singular;
  const newestCommitTime = newestPullRequestCommitTime(detail.commits);
  const [editingIds, setEditingIds] = useState<ReadonlySet<string>>(new Set());
  const reactions: ReactionSurface = {
    revealAnchor: anchor,
    canReact: detail.capabilities.reactions === true,
    onAddToChat: onAddToChat && ((comment) => onAddToChat({ kind: "comment", comment })),
    environmentId,
    threadRef,
    reference,
    completionScope: pullRequestCompletionScope(detail, environmentId, reference),
    onRefresh,
    setEditingIds,
  };
  const editable = new Map(
    events
      .flatMap((event) => [event, ...(event.thread?.replies ?? [])])
      .flatMap((event) => (event.comment ? [event.comment] : []))
      .filter((comment) => canEditPullRequestComment(detail, comment))
      .map((comment) => [comment.id, comment] as const),
  );
  // Each order has its own position: the same offset would land on other events.
  const viewKey = `${environmentId}:${detail.url}:${order}`;
  const restoringScroll = useRef(false);
  const orderedEvents = order === "newest" ? events : events.toReversed();
  const rows = groupPullRequestTimelineConversations(orderedEvents);
  const targetIndex = rows.findIndex((row) =>
    row.kind === "comments" ? row.events.some(matches) : matches(row.event),
  );
  // An open editor holds unsaved text, which unmounting its row on scroll would drop.
  const editingIndices =
    editingIds.size === 0
      ? []
      : rows.flatMap((row, index) =>
          (row.kind === "comments"
            ? row.events
            : [row.event, ...(row.event.thread?.replies ?? [])]
          ).some((event) => editingIds.has(event.id))
            ? [index]
            : [],
        );
  const stopHolding = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts a remounted Timeline back at the scroll position it left, before paint
  useLayoutEffect(() => {
    const scroller = listRef.current?.getScrollableNode();
    const scrollTop = timelineScrollTopByScopeKey.get(viewKey) ?? 0;
    if (!scroller || scrollTop === 0 || revealUrl !== undefined) return;
    restoringScroll.current = true;
    stopHolding.current = holdScrollTop(scroller, scrollTop, () => {
      restoringScroll.current = false;
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- restores once per mount
  }, []);
  const revealTimeline = useEffectEvent((signal: AbortSignal, url: string, index: number) => {
    const list = listRef.current;
    if (!list || location?.kind !== "timeline") return;
    stopHolding.current?.();
    void list.scrollToIndex({ index, viewPosition: 0, animated: false }).then(() => {
      if (signal.aborted) return;
      const scroller = list.getScrollableNode();
      const node = scroller?.querySelector<HTMLElement>("[data-pr-link-target=true]");
      if (scroller && node) stopHolding.current = holdLinkedNodeInView(node, scroller, () => 16);
      onRevealSettled?.(url);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the linked virtual row to mount
  useEffect(() => {
    if (revealUrl === undefined || targetIndex < 0) return;
    const controller = new AbortController();
    revealTimeline(controller.signal, revealUrl, targetIndex);
    return () => controller.abort();
  }, [revealUrl, targetIndex]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops DOM observation on unmount
  useEffect(() => () => stopHolding.current?.(), []);
  const openLink = useOpenLink(threadRef);
  const openOnHost: OpenOnHost = (url, event) => {
    void openLink(url, { event }).catch(console.error);
  };

  const rowKey = (row: PullRequestTimelineRow) => {
    if (row.kind === "comments") {
      // A new comment joins a group at its newest end; the oldest keeps an open group mounted.
      const oldest = order === "newest" ? row.events.at(-1) : row.events[0];
      return `comments:${oldest?.id ?? "empty"}:${row.events.some(matches) ? (linked?.count ?? "") : ""}`;
    }
    const event = row.event;
    const revealKey = matches(event) ? `:linked-${linked?.count ?? ""}` : "";
    // A thread's resolution or dismissal remounts it, so its disclosure starts in the new state.
    return event.thread === undefined
      ? `${event.id}${revealKey}`
      : `thread:${event.id}:${event.thread.isResolved}:${pullRequestReviewOutcome(event.reviewState) === "dismissed"}${revealKey}`;
  };
  const disclosureKey = `${environmentId}:${detail.url}`;
  const disclosureFor = (row: PullRequestTimelineRow): Disclosure => {
    const key = rowKey(row);
    return {
      saved: timelineDisclosureByScopeKey.get(disclosureKey)?.get(key),
      onChange: (open) => {
        const saved = timelineDisclosureByScopeKey.get(disclosureKey) ?? new Map<string, boolean>();
        timelineDisclosureByScopeKey.set(disclosureKey, saved.set(key, open));
      },
    };
  };
  const renderRow = ({ item: row }: { item: PullRequestTimelineRow }) => {
    if (row.kind === "comments") {
      return (
        <ConversationGroup
          disclosure={disclosureFor(row)}
          events={row.events}
          editable={editable}
          cwd={detail.workspaceRoot}
          onOpen={openOnHost}
          reactions={reactions}
        />
      );
    }
    const event = row.event;
    if (event.thread !== undefined) {
      return (
        <ReviewThreadEvent
          disclosure={disclosureFor(row)}
          event={event}
          thread={event.thread}
          editable={editable}
          cwd={detail.workspaceRoot}
          onOpen={openOnHost}
          reactions={reactions}
        />
      );
    }
    if (event.kind === "commit") return <CommitEvent event={event} onOpen={onOpenCommit} />;
    const outcome = pullRequestReviewOutcome(event.reviewState);
    if (outcome !== null && event.comment) {
      return (
        <ReviewVerdictEvent
          event={event}
          outcome={outcome}
          freshness={pullRequestReviewFreshness(event.comment, newestCommitTime)}
          canReact={canReactPullRequestComment(detail, event.comment)}
          cwd={detail.workspaceRoot}
          onOpen={openOnHost}
          reactions={reactions}
        />
      );
    }
    return <LifecycleEvent event={event} term={term} />;
  };

  if (events.length === 0) {
    return (
      <div
        ref={scrollerRef}
        tabIndex={-1}
        data-workspace-focus-default
        className="scrollbar-gutter-both h-full overflow-y-auto px-4 py-5 outline-none"
      >
        <div className="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
          <PullRequestGlyph.pullRequest className="mb-2 size-5" />
          <p className="text-xs">{t("No activity yet.")}</p>
        </div>
      </div>
    );
  }

  // Virtualized: a large pull request has thousands of events, and mounting every one stalls
  // the page. The connector line is drawn by the content container, behind the rows.
  return (
    <LegendList<PullRequestTimelineRow>
      ref={(list: LegendListRef | null) => {
        listRef.current = list;
        scrollerRef(list?.getScrollableNode() ?? null);
      }}
      data={rows}
      extraData={{ editable, reactions, newestCommitTime }}
      keyExtractor={rowKey}
      renderItem={renderRow}
      estimatedItemSize={140}
      {...(editingIndices.length > 0 ? { alwaysRender: { indices: editingIndices } } : {})}
      onScroll={(event) => {
        if (!restoringScroll.current) {
          timelineScrollTopByScopeKey.set(viewKey, event.nativeEvent.contentOffset.y);
        }
      }}
      tabIndex={-1}
      data-workspace-focus-default
      className="scrollbar-gutter-both h-full px-4 outline-none"
      contentContainerClassName="relative mx-auto w-full max-w-3xl before:absolute before:bottom-10 before:left-[15px] before:top-6 before:w-px before:bg-border/45"
      ListHeaderComponent={<div className="h-5" />}
      ListFooterComponent={<div className="h-5" />}
    />
  );
}
