import type { ThreadLinkedPullRequest, ThreadPullRequestLink } from "@t3tools/contracts";

/** Tombstones prevent sync from re-adding hidden members. */
export function visibleThreadPullRequests(
  links: ReadonlyArray<ThreadPullRequestLink>,
): ReadonlyArray<ThreadPullRequestLink> {
  const isVisible = (link: ThreadPullRequestLink) => link.source !== "stack-dismissed";
  return links.every(isVisible) ? links : links.filter(isVisible);
}

function latestUpdatedAt(link: ThreadPullRequestLink): number {
  const value = link.snapshot?.updatedAt ?? link.linkedAt;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

export interface ThreadSearchPullRequest {
  readonly number: number;
  readonly title: string | null;
  /** `owner/repo#123` and the pull request URL, matched only by a whole query. */
  readonly references: ReadonlyArray<string>;
}

const SEARCHED_PULL_REQUEST_TITLES = 3;

function urlHost(url: string): string | undefined {
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}

/** Pull requests thread search matches by number, title, and reference. */
export function threadSearchPullRequests(thread: {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
}): ThreadSearchPullRequest[] {
  const entry = (
    link: Pick<ThreadLinkedPullRequest, "number" | "repository" | "url">,
    title: string | null,
  ): ThreadSearchPullRequest => ({
    number: link.number,
    title,
    references: [`${link.repository}#${link.number}`, link.url],
  });
  const branch = thread.branchPullRequest ? [entry(thread.branchPullRequest, null)] : [];
  if (thread.pullRequests !== undefined && thread.pullRequests.length > 0) {
    // Every pull request matches by number and link, but only the newest few
    // by title: a triage thread linked to dozens would match almost any word.
    const newestFirst = visibleThreadPullRequests(thread.pullRequests)
      .map((link, index) => ({ link, index, updatedAt: latestUpdatedAt(link) }))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.index - right.index);
    const branchPullRequest = thread.branchPullRequest;
    const branchHost = branchPullRequest ? urlHost(branchPullRequest.url) : undefined;
    const branchLink = branchPullRequest
      ? thread.pullRequests.find(
          (link) =>
            link.url.toLowerCase() === branchPullRequest.url.toLowerCase() ||
            (branchHost !== undefined &&
              link.number === branchPullRequest.number &&
              link.repository.toLowerCase() === branchPullRequest.repository.toLowerCase() &&
              urlHost(link.url) === branchHost),
        )
      : undefined;
    return (branchLink ? [] : branch).concat(
      newestFirst.map(({ link }, index) => {
        const result = entry(
          link,
          index < SEARCHED_PULL_REQUEST_TITLES ? (link.snapshot?.title ?? null) : null,
        );
        return branchPullRequest && link === branchLink && link.url !== branchPullRequest.url
          ? { ...result, references: [...result.references, branchPullRequest.url] }
          : result;
      }),
    );
  }
  return thread.linkedPullRequest ? branch.concat(entry(thread.linkedPullRequest, null)) : branch;
}

export function threadPullRequestSearchTerms(thread: {
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null | undefined;
}): string[] {
  return threadSearchPullRequests(thread).flatMap((pullRequest) => [
    `#${pullRequest.number}`,
    ...pullRequest.references,
    ...(pullRequest.title ? [pullRequest.title] : []),
  ]);
}
