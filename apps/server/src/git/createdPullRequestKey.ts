import type { GitRunStackedActionResult, RepositoryIdentity } from "@t3tools/contracts";

import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

export interface CreatedPullRequestKey {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

export function isLinkable(result: Pick<GitRunStackedActionResult, "pr">): result is {
  readonly pr: GitRunStackedActionResult["pr"] & { readonly number: number; readonly url: string };
} {
  const { status, number, url } = result.pr;
  return (status === "created" || status === "opened_existing") && number !== undefined && !!url;
}

export function createdPullRequestKey(
  result: Pick<GitRunStackedActionResult, "pr">,
  /** Of the repository the action ran in, which a tracked repository does not share with its project. */
  identity: RepositoryIdentity | null | undefined,
): CreatedPullRequestKey | null {
  if (!isLinkable(result)) return null;
  const { number, url } = result.pr;
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(url)?.link;
  if (parsed !== undefined) {
    return {
      host: parsed.authority ?? parsed.host,
      repository: parsed.repository,
      number: parsed.number,
      url,
    };
  }
  const kind = identity?.provider;
  const repository = sourceControlDefinitions.repositorySelector(identity);
  if (!identity || kind === undefined || repository === null) return null;
  return {
    host: sourceControlDefinitions.changeRequestHost(identity, kind),
    repository: repository.toLowerCase(),
    number,
    url,
  };
}
