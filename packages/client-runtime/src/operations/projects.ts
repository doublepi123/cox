import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type {
  CommandId,
  EnvironmentId,
  ProjectMutation,
  ProjectTrackedFolder,
  ProjectId,
  ServerConfig,
  SourceControlDiscoveryResult,
  SourceControlRepositoryInfo,
} from "@t3tools/contracts";
import { FilesystemBrowseError, SourceControlProviderKind } from "@t3tools/contracts";
import {
  cloneUrlProtocol,
  cloneUrlRepositoryPath,
  isScpLikeCloneUrl,
  withoutScpQuery,
} from "@t3tools/shared/cloneUrl";
import { isExplicitRelativePath, isHostPath, newProjectFolderName } from "@t3tools/shared/path";
import { parseUrl } from "@t3tools/shared/url";
import { parseGitRemoteHost } from "@t3tools/source-control-core/shared/definition";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import {
  appendBrowsePathSegment,
  ensureBrowseDirectoryPath,
  findProjectByPath,
  getBrowseLeafPathSegment,
  getBrowseParentPath,
  hasTrailingPathSeparator,
  hasUnrepresentableProjectPathWhitespace,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "../state/projects.ts";
import type { EnvironmentProject } from "../state/models.ts";
import { readHostCredentialSettings, sourceControlClients } from "../sourceControlClients.ts";
import type { SourceControlDefinition } from "../sourceControlClients.ts";

export type AddProjectRemoteSource = SourceControlProviderKind | "url";

export function canCreateProjectInEnvironment(
  connectionPhase: EnvironmentConnectionPhase | null | undefined,
): boolean {
  return connectionPhase === "connected";
}

/**
 * The requested environment when it can take a project, else the first that can. An explicit
 * request that cannot is not redirected elsewhere.
 */
export function resolveAddProjectEnvironment<
  T extends {
    readonly environmentId: EnvironmentId;
    readonly connectionState: EnvironmentConnectionPhase;
  },
>(environmentOptions: ReadonlyArray<T>, requestedEnvironmentId: EnvironmentId | null): T | null {
  return (
    environmentOptions.find(
      (environment) =>
        (requestedEnvironmentId === null || environment.environmentId === requestedEnvironmentId) &&
        canCreateProjectInEnvironment(environment.connectionState),
    ) ?? null
  );
}

const isFilesystemBrowseError = Schema.is(FilesystemBrowseError);

/** Clone destinations may name folders that do not exist yet; cloning creates them. */
export function isMissingCloneParentBrowseFailure(input: {
  readonly cloning: boolean;
  readonly failure: unknown;
}): boolean {
  return (
    input.cloning &&
    isFilesystemBrowseError(input.failure) &&
    input.failure.failure === "read_directory_failed" &&
    input.failure.pathMissing === true
  );
}

export function availableScratchWorkspaceRoot(
  connectionPhase: EnvironmentConnectionPhase | null | undefined,
  serverConfig: Pick<ServerConfig, "scratchWorkspaceRoot"> | null | undefined,
): string | null {
  return canCreateProjectInEnvironment(connectionPhase)
    ? (serverConfig?.scratchWorkspaceRoot ?? null)
    : null;
}

export interface AddProjectRemoteSourceReadinessEntry {
  readonly ready: boolean;
  readonly hint: string | null;
}

export type AddProjectRemoteSourceReadiness = (
  source: AddProjectRemoteSource,
) => AddProjectRemoteSourceReadinessEntry;

export type AddProjectCloneFlow =
  | {
      readonly step: "repository";
      readonly environmentId: EnvironmentId;
      readonly source: AddProjectRemoteSource;
    }
  | {
      readonly step: "confirm";
      readonly environmentId: EnvironmentId;
      readonly source: AddProjectRemoteSource;
      readonly repositoryInput: string;
      readonly repository: SourceControlRepositoryInfo | null;
      readonly remoteUrl: string;
    };

const ADD_PROJECT_REMOTE_PROVIDER_SOURCES: ReadonlyArray<SourceControlProviderKind> =
  sourceControlClients.definitions.map((definition) => definition.kind);

export function addProjectRemoteSourceLabel(source: AddProjectRemoteSource): string {
  return source === "url" ? "Git URL" : sourceControlClients.get(source).pickerLabel;
}

export function addProjectRemoteSourcePathHint(source: AddProjectRemoteSource): string {
  return source === "url" ? "URL" : sourceControlClients.get(source).repositoryPathHint;
}

export function addProjectRemoteSourceProvider(
  source: AddProjectRemoteSource,
): SourceControlProviderKind | null {
  return source === "url" ? null : source;
}

export function parseAddProjectRemoteSource(
  value: string | null | undefined,
): AddProjectRemoteSource {
  return (value ? sourceControlClients.find(value)?.kind : undefined) ?? "url";
}

const REPOSITORY_SHORTHAND = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+(?:\.git)?$/;

/**
 * The clone URL of `owner/name` on the public host of the host a repository reads as before it
 * reports one. Null when that host has no public host.
 */
export function defaultHostCloneUrl(repository: string): string | null {
  const definition = sourceControlClients.get(undefined);
  if (definition.publicHost === null) return null;
  const path = repository.endsWith(".git") ? repository : `${repository}.git`;
  return definition.defaultCloneTransport === "https"
    ? `https://${definition.publicHost}/${path}`
    : `git@${definition.publicHost}:${path}`;
}

export interface KnownSourceControlHosts {
  readonly discovery: SourceControlDiscoveryResult | null;
  readonly settings: Pick<ServerConfig["settings"], "sourceControlHosts"> | null | undefined;
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "repositoryIdentity">>;
}

function knownProviderKind(
  url: string,
  { discovery, settings, projects }: KnownSourceControlHosts,
): SourceControlProviderKind | undefined {
  const host = parseUrl(url)?.host;
  if (!host) return undefined;
  return (
    discovery?.sourceControlProviders.find(
      ({ auth }) =>
        Option.getOrNull(auth.host) === host || auth.accounts?.some((entry) => entry.host === host),
    )?.kind ??
    sourceControlClients.definitions.find(
      ({ kind, credentials }) =>
        credentials && settings && readHostCredentialSettings(settings, kind).tokens[host],
    )?.kind ??
    projects.find(
      ({ repositoryIdentity: identity }) =>
        identity?.provider !== undefined &&
        identity.provider !== "unknown" &&
        parseGitRemoteHost(identity.locator.remoteUrl)?.host === host,
    )?.repositoryIdentity?.provider
  );
}

export function normalizePastedCloneUrl(input: string, known?: KnownSourceControlHosts): string {
  // Commands with options, a target folder or a local path stay as typed.
  const trimmed = input
    .trim()
    .replace(/^git\s+clone\s+(?=(?:https?:\/\/|ssh:\/\/|git@)[^\s"'&;|]+$)/, "");
  const shorthand = /^gh\s+repo\s+clone\s+(\S+)$/.exec(trimmed)?.[1] ?? trimmed;
  if (REPOSITORY_SHORTHAND.test(shorthand)) return defaultHostCloneUrl(shorthand) ?? trimmed;
  return (
    sourceControlClients.repositoryUrlFromPage(
      trimmed,
      known && knownProviderKind(trimmed, known),
    ) ?? trimmed
  );
}

export function getDefaultCloneUrl(
  repository: Pick<SourceControlRepositoryInfo, "provider" | "url" | "sshUrl">,
): string {
  return sourceControlClients.get(repository.provider).defaultCloneTransport === "https"
    ? repository.url
    : repository.sshUrl;
}

export function sortAddProjectProviderSources(
  readiness: AddProjectRemoteSourceReadiness,
): ReadonlyArray<SourceControlProviderKind> {
  return Arr.sort(
    ADD_PROJECT_REMOTE_PROVIDER_SOURCES,
    Order.mapInput(
      Order.Struct({
        ready: Order.flip(Order.Boolean),
        label: Order.String,
      }),
      (source: SourceControlProviderKind) => ({
        ready: readiness(source).ready,
        label: addProjectRemoteSourceLabel(source),
      }),
    ),
  );
}

const READY: AddProjectRemoteSourceReadinessEntry = { ready: true, hint: null };
const UNAVAILABLE: AddProjectRemoteSourceReadinessEntry = {
  ready: false,
  hint: "Provider status unavailable. Open Source Control settings and rescan.",
};

export function buildAddProjectRemoteSourceReadiness(
  discovery: SourceControlDiscoveryResult | null,
): AddProjectRemoteSourceReadiness {
  const providerByKind = new Map(
    (discovery?.sourceControlProviders ?? []).map((provider) => [provider.kind, provider]),
  );
  return (source) => {
    if (source === "url") return READY;
    const provider = providerByKind.get(source);
    if (!provider) return UNAVAILABLE;
    if (provider.status !== "available") return { ready: false, hint: provider.installHint };
    if (provider.auth.status === "unauthenticated") {
      return {
        ready: false,
        hint:
          Option.getOrNull(provider.auth.detail) ??
          `${provider.label} is not authenticated. Open Source Control settings for setup guidance.`,
      };
    }
    return READY;
  };
}

export function getAddProjectInitialQuery(baseDirectory: string | null | undefined): string {
  const trimmed = baseDirectory?.trim() ?? "";
  if (trimmed.length === 0) return "~/";
  if (trimmed.startsWith("~\\")) return ensureBrowseDirectoryPath(trimmed.replaceAll("\\", "/"));
  const isAnchored = trimmed === "~" || isHostPath(trimmed) || isExplicitRelativePath(trimmed);
  return ensureBrowseDirectoryPath(isAnchored ? trimmed : `~/${trimmed}`);
}

export function getCloneDirectoryName(repositoryOrRemoteUrl: string | null | undefined): string {
  const trimmed = (repositoryOrRemoteUrl ?? "").trim();
  // Local paths keep both delimiters. SCP paths keep a literal # in the repository name.
  const isLocalPath =
    !trimmed.includes("://") && (isHostPath(trimmed) || isExplicitRelativePath(trimmed));
  const withoutQuery = isLocalPath
    ? trimmed
    : isScpLikeCloneUrl(trimmed)
      ? withoutScpQuery(trimmed)
      : trimmed.split(cloneUrlProtocol(trimmed) === "ssh" ? "?" : /[?#]/, 1)[0]!;
  const schemeIndex = withoutQuery.indexOf("://");
  const hasHost =
    (schemeIndex >= 0 && !/^file:\/\/\//i.test(withoutQuery)) ||
    /^[^/\\:]+@[^/\\:]+:/.test(withoutQuery);
  const pathPart = schemeIndex >= 0 ? withoutQuery.slice(schemeIndex + "://".length) : withoutQuery;
  const segments = pathPart.split(/[/\\:]+/).filter((segment) => segment.trim().length > 0);
  if (hasHost && segments.length < 2) {
    return "";
  }

  // Git names a clone of `app/.git` after the checkout, `app`.
  const checkout = /(?:^|[/\\:])([^/\\:]+)[/\\]+\.git[/\\]*$/.exec(
    schemeIndex >= 0 ? pathPart.replace(/^[^/\\]*/, "") : pathPart,
  )?.[1];
  const lastSegment = (checkout ?? segments.at(-1) ?? "").trim();
  if (!checkout && hasHost && segments.length === 2 && /^\d+$/.test(lastSegment)) {
    return "";
  }
  const name = lastSegment.endsWith(".git") ? lastSegment.slice(0, -".git".length) : lastSegment;
  return name === "." || name === ".." || checkout === "~" ? "" : name;
}

export function getCloneDirectoryPath(
  remoteUrl: string,
  ghqCloneLayout: boolean,
  repository = remoteUrl,
): string {
  return (
    (ghqCloneLayout ? cloneUrlRepositoryPath(remoteUrl) : null) ?? getCloneDirectoryName(repository)
  );
}

export function getCloneDirectoryLeafName(
  remoteUrl: string,
  ghqCloneLayout: boolean,
  repository = remoteUrl,
): string {
  return getCloneDirectoryPath(remoteUrl, ghqCloneLayout, repository).split("/").at(-1) ?? "";
}

export function getCloneDestinationPath(
  directoryPath: string,
  directoryName: string | null | undefined,
): string {
  const name = directoryName?.trim() ?? "";
  if (name.length === 0) {
    return directoryPath;
  }
  const base = ensureBrowseDirectoryPath(directoryPath);
  return `${base}${base.endsWith("\\") ? name.replaceAll("/", "\\") : name}`;
}

export function getNewProjectPathPreview(newProjectsRoot: string, name: string): string {
  return getCloneDestinationPath(newProjectsRoot, newProjectFolderName(name));
}

export interface NewProjectPublishTarget {
  readonly definition: SourceControlDefinition;
  readonly owner: string | null;
}

export function getNewProjectPublishTargets(
  discovery: SourceControlDiscoveryResult | null,
): ReadonlyArray<NewProjectPublishTarget> {
  const readiness = buildAddProjectRemoteSourceReadiness(discovery);
  return sourceControlClients.definitions.flatMap((definition) => {
    if (!readiness(definition.kind).ready) return [];
    const provider = discovery?.sourceControlProviders.find(
      (candidate) => candidate.kind === definition.kind,
    );
    const placement = definition.newRepositoryOwner(
      provider ? Option.getOrNull(provider.auth.account) : null,
    );
    return placement === null ? [] : [{ definition, owner: placement.owner }];
  });
}

export function getNewProjectPublishTarget(
  targets: ReadonlyArray<NewProjectPublishTarget>,
  kind: SourceControlProviderKind | null,
): NewProjectPublishTarget | null {
  return targets.find((target) => target.definition.kind === kind) ?? targets[0] ?? null;
}

export function getNewProjectRepository(
  target: Pick<NewProjectPublishTarget, "owner">,
  workspaceRoot: string,
): string {
  const folderName = workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return target.owner ? `${target.owner}/${folderName}` : folderName;
}

export function getCloneDestinationBrowsePath(input: {
  readonly browseDirectoryPath: string;
  readonly selectedDirectoryName: string;
  readonly cloneDirectoryName: string;
  readonly caseSensitive: boolean;
}): string {
  const selectedDirectoryPath = appendBrowsePathSegment(
    input.browseDirectoryPath,
    input.selectedDirectoryName,
  );
  const selectedDirectoryMatches = input.caseSensitive
    ? input.selectedDirectoryName === input.cloneDirectoryName
    : input.selectedDirectoryName.toLowerCase() === input.cloneDirectoryName.toLowerCase();
  return selectedDirectoryMatches
    ? selectedDirectoryPath
    : getCloneDestinationPath(selectedDirectoryPath, input.cloneDirectoryName);
}

// The native picker returns a full path, not a name under the browsed directory.
// Split it and reuse the in-app rules so a folder already named after the
// repository stays that folder instead of becoming repo/repo.
export function getCloneDestinationForPickedFolder(input: {
  readonly pickedPath: string;
  readonly cloneDirectoryName: string;
  readonly caseSensitive: boolean;
}): string {
  const parentPath = getBrowseParentPath(input.pickedPath);
  if (parentPath === null) {
    return getCloneDestinationPath(input.pickedPath, input.cloneDirectoryName);
  }
  return getCloneDestinationBrowsePath({
    browseDirectoryPath: parentPath,
    selectedDirectoryName: getBrowseLeafPathSegment(
      hasTrailingPathSeparator(input.pickedPath) ? input.pickedPath.slice(0, -1) : input.pickedPath,
    ),
    cloneDirectoryName: input.cloneDirectoryName,
    caseSensitive: input.caseSensitive,
  });
}

export const projectPathWhitespaceMessage =
  "This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again.";

export function resolveAddProjectPath(input: {
  readonly rawPath: string;
  readonly currentProjectCwd?: string | null;
  readonly platform: string;
}): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: string } {
  const rawPath = input.rawPath.trim();
  if (rawPath.length === 0) {
    return { ok: false, error: "Enter a project path." };
  }
  if (hasUnrepresentableProjectPathWhitespace(rawPath, input.platform, input.currentProjectCwd)) {
    return {
      ok: false,
      error: projectPathWhitespaceMessage,
    };
  }
  if (isUnsupportedWindowsProjectPath(rawPath, input.platform)) {
    return { ok: false, error: "Windows-style paths are only supported on Windows environments." };
  }
  if (isExplicitRelativeProjectPath(rawPath) && !input.currentProjectCwd) {
    return { ok: false, error: "Relative paths require an active project in this environment." };
  }
  const path = resolveProjectPathForDispatch(rawPath, input.currentProjectCwd, input.platform);
  return path.length === 0 ? { ok: false, error: "Enter a project path." } : { ok: true, path };
}

export function findExistingAddProject(input: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentId: EnvironmentId;
  readonly path: string;
}): EnvironmentProject | null {
  return (
    findProjectByPath(
      input.projects.filter((project) => project.environmentId === input.environmentId),
      input.path,
    ) ?? null
  );
}

export function buildProjectCreateCommand(input: {
  readonly commandId: CommandId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder>;
}): Extract<ProjectMutation, { type: "project.create" }> {
  return {
    type: "project.create",
    commandId: input.commandId,
    projectId: input.projectId,
    title: inferProjectTitleFromPath(input.workspaceRoot),
    workspaceRoot: input.workspaceRoot,
    createWorkspaceRootIfMissing: true,
    defaultModelSelection: null,
    ...(input.trackedFolders === undefined || input.trackedFolders.length === 0
      ? {}
      : { trackedFolders: input.trackedFolders }),
  };
}
