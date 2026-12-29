import {
  repositoryGroupingKeyOf,
  type EnvironmentId,
  type ModelSelection,
  type PullRequestLinkedThreadsResult,
  type RepositoryIdentity,
  type ServerProvider,
  type ThreadLinkedPullRequest,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { resolveSelectableModel, type SelectableModelOption } from "@t3tools/shared/model";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import type {
  NewThreadLink,
  PromptLinkPullRequest,
  PromptLinkRepository,
  PromptLinkResult,
  PromptLinkSourceControl,
} from "@t3tools/shared/promptLinks";
import { parseNewThreadLink as parseNewThreadLinkWith } from "@t3tools/shared/promptLinks";
import type { AsyncResult } from "effect/reactivity";
import { sourceControlClients } from "./sourceControlClients.ts";
import {
  threadPullRequestKeyOf,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "./threadPullRequests.ts";

interface HostPageRoutes {
  /** Matches an issue's page below its repository; group 1 is the repository path. */
  readonly issue: RegExp;
  /** Matches a repository page below its repository; group 1 is the repository path. */
  readonly page: RegExp;
  /** Whether the routes also apply on a host no definition recognizes. */
  readonly anyHost: boolean;
}

// Cox's source-control definitions do not describe their repository pages, so the routes that
// reduce a page to its repository, and refuse an issue's page, stay beside the links that read them.
const HOST_PAGE_ROUTES: Readonly<Record<string, HostPageRoutes>> = {
  github: {
    issue: /^\/([^/]+\/[^/]+)\/issues\/(\d+)(?:\/|$)/u,
    page: /^\/([^/]+\/[^/]+)\/(?:tree|blob)\/[^/]/u,
    anyHost: false,
  },
  gitlab: {
    issue:
      /^\/(?!groups\/)([^/]+(?:\/[^/]+)+)\/-\/(?:issues(?:\/incident)?|work_items)\/(\d+)(?:\/|$)/u,
    page: /^\/(?!groups\/)([^/]+(?:\/[^/]+)+?)\/-\//u,
    anyHost: true,
  },
  bitbucket: {
    issue: /^$/u,
    page: /^\/([^/]+\/[^/]+)\/(?:(?:src|pull-requests|commits)\/[^/]|downloads\/?$)/u,
    anyHost: false,
  },
  "azure-devops": {
    issue: /^\/([^/]+\/[^/]+)\/_workitems\/edit\/(\d+)(?:\/|$)/u,
    page: /^$/u,
    anyHost: false,
  },
  forgejo: {
    issue: /^\/([^/]+(?:\/[^/]+)+)\/issues\/(\d+)(?:\/|$)/u,
    page: /^\/([^/]+(?:\/[^/]+)+?)\/src\/(?:branch|tag|commit)\/[^/]/u,
    anyHost: true,
  },
  gitcafe: {
    issue: /^\/([^/]+\/[^/]+)\/issues\/(\d+)(?:\/|$)/u,
    page: /^\/([^/]+\/[^/]+)(?:\/?$|\/(?:tree|blob|pull)\/[^/]|\/(?:pulls|issues|commits|releases|branches|tags|ci|actions|stacks)(?:\/|$))/u,
    anyHost: false,
  },
};

function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function hostKindOf(url: URL): string {
  return sourceControlClients.recognizeRemote(url.href)?.kind ?? "unknown";
}

/** Whether an issue's page is below the repository `url` names, on a host that serves issues. */
function isIssuePage(url: URL): boolean {
  const known = hostKindOf(url) !== "unknown";
  return sourceControlClients.definitions.some(({ kind }) => {
    const routes = HOST_PAGE_ROUTES[kind];
    return routes !== undefined && (known || routes.anyHost) && routes.issue.test(url.pathname);
  });
}

/** The repository a page inside one belongs to; null when the page may already be the clone URL. */
function repositoryUrlFromPage(url: URL): string | null {
  const kind = hostKindOf(url);
  if (kind !== "unknown") {
    if (kind === "forgejo" && url.pathname.replace(/\/$/u, "").endsWith(".git")) return null;
    const routes = HOST_PAGE_ROUTES[kind];
    const repository = routes?.page.exec(url.pathname)?.[1];
    if (repository === undefined) return null;
    // Keeps the credentials and port a private clone relies on.
    const repositoryUrl = new URL(url);
    repositoryUrl.pathname = `/${repository}`;
    repositoryUrl.search = "";
    repositoryUrl.hash = "";
    return repositoryUrl.href;
  }
  // Elsewhere a path ending in `.git` is already a clone URL, whatever routes it contains.
  if (url.pathname.replace(/\/$/u, "").endsWith(".git")) return null;
  // On an unrecognized host, only rewrite when every route that matches agrees.
  const answers = new Set(
    sourceControlClients.definitions.flatMap(({ kind }) => {
      const routes = HOST_PAGE_ROUTES[kind];
      if (routes === undefined || !routes.anyHost) return [];
      const repository = routes.page.exec(url.pathname)?.[1];
      if (repository === undefined) return [];
      const repositoryUrl = new URL(url);
      repositoryUrl.pathname = `/${repository}`;
      repositoryUrl.search = "";
      repositoryUrl.hash = "";
      return [repositoryUrl.href];
    }),
  );
  const [repositoryUrl] = answers;
  return answers.size === 1 && repositoryUrl !== undefined && repositoryUrl !== url.href
    ? repositoryUrl
    : null;
}

/** The repository URL a change request, commit or page URL is in; else the value itself. */
function repositoryUrlOf(value: string): string {
  const changeRequest = sourceControlClients.parseChangeRequestUrl(value);
  if (changeRequest !== null) return changeRequest.link.repositoryUrl;
  const commit = sourceControlClients.parseCommitUrl(value);
  if (commit !== null) {
    const url = new URL(value);
    const depth = commit.link.repository.split("/").length;
    return `${url.origin}/${url.pathname.split("/").filter(Boolean).slice(0, depth).join("/")}`;
  }
  const url = httpUrl(value);
  return url === null ? value : (repositoryUrlFromPage(url) ?? value);
}

// Only the host knows how deep its repository paths go, so a path is a repository when the host
// reads a change request built below it as that repository's. A deeper page never passes.
function isRepositoryRoot(kind: string, host: string, path: string, webUrl: string): boolean {
  const changeRequestUrl = sourceControlClients
    .find(kind)
    ?.changeRequestUrl({ host, repository: path, number: 1, webUrl });
  const parsed = changeRequestUrl
    ? sourceControlClients.parseChangeRequestUrl(changeRequestUrl)
    : null;
  return (
    parsed?.definition.kind === kind &&
    (parsed.link.repository === canonicalRepositoryPath(path) ||
      parsed.link.repositoryUrl === webUrl)
  );
}

function readRepository(value: string, resolvedRoot = false): PromptLinkRepository | null {
  // An issue's page reduces to its repository on some hosts; a link naming one is a mistake.
  const linked = httpUrl(value);
  if (linked !== null && isIssuePage(linked)) return null;
  const url = resolvedRoot ? linked : httpUrl(repositoryUrlOf(value));
  if (url === null) return null;
  if (url.hostname.toLowerCase() === "www.github.com") url.hostname = "github.com";
  // A link may only clone from a host Cox knows.
  const kind = hostKindOf(url);
  if (kind === "unknown") return null;
  if (
    kind === "gitcafe" &&
    /^\/(?:settings|api|docs|pricing|admin|new|orgs|users|auth|login|signup)\//iu.test(url.pathname)
  ) {
    return null;
  }
  const written = url.pathname.replace(/\/+$/u, "").replace(/^\/+/u, "");
  // Most hosts drop a trailing `.git`; one whose repository keys keep it (Azure) names it literally.
  const keepsGitSuffix = /\.git$/iu.test(
    sourceControlClients.repositoryKeyFromRemote(`${url.origin}/${written}`),
  );
  const path = keepsGitSuffix ? written : written.replace(/\.git$/iu, "");
  const segments = path.split("/");
  if (segments.length < 2 || segments.some((segment) => /^(?:\.+)?$/u.test(segment))) return null;
  const host = url.hostname.toLowerCase();
  // A link may say http, but the clone it offers always goes over https.
  const webUrl = `https://${url.host}/${path}`;
  return isRepositoryRoot(kind, host, path, webUrl) ? { host, path, url: webUrl } : null;
}

// Bitbucket Data Center clones from another path than its web page. An address above the page is a
// page route that cut the repository's own path, as in `gitHostUrlOf`.
function withCloneUrl(repository: PromptLinkRepository): PromptLinkRepository {
  const cloneUrl = sourceControlClients.repositoryUrlFromPage(repository.url);
  return cloneUrl === null || repository.url.startsWith(`${cloneUrl}/`)
    ? repository
    : { ...repository, url: cloneUrl };
}

/** Reads a link's repository and pull request URLs with every built-in source control host. */
export const promptLinkSourceControl: PromptLinkSourceControl = {
  repository: (value) => {
    const repository = readRepository(value);
    return repository && withCloneUrl(repository);
  },
  pullRequest: (value) => {
    const parsed = sourceControlClients.parseChangeRequestUrl(value);
    if (parsed === null) return null;
    const { definition, link } = parsed;
    const repository = readRepository(link.repositoryUrl, true);
    if (repository === null) return null;
    const url = definition.changeRequestUrl({
      host: link.host,
      repository: repository.path,
      number: link.number,
      webUrl: repository.url,
    });
    return { repository: withCloneUrl(repository), number: link.number, url: url ?? value };
  },
};

export function parseNewThreadLink(search: string): PromptLinkResult<NewThreadLink> {
  return parseNewThreadLinkWith(search, promptLinkSourceControl);
}

// GitCafe syncs a repository two-way with GitHub under the same path, so a checkout cloned from
// git.cafe counts as the linked GitHub repository.
const PROMPT_LINK_REPOSITORY_MIRRORS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "github.com": ["git.cafe", "staging.git.cafe"],
};

const repositoryKey = (key: string) =>
  sourceControlClients.canonicalRepositoryKey(key.toLowerCase());

/**
 * The repository's projects in the order given. Callers pass projects most recently active
 * first and open the first, so the user lands where they last worked.
 */
export function findPromptLinkProjects<
  P extends {
    readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(projects: ReadonlyArray<P>, repository: PromptLinkRepository): P[] {
  const hosts = [repository.host, ...(PROMPT_LINK_REPOSITORY_MIRRORS[repository.host] ?? [])];
  const keys = new Set(hosts.map((host) => repositoryKey(`${host}/${repository.path}`)));
  return projects.filter(
    (project) =>
      project.archivedAt == null &&
      project.repositoryIdentity != null &&
      keys.has(repositoryKey(repositoryGroupingKeyOf(project.repositoryIdentity))),
  );
}

export function findPromptLinkPullRequestThread<
  T extends {
    readonly updatedAt: string;
    readonly archivedAt?: string | null | undefined;
    readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
    readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
    readonly lineage?: { readonly sideChat?: boolean | undefined } | undefined;
  },
>(threads: ReadonlyArray<T>, pullRequest: PromptLinkPullRequest): T | undefined {
  const key = threadPullRequestKeyOf({
    host: pullRequest.repository.host,
    repository: pullRequest.repository.path,
    number: pullRequest.number,
    url: pullRequest.url,
  });
  let latest: T | undefined;
  for (const thread of threads) {
    if (latest !== undefined && thread.updatedAt <= latest.updatedAt) continue;
    // Optimistic archive/delete updates stamp archivedAt before the server removes the row.
    if (thread.archivedAt != null) continue;
    // Side chats inherit their parent's links but stay hidden.
    if (thread.lineage?.sideChat === true) continue;
    const linked = visibleThreadPullRequests(threadPullRequestsOf(thread)).some(
      (link) => threadPullRequestKeyOf(link) === key,
    );
    if (linked) latest = thread;
  }
  return latest;
}

/**
 * The first open thread from per-environment pull request lookups, in the order given, once
 * every lookup before it has answered. `null` when none has one; `undefined` until then.
 */
export function pickPromptLinkPullRequestThread(
  lookups: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly result: AsyncResult.AsyncResult<PullRequestLinkedThreadsResult, unknown>;
  }>,
): { readonly environmentId: EnvironmentId; readonly id: ThreadId } | null | undefined {
  for (const { environmentId, result } of lookups) {
    if (result._tag === "Initial" || result.waiting) return undefined;
    const thread =
      result._tag === "Success"
        ? result.value.threads.find((candidate) => candidate.archivedAt === null)
        : undefined;
    if (thread !== undefined) return { environmentId, id: thread.id };
  }
  return null;
}

const PROVIDER_ALIASES: Record<string, string> = { claude: "claudeagent" };

/**
 * Ready instances are searched before warning ones for the requested model. `exact` is
 * false when none offers it, so the first instance's default model stands in. Null when no
 * usable instance of that provider exists; the user's default applies then.
 */
export function resolvePromptLinkModelSelection(
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "driver" | "enabled" | "availability" | "status"> & {
      readonly models: ReadonlyArray<
        SelectableModelOption & { readonly isDefault?: boolean | undefined }
      >;
    }
  >,
  request: { readonly provider: string; readonly model: string | null },
): { readonly selection: ModelSelection; readonly exact: boolean } | null {
  const driver = PROVIDER_ALIASES[request.provider] ?? request.provider;
  const usable = providers.filter(
    (provider) =>
      provider.driver.toLowerCase() === driver &&
      provider.enabled &&
      provider.availability !== "unavailable",
  );
  const candidates = [
    ...usable.filter((provider) => provider.status === "ready"),
    ...usable.filter((provider) => provider.status === "warning"),
  ];
  const fallback = candidates[0];
  if (fallback === undefined) return null;
  if (request.model !== null) {
    for (const candidate of candidates) {
      const requested = resolveSelectableModel(candidate.driver, request.model, candidate.models);
      if (requested !== null) {
        return {
          selection: { instanceId: candidate.instanceId, model: requested },
          exact: true,
        };
      }
    }
  }
  const model = (fallback.models.find((candidate) => candidate.isDefault) ?? fallback.models[0])
    ?.slug;
  if (model === undefined) return null;
  return {
    selection: { instanceId: fallback.instanceId, model },
    exact: request.model === null,
  };
}
