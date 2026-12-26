import type {
  PullRequestComment,
  PullRequestDetail,
  PullRequestReaction,
  PullRequestReactionContent,
} from "@t3tools/contracts";

export function canReactPullRequestComment(
  detail: Pick<PullRequestDetail, "provider" | "capabilities">,
  comment: Pick<PullRequestComment, "kind">,
): boolean {
  if (detail.capabilities.reactions !== true) return false;
  if (comment.kind !== "review") return true;
  return !["gitcafe", "gitlab", "bitbucket-data-center"].includes(detail.provider);
}

/** Bitbucket Data Center takes reactions on comments only. */
export function canReactPullRequestDescription(
  detail: Pick<PullRequestDetail, "provider" | "capabilities">,
): boolean {
  return detail.capabilities.reactions === true && detail.provider !== "bitbucket-data-center";
}

export const PULL_REQUEST_REACTION_ORDER: ReadonlyArray<PullRequestReactionContent> = [
  "thumbs-up",
  "thumbs-down",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
];

const REACTION_EMOJI: Record<PullRequestReactionContent, string> = {
  "thumbs-up": "👍",
  "thumbs-down": "👎",
  laugh: "😄",
  hooray: "🎉",
  confused: "😕",
  heart: "❤️",
  rocket: "🚀",
  eyes: "👀",
};

const REACTION_NAME: Record<PullRequestReactionContent, string> = {
  "thumbs-up": "thumbs up",
  "thumbs-down": "thumbs down",
  laugh: "laugh",
  hooray: "hooray",
  confused: "confused",
  heart: "heart",
  rocket: "rocket",
  eyes: "eyes",
};

export function pullRequestReactionEmoji(content: PullRequestReactionContent): string {
  return REACTION_EMOJI[content];
}

export function pullRequestReactionName(content: PullRequestReactionContent): string {
  return REACTION_NAME[content];
}

const NAMED_ACTOR_LIMIT = 3;

function joinNames(parts: ReadonlyArray<string>): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

function countRemainder(count: number, named: boolean): string {
  if (named) return `${count} ${count === 1 ? "other" : "others"}`;
  return `${count} ${count === 1 ? "person" : "people"}`;
}

/** Hosts omit the viewer from actors; add You only if count has room, since viewer login is unavailable. */
export function pullRequestReactionTooltip(reaction: PullRequestReaction): string {
  const viewerHasRoom = reaction.actors.length < reaction.count;
  const names =
    reaction.viewerHasReacted && viewerHasRoom ? ["You", ...reaction.actors] : [...reaction.actors];
  const shown = names.slice(0, Math.min(NAMED_ACTOR_LIMIT, reaction.count));
  const others = Math.max(0, reaction.count - shown.length);
  const parts = [...shown, ...(others > 0 ? [countRemainder(others, shown.length > 0)] : [])];
  return `${joinNames(parts)} reacted with ${pullRequestReactionName(reaction.content)} emoji`;
}

/** Its identity tells a request apart from a later toggle of the same reaction. */
interface PendingPullRequestReaction {
  readonly reacted: boolean;
  readonly saved?: boolean;
}

type PendingReactions = ReadonlyMap<PullRequestReactionContent, PendingPullRequestReaction>;

export const EMPTY_PENDING_REACTIONS: PendingReactions = new Map();

export async function togglePullRequestReaction(
  content: PullRequestReactionContent,
  reacted: boolean,
  onReact: (content: PullRequestReactionContent, reacted: boolean) => Promise<boolean>,
  setPending: (update: (current: PendingReactions) => PendingReactions) => void,
) {
  const entry = { reacted };
  setPending((current) => new Map(current).set(content, entry));
  const saved = await onReact(content, reacted);
  setPending((current) => {
    if (current.get(content) !== entry) return current;
    const next = new Map(current);
    if (saved) next.set(content, { ...entry, saved });
    else next.delete(content);
    return next;
  });
  return saved;
}

/** The matching host report and the save can arrive in either order. */
export function retainPendingPullRequestReactions(
  reactions: ReadonlyArray<PullRequestReaction>,
  pending: PendingReactions,
): PendingReactions {
  if (pending.size === 0) return pending;
  const reacted = new Set(
    reactions.filter((reaction) => reaction.viewerHasReacted).map((reaction) => reaction.content),
  );
  return new Map(
    [...pending].filter(
      ([content, entry]) => !entry.saved || reacted.has(content) !== entry.reacted,
    ),
  );
}

export function applyPendingPullRequestReactions(
  reactions: ReadonlyArray<PullRequestReaction>,
  pending: PendingReactions,
): ReadonlyArray<PullRequestReaction> {
  if (pending.size === 0) return reactions;
  const byContent = new Map(reactions.map((reaction) => [reaction.content, reaction] as const));
  for (const [content, { reacted }] of pending) {
    const current = byContent.get(content);
    if (current === undefined) {
      if (reacted) {
        byContent.set(content, { content, count: 1, actors: [], viewerHasReacted: true });
      }
      continue;
    }
    if (current.viewerHasReacted === reacted) continue;
    const count = current.count + (reacted ? 1 : -1);
    if (count <= 0) byContent.delete(content);
    else byContent.set(content, { ...current, count, viewerHasReacted: reacted });
  }
  return PULL_REQUEST_REACTION_ORDER.flatMap((content) => byContent.get(content) ?? []);
}
