import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import { useAtomCommand } from "~/state/use-atom-command";
import type {
  EnvironmentId,
  PullRequestReaction,
  PullRequestReactionContent,
  PullRequestRef,
} from "@t3tools/contracts";
import { SmilePlusIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { pullRequestEnvironment } from "~/state/pullRequests";

import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import {
  applyPendingPullRequestReactions,
  type PendingPullRequestReaction,
  PULL_REQUEST_REACTION_ORDER,
  pullRequestReactionEmoji,
  pullRequestReactionName,
  pullRequestReactionsSignature,
  retainPendingPullRequestReactions,
} from "@t3tools/client-runtime/pull-request-reactions";

const PILL_CLASS =
  "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const EMPTY_PENDING: ReadonlyMap<PullRequestReactionContent, PendingPullRequestReaction> =
  new Map();

function reactionTooltipLabel(
  reaction: PullRequestReaction,
  language: string,
  t: (key: string, values?: Readonly<Record<string, string | number>>) => string,
): string {
  const viewerHasRoom = reaction.actors.length < reaction.count;
  const names =
    reaction.viewerHasReacted && viewerHasRoom
      ? [t("You"), ...reaction.actors]
      : [...reaction.actors];
  const shown = names.slice(0, Math.min(3, reaction.count));
  const others = Math.max(0, reaction.count - shown.length);
  const parts = [
    ...shown,
    ...(others > 0
      ? [
          shown.length > 0
            ? t(others === 1 ? "{count} other" : "{count} others", { count: others })
            : t(others === 1 ? "{count} person" : "{count} people", { count: others }),
        ]
      : []),
  ];
  return t("{names} reacted with {reaction} emoji", {
    names: new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(parts),
    reaction: t(pullRequestReactionName(reaction.content)),
  });
}

export function PullRequestReactionBar({
  reactions,
  canReact,
  subjectId,
  environmentId,
  reference,
  onRefresh,
  className,
}: {
  readonly reactions: ReadonlyArray<PullRequestReaction>;
  readonly canReact: boolean;
  /** Omit to react to the pull request description. */
  readonly subjectId?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly onRefresh: () => void;
  readonly className?: string | undefined;
}) {
  const { t, language } = useTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pending, setPending] = useState<{
    readonly signature: string;
    readonly values: ReadonlyMap<PullRequestReactionContent, PendingPullRequestReaction>;
  }>({ signature: "", values: EMPTY_PENDING });
  const setReaction = useAtomCommand(pullRequestEnvironment.setReaction, {
    reportFailure: false,
  });

  const signature = pullRequestReactionsSignature(reactions);
  let values = pending.values;
  if (pending.signature !== signature && values.size > 0) {
    values = retainPendingPullRequestReactions(reactions, values);
    setPending({ signature, values });
  }
  const shown = applyPendingPullRequestReactions(reactions, values);

  const toggle = async (content: PullRequestReactionContent, reacted: boolean) => {
    const entry: PendingPullRequestReaction = { reacted };
    setPending({ signature, values: new Map([...values, [content, entry]]) });
    const result = await setReaction({
      environmentId,
      input: {
        ...reference,
        ...(subjectId === undefined ? {} : { subjectId }),
        content,
        reacted,
      },
    });
    const saved = result._tag === "Success";
    setPending((current) => {
      if (current.values.get(content) !== entry) return current;
      const next = new Map(current.values);
      if (saved) next.set(content, { ...entry, saved });
      else next.delete(content);
      return { signature: current.signature, values: next };
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: translateCurrent("The reaction could not be saved"),
      });
      return;
    }
    onRefresh();
  };

  if (shown.length === 0 && !canReact) return null;

  return (
    <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-1", className)}>
      {shown.map((reaction) => (
        <SharedTooltipTrigger
          key={reaction.content}
          render={
            <button
              type="button"
              aria-pressed={reaction.viewerHasReacted}
              aria-label={t("{name}, {count}", {
                name: t(pullRequestReactionName(reaction.content)),
                count: reaction.count,
              })}
              disabled={!canReact}
              className={cn(
                PILL_CLASS,
                reaction.viewerHasReacted
                  ? "border-primary/60 bg-primary/10 text-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
                  : "border-border/70 bg-muted/40 text-muted-foreground",
                canReact ? "hover:border-primary/60" : "cursor-default",
              )}
              onClick={() => void toggle(reaction.content, !reaction.viewerHasReacted)}
            />
          }
          side="top"
          label={reactionTooltipLabel(reaction, language, t)}
        >
          <span aria-hidden>{pullRequestReactionEmoji(reaction.content)}</span>
          <span className="tabular-nums">{reaction.count}</span>
        </SharedTooltipTrigger>
      ))}

      {canReact ? (
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={t("Add a reaction")}
                className={cn(
                  PILL_CLASS,
                  "border-border/70 px-1.5 text-muted-foreground hover:border-primary/60 hover:text-foreground",
                )}
              />
            }
          >
            <SmilePlusIcon aria-hidden className="size-3.5" />
          </PopoverTrigger>
          <PopoverPopup align="start" side="top" padding="compact">
            <div className="flex items-center gap-0.5">
              {PULL_REQUEST_REACTION_ORDER.map((content) => {
                const reacted =
                  shown.find((reaction) => reaction.content === content)?.viewerHasReacted ?? false;
                return (
                  <button
                    key={content}
                    type="button"
                    aria-pressed={reacted}
                    aria-label={t(pullRequestReactionName(content))}
                    className={cn(
                      "flex size-7 items-center justify-center rounded-md text-base outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      reacted &&
                        "bg-primary/10 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
                    )}
                    onClick={() => {
                      setPickerOpen(false);
                      void toggle(content, !reacted);
                    }}
                  >
                    <span aria-hidden>{pullRequestReactionEmoji(content)}</span>
                  </button>
                );
              })}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </div>
  );
}
